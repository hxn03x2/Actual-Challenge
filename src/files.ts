import { rowMeta, TYPE_LABELS, TYPE_CODES, LOWER_GRADE_CODES, examTypeFits, EXAM_NAME_RULE, AREA_LABELS, AREA_CODES, CATEGORY_LABELS, has, legacyAreaLabel } from "./exam-meta";
import { chunk } from "./audit";
// ---------------------------------------------------------------------------
// 시험 자료 파일 처리
// ---------------------------------------------------------------------------
export const parseGroup = (name: string) => {
  let m = name.match(/^y(20\d{2})-g([123])-m(\d{2})-t(3n|4n|5n|6m|6n|7n|8m|8n|9m|9n|10n|11n|11s)-a([a-z-]+)-c(paper|answer|audio)$/);
  if (m) return { year: m[1], grade: m[2], month: m[3], typeCode: m[4], area: m[5], category: m[6] };
  m = name.match(/^y(20\d{2})-g([123])-m(\d{2})-a([a-z-]+)-c(paper|answer|audio|other)$/);
  if (m) return { year: m[1], grade: m[2], month: m[3], typeCode: `${Number(m[3])}n`, area: m[4], category: m[5] };
  return null;
};
export const displayNameFromStored = (storedName: string) => {
  const match = storedName.match(/^[0-9a-f-]{36}-([A-Za-z0-9_-]+)\.(mp3|pdf|hwp|hwpx|zip)$/i);
  if (!match) return storedName;
  try {
    const raw = atob(match[1].replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - match[1].length % 4) % 4));
    return new TextDecoder().decode(Uint8Array.from(raw, c => c.charCodeAt(0)));
  } catch {
    return storedName;
  }
};
export const describePath = (path: string) => {
  const bits = String(path).split("/");
  const g = parseGroup(bits[0] ?? "");
  const name = displayNameFromStored(bits[bits.length - 1] ?? "");
  if (!g) return name;
  return `${g.year}학년도 고등학교 ${g.grade}학년 ${TYPE_LABELS[g.typeCode] ?? ""} / ${legacyAreaLabel(g.area)} / ${CATEGORY_LABELS[g.category] ?? g.category} / ${name}`;
};
export const validPath = (path: string) => !!path && !path.includes("..") && /\.(mp3|pdf|hwp|hwpx|zip)$/i.test(path);

// 파일 메타 정보(학년도, 학년, 시험 종류, 응시 일자, 영역, 자료 종류) 검증
export const validateFileMeta = (body: any) => {
  const category = ["paper", "answer", "audio"].includes(String(body.category)) ? String(body.category) : "";
  if (!category) return { error: "자료 종류를 선택하여 주시기 바랍니다." };
  const year = /^20\d{2}$/.test(String(body.academicYear)) ? String(body.academicYear) : "";
  const grade = ["1", "2", "3"].includes(String(body.schoolGrade)) ? String(body.schoolGrade) : "";
  const examType = String(body.examType ?? "").trim();
  if (!year || !grade || !has(TYPE_CODES, examType)) return { error: "학년도, 학년, 시험 종류를 선택하여 주시기 바랍니다." };
  const typeCode = TYPE_CODES[examType];
  if (["1", "2"].includes(grade) && !LOWER_GRADE_CODES.includes(typeCode)) return { error: "고등학교 1, 2학년에서 시행하지 않는 시험 종류입니다." };
  if (!examTypeFits(year, grade, typeCode)) return { error: EXAM_NAME_RULE };
  const area = String(body.areaCode ?? "");
  if (!has(AREA_LABELS, area)) return { error: "영역을 선택하여 주시기 바랍니다." };
  const month = String(examType.match(/^(\d+)월/)?.[1] ?? "3").padStart(2, "0");
  // 시험 자료는 시험, 영역 단위로 관리하므로 응시 일자를 요구하지 않는다. (기존 자료의 날짜 폴더는 그대로 유지)
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(body.examDate ?? "")) ? String(body.examDate) : "undated";
  return { category, year, grade, examType, typeCode, month, date, area, group: `y${year}-g${grade}-m${month}-t${typeCode}-a${area}-c${category}` };
};

// 파일 중복 판정은 분류를 포함한다. 학년도, 학년, 시험 종류, 영역, 자료 종류가
// 하나라도 다르면 내용이 같아도 별도 항목으로 등록되며, 같은 분류(같은 분류 폴더)
// 안에 같은 파일명 또는 같은 내용(크기와 ETag 일치)의 파일이 다시 등록되면
// 기존 항목을 교체한다. 다른 분류 폴더의 파일은 건드리지 않는다.
export async function replaceSameClassification(db: any, path: string) {
  const bits = String(path).split("/");
  if (bits.length !== 3 || !parseGroup(bits[0])) return { removed: 0, error: "파일 경로가 올바르지 않습니다." };
  const group = bits[0];
  const { data: dates, error: datesError } = await db.listFiles(group, { limit: 1000 });
  if (datesError) return { removed: 0, error: String(datesError.message) };
  const entries: { path: string; name: string; size: number; etag: string }[] = [];
  for (const d of (dates ?? []).filter((x: any) => x.id === null && !x.metadata)) {
    const { data: children, error } = await db.listFiles(`${group}/${d.name}`, { limit: 1000 });
    if (error) return { removed: 0, error: String(error.message) };
    for (const f of children ?? []) {
      if (!f.id) continue;
      entries.push({ path: `${group}/${d.name}/${f.name}`, name: displayNameFromStored(f.name), size: Number(f.metadata?.size ?? 0), etag: String(f.metadata?.etag ?? "") });
    }
  }
  const self = entries.find(e => e.path === path);
  if (!self) return { removed: 0, error: "업로드된 파일을 확인하지 못하였습니다.", missing: true };
  const olds = entries.filter(e => e.path !== path && (e.name === self.name || (!!e.etag && e.etag === self.etag && e.size === self.size)));
  if (!olds.length) return { removed: 0, error: "" };
  const { error } = await db.removeFiles(olds.map(e => e.path));
  if (error) return { removed: 0, error: String(error.message) };
  return { removed: olds.length, error: "" };
}

export async function listExamFiles(db: any, accept?: (g: { year: string; grade: string; typeCode: string; area: string; date: string }, groupOnly?: boolean) => boolean) {
  const { data: groups, error } = await db.listFiles("", { limit: 1000 });
  if (error) return { files: [] as any[], error: String(error.message) };
  const files: any[] = [];
  const targets = (groups ?? []).filter((g: any) => g.id === null && !g.metadata).map((g: any) => ({ g, p: parseGroup(g.name) }))
    .filter((x: any) => x.p && !(["1", "2"].includes(x.p.grade) && !LOWER_GRADE_CODES.includes(x.p.typeCode)))
    .filter((x: any) => !accept || accept({ year: x.p.year, grade: x.p.grade, typeCode: x.p.typeCode, area: x.p.area, date: "" }, true));
  // 분류 폴더와 날짜 폴더를 순차로 읽으면 느려지므로 일정 개수씩 병렬로 조회한다.
  for (const part of chunk(targets, 32)) {
    await Promise.all(part.map(async ({ g, p }: any) => {
      const { data: dates } = await db.listFiles(g.name, { limit: 1000 });
      await Promise.all((dates ?? []).filter((d: any) => d.id === null && !d.metadata).map(async (d: any) => {
        if (accept && !accept({ year: p.year, grade: p.grade, typeCode: p.typeCode, area: p.area, date: d.name })) return;
        const { data: children } = await db.listFiles(`${g.name}/${d.name}`, { limit: 1000 });
        for (const f of children ?? []) {
          if (!f.id || !/\.(mp3|pdf|hwp|hwpx|zip)$/i.test(f.name)) continue;
          files.push({
            path: `${g.name}/${d.name}/${f.name}`,
            name: displayNameFromStored(f.name),
            category: CATEGORY_LABELS[p.category],
            academic_year: p.year,
            school_grade: p.grade,
            exam_month: Number(p.month),
            exam_type: TYPE_LABELS[p.typeCode] || `${Number(p.month)}월 전국연합학력평가`,
            exam_date: d.name === "undated" ? "" : d.name,
            area_label: legacyAreaLabel(p.area),
            size: f.metadata?.size ?? 0,
            created_at: f.created_at,
          });
        }
      }));
    }));
  }
  return { files };
}

// 파일 접근 권한 키: 학생이 응시한 시험, 영역의 자료만 열람할 수 있다.
export const accessKeyOfRow = (row: any) => {
  const m = rowMeta(row);
  if (!m || !has(TYPE_CODES, m.examType) || !has(AREA_CODES, m.area)) return null;
  return `${m.year}|${m.grade}|${TYPE_CODES[m.examType]}|${AREA_CODES[m.area]}`;
};

export async function signedDownload(db: any, path: string) {
  const downloadName = displayNameFromStored(path.split("/").pop() ?? "");
  // 파일명은 서명 전에 포함하여야 하며, 서명한 주소에 값을 덧붙이면 서명 불일치 오류가 발생합니다.
  const { data, error } = await db.signedDownloadUrl(path, 60 * 60, downloadName);
  if (error || !data?.signedUrl) return null;
  return { url: data.signedUrl, name: downloadName };
}


// 운영 현황용 파일 개수: 폴더를 일일이 열지 않고 전체 객체 키를 한 번에 읽어
// 분류 폴더 이름으로 종류를 셉니다. listExamFiles와 같은 포함 기준을 적용합니다.
export async function countExamFiles(db: any) {
  const { data: keys, error } = await db.listObjectKeys();
  if (error) return { counts: null as any, error: String(error.message) };
  const counts = { total: 0, paper: 0, answer: 0, audio: 0, other: 0 };
  for (const key of keys ?? []) {
    const bits = String(key).split("/");
    if (bits.length !== 3 || !/\.(mp3|pdf|hwp|hwpx|zip)$/i.test(bits[2])) continue;
    const g = parseGroup(bits[0]);
    if (!g) continue;
    if (["1", "2"].includes(g.grade) && !LOWER_GRADE_CODES.includes(g.typeCode)) continue;
    counts.total++;
    if (g.category === "paper") counts.paper++;
    else if (g.category === "answer") counts.answer++;
    else if (g.category === "audio") counts.audio++;
    else counts.other++;
  }
  return { counts };
}
