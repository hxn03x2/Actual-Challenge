import { parseSubject, rowMeta, TYPE_LABELS, TYPE_CODES, LOWER_GRADE_CODES, examTypeFits, EXAM_NAME_RULE, AREA_LABELS, AREA_LABELS_LEGACY, AREA_CODES, CATEGORY_LABELS, has, BUCKET } from "./exam-meta";
import { chunk } from "./audit";
// ---------------------------------------------------------------------------
// 시험 자료 파일 처리
// ---------------------------------------------------------------------------
export const parseGroup = (name: string) => {
  let m = name.match(/^y(20\d{2})-g([123])-m(\d{2})-t(3n|4n|5n|6m|6n|7n|9m|9n|10n|11n|11s)-a([a-z-]+)-c(paper|answer|audio)$/);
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
  return `${g.year}학년도 고등학교 ${g.grade}학년 ${TYPE_LABELS[g.typeCode] ?? ""} / ${AREA_LABELS_LEGACY[g.area] ?? g.area} / ${CATEGORY_LABELS[g.category] ?? g.category} / ${name}`;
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
  const area = String(body.subjectArea ?? "");
  if (!has(AREA_LABELS, area)) return { error: "영역을 선택하여 주시기 바랍니다." };
  const month = String(examType.match(/^(\d+)월/)?.[1] ?? "3").padStart(2, "0");
  // 시험 자료는 시험, 영역 단위로 관리하므로 응시 일자를 요구하지 않는다. (기존 자료의 날짜 폴더는 그대로 유지)
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(body.examDate ?? "")) ? String(body.examDate) : "undated";
  return { category, year, grade, examType, typeCode, month, date, area, group: `y${year}-g${grade}-m${month}-t${typeCode}-a${area}-c${category}` };
};

export async function listExamFiles(db: any, accept?: (g: { year: string; grade: string; typeCode: string; area: string; date: string }, groupOnly?: boolean) => boolean) {
  const { data: groups, error } = await db.storage.from(BUCKET).list("", { limit: 1000, sortBy: { column: "name", order: "asc" } });
  if (error) return { files: [] as any[], error: String(error.message) };
  const files: any[] = [];
  const targets = (groups ?? []).filter((g: any) => g.id === null && !g.metadata).map((g: any) => ({ g, p: parseGroup(g.name) }))
    .filter((x: any) => x.p && !(["1", "2"].includes(x.p.grade) && !LOWER_GRADE_CODES.includes(x.p.typeCode)))
    .filter((x: any) => !accept || accept({ year: x.p.year, grade: x.p.grade, typeCode: x.p.typeCode, area: x.p.area, date: "" }, true));
  // 분류 폴더와 날짜 폴더를 순차로 읽으면 느려지므로 일정 개수씩 병렬로 조회한다.
  for (const part of chunk(targets, 8)) {
    await Promise.all(part.map(async ({ g, p }: any) => {
      const { data: dates } = await db.storage.from(BUCKET).list(g.name, { limit: 1000 });
      await Promise.all((dates ?? []).filter((d: any) => d.id === null && !d.metadata).map(async (d: any) => {
        if (accept && !accept({ year: p.year, grade: p.grade, typeCode: p.typeCode, area: p.area, date: d.name })) return;
        const { data: children } = await db.storage.from(BUCKET).list(`${g.name}/${d.name}`, { limit: 1000, sortBy: { column: "created_at", order: "desc" } });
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
            subject_area: AREA_LABELS_LEGACY[p.area] || p.area,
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
export const accessKeyOf = (subject: unknown) => {
  const m = parseSubject(subject);
  if (!m || !has(TYPE_CODES, m.examType) || !has(AREA_CODES, m.area)) return null;
  return `${m.year}|${m.grade}|${TYPE_CODES[m.examType]}|${AREA_CODES[m.area]}`;
};

export const accessKeyOfRow = (row: any) => {
  const m = rowMeta(row);
  if (!m || !has(TYPE_CODES, m.examType) || !has(AREA_CODES, m.area)) return null;
  return `${m.year}|${m.grade}|${TYPE_CODES[m.examType]}|${AREA_CODES[m.area]}`;
};

export async function signedDownload(db: any, path: string) {
  const downloadName = displayNameFromStored(path.split("/").pop() ?? "");
  const { data, error } = await db.storage.from(BUCKET).createSignedUrl(path, 60 * 60);
  if (error || !data?.signedUrl) return null;
  // download 파라미터를 직접 한 번만 인코딩하여, 업로드한 원래 파일명 그대로 저장되도록 한다.
  const url = data.signedUrl + (data.signedUrl.includes("?") ? "&" : "?") + "download=" + encodeURIComponent(downloadName);
  return { url, name: downloadName };
}

