// apikey는 이전 화면이 보내던 헤더로, 캐시된 옛 화면의 사전 요청(preflight)이 막히지 않도록 허용 목록에만 남겨 둡니다. 서버는 값을 검사하지 않습니다.
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...corsHeaders, "Content-Type": "application/json" },
});
const enc = new TextEncoder();
// 접속자 IP: Cloudflare가 확인한 값을 우선 사용하고, 없으면 x-forwarded-for의 첫 값을 사용한다. (시도 횟수 제한 우회 방지)
const clientIp = (req: Request) => (req.headers.get("cf-connecting-ip") ?? req.headers.get("x-forwarded-for") ?? "unknown").split(",")[0].trim() || "unknown";
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - s.length % 4) % 4)), c => c.charCodeAt(0));
const encodeJson = (v: unknown) => b64url(enc.encode(JSON.stringify(v)));
const normalizeSubject = (v: unknown) => String(v ?? "").replace(/\s+/g, "").toLowerCase();
const subjectArea = (v: unknown) => {
  const s = String(v ?? "");
  return s.split(/\s*[\/\u00b7]\s*/).pop()?.trim() ?? s.trim();
};
const isEnglish = (v: unknown) => ["영어영역", "english"].includes(normalizeSubject(subjectArea(v)));
const isInquiry = (v: unknown) => ["사회탐구영역", "과학탐구영역"].includes(normalizeSubject(subjectArea(v)));
const absoluteGrade = (score: number, english: boolean) => {
  const cuts = english ? [90,80,70,60,50,40,30,20] : [40,35,30,25,20,15,10,5];
  const found = cuts.findIndex(c => score >= c);
  return found < 0 ? 9 : found + 1;
};
const validScore = (v: number, max: number) => Number.isFinite(v) && v >= 0 && v <= max && Math.abs(v * 10 - Math.round(v * 10)) < 1e-6;
const maxScoreForSubject = (subject: unknown) => isInquiry(subject) ? 50 : 100;

// ---------------------------------------------------------------------------
// 시험 정보 (학년도, 학년, 시험 종류, 응시 일자, 영역) 처리
// ---------------------------------------------------------------------------
// 실제 Cloudflare R2 버킷 이름입니다. 파일 저장소는 R2_BUCKET 바인딩으로 고정되어 있습니다.
const BUCKET = "hxn03x2";
const TYPE_CODES: Record<string, string> = {"3월 전국연합학력평가":"3n","4월 전국연합학력평가":"4n","5월 전국연합학력평가":"5n","6월 대학수학능력시험 모의평가":"6m","6월 전국연합학력평가":"6n","7월 전국연합학력평가":"7n","9월 대학수학능력시험 모의평가":"9m","9월 전국연합학력평가":"9n","10월 전국연합학력평가":"10n","11월 전국연합학력평가":"11n","11월 대학수학능력시험":"11s"};
const TYPE_LABELS: Record<string, string> = Object.fromEntries(Object.entries(TYPE_CODES).map(([k, v]) => [v, k]));
const LOWER_GRADE_CODES = ["3n", "6n", "9n", "10n", "11n"];
// 시험 명칭: 2024학년도부터 고3은 5월, 고1과 고2는 10월 전국연합학력평가이며, 그 이전 학년도는 고3 4월, 고1과 고2 11월 전국연합학력평가이다.
const examTypeFits = (year: string, grade: string, code: string): boolean => {
  const y = Number(year);
  if (code === "4n") return grade === "3" && y < 2024;
  if (code === "5n") return grade === "3" && y >= 2024;
  if (code === "10n") return grade === "3" ? true : y >= 2024;
  if (code === "11n") return grade !== "3" && y < 2024;
  return true;
};
const EXAM_NAME_RULE = "해당 학년도에 사용하지 않는 시험 명칭입니다. 2024학년도부터 고등학교 3학년은 5월, 고등학교 1학년과 2학년은 10월 전국연합학력평가로 등록하며, 2023학년도까지는 고등학교 3학년은 4월, 고등학교 1학년과 2학년은 11월 전국연합학력평가로 등록합니다.";
const AREA_LABELS: Record<string, string> = { korean: "국어 영역", math: "수학 영역", english: "영어 영역", social: "사회탐구 영역", science: "과학탐구 영역" };
const AREA_CODES: Record<string, string> = Object.fromEntries(Object.entries(AREA_LABELS).map(([k, v]) => [v, k]));
const AREA_LABELS_LEGACY: Record<string, string> = { ...AREA_LABELS, inquiry: "탐구", "all-subjects": "전체 과목" };
const CATEGORY_LABELS: Record<string, string> = { paper: "문제지", answer: "정답 및 해설", audio: "듣기평가 음원", other: "기타 자료" };
const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

type ExamMeta = { year: string; grade: string; examType: string; date: string; dateEnd: string; area: string };

// 저장된 과목 문자열("2025학년도 고등학교 1학년 3월 전국연합학력평가 (응시일 2025-03-01) / 국어 영역")을 분해한다.
const parseSubject = (v: unknown): ExamMeta | null => {
  const raw = String(v ?? "").trim();
  let m = raw.match(/^(\d{4})학년도\s+고등학교\s*([123])학년\s+(.+?)(?:\s*\(응시일\s*(\d{4}-\d{2}-\d{2})(?:\s*~\s*(\d{4}-\d{2}-\d{2}))?\))?\s+[\/\u00b7]\s+(.+)$/);
  if (m) return { year: m[1], grade: m[2], examType: m[3].trim(), date: m[4] ?? "", dateEnd: m[5] ?? "", area: m[6].trim() };
  m = raw.match(/^(\d{4})학년도\s+(.+?)(?:\s*\(응시일\s*(\d{4}-\d{2}-\d{2})(?:\s*~\s*(\d{4}-\d{2}-\d{2}))?\))?\s+[\/\u00b7]\s+(.+)$/);
  if (m) return { year: m[1], grade: "", examType: m[2].trim(), date: m[3] ?? "", dateEnd: m[4] ?? "", area: m[5].trim() };
  return null;
};
// 시험, 영역을 식별하는 키(응시 일자 제외). 등급 기준과 시험 자료는 이 키 단위로 한 번만 등록하여 모든 응시 회차가 공유한다.
const examKey = (subject: unknown) => {
  const m = parseSubject(subject);
  return m ? `${m.year}|${m.grade}|${m.examType}|${m.area}` : `raw|${String(subject ?? "")}`;
};
// 응시 회차 판정: 같은 시험(학년도, 학년, 시험 종류)이면서 같은 영역의 응시 일자를 가까운 순으로 묶는다.
// 한 회차의 처음 응시 일자로부터 7일 이내에 응시한 성적은 응시 일자가 달라도 같은 회차로 합쳐서, 석차와 응시 인원, 평균을 산출한다.
const DAY_MS = 86400000;
const SITTING_SPAN_DAYS = 7;
const dayNum = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) ? Date.parse(d + "T00:00:00Z") / DAY_MS : NaN;
const examOnlyKey = (m: ExamMeta) => `${m.year}|${m.grade}|${m.examType}`;
// 관리자가 직접 입력한 전국 통계(전국 평균, 표준편차, 응시자 수). 표가 아직 없거나 오류가 나도 빈 목록으로 처리하여 다른 기능에 영향을 주지 않는다.
const nationalKey = (y: unknown, g: unknown, e: unknown, a: unknown) => `${y}|${g}|${e}|${a}`;
async function loadNational(db: any): Promise<any[]> {
  try {
    const r = await fetchAll((a, b) => db.from("national_stats").select("academic_year,school_grade,exam_type,area,mean,stdev,participants").order("id").range(a, b));
    return r.error ? [] : (r.data ?? []);
  } catch { return []; }
}
// 웹 페이지의 HTML을 줄 단위 글자로 바꾼다. (등급 표를 읽기 위한 용도)
function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(tr|p|div|li|h[1-6]|table|section|article|dd|dt)>/gi, "\n")
    .replace(/<\/(td|th)>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"')
    .split("\n").map(l => l.replace(/[ \t\u00a0]+/g, " ").trim()).filter(Boolean).join("\n");
}
const CUTOFF_HOST = /(^|\.)(megastudy\.net|ebsi\.co\.kr)$/i;

async function loadCutoffExtras(db: any): Promise<Record<string, Record<string, { std?: number | null; pct?: number | null; cum?: number | null }>>> {
  try {
    const r = await fetchAll((a, b) => db.from("admin_audit_log").select("admin_code,summary").eq("action", "cutoff_extra").order("id").range(a, b));
    if (r.error) return {};
    const out: Record<string, any> = {};
    for (const row of r.data ?? []) {
      try { out[String(row.admin_code)] = JSON.parse(String(row.summary)); } catch { /* ignore */ }
    }
    return out;
  } catch { return {}; }
}
function estimateFromCutoffs(score: number, subjectCuts: any[], extraMap: any) {
  if (!subjectCuts.length || !extraMap) return { est_std: null, est_pct: null, est_cum: null };
  const pts = subjectCuts
    .map((c: any) => {
      const ex = extraMap[String(c.grade)] ?? {};
      return { g: Number(c.grade), min: Number(c.min_score), std: ex.std != null ? Number(ex.std) : null, pct: ex.pct != null ? Number(ex.pct) : null, cum: ex.cum != null ? Number(ex.cum) : null };
    })
    .sort((a: any, b: any) => b.min - a.min);
  const pick = (key: "std" | "pct" | "cum") => {
    const valid = pts.filter((p: any) => p[key] != null && Number.isFinite(p[key]));
    if (!valid.length) return null;
    if (score >= valid[0].min) return valid[0][key];
    if (score <= valid[valid.length - 1].min) return valid[valid.length - 1][key];
    for (let i = 0; i < valid.length - 1; i++) {
      const hi = valid[i], lo = valid[i + 1];
      if (score <= hi.min && score >= lo.min) {
        const t = hi.min === lo.min ? 0 : (score - lo.min) / (hi.min - lo.min);
        const val = lo[key] + t * (hi[key] - lo[key]);
        return key === "cum" ? Math.round(val * 100) / 100 : Math.round(val * 10) / 10;
      }
    }
    return null;
  };
  return { est_std: pick("std"), est_pct: pick("pct"), est_cum: pick("cum") };
}

// 요청에 유효한 관리자 인증 토큰이 있는지 확인한다. (오류가 나도 관리자가 아닌 것으로 본다.)
async function isAdminRequest(req: Request, sessionSecret: string): Promise<boolean> {
  try {
    const token = (req.headers.get("Authorization") ?? "").match(/^Bearer\s+(.+)$/i)?.[1] ?? "";
    const parts = token.split(".");
    if (parts.length !== 3) return false;
    const key = await crypto.subtle.importKey("raw", enc.encode(sessionSecret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    const ok = await crypto.subtle.verify("HMAC", key, fromB64url(parts[2]), enc.encode(`${parts[0]}.${parts[1]}`));
    const claims = JSON.parse(new TextDecoder().decode(fromB64url(parts[1])));
    return ok && claims?.role === "admin" && Number(claims.exp) > Math.floor(Date.now() / 1000);
  } catch { return false; }
}
function sittingResolver(subjects: unknown[]) {
  const dates = new Map<string, Set<number>>();
  for (const sub of subjects) {
    const m = parseSubject(sub); if (!m) continue;
    const n = dayNum(m.date); if (!Number.isFinite(n)) continue;
    const k = `${examOnlyKey(m)}|${m.area}`;
    if (!dates.has(k)) dates.set(k, new Set());
    dates.get(k)!.add(n);
  }
  const starts = new Map<string, Map<number, number>>();
  for (const [k, set] of dates) {
    const map = new Map<number, number>();
    let start = -Infinity;
    for (const n of [...set].sort((x, y) => x - y)) { if (n - start > SITTING_SPAN_DAYS) start = n; map.set(n, start); }
    starts.set(k, map);
  }
  return (subject: unknown) => {
    const m = parseSubject(subject);
    if (!m) return `raw|${String(subject ?? "")}`;
    const n = dayNum(m.date);
    const st = Number.isFinite(n) ? starts.get(`${examOnlyKey(m)}|${m.area}`)?.get(n) : undefined;
    return `${examOnlyKey(m)}|${st === undefined ? "" : st}|${m.area}`;
  };
}
// 같은 시험, 영역이면서 응시 일자가 7일 이내이면 같은 응시 회차로 본다. (성적 중복 판정)
const sameSitting = (a: unknown, b: unknown) => {
  const x = parseSubject(a), y = parseSubject(b);
  if (!x || !y) return String(a) === String(b);
  if (examOnlyKey(x) !== examOnlyKey(y) || x.area !== y.area) return false;
  const dx = dayNum(x.date), dy = dayNum(y.date);
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return x.date === y.date;
  return Math.abs(dx - dy) <= SITTING_SPAN_DAYS;
};
const metaColumns = (m: ExamMeta) => ({ academic_year: m.year, school_grade: m.grade, exam_type: m.examType, exam_date: m.date || null, area: m.area });
// 저장 시 요구되는 시험 정보 검증
const validateWritableSubject = (subject: unknown, requireDate = true): { meta?: ExamMeta; error?: string } => {
  const m = parseSubject(subject);
  if (!m || !/^20\d{2}$/.test(m.year) || !["1", "2", "3"].includes(m.grade) || !has(TYPE_CODES, m.examType)) {
    return { error: "시험 정보의 형식이 올바르지 않습니다. 학년도, 학년, 시험 종류, 응시 일자, 영역을 확인하여 주시기 바랍니다." };
  }
  if (["1", "2"].includes(m.grade) && !LOWER_GRADE_CODES.includes(TYPE_CODES[m.examType])) return { error: "고등학교 1, 2학년에서 시행하지 않는 시험 종류입니다." };
  if (!examTypeFits(m.year, m.grade, TYPE_CODES[m.examType])) return { error: EXAM_NAME_RULE };
  if (requireDate && !/^\d{4}-\d{2}-\d{2}$/.test(m.date)) return { error: "응시 일자를 입력하여 주시기 바랍니다." };
  if (m.dateEnd) return { error: "응시 일자는 하루만 입력할 수 있습니다. 영역마다 실제 응시한 날짜를 입력하여 주시기 바랍니다." };
  if (!requireDate && (m.date || m.dateEnd)) return { error: "등급 기준은 응시 일자 없이 시험, 영역 단위로 등록하여야 합니다." };
  if (!Object.values(AREA_LABELS).includes(m.area)) return { error: "영역이 올바르지 않습니다." };
  return { meta: m };
};

// ---------------------------------------------------------------------------
// 시험 자료 파일 처리
// ---------------------------------------------------------------------------
const parseGroup = (name: string) => {
  let m = name.match(/^y(20\d{2})-g([123])-m(\d{2})-t(3n|4n|5n|6m|6n|7n|9m|9n|10n|11n|11s)-a([a-z-]+)-c(paper|answer|audio)$/);
  if (m) return { year: m[1], grade: m[2], month: m[3], typeCode: m[4], area: m[5], category: m[6] };
  m = name.match(/^y(20\d{2})-g([123])-m(\d{2})-a([a-z-]+)-c(paper|answer|audio|other)$/);
  if (m) return { year: m[1], grade: m[2], month: m[3], typeCode: `${Number(m[3])}n`, area: m[4], category: m[5] };
  return null;
};
const displayNameFromStored = (storedName: string) => {
  const match = storedName.match(/^[0-9a-f-]{36}-([A-Za-z0-9_-]+)\.(mp3|pdf|hwp|hwpx|zip)$/i);
  if (!match) return storedName;
  try {
    const raw = atob(match[1].replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - match[1].length % 4) % 4));
    return new TextDecoder().decode(Uint8Array.from(raw, c => c.charCodeAt(0)));
  } catch {
    return storedName;
  }
};
const describePath = (path: string) => {
  const bits = String(path).split("/");
  const g = parseGroup(bits[0] ?? "");
  const name = displayNameFromStored(bits[bits.length - 1] ?? "");
  if (!g) return name;
  return `${g.year}학년도 고등학교 ${g.grade}학년 ${TYPE_LABELS[g.typeCode] ?? ""} / ${AREA_LABELS_LEGACY[g.area] ?? g.area} / ${CATEGORY_LABELS[g.category] ?? g.category} / ${name}`;
};
const validPath = (path: string) => !!path && !path.includes("..") && /\.(mp3|pdf|hwp|hwpx|zip)$/i.test(path);

// 파일 메타 정보(학년도, 학년, 시험 종류, 응시 일자, 영역, 자료 종류) 검증
const validateFileMeta = (body: any) => {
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

async function listExamFiles(db: any, accept?: (g: { year: string; grade: string; typeCode: string; area: string; date: string }, groupOnly?: boolean) => boolean) {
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
const accessKeyOf = (subject: unknown) => {
  const m = parseSubject(subject);
  if (!m || !has(TYPE_CODES, m.examType) || !has(AREA_CODES, m.area)) return null;
  return `${m.year}|${m.grade}|${TYPE_CODES[m.examType]}|${AREA_CODES[m.area]}`;
};

async function signedDownload(db: any, path: string) {
  const downloadName = displayNameFromStored(path.split("/").pop() ?? "");
  const { data, error } = await db.storage.from(BUCKET).createSignedUrl(path, 60 * 60);
  if (error || !data?.signedUrl) return null;
  // download 파라미터를 직접 한 번만 인코딩하여, 업로드한 원래 파일명 그대로 저장되도록 한다.
  const url = data.signedUrl + (data.signedUrl.includes("?") ? "&" : "?") + "download=" + encodeURIComponent(downloadName);
  return { url, name: downloadName };
}

// ---------------------------------------------------------------------------
// 정답 및 배점 / 정답 채점
// ---------------------------------------------------------------------------
type AnswerItem = { ans: string; pts: number };
async function findAnswerKey(db: any, m: ExamMeta, variant: string): Promise<{ id: any; variant: string; items: AnswerItem[] } | null> {
  const r = await db.from("answer_keys").select("id,variant,items").eq("academic_year", m.year).eq("school_grade", m.grade).eq("exam_type", m.examType).eq("area", m.area).eq("variant", variant).maybeSingle();
  if (r.error || !r.data || !Array.isArray(r.data.items)) return null;
  if (!r.data.items.every((x: any) => Number(x?.pts) > 0 && String(x?.ans ?? "") !== "")) return null; // 배점이 등록되지 않은 편집 대기 정답은 채점에 사용하지 않는다.
  return { id: r.data.id, variant: String(r.data.variant ?? ""), items: r.data.items as AnswerItem[] };
}
// 정답 및 해설 PDF, 문제지 PDF에서 읽은 값을 정답 정보에 합쳐 저장한다. (정답과 배점 중 한쪽만 있으면 편집 대기 상태가 된다.)
const AUTO_N: Record<string, number> = { "국어 영역": 45, "수학 영역": 30, "영어 영역": 45 };
const INQ_AREAS = ["사회탐구 영역", "과학탐구 영역"];
// 탐구 영역은 고등학교 1, 2학년의 단일 시험(통합사회, 통합과학)만 자동으로 저장하며, 만점은 50점이다.
const autoCount = (m: ExamMeta): number => {
  if (INQ_AREAS.includes(m.area)) return ["1", "2"].includes(m.grade) ? (m.year === "2025" && m.grade === "1" && /^3월/.test(m.examType) ? 20 : 25) : 0;
  return AUTO_N[m.area] ?? 0;
};
// 선택과목이 있는 시험: 2022학년도부터 2026학년도까지 고등학교 3학년의 국어, 수학 (1, 2학년은 선택과목이 없다.)
const VARIANT_LIST: Record<string, string[]> = { "국어 영역": ["화법과 작문", "언어와 매체"], "수학 영역": ["확률과 통계", "미적분", "기하"] };
const hasVariantsFor = (year: string, grade: string, area: string) => has(VARIANT_LIST, area) && String(grade) === "3" && Number(year) >= 2022 && Number(year) <= 2026;
const MATH_PTS_OLD = [2,2,3,3,3,3,3,3,4,4,4,4,4,4,4,3,3,3,3,4,4,4,2,3,3,3,3,4,4,4];
const mathShortAt = (grade: string, i: number) => { const k = i + 1; return String(grade) === "3" ? (k >= 16 && k <= 22) || k >= 29 : k >= 22; };
// 수학 문항별 기본 배점: 고등학교 3학년(수능 구조)과 1, 2학년(공통 30문항)이 서로 다르다.
const mathPtsAt = (grade: string, i: number) => String(grade) === "3" ? MATH_PTS_OLD[i] : (i < 3 ? 2 : i < 13 ? 3 : i < 21 ? 4 : i < 25 ? 3 : 4);
// ---------------------------------------------------------------------------
// 점검 항목 항목: 파일에서 읽은 값이 저장된 값과 다르거나(conflict), 파일을 읽지 못한 경우(readfail)를 작업 기록 테이블에 상태 행으로 보관한다.
// 별도 테이블 없이 동작하며, 작업 기록 화면에는 표시되지 않고, 값이 일치하거나 정답이 모두 갖추어지면 자동으로 삭제된다.
// ---------------------------------------------------------------------------
const NET_ERR = /Load failed|Failed to fetch|NetworkError|network|내려받지|PDF 읽기 기능/i;
type Issue = { k: "conflict" | "readfail"; y: string; g: string; t: string; a: string; v: string; w: string; d?: number[]; f?: string; r?: string };
const sha12 = async (v: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(v)))].slice(0, 6).map(x => x.toString(16).padStart(2, "0")).join("");
const issueId = async (i: { k: string; y: string; g: string; t: string; a: string; v: string; w: string }) => "is-" + await sha12([i.k, i.y, i.g, i.t, i.a, i.v, i.w].join("|"));
async function openIssue(db: any, i: Issue) {
  try {
    const id = await issueId(i);
    const sig = String((i.k === "conflict" ? i.f : i.r) ?? "");
    const kept = await db.from("admin_audit_log").select("id").eq("action", "issue_kept").eq("admin_code", id).eq("summary", sig).limit(1);
    if (!kept.error && (kept.data ?? []).length) return; // 이미 '기존 값 유지'로 확인한 동일한 내용은 다시 등록하지 않는다.
    const body = JSON.stringify(i);
    const ex = await db.from("admin_audit_log").select("id").eq("action", "pending_issue").eq("admin_code", id).limit(1);
    if (!ex.error && (ex.data ?? []).length) await db.from("admin_audit_log").update({ summary: body }).eq("id", ex.data[0].id);
    else await db.from("admin_audit_log").insert({ admin_code: id, admin_name: "시스템", action: "pending_issue", summary: body });
  } catch { /* 점검 항목 표시 실패가 업무를 중단시키지 않도록 한다. */ }
}
async function closeIssues(db: any, base: { y: string; g: string; t: string; a: string; v: string }, w: string) {
  try {
    const vs = base.v !== "" ? [base.v, ""] : [""];
    const ids: string[] = [];
    for (const k of ["conflict", "readfail"]) for (const v of vs) ids.push(await issueId({ k, ...base, v, w }));
    await db.from("admin_audit_log").delete().eq("action", "pending_issue").in("admin_code", ids);
  } catch { /* 무시 */ }
}
// 열려 있는 점검 항목 항목을 읽으면서, 이미 해결된 항목은 자동으로 삭제한다.
async function loadIssues(db: any, keys: any[]): Promise<any[]> {
  const r = await db.from("admin_audit_log").select("id,admin_code,summary,created_at").eq("action", "pending_issue").order("created_at", { ascending: false }).limit(500);
  if (r.error) return [];
  const out: any[] = [], del: any[] = [];
  const accepts = (o: unknown, a: string) => String(o ?? "").split(",").map(x => x.trim()).includes(a);
  for (const row of r.data ?? []) {
    let p: any = null;
    try { p = JSON.parse(row.summary); } catch { /* 형식이 올바르지 않으면 삭제 */ }
    if (!p || !p.y || !p.a) { del.push(row.id); continue; }
    if (p.k === "readfail" && NET_ERR.test(String(p.r ?? ""))) { del.push(row.id); continue; } // 네트워크 문제는 읽기 실패가 아니므로 목록에서 제거한다.
    const ks = keys.filter((k: any) => String(k.academic_year) === p.y && String(k.school_grade) === p.g && k.exam_type === p.t && k.area === p.a && (p.v === "" || String(k.variant ?? "") === p.v));
    let solved = false;
    if (p.k === "conflict") {
      const f = String(p.f ?? "").split(",");
      solved = !ks.length || ks.every((k: any) => (k.items ?? []).every((it: any, i: number) => f[i] === undefined || f[i] === "" || (p.w === "배점" ? Number(it.pts) === Number(f[i]) : accepts(it.ans, f[i]))));
    } else if (p.w === "등급컷") {
      solved = true;
    } else {
      const present = p.v !== "" ? ks.length >= 1 : (hasVariantsFor(p.y, p.g, p.a) ? VARIANT_LIST[p.a].every((v: string) => ks.some((k: any) => String(k.variant ?? "") === v)) : ks.length >= 1);
      solved = !(p.w === "배점" && p.a === "수학 영역") && present && ks.every((k: any) => Array.isArray(k.items) && k.items.length > 0 && k.items.every((it: any) => p.w === "배점" ? Number(it.pts) > 0 : String(it.ans ?? "") !== ""));
    }
    if (solved) del.push(row.id); else out.push({ id: row.admin_code, created_at: row.created_at, ...p });
  }
  if (del.length) { try { await db.from("admin_audit_log").delete().in("id", del); } catch { /* 무시 */ } }
  return out;
}

// 파일에서 읽은 정답, 배점을 문항 단위로 기존 값과 비교한다.
// - 기존 값이 비어 있는 칸만 파일의 값으로 채운다. 기존 값이 있고 파일과 다르면 어떤 값도 바꾸지 않고 conflict로 알린다.
async function autoKey(db: any, m: ExamMeta, variant: string, answers: string[] | null, points: number[] | null): Promise<{ status?: string; error?: string; diff?: number[] }> {
  const n = autoCount(m);
  const total = INQ_AREAS.includes(m.area) ? 50 : 100;
  if (!n) return { error: "이 영역은 자동으로 저장하지 않습니다." };
  const hv = hasVariantsFor(m.year, m.grade, m.area);
  if (hv ? !VARIANT_LIST[m.area].includes(variant) : variant !== "") return { error: hv ? "선택과목이 올바르지 않습니다." : "이 시험에는 선택과목이 없습니다." };
  const isMath = m.area === "수학 영역";
  if (answers) {
    if (answers.length !== n) return { error: `${m.area}의 문항 수는 ${n}문항이어야 합니다.` };
    for (let i = 0; i < n; i++) {
      const short = isMath && mathShortAt(m.grade, i);
      if (short && answers[i] === "") continue; // 파일에서 읽을 수 없는 주관식 정답은 비워 둔다.
      if (!(short ? /^\d{1,3}$/ : /^[1-5]$/).test(answers[i])) return { error: `${i + 1}번 문항의 정답이 올바르지 않습니다.` };
    }
  }
  if (points) {
    if (points.length !== n || !points.every(p => Number.isFinite(p) && p > 0 && p <= 10 && Math.abs(p * 10 - Math.round(p * 10)) < 1e-6) || Math.round(points.reduce((a, b) => a + b, 0) * 10) / 10 !== total) return { error: `배점이 올바르지 않습니다. 각 문항의 배점은 0.1점 단위로 10점 이하여야 하고 합계는 ${total}점이어야 합니다.` };
  }
  const ex = await db.from("answer_keys").select("id,items").eq("academic_year", m.year).eq("school_grade", m.grade).eq("exam_type", m.examType).eq("area", m.area).eq("variant", variant).maybeSingle();
  if (ex.error) return { error: "기존 정답을 확인하지 못하였습니다." };
  const old: any[] = ex.data && Array.isArray(ex.data.items) ? ex.data.items : [];
  const oldAns = (i: number) => String(old[i]?.ans ?? "");
  const oldPts = (i: number) => (Number(old[i]?.pts) > 0 ? Number(old[i].pts) : null);
  const accepts = (o: string, a: string) => o.split(",").map(x => x.trim()).includes(a); // 복수 정답으로 등록된 문항은 그중 하나와 같으면 일치로 본다.
  if (answers) {
    const d = answers.map((a, i) => (a !== "" && oldAns(i) !== "" && !accepts(oldAns(i), a)) ? i + 1 : 0).filter(Boolean);
    if (d.length) return { status: "conflict", diff: d };
  }
  if (points) {
    const d = points.map((p, i) => (oldPts(i) !== null && p !== oldPts(i)) ? i + 1 : 0).filter(Boolean);
    if (d.length) return { status: "conflict", diff: d };
  }
  const items: { ans: string; pts: number | null }[] = [];
  for (let i = 0; i < n; i++) {
    const ans = oldAns(i) !== "" ? oldAns(i) : (answers ? answers[i] : "");
    const pts = oldPts(i) ?? (points ? points[i] : (isMath && answers ? mathPtsAt(m.grade, i) : null));
    items.push({ ans, pts });
  }
  if (old.length === n && items.every((x, i) => x.ans === oldAns(i) && x.pts === oldPts(i))) return { status: "same" };
  const up = await db.from("answer_keys").upsert({ academic_year: m.year, school_grade: m.grade, exam_type: m.examType, area: m.area, variant, items, updated_at: new Date().toISOString() }, { onConflict: "academic_year,school_grade,exam_type,area,variant" }).select("id").single();
  if (up.error) return { error: "정답을 저장하지 못하였습니다. docs/database-schema.md와 db/schema.sql의 테이블 설정을 확인하여 주시기 바랍니다." };
  const complete = items.every(x => Number(x.pts) > 0 && x.ans !== "");
  return { status: complete ? "saved" : (answers ? "draft" : "points_only") };
}
const sanitizeAnswers = (a: unknown, len: number): string[] => {
  const arr = Array.isArray(a) ? a : [];
  return Array.from({ length: len }, (_, i) => String(arr[i] ?? "").replace(/[^0-9]/g, "").slice(0, 6));
};
// 학생이 마킹한 답이 정답(복수 정답 포함)과 일치하는 문항의 배점을 합산한다. 빈칸은 오답으로 처리한다.
const gradeAnswers = (items: AnswerItem[], a: string[]) => {
  let sum = 0;
  items.forEach((it, i) => {
    const given = String(a[i] ?? "").trim();
    if (!given) return;
    if (String(it.ans).split(",").map(x => x.trim()).includes(given)) sum += Number(it.pts);
  });
  return Math.round(sum * 10) / 10;
};
async function regradeScores(db: any, m: ExamMeta, variant: string, items: AnswerItem[]) {
  const r = await fetchAll((a, b) => db.from("scores").select("id,score,answers").eq("academic_year", m.year).eq("school_grade", m.grade).eq("exam_type", m.examType).eq("area", m.area).not("answers", "is", null).order("id").range(a, b));
  if (r.error) return { regraded: 0, changed: 0, failed: true };
  const targets = (r.data ?? []).filter((x: any) => String(x.answers?.variant ?? "") === variant);
  let changed = 0;
  for (const part of chunk(targets, 10)) {
    await Promise.all(part.map(async (x: any) => {
      const n = gradeAnswers(items, sanitizeAnswers(x.answers?.a, items.length));
      if (Math.abs(n - Number(x.score)) > 1e-9) { const u = await db.from("scores").update({ score: n }).eq("id", x.id); if (!u.error) changed++; }
    }));
  }
  return { regraded: targets.length, changed, failed: false };
}


// ---------------------------------------------------------------------------
// 시스템 변경 내역: 새 버전이 배포되어 처음 호출되면, 아직 기록되지 않은 버전의 내역이 작업 기록에 한 번씩만 자동으로 기록된다.
// 코드를 수정할 때에는 RELEASES를 새 버전으로 교체하고, 바뀐 내용을 짧은 한글 문장으로 나누어 작성한다. (여러 줄이어도 새 버전이 처음 호출될 때 한 번만 기록된다.)
// ---------------------------------------------------------------------------
const RELEASES: { version: string; changes: string[] }[] = [
  { version: "2026-11-02-6", changes: [
    "[로그인 화면] 로그인 화면의 제목을 '「 청운학사 실전 챌린지 」 모의고사 성적 조회'로 정리하고, 관리자 화면의 제목은 '모의고사 성적 관리'로 바로잡았습니다.",
    "[보안 및 안정성] 관리자 로그아웃이나 인증 만료 시 화면에 남아 있던 학생, 성적 자료를 즉시 비우고, 인증이 만료되면 로그인 화면에 안내 문구를 표시하도록 하였습니다.",
    "[보안 및 안정성] 형식이 올바르지 않은 관리자 인증 정보가 전달될 때 서버 오류 대신 인증 필요 안내가 나오도록 하고, 로그인 시도 횟수 제한이 접속자 IP를 더 정확하게 구분하도록 보강하였습니다.",
    "[정답 자동 점검] 전체 파일 점검 시 같은 시험의 정답 및 해설과 문제지가 동시에 처리되어 서로의 정답, 배점을 덮어쓸 수 있던 문제를 수정하였습니다.",
    "[배점 읽기] 사회탐구, 과학탐구 문제지에서 3점 문항에만 배점이 표시되고 나머지(2점) 문항에는 표시가 없는 경우를 읽지 못하던 문제를 수정하였습니다.",
  ] },
  { version: "2026-11-03-4", changes: [
    "[작업 기록] 자동 점검 기록을 같은 시간대에 이어진 것끼리 한 줄로 묶어 보여 주고, 변경이 없는 자동 점검 결과는 기록하지 않도록 하였으며, 작업 기록 검색(내용, 관리자, 작업 종류, 기간)을 추가하였습니다.",
    "[로그아웃] 관리자 로그아웃을 작업 기록에 남기고, 20분 동안 조작이 없으면 자동으로 로그아웃되도록 하였습니다.",
    "[통계] 등록된 정답이 틀렸을 가능성이 있는 문항을 '정답 오류 의심'으로 표시하고 점검 항목에 올리도록 하였습니다.",
    "[목록 정리] 시험 자료, 정답 관리, 등급 기준 목록을 학년도 및 학년별로 한 번 더 묶어 표시하고, 묶음의 테두리를 연하게 정리하였습니다.",
    "[표시 개선] 학생 성적 조회 화면의 배경색을 관리자 미리보기와 같게 맞추고, 성적표의 응시일 표시가 중간에서 끊기지 않도록 하였습니다.",
    "[변경 기록] 시스템 변경 내용을 여러 줄로 나누어 남기고, 관리자 로그인 시 한 번만 기록하도록 정리하였습니다.",
  ] },
  { version: "2026-11-04-1", changes: [
    "[정오표 신설] 학생 성적 조회 화면의 과목별 성적에서 정오표를 열면 영역별 문항 결과가 펼쳐집니다. 문항마다 ①~⑤ 선택지를 나열하고, 등록된 정답은 초록색, 학생이 고른 정답은 이중 테두리, 학생이 고른 오답은 빨간색으로 구분하여 표시합니다.",
    "[정오표 신설] 같은 회차, 같은 영역 응시자가 5명 이상일 때에 한하여 문항별 선택률을 확인할 수 있고, 수학 주관식 문항은 정답과 학생의 답을 나란히 비교하여 보여 줍니다.",
    "[정오표 표시] 정오표 버튼은 별도의 열에 밑줄 글자로 표시하고, 관리자의 성적표 미리보기에서도 동일하게 보이도록 하였습니다. 인쇄물에는 포함하지 않습니다.",
  ] },
  { version: "2026-11-04-3", changes: [
    "[성적 추이 신설] 학생 성적 조회 화면에 '성적표'와 '성적 추이' 탭을 추가하였습니다. 성적 추이에서는 영역별로 응시 일자 순서에 따라 원점수 변화를 꺾은선 그래프로 확인할 수 있습니다.",
    "[성적 추이 신설] 원점수 그래프에는 같은 회차 응시자 평균을 점선으로 함께 표시하며, 등급 및 석차 백분위(상위 %)로도 전환하여 볼 수 있습니다. 그래프의 각 지점을 누르면 해당 회차의 원점수, 등급, 석차, 평균을 아래에서 확인할 수 있습니다.",
    "[성적 추이 신설] 최근 원점수, 직전 응시 대비 증감, 최고 원점수, 응시 횟수를 그래프 위에 요약하여 보여 줍니다.",
    "[관리자 성적표 조회] 관리자의 학생 성적표 미리보기에도 동일한 성적 추이 탭이 표시됩니다.",
    "[관리자 통계] 통계 화면 상단에 회차별 평균 추이 꺾은선 그래프를 추가하였습니다. 영역과 학년을 선택하여 응시 일자 순서에 따른 평균, 최고점, 최저점의 흐름을 확인할 수 있습니다. 점수 분포와 문항별 정답률은 비교에 적합한 막대 형식을 유지합니다.",
    "[표시 정리] 성적표 하단에 접혀 있던 기존 영역별 추이 상자는 새 성적 추이 탭으로 통합하여 삭제하였습니다.",
  ] },
  { version: "2026-11-04-4", changes: [
    "[성적 추이 표시 조건] 두 번 이상 응시한 영역이 있을 때에만 '성적 추이' 탭과 해당 영역이 표시되도록 하였습니다. 응시 기록이 한 번뿐인 영역은 변화를 볼 수 없으므로 표시하지 않으며, 해당하는 영역이 없으면 탭 자체가 나타나지 않습니다.",
    "[관리자 통계] 회차별 평균 추이도 두 회차 이상 응시 기록이 있는 영역과 학년에 한하여 표시하고, 회차별 상세 통계와 구역을 나누어 한눈에 구분되도록 하였습니다.",
  ] },
  { version: "2026-11-05-1", changes: [
    "[응시 인원 합산] 같은 시험(학년도, 학년, 시험 종류)의 같은 영역은 응시 일자가 달라도 첫 응시일로부터 7일 이내이면 한 회차로 합쳐서 석차, 응시 인원, 평균, 선택률을 산출하도록 하였습니다. 회차 판정은 시험 전체가 아니라 영역별 응시 일자를 기준으로 합니다.",
    "[통계 개편] 통계 화면의 시험 선택을 시험 단위로 정리하고, 영역별 카드에는 여러 날에 걸친 응시 기록을 합산한 인원과 응시 기간을 표시하도록 하였습니다. 회차별 평균 추이도 같은 기준으로 합산합니다.",
    "[공개 관리 개편] 성적 공개 관리를 시험, 영역, 응시 회차 단위로 정리하여 다른 날 응시한 성적도 한 줄로 합쳐 공개, 비공개, 예약할 수 있도록 하였습니다. 시험 필터는 시험 이름 기준으로 선택합니다.",
    "[학생 로그인 기록] 학생이 개인식별코드로 로그인하여 성적을 조회한 내역을 작업 기록에 '학생 로그인'으로 남기도록 하였습니다. 관리자가 성적표를 미리 조회한 경우에는 기록하지 않습니다.",
    "[절대평가 등급 기준] 영어 영역은 절대평가이므로 응시한 학생의 등급 기준 원점수에 고정 기준(1등급 90점 이상부터 8등급 20점 이상)을 함께 표시하도록 하였습니다.",
    "[성적표 인쇄] 컴퓨터에서 성적표를 인쇄할 때 등급 기준 원점수가 왼쪽으로 몰려 보이던 배치를 영역 수에 맞춰 같은 폭으로 펼쳐지도록 바로잡았습니다.",
  ] },
  { version: "2026-11-10-1", changes: [
    "[공개 관리 개편] 성적 공개 관리를 시험과 응시 주 단위로 묶었습니다. 같은 시험이 같은 주에 여러 영역, 여러 날짜에 걸쳐 응시된 경우 하나의 묶음으로 보이며, 묶음 전체와 영역별로 각각 공개, 비공개, 예약 공개를 설정할 수 있습니다.",
    "[통계 개편] 통계의 시험 선택을 공개 관리와 같은 묶음 기준(시험, 응시 주)으로 정리하였습니다.",
    "[표시 정리] 시험 이름이 길어지면 응시일을 한 덩어리로 다음 줄에 내려 쓰고, 단어 중간에서 줄이 바뀌지 않도록 하였습니다.",
    "[공개 표시] 공개와 비공개가 섞여 있으면 뱃지를 '일부 공개' 하나로 요약하고 건수 내역은 설명 줄에 표시하도록 하였으며, 예약 날짜 입력칸의 높이를 옆 버튼과 같게 맞추었습니다.",
    "[성적표 인쇄] 인쇄 대화상자의 여백 설정과 관계없이 종이 가장자리에서 떨어져 인쇄되도록 하고, 학생 화면과 관리자 미리보기의 글자 크기와 칸 구분선을 같은 비율로 맞추었습니다.",
    "[등급 기준 원점수] 영역이 하나 또는 둘일 때 등급 기준 원점수를 가로 격자로 나누어 화면과 인쇄 모두에서 같은 모양으로 보이도록 하였습니다.",
    "[변경 기록 보강] 시스템 변경 내용의 저장이 거절될 경우 다시 시도하고, 실패하면 다음 접속 때 다시 기록하도록 하였습니다.",
  ] },
  { version: "2026-11-10-2", changes: [
    "[성적표 인쇄] 응시 일자가 '~' 기준으로 여러 줄로 나뉘지 않고 한 줄로 표시되도록 하였으며, 시험 칸에 응시일이 중복으로 표시되던 부분을 정리하였습니다.",
    "[작업 기록 표시] 학생 로그인 기록의 '학생' 표시를 테두리 없는 연한 글자로 정돈하였습니다.",
  ] },
  { version: "2026-11-10-3", changes: [
    "[메뉴 정리] 관리자 왼쪽 메뉴의 분류 제목을 작고 연한 글자로, 하위 메뉴를 또렷한 글자로 바꾸어 분류가 자연스럽게 구분되도록 하였습니다.",
    "[작업 기록 표시] 학생 로그인 기록을 '학생, 개인식별코드' 형식으로 간결하게 표시하도록 하였습니다.",
    "[변경 기록 보강] 시스템 변경 내용을 줄 단위로 확인하여 빠진 항목은 다음 관리자 로그인 때 날짜순으로 채워 넣도록 하였습니다. 이전 버전에서 기록되지 않았던 변경 내용도 함께 보충합니다.",
  ] },
  { version: "2026-11-10-4", changes: [
    "[작업 기록 표시] 학생 로그인 기록에서 학생의 개인식별코드가 관리자 칸에 표시되던 것을 내용 칸으로 옮기고, 관리자 칸에는 '학생' 뱃지를 표시하도록 하였습니다.",
    "[변경 기록 보강] 변경 기록을 줄마다 고유 키로 저장하여 문구가 바뀌어도 중복되지 않게 하고, 파일을 여러 번 수정한 뒤 마지막 하나만 배포해도 모든 변경 내용이 기록되도록 하였습니다. 관리자 요청이 오는 즉시 빠진 기록을 보충합니다.",
  ] },
  { version: "2026-11-10-5", changes: [
    "[변경 기록 방식 개선] 화면 파일(index.html)에도 변경 내용을 함께 담아, 서버 파일과 화면 파일 중 어느 쪽을 마지막으로 반영하더라도 관리자 로그인 즉시 모든 변경 내용이 작업 기록에 남도록 하였습니다. 항목별 고유 번호로 확인하므로 같은 내용이 두 번 기록되지 않습니다.",
    "[작업 기록 표시] 학생 로그인 기록의 '학생' 뱃지를 더 얇은 선과 넓은 자간의 각진 형태로 다듬었습니다.",
  ] },
  { version: "2026-11-10-6", changes: [
    "[작업 기록 표시] 작업 기록의 '관리자' 열 이름을 '분류'로 바꾸고, 관리자는 '이름(관리자)', 학생은 '개인식별코드(학생)' 형식으로 표시하도록 하였습니다. 학생 로그인 기록의 뱃지와 별도 안내 문구는 이전 형태로 되돌렸습니다.",
    "[메뉴 정리] 관리자 왼쪽 메뉴의 분류 제목은 연한 색을 유지하되 글꼴과 크기를 하위 메뉴와 같게 맞추었습니다.",
  ] },
  { version: "2026-11-10-7", changes: [
    "[작업 기록 표시] 작업 기록의 각 항목을 얇은 테두리가 둘러진 카드로 구분하고, 분류(관리자, 학생, 시스템)에 따라 왼쪽 가는 띠의 색과 분류 글자 색을 은은하게 달리하여 한눈에 구분되도록 하였습니다.",
  ] },
  { version: "2026-11-10-8", changes: [
    "[로그인 안정화] 변경 기록 저장을 로그인과 관리자 요청의 응답에서 분리하여, 기록 처리에 문제가 있거나 오래 걸리더라도 로그인이 지연되거나 실패하지 않도록 하였습니다.",
  ] },
  { version: "2026-11-11-1", changes: [
    "[성적 추이 개편] 성적 추이를 왼쪽 그래프, 오른쪽 산출 결과(요약 지표, 선택한 회차의 상세, 회차 목록)로 나누어 빈 곳 없이 한눈에 볼 수 있도록 개편하였습니다. 과목명은 '국어 영역'처럼 영역 이름 전체를 표시하고, 영역 선택은 줄 대신 네모 선택 버튼으로 바꾸었습니다.",
    "[성적 추이 그래프] 그래프 아래의 날짜를 'YYYY.MM.DD'와 시험 이름으로 표시하고, 선택한 회차에는 응시일(요일)과 응시 기간(총 일수)을 함께 표시합니다. 각 지점 위에는 점수와 등급을 함께 표시합니다.",
    "[성적 추이 표시] '직전 대비' 문구의 굵은 색상 표시를 다른 항목과 같은 굵기로 정리하였습니다.",
    "[통계 개편] 회차별 평균 추이도 같은 구성(왼쪽 그래프, 오른쪽 산출 결과)으로 개편하고, 최고 점수와 최저 점수의 범위를 색 면으로 표시하며 응시 인원을 함께 표시하도록 하였습니다.",
    "[성적표 화면 정리] 성적표 조회 화면의 '성적표', '성적 추이' 전환 버튼을 제목 영역의 선 위로 옮기고, 구분선을 줄여 한 덩어리로 정돈하였습니다.",
    "[성적표 인쇄] 응시 일자가 옆 칸으로 넘어가던 문제를 해결하고, 과목별 분석(원점수와 평균 비교 막대, 평균 대비, 석차와 상위 비율, 정답 문항 수, 추이)을 추가하였습니다.",
    "[표기 정리] 화면 전반에서 중간 점 기호 사용을 없앴습니다.",
  ] },
  { version: "2026-11-11-2", changes: [
    "[제목 표시] 관리자 화면, 성적표 조회, 성적표 출력의 큰 제목에도 로그인 화면과 같이 낫표를 두른 '청운학사 실전 챌린지' 문구를 함께 표시하도록 하였습니다.",
    "[성적 등록] 성적 등록 버튼을 누르면 '성적을 등록하는 중' 문구와 움직이는 표시가 나타나고 버튼이 잠겨, 처리 중임을 바로 알 수 있도록 하였습니다.",
    "[학생 관리] 개인식별코드 칸을 비워 두고 생년월일만 입력해 등록하면 사용 중이지 않은 코드가 자동으로 생성되도록 하였으며, 자동 생성 버튼으로 미리 만들어 볼 수도 있습니다.",
  ] },
  { version: "2026-11-11-3", changes: [
    "[변경 기록 정리] 같은 버전 번호가 겹쳐 일부 변경 내용이 작업 기록에 남지 않던 문제를 바로잡았습니다. 버전 번호가 겹쳐도 항목을 합쳐 빠짐없이 기록하도록 하였습니다.",
    "[성적표 출력] 과목별 분석이 두 번 표시되던 것을 한 번만 표시하도록 정리하였습니다.",
  ] },
  { version: "2026-11-11-1", changes: [
    "[학생 관리] 개인식별코드를 비워 두고 생년월일만 입력해도 학생을 등록할 수 있도록, 코드가 자동으로 생성되게 하였습니다. 자동 생성 버튼으로 미리 확인할 수도 있습니다.",
    "[제목 표시] 관리자 화면, 성적표 조회, 성적표 출력의 제목에도 로그인 화면과 같이 「 청운학사 실전 챌린지 」 문구를 함께 표시하도록 하였습니다.",
    "[성적 등록] 성적 등록 버튼을 누르면 '성적을 등록하는 중' 문구와 움직이는 표시가 나타나도록 하였습니다.",
    "[성적 추이 개편] 성적 추이를 왼쪽 그래프, 오른쪽 산출 결과의 2단 구성으로 바꾸고, 영역 이름을 '국어 영역'처럼 전체로 표시하며, 영역 선택은 줄 대신 버튼 형태로 정돈하였습니다.",
    "[성적 추이 정보] 그래프 아래 날짜를 YYYY.MM.DD 형식으로 표시하고, 오른쪽 산출 결과에 응시일, 응시 기간과 총 일수, 평균 대비 점수, 석차와 상위 비율, 회차 목록을 함께 보여 주며, 그래프 점 위에는 원점수와 등급을 함께 표시하도록 하였습니다.",
    "[성적 추이 표시] 직전 대비 글자를 다른 글자와 같은 굵기로 맞추고 색은 은은하게 조정하였습니다.",
    "[통계 추이 개편] 회차별 평균 추이도 같은 2단 구성으로 바꾸고, 최고점에서 최저점까지의 범위를 띠로 표시하며, 회차 목록과 표준편차, 중앙값을 함께 보여 주도록 하였습니다.",
    "[표기 정리] 화면 문구에서 중간 점 기호를 사용하지 않도록 하였습니다.",
  ] },
  { version: "2026-11-11-1", changes: [
    "[성적표 출력] 응시 일자가 옆 칸을 넘어가던 문제를 고쳤습니다. 시험은 윗줄 전체를 쓰고 응시 일자, 개인식별코드, 출력 일자는 아랫줄 세 칸에 나누어 배치하였습니다.",
    "[제목 표시] 관리자 화면, 성적표 조회, 성적표 출력의 제목에도 「 청운학사 실전 챌린지 」 문구를 로그인 화면과 같은 방식으로 함께 표시하도록 하였습니다.",
    "[성적 등록] 성적 등록 버튼을 누르면 '성적을 등록하는 중' 문구와 움직이는 표시가 나타나, 처리 중인지 바로 알 수 있도록 하였습니다.",
    "[학생 관리] 개인식별코드를 비워 두고 생년월일만 입력해 등록하면 중복되지 않는 코드를 자동으로 만들어 주며, '자동 생성' 버튼으로 미리 만들어 볼 수도 있도록 하였습니다.",
    "[표기 정리] 화면에 표시되는 문구에서 중간 점 기호를 쓰지 않도록 정리하였습니다.",
    "[성적표 출력] 시험 칸에 응시일이 한 번 더 표시되던 중복을 없애고, 과목별 분석의 항목 이름이 글자 중간에서 줄바꿈되지 않도록 칸 너비를 조정하였습니다.",
  ] },
  { version: "2026-11-11-2", changes: [
    "[성적표 화면] 성적표와 성적 추이 전환 버튼을 제목 아래 선 위에 붙이고, 겹쳐 보이던 구분선을 줄여 연한 면으로 구분하였습니다.",
    "[성적 추이 개편] 성적 추이를 왼쪽 그래프, 오른쪽 산출 결과의 2단으로 다시 구성하였습니다. 오른쪽에는 최근 원점수, 최고 원점수, 평균 원점수, 응시 횟수와 선택한 회차의 원점수, 등급, 석차, 응시자 평균, 회차 목록이 표시됩니다.",
    "[성적 추이 표시] 영역 이름을 '국어 영역'처럼 전체로 표기하고, 그래프 아래에 응시일을 YYYY.MM.DD 형식으로 시험 이름과 함께 표시하며, 선택한 회차에는 응시 기간과 총 일수를 표시하도록 하였습니다.",
    "[성적 추이 표시] 그래프의 각 점 위에 원점수와 등급(등급, 상위 비율으로 전환 시에는 해당 값과 원점수)을 함께 표시하고, 직전 대비와 평균 대비 문구는 굵기를 줄이고 차분한 색으로 정돈하였습니다.",
    "[관리자 통계] 회차별 평균 추이도 같은 2단 구성으로 바꾸고, 최고에서 최저까지의 범위를 면으로 표시하며 점 위에 평균과 응시 인원을 함께 표시하도록 하였습니다.",
  ] },
  { version: "2026-11-11-2", changes: [
    "[성적 추이 표시] 꺾은선 그래프가 오른쪽 산출 결과 칸의 높이에 맞춰 늘어나, 그래프 아래에 빈 공간이 남지 않도록 하였습니다. 학생 성적 추이와 관리자 통계의 회차별 평균 추이에 모두 적용됩니다.",
  ] },
  { version: "2026-11-11-3", changes: [
    "[등급 기준 입력] 메가스터디 역대 등급컷, EBSi 등에 공개된 등급컷 표를 복사하여 붙여넣으면 등급별 원점수를 읽어 입력칸에 채워 주는 기능을 추가하였습니다. 사이트에서 자동으로 가져오지 않으며, 읽은 값은 관리자가 확인한 뒤 저장합니다.",
  ] },
  { version: "2026-11-11-3", changes: [
    "[전국 통계 입력] 등급 기준 관리에서 시험과 영역별로 전국 평균, 표준편차, 전국 응시자 수를 직접 입력하여 저장하거나 삭제할 수 있도록 하였습니다. 저장하려면 Supabase에 national_stats 표를 한 번 만들어야 합니다.",
    "[학생 조회] 입력된 전국 통계를 학생 성적 조회 응답에 함께 포함하도록 하였습니다. 표가 없거나 오류가 나도 로그인과 성적 조회에는 영향이 없습니다.",
  ] },
  { version: "2026-11-11-4", changes: [
    "[등급컷 불러오기] 등급 기준 관리에서 메가스터디 또는 EBSi의 공개 등급컷 페이지 주소를 입력하면 서버가 그 페이지를 한 번 읽어 등급별 원점수를 입력칸에 채워 주도록 하였습니다. 표 형식이 맞지 않아 읽지 못하면 안내 문구와 함께 기존의 붙여넣기 방식으로 이어집니다. 두 사이트 주소만 허용하며 자동 반복 수집은 하지 않습니다.",
    "[전국 통계 입력] 평균을 입력하면 입력한 값이 지워지던 오류를 고쳤습니다.",
  ] },
  { version: "2026-11-24-1", changes: [
    "[학생 관리] 개인식별코드 입력란을 없애고 생년월일 입력 시 M숫자영어숫자영어숫자 형식으로 자동 생성되도록 변경하였습니다.",
    "[등급 기준 관리] 전국 통계 입력에서 전국 응시자 수 입력란을 제거하고 평균과 표준편차만 입력하도록 정리하였습니다.",
    "[작업 기록] 시스템 변경 내용이 누락 없이 반영되도록 저장 로직을 보강하고, 작업 기록 각 항목의 여백과 글자 크기를 줄여 한눈에 보기 쉽게 다듬었습니다.",
    "[성적표 조회] 학생 성적표 조회 화면의 배경을 로그인 화면과 같은 색으로 유지하고, 성적표 내 카드와 표 영역을 흰색으로 대비시켜 정돈하였습니다.",
  ] },
  { version: "2026-11-24-2", changes: [
    "[작업 기록] 일시 열 너비를 넓히고 줄바꿈을 막아 초 단위까지 한 줄로 표시되도록 수정하였습니다.",
    "[등급 기준 관리] 메가스터디 또는 EBSi 링크 입력 시 등급컷과 전국 평균, 표준편차를 자동으로 읽어 반영하고, 읽기 오류 시 점검 항목에 등록되도록 개편하였습니다.",
    "[성적 추이 및 통계] 백분위 그래프의 축 방향을 100이 위로 가도록 바로잡고, 전국 평균 꺾은선 그래프를 자연스러운 색상으로 추가하였습니다.",
    "[디자인 개선] 강한 검정색 대비를 줄이고 통계의 학년, 영역 선택과 학생 등록 버튼 배치를 자연스럽게 다듬었습니다.",
  ] },
  { version: "2026-11-24-3", changes: [
    "[등급컷 불러오기] 메가스터디(EUC-KR) 인코딩을 지원하고, 표준점수만 제공되는 시험(고3 국어/수학)은 원점수 부재 안내를 명확히 표시하도록 개선하였습니다.",
    "[명칭 통일] 성적 추이와 통계에서 '학평', '고1' 같은 약칭 대신 '전국연합학력평가', '고등학교 1학년' 등 정식 명칭을 사용하도록 통일하였습니다.",
    "[성적표 디자인] 학생 성적표 조회 화면의 배경과 카테고리 명도 차이를 부드럽게 맞추고, 구분선과 표 테두리를 정돈하여 가독성과 완성도를 높였습니다.",
    "[통계 및 추이 보완] 성적 추이 그래프 영역에 은은한 면 채움을 추가하고, 통계의 등급 분포에 비율(%)과 전국 평균 대비 수치를 함께 표시하였습니다.",
  ] },
  { version: "2026-11-24-4", changes: [
    "[통계 및 추이] 그래프 범례의 물결표를 없애고 회차 목록의 시험 명칭이 한 줄로 표시되도록 다듬었습니다.",
    "[등급 기준 관리] 1~8등급별 예상 표준점수, 백분위, 누적 비율(%)을 함께 관리할 수 있도록 확장하고, 링크 불러오기 실패 시 불필요하게 점검 항목에 등록하지 않도록 수정하였습니다.",
    "[성적 추이] 학생 성적 추이 화면에서 예상 표준점수, 백분위, 누적 비율(%)을 함께 확인할 수 있도록 추가하였습니다.",
    "[성적표 조회 및 인쇄] 시험 선택과 영역 선택 아래에 구분선을 추가하고 시험 자료 목록을 자연스럽게 정리하였으며, 인쇄 시 불필요한 부가 분석 영역을 제외하였습니다.",
  ] },
  { version: "2026-11-24-5", changes: [
    "[등급 기준 관리] 메가스터디 역대 등급컷 기본 주소를 연동하여 버튼 한 번으로 표준점수, 백분위, 누적 비율 및 원점수(제공 시)를 바로 불러와 채울 수 있도록 개선하였습니다.",
  ] },
  { version: "2026-11-24-6", changes: [
    "[등급 기준 관리] 표 붙여넣기 및 전국 평균·표준편차 수기 입력란을 제거하고, 메가스터디 연동에 집중하도록 정리하였습니다.",
    "[성적 추이] 표준점수 추이에서 교육과정평가원 공식 규정 평균선(국어·수학 100점, 탐구 50점)을 함께 표시하고, 그래프와 요약 영역 사이의 불필요한 공백을 줄였습니다.",
    "[성적표 조회 및 인쇄] 성적표 화면 색상을 통일감 있게 다듬고, 인쇄 시 상단 정보 칸과 등급 기준 표의 테두리 및 여백이 어긋나던 문제를 바로잡았습니다.",
  ] },
  { version: "2026-11-24-7", changes: [
    "[등급 기준 관리] 외부 페이지 연동 입력란을 제거하고 1~8등급 원점수, 표준점수, 백분위, 누적 비율 입력 구조로 간결하게 정리하였습니다.",
    "[정답 자동 반영] 파일 업로드로 정답과 배점이 모두 갖추어질 때 기존 채점 성적이 있으면 자동으로 재채점되도록 보완하였습니다.",
  ] },
  { version: "2026-11-24-8", changes: [
    "[등급 기준 관리] 수기 입력이 필요한 표준점수, 백분위, 누적 비율 입력란을 제거하고 1~8등급 원점수 입력으로 간결하게 정리하였습니다.",
    "[성적 추이] 추가 수기 입력 없이 자동 산출되는 원점수(응시자 평균 포함), 등급, 백분위 그래프만 깔끔하게 표시하도록 정리하였습니다.",
  ] },
  { version: "2026-11-24-9", changes: [
    "[성적표 조회] 시험 자료 목록을 박스 없는 자연스러운 구분선 형태로 되돌리고, 제목·탭·영역 선택 사이 구분선과 상하 여백을 간결하게 다듬었습니다.",
  ] },
  { version: "2026-11-24-10", changes: [
    "[성적표 조회] 성적표·성적 추이 탭 바로 아래에 구분선이 밀착되도록 여백을 바로잡고, 성적 추이의 원점수 선택 버튼 색상을 차분한 밑줄 형태로 통일하였습니다.",
  ] },
  { version: "2026-11-24-11", changes: [
    "[성적 관리] 문항 답안을 연속 입력할 때 상단에 현재 학생과 시험·영역 정보가 함께 고정되어 스크롤 중에도 바로 확인할 수 있도록 개선하였습니다.",
    "[성적표 및 추이 디자인] 과도하게 밝던 흰색 면을 차분한 웜 아이보리 톤으로 낮추고, 성적표 상단 요약 바를 3칸 균형으로 맞췄으며, 그래프 호버 반응과 로딩 스켈레톤을 추가하였습니다.",
  ] },
  { version: "2026-11-24-12", changes: [
    "[성적표 인쇄] 인쇄 화면의 제목을 한 줄로 표시하고, 등급 기준 원점수 칸의 왼쪽 안쪽 여백을 확보해 테두리에 붙지 않도록 수정하였습니다.",
  ] },
  { version: "2026-12-16-1", changes: [
    "[서버 및 데이터베이스 이전] 기존 Supabase 무료 플랜의 파일 저장 용량(1 GB) 초과로 인한 조회·관리 중단 문제를 해결하기 위해, 백엔드 API를 Cloudflare Workers로 이전하고 데이터베이스를 Neon Serverless Postgres(AWS US East 2)로 전환하였습니다.",
    "[파일 저장소 개편] 시험지·정답·듣기평가 음원 저장소를 Cloudflare R2(버킷 hxn03x2, 월 10 GB 무료 및 전송료 0원)로 이전하고, 브라우저에서 R2로 직접 업로드·다운로드할 수 있도록 AWS SigV4 서명 URL 발급 및 CORS 정책을 적용하였습니다.",
    "[데이터베이스 스키마 및 데이터 이관] 기존 학생(UUID 기반)·성적·등급컷·정답·작업 기록 데이터를 Neon Postgres 스키마에 맞춰 전수 이관하고, 시퀀스 및 인덱스 구성을 정비하였습니다.",
    "[백엔드 어댑터 및 상태 점검] Cloudflare Workers 환경에서 Neon Postgres 쿼리 빌더와 R2 파일 제어(목록 조회·이동·삭제·존재 확인)가 기존과 동일하게 동작하도록 전용 어댑터를 구축하고, 서버 상태 확인용 GET /health 엔드포인트를 추가하였습니다.",
    "[프론트엔드 및 배포 자동화] index.html의 API 호출 및 파일 업로드 방식을 Cloudflare Workers와 R2 Presigned PUT 규격(원본 파일 직접 전송)에 맞게 개편하고, GitHub Actions를 통한 Worker 자동 배포 파이프라인을 구축하였습니다.",
  ] },
  { version: "2026-12-16-2", changes: [
    "[성적표 인쇄] 인쇄 화면 제목에서 「 청운학사 실전 챌린지 」 낫표 문구와 본 제목이 줄바꿈 없이 한 줄로 일렬 배치되도록 수정하였습니다.",
    "[성적표 인쇄] 영역별 등급 기준 원점수(원점수 컷) 칸이 왼쪽으로 치우쳐 보이던 여백과 정렬을 바로잡아 좌우 균형에 맞게 배치되도록 수정하였습니다.",
  ] },
  { version: "2026-12-16-3", changes: [
    "[성적표 인쇄 디자인 개편] 인쇄 화면의 과도한 사방 박스 테두리와 굵은 선을 걷어내고, 은은한 배경 면과 단정한 상단 구분선 중심의 모던한 성적표 레이아웃으로 개편하였습니다.",
  ] },
  { version: "2026-12-16-4", changes: [
    "[라이트 모드 디자인 개편] 탁한 베이지·회색 톤과 중첩된 박스 테두리를 걷어내고, 깨끗한 화이트(#ffffff)와 슬레이트 네이비(#111827) 기반의 단정하고 세련된 색감으로 전면 정비하였습니다.",
    "[성적표 가독성 개선] 점수·석차·등급컷 숫자에 고정폭 숫자 정렬(tabular-nums)을 적용하고, 요약 정보·과목별 성적 표·등급 기준 원점수 카드의 여백과 구분선을 균일하게 다듬었습니다.",
  ] },
  { version: "2026-12-28-1", changes: [
    "[검증] 전면 개편 1단계로 배포 전 검증 체계를 도입하였습니다. 검증이 실패하면 Worker 배포가 실행되지 않습니다.",
    "[검증] 타입 검사 설정 파일(tsconfig.json)을 추가하였습니다. strict 모드는 아직 켜지 않았고, 오류가 없는 설정에서 시작하여 단계적으로 강화할 예정입니다.",
    "[검증] 타입 검사 도입 과정에서 쿼리 빌더의 then 메서드 타입을 PromiseLike 규격에 맞게 바로잡았습니다. 실행 동작은 바꾸지 않았습니다.",
    "[검증] 파일 저장소 어댑터의 createBucket이 호출부에서 전달하는 옵션 인자를 받도록 타입을 보완하였습니다. 실행 동작은 바꾸지 않았습니다.",
    "[검증] package.json에 typecheck, check:frontend, check:bundle, verify 스크립트를 추가하였습니다. 기존 dev와 deploy 스크립트는 그대로 유지하였습니다.",
    "[검증] index.html 안의 인라인 스크립트 문법을 실행 없이 검사하는 스크립트(scripts/check-frontend.mjs)를 추가하였습니다.",
    "[검증] Worker 번들 생성 확인(wrangler deploy --dry-run)을 검증에 포함하였습니다. 실제 배포 없이 번들만 확인합니다.",
    "[검증] 배포 워크플로에 verify 잡을 추가하고 deploy 잡이 검증 성공을 전제로 실행되도록 needs를 연결하였습니다.",
    "[검증] Pull Request에서는 검증만 수행하고 배포하지 않도록 하였습니다.",
    "[검증] index.html, tsconfig.json, 검증 스크립트 변경도 검증 대상에 포함하였습니다. Worker 배포는 기존과 같이 Worker 관련 파일이 바뀐 경우에만 실행됩니다.",
    "[재현 자료] 의존성 버전을 고정하는 package-lock.json을 저장소에 추가하고, 검증 단계에서는 npm ci로 설치하도록 하였습니다.",
    "[재현 자료] node_modules와 .wrangler 생성물이 저장소에 들어가지 않도록 .gitignore를 추가하였습니다.",
    "[작업 기록] 이번 단계부터 모든 작업 내용을 세세한 항목까지 작업 기록에 남기기로 하였습니다. 항목당 500자 제한에 맞춰 항목을 잘게 나누어 기록합니다.",
    "[검증] 로컬에서 npm install --ignore-scripts 후 타입 검사, 화면 문법 검사, 번들 dry-run을 실제로 실행하여 모두 통과함을 확인하였습니다.",
  ] },
  { version: "2026-12-28-2", changes: [
    "[디자인] 전면 개편 디자인 수정 단계로, 화면 전체의 색상 체계를 검정·흰색·중성 회색 중심으로 통일하였습니다.",
    "[디자인] 학년도 묶음 머리글 등에 쓰이던 누런 베이지 계열 배경과 테두리 색상을 중성 회색으로 교체하였습니다.",
    "[디자인] 예약 상태와 편집 대기 배지의 노란 배경, 갈색 글자, 노란 테두리를 걷어내고 회색 글자와 테두리로 바꾸었습니다.",
    "[디자인] 상태 배지(공개, 비공개, 예약, 정답 오류 의심 등)는 색 배경을 없애고 글자와 테두리 색으로만 구분하도록 하였습니다.",
    "[디자인] 예약 배지는 점선 테두리로 구분하여, 색을 줄여도 공개·비공개와 헷갈리지 않게 하였습니다.",
    "[디자인] 성적 추이 그래프의 슬레이트 블루 강조색은 그대로 유지하고, 그래프 주변의 누런 회색만 중성 회색으로 정리하였습니다.",
    "[디자인] 성적표(학생 조회 화면, 관리자 미리보기, 인쇄 화면 포함) 안의 둥근 모서리를 전부 각지게 바꾸었습니다.",
    "[디자인] 관리자 화면의 버튼, 입력 칸, 카드 모서리도 같은 원칙으로 각지게 통일하였습니다.",
    "[디자인] 로딩 점, 점검 항목 상태 점, 정오표 선택 표시처럼 기능상 원형인 표시는 그대로 유지하였습니다.",
    "[디자인] 왼쪽 메뉴 너비를 188px에서 168px로 줄이고 메뉴 항목 간격을 좁혀 빈 공간을 줄였습니다.",
    "[디자인] 표의 행 높이와 입력 칸 높이, 버튼 높이를 줄여 한 화면에 더 많은 정보가 들어오게 하였습니다.",
    "[디자인] 성적표와 미리보기의 안쪽 여백과 구역 사이 간격을 줄여 빈 부분이 덜 보이게 하였습니다.",
    "[디자인] 상자 속 상자로 겹치던 안쪽 묶음의 좌우 테두리를 없애 테두리 겹침을 줄였습니다.",
    "[디자인] 주요 동작 버튼은 검정 채움으로, 삭제 버튼은 붉은 글자만으로 구분하여 버튼 위계를 명확히 하였습니다.",
    "[디자인] 표와 점수 숫자에 고정폭 숫자 정렬(tabular-nums)을 적용하여 자릿수가 흔들리지 않게 하였습니다.",
    "[디자인] 그림자와 오버레이의 따뜻한 갈색 기운을 중성 색으로 바꾸어 화면 전체의 색온도를 맞추었습니다.",
    "[검증] 디자인 수정 후 타입 검사, 화면 문법 검사, 번들 dry-run을 실행하여 통과를 확인하였습니다.",
  ] },
  { version: "2026-12-28-3", changes: [
    "[재현 자료] 전면 개편 2단계로 데이터베이스 스키마 문서(docs/database-schema.md)를 저장소에 추가하였습니다.",
    "[재현 자료] 스키마 문서는 코드 정적 분석으로 추론한 내용이며, 실제 운영 스키마와 대조가 아직 이루어지지 않았음을 문서에 명시하였습니다.",
    "[재현 자료] 테이블 7개(students, scores, grade_cutoffs, answer_keys, national_stats, admin_audit_log, admin_login_attempts)의 컬럼과 제약, 인덱스 필요 지점을 정리하였습니다.",
    "[재현 자료] 코드만으로 확정할 수 없는 항목(id 타입, 학년도·학년 컬럼 타입, 외래 키, 기존 행의 구조화 컬럼 누락 여부 등)을 추정·불명 항목으로 분리해 표시하였습니다.",
    "[재현 자료] 신규 환경 구축용 스키마 SQL(db/schema.sql)을 추가하였습니다. 운영 데이터베이스에 그대로 실행하지 말라는 주의와 함께, 실제 스키마 대조 후 차이만 마이그레이션으로 분리하도록 안내하였습니다.",
    "[재현 자료] README를 정비하여 시스템 개요와 구성(화면, 서버, 데이터베이스, 파일 저장소)을 정리하였습니다.",
    "[재현 자료] README에 로컬 실행 방법과 검증 명령(npm ci --ignore-scripts, npm run verify)을 적었습니다.",
    "[재현 자료] README에 배포 방식(GitHub Pages 화면, GitHub Actions를 통한 Cloudflare Worker 배포, 검증 실패 시 배포 중단)을 정리하였습니다.",
    "[재현 자료] README에 환경변수와 비밀값의 이름 목록을 정리하였습니다. 값은 저장소에 적지 않고 GitHub Secrets와 Cloudflare 비밀값으로 등록하도록 안내하였습니다.",
    "[재현 자료] README에 작업 기록 원칙(모든 작업을 세세한 항목까지 기록, 항목당 500자 제한, 한 번 배포한 버전에는 항목을 추가하지 않음)을 적었습니다.",
    "[재현 자료] README에 디자인 원칙(공식 문서 형식, 검정·흰색·중성 회색, 각진 모서리, 촘촘한 정보 밀도, 절제된 강조색)을 정리하였습니다.",
    "[재현 자료] 오류 안내 문구가 가리키던 없는 파일(migration.sql, SCHEMA_NOTES.sql) 안내를 실제 문서(docs/database-schema.md, db/schema.sql) 경로로 교체하였습니다.",
    "[재현 자료] 파일 저장소 오류 문구의 버킷 이름 표기를 실제 R2 버킷 이름(hxn03x2)으로 바로잡았습니다.",
    "[재현 자료] 화면의 Supabase Publishable Key 설정 안내 문구를 현재 서버 연결 구조에 맞는 문구로 교체하였습니다.",
    "[작업 기록] 화면 변경 기록에만 있던 2026-12-16-1부터 2026-12-16-4까지의 항목을 서버 변경 기록에도 동일하게 추가하여, 어느 쪽이 배포되든 작업 기록에 남도록 동기화하였습니다. 기존 문장은 바꾸지 않았습니다.",
    "[검증] 재현 자료 정비 후 npm ci --ignore-scripts와 npm run verify(타입 검사, 화면 문법 검사, 번들 dry-run)를 실행하여 통과를 확인하였습니다.",
  ] },
  { version: "2026-12-28-4", changes: [
    "[이전 잔재] 전면 개편 3단계로 이전 잔재 1차 정리를 수행하였습니다. 이전 완료 여부와 무관하게 안전한 범위만 정리하였습니다.",
    "[이전 잔재] 화면에서 실제 키가 아닌 더미 값으로 남아 있던 Supabase 키 변수(SUPABASE_PUBLISHABLE_KEY)를 제거하였습니다.",
    "[이전 잔재] 도달할 수 없던 키 설정 검사(PASTE_YOUR 확인)를 제거하였습니다.",
    "[이전 잔재] 화면의 모든 서버 요청에서 apikey 헤더 전송을 제거하였습니다. 학생 조회, 관리자 로그인, 파일 다운로드, 로그아웃, 관리자 요청, 성적표 미리보기 여섯 곳입니다.",
    "[이전 잔재] 서버가 apikey 헤더 값을 검사하지 않음을 코드로 확인하였습니다. 인증은 개인식별코드와 생년월일, 관리자 토큰으로만 수행됩니다.",
    "[이전 잔재] 캐시된 옛 화면이 apikey 헤더를 보내도 사전 요청(preflight)이 막히지 않도록, 서버 CORS 허용 헤더 목록에만 apikey를 남겨 두었습니다. 값은 검사하지 않습니다.",
    "[이전 잔재] 파일 저장소 이름 상수가 실제와 달랐던 표기(mock-exam-files)를 실제 Cloudflare R2 버킷 이름(hxn03x2)으로 바로잡았습니다.",
    "[이전 잔재] R2 바인딩으로 고정된 버킷을 확인하던 무의미한 절차(getBucket 호출)를 파일 목록 조회에서 제거하였습니다.",
    "[이전 잔재] 업로드 주소 발급 전에 버킷 존재를 확인하고 없으면 만들려던 절차(getBucket, createBucket 호출)를 제거하였습니다. 바인딩 존재는 요청 초입의 환경변수 검사로 이미 확인합니다.",
    "[이전 잔재] 파일 저장소 호환층에 남아 있던 getBucket, createBucket 메서드를 제거하였습니다. 업로드와 다운로드 동작은 바꾸지 않았습니다.",
    "[이전 잔재] 전체 조회의 페이지 단위 읽기 이유를 설명하던 옛 주석(Supabase PostgREST 1000행 제한)을 현재 구조에 맞는 설명으로 교체하였습니다. 읽는 방식은 바꾸지 않았습니다.",
    "[이전 잔재] 업로드 경로를 설명하던 옛 주석(Edge Function, Storage)을 현재 구조(Worker를 거치지 않고 R2에 직접 업로드)에 맞게 교체하였습니다.",
    "[이전 잔재] 이전 런타임 흔적이던 EdgeRuntime.waitUntil 선택적 호출을 제거하였습니다. Cloudflare Workers에서는 원래 동작하지 않던 호출이라 기록 방식은 달라지지 않습니다.",
    "[이전 잔재] 파일 이전 워크플로(migrate-files.yml) 삭제와 쿼리·저장소 호환 어댑터 교체는 이전 완료 확인이 필요하여 이번 단계에서 수행하지 않았습니다.",
    "[검증] 잔재 정리 후 npm ci --ignore-scripts와 npm run verify(타입 검사, 화면 문법 검사, 번들 dry-run)를 실행하여 통과를 확인하였습니다.",
  ] },
];

// 변경 기록은 줄마다 "버전#번호" 키로 저장한다. 문구를 고쳐도 키가 같으면 다시 기록하지 않아 중복이 생기지 않고,
// 여러 번 수정한 끝에 마지막 파일 하나만 반영해도 그 파일에 들어 있는 모든 줄이 빠짐없이 기록된다.
// 서버 파일(RELEASES)과 화면 파일(CHANGELOG)이 같은 키를 쓰므로, 어느 쪽을 반영하든 같은 결과가 된다.
// (규칙: 기존 줄은 지우거나 순서를 바꾸지 않고, 새 내용은 새 버전으로 추가한다.)
type ChangeRelease = { version: string; changes: string[] };
const recordedKeys = new Set<string>();
let changeLogChain: Promise<void> = Promise.resolve();
function recordChanges(db: any, releases: ChangeRelease[]): Promise<void> {
  changeLogChain = changeLogChain.then(() => doRecordChanges(db, releases)).catch(() => {});
  return changeLogChain;
}
async function recordSystemUpdate(db: any) { await recordChanges(db, RELEASES); }
// 응답을 기다리게 하지 않고 뒤에서 기록한다. (어떤 오류가 나도 로그인과 관리자 요청에는 영향을 주지 않는다.)
function recordInBackground(db: any) {
  try {
    void recordSystemUpdate(db).catch(() => {});
  } catch { /* 무시 */ }
}
function mergeReleases(releases: ChangeRelease[]): ChangeRelease[] {
  const map = new Map<string, ChangeRelease>();
  for (const r of releases) {
    const cur = map.get(r.version) ?? { version: r.version, changes: [] };
    for (const c of r.changes) if (!cur.changes.includes(c)) cur.changes.push(c);
    map.set(r.version, cur);
  }
  return [...map.values()];
}
async function doRecordChanges(db: any, releasesIn: ChangeRelease[]) {
  const releases = mergeReleases(releasesIn);
  const all = releases.flatMap(r => r.changes.map((summary, i) => ({ r, summary: String(summary).slice(0, 500), i, key: `${r.version}#${i + 1}` })));
  if (all.every(x => recordedKeys.has(x.key))) return; // 이 서버에서 이미 확인한 내용이면 조회 없이 끝낸다.
  const found = await fetchAll((a, b) => db.from("admin_audit_log").select("admin_code").eq("action", "system_update").order("id").range(a, b));
  if (found.error) return;
  const codes = new Set((found.data ?? []).map((x: any) => String(x.admin_code)));
  const rows: any[] = [];
  const nowMs = Date.now();
  const todayStr = new Date(nowMs + 9 * 3600 * 1000).toISOString().slice(0, 10);
  releases.forEach((r, ri) => {
    if (codes.has(r.version)) return; // 이전 방식(버전 단위)으로 이미 기록된 버전
    const m = r.version.match(/^(\d{4})-(\d{2})-(\d{2})/);
    const verDate = m ? `${m[1]}-${m[2]}-${m[3]}` : "";
    const baseMs = verDate === todayStr ? nowMs - 500 : (m ? new Date(`${verDate}T12:00:00+09:00`).getTime() : nowMs);
    r.changes.forEach((summary, i) => {
      const key = `${r.version}#${i + 1}`;
      if (codes.has(key)) return;
      rows.push({ admin_code: key, admin_name: "시스템", action: "system_update", summary: String(summary).slice(0, 500), created_at: new Date(Math.min(baseMs + ri * 60000 - i * 1000, nowMs - i * 1000)).toISOString() });
    });
  });
  let allOk = true;
  for (const part of chunk(rows, 20)) {
    let ins = await db.from("admin_audit_log").insert(part);
    if (ins.error) ins = await db.from("admin_audit_log").insert(part.map(({ created_at, ...rest }) => rest));
    if (ins.error) {
      for (const row of part) {
        let single = await db.from("admin_audit_log").insert(row);
        if (single.error) {
          const { created_at, ...rest } = row;
          single = await db.from("admin_audit_log").insert(rest);
        }
        if (single.error) allOk = false;
      }
    }
  }
  if (allOk) all.forEach(x => recordedKeys.add(x.key));
}

// 전체 조회가 필요한 곳은 응답 크기를 일정하게 유지하기 위해 1000행 단위 페이지로 나누어 모두 읽는다.
async function fetchAll(build: (from: number, to: number) => any): Promise<{ data: any[] | null; error: any }> {
  const out: any[] = [];
  for (let from = 0; ; from += 1000) {
    const r = await build(from, from + 999);
    if (r.error) return { data: null, error: r.error };
    const rows = r.data ?? [];
    out.push(...rows);
    if (rows.length < 1000) break;
  }
  return { data: out, error: null };
}

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

// 학생 본인 확인 (시도 횟수 제한 포함)
async function verifyStudent(db: any, req: Request, sessionSecret: string, rawCode: unknown, rawBirth: unknown): Promise<{ student?: any; failure?: Response }> {
  const code = String(rawCode ?? "").trim().toUpperCase();
  const birthdate = String(rawBirth ?? "").trim();
  if (!/^M[A-Z0-9]{5}$/.test(code) || !/^\d{8}$/.test(birthdate)) return { failure: json({ error: "개인식별코드 또는 생년월일이 올바르지 않습니다." }, 400) };
  const ip = clientIp(req);
  const ipHash = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(`${ip}|student|${code}|${sessionSecret}`))));
  const now = Date.now();
  const { data: attempt } = await db.from("admin_login_attempts").select("failed_count,window_start,blocked_until").eq("ip_hash", ipHash).maybeSingle();
  if (attempt?.blocked_until && new Date(attempt.blocked_until).getTime() > now) return { failure: json({ error: "조회 시도 횟수가 제한을 초과하였습니다. 15분 후 다시 시도하여 주시기 바랍니다." }, 429) };
  const { data: student, error: studentError } = await db.from("students").select("id,student_code").eq("student_code", code).eq("birthdate", birthdate).maybeSingle();
  if (studentError || !student) {
    const withinWindow = attempt?.window_start && now - new Date(attempt.window_start).getTime() < 15 * 60 * 1000;
    const count = withinWindow ? Number(attempt.failed_count || 0) + 1 : 1;
    await db.from("admin_login_attempts").upsert({ ip_hash: ipHash, failed_count: count, window_start: withinWindow ? attempt.window_start : new Date(now).toISOString(), blocked_until: count >= 8 ? new Date(now + 15 * 60 * 1000).toISOString() : null }, { onConflict: "ip_hash" });
    return { failure: json({ error: count >= 8 ? "조회 시도 횟수가 제한을 초과하였습니다. 15분 후 다시 시도하여 주시기 바랍니다." : "개인식별코드 또는 생년월일이 올바르지 않습니다." }, count >= 8 ? 429 : 401) };
  }
  await db.from("admin_login_attempts").delete().eq("ip_hash", ipHash);
  return { student };
}

import { neon } from "@neondatabase/serverless";

export interface Env {
  DATABASE_URL: string;
  ADMIN_SESSION_SECRET: string;
  ADMIN_ACCOUNTS_JSON: string;
  R2_BUCKET: R2Bucket;
  R2_ACCOUNT_ID: string;
  R2_ACCESS_KEY_ID: string;
  R2_SECRET_ACCESS_KEY: string;
  R2_BUCKET_NAME: string;
}

// ---------------------------------------------------------------------------
// Neon Postgres + Cloudflare R2 어댑터 (기존 db.from / db.storage 호환)
// ---------------------------------------------------------------------------
const safeIdent = (name: string) => {
  const clean = String(name || "").trim();
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(clean)) throw new Error(`Invalid SQL identifier: ${clean}`);
  return `"${clean}"`;
};

const safeSelectList = (cols: string) => {
  const s = String(cols || "*").trim();
  if (s === "*") return "*";
  return s.split(",").map(c => safeIdent(c.trim())).join(", ");
};

const JSONB_COLS = new Set(["items", "answers"]);

const encodeVal = (col: string, val: unknown) => {
  if (val === undefined) return null;
  if (val !== null && JSONB_COLS.has(col) && typeof val === "object") return JSON.stringify(val);
  return val;
};

class NeonQueryBuilder implements PromiseLike<{ data: any; error: any }> {
  private sql: any;
  private table: string;
  private op: "select" | "insert" | "update" | "upsert" | "delete" = "select";
  private selectCols = "*";
  private returningCols: string | null = null;
  private payload: any = null;
  private conflictCols: string[] = [];
  private wheres: Array<{ sql: string; params: any[] }> = [];
  private orders: string[] = [];
  private limitVal: number | null = null;
  private offsetVal: number | null = null;
  private singleMode: "single" | "maybeSingle" | null = null;

  constructor(sql: any, table: string) {
    this.sql = sql;
    this.table = table;
  }

  select(cols = "*") {
    if (this.op === "select") this.selectCols = cols;
    else this.returningCols = cols;
    return this;
  }

  insert(rows: any) {
    this.op = "insert";
    this.payload = rows;
    return this;
  }

  update(values: Record<string, unknown>) {
    this.op = "update";
    this.payload = values;
    return this;
  }

  upsert(rows: any, opts?: { onConflict?: string }) {
    this.op = "upsert";
    this.payload = rows;
    this.conflictCols = opts?.onConflict ? opts.onConflict.split(",").map(s => s.trim()).filter(Boolean) : ["id"];
    return this;
  }

  delete() {
    this.op = "delete";
    return this;
  }

  eq(col: string, val: unknown) {
    if (val === null) this.wheres.push({ sql: `${safeIdent(col)} IS NULL`, params: [] });
    else this.wheres.push({ sql: `${safeIdent(col)} = $?`, params: [val] });
    return this;
  }

  neq(col: string, val: unknown) {
    if (val === null) this.wheres.push({ sql: `${safeIdent(col)} IS NOT NULL`, params: [] });
    else this.wheres.push({ sql: `${safeIdent(col)} <> $?`, params: [val] });
    return this;
  }

  gte(col: string, val: unknown) {
    this.wheres.push({ sql: `${safeIdent(col)} >= $?`, params: [val] });
    return this;
  }

  lte(col: string, val: unknown) {
    this.wheres.push({ sql: `${safeIdent(col)} <= $?`, params: [val] });
    return this;
  }

  like(col: string, pattern: string) {
    this.wheres.push({ sql: `${safeIdent(col)} LIKE $?`, params: [pattern] });
    return this;
  }

  ilike(col: string, pattern: string) {
    this.wheres.push({ sql: `${safeIdent(col)} ILIKE $?`, params: [pattern] });
    return this;
  }

  in(col: string, vals: unknown[]) {
    if (!Array.isArray(vals) || !vals.length) {
      this.wheres.push({ sql: "FALSE", params: [] });
    } else {
      this.wheres.push({ sql: `${safeIdent(col)} IN (${vals.map(() => "$?").join(", ")})`, params: vals });
    }
    return this;
  }

  not(col: string, op: string, val: any) {
    const c = safeIdent(col);
    if (op === "is" && val === null) {
      this.wheres.push({ sql: `${c} IS NOT NULL`, params: [] });
    } else if (op === "in") {
      const list = Array.isArray(val)
        ? val
        : String(val || "").replace(/^\(|\)$/g, "").split(",").map(s => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
      if (list.length) this.wheres.push({ sql: `${c} NOT IN (${list.map(() => "$?").join(", ")})`, params: list });
    } else if (op === "eq") {
      this.wheres.push({ sql: `${c} <> $?`, params: [val] });
    }
    return this;
  }

  or(expr: string) {
    const parts = String(expr || "").split(",").map(s => s.trim()).filter(Boolean);
    const clauses: string[] = [];
    const params: any[] = [];
    for (const part of parts) {
      const m = part.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\.(ilike|like|eq|neq)\.(.+)$/);
      if (!m) continue;
      const col = safeIdent(m[1]);
      const opMap: Record<string, string> = { ilike: "ILIKE", like: "LIKE", eq: "=", neq: "<>" };
      clauses.push(`${col} ${opMap[m[2]]} $?`);
      params.push(m[3]);
    }
    if (clauses.length) this.wheres.push({ sql: `(${clauses.join(" OR ")})`, params });
    return this;
  }

  order(col: string, opts?: { ascending?: boolean }) {
    const dir = opts?.ascending === false ? "DESC" : "ASC";
    this.orders.push(`${safeIdent(col)} ${dir}`);
    return this;
  }

  limit(n: number) {
    this.limitVal = Math.max(0, Math.floor(n));
    return this;
  }

  range(from: number, to: number) {
    const f = Math.max(0, Math.floor(from));
    const t = Math.max(f, Math.floor(to));
    this.offsetVal = f;
    this.limitVal = t - f + 1;
    return this;
  }

  single() {
    this.singleMode = "single";
    return this;
  }

  maybeSingle() {
    this.singleMode = "maybeSingle";
    return this;
  }

  then<TResult1 = { data: any; error: any }, TResult2 = never>(
    onfulfilled?: ((value: { data: any; error: any }) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null
  ): Promise<TResult1 | TResult2> {
    return this.exec().then(onfulfilled, onrejected);
  }

  private buildWhere(params: any[]) {
    if (!this.wheres.length) return "";
    const parts = this.wheres.map(w => {
      let s = w.sql;
      for (const p of w.params) {
        params.push(p);
        s = s.replace("$?", `$${params.length}`);
      }
      return s;
    });
    return ` WHERE ${parts.join(" AND ")}`;
  }

  private async exec(): Promise<{ data: any; error: any }> {
    try {
      const tbl = safeIdent(this.table);
      const params: any[] = [];
      let query = "";

      if (this.op === "select") {
        query = `SELECT ${safeSelectList(this.selectCols)} FROM ${tbl}${this.buildWhere(params)}`;
        if (this.orders.length) query += ` ORDER BY ${this.orders.join(", ")}`;
        if (this.limitVal !== null) query += ` LIMIT ${this.limitVal}`;
        if (this.offsetVal !== null) query += ` OFFSET ${this.offsetVal}`;
      } else if (this.op === "insert" || this.op === "upsert") {
        const rows = Array.isArray(this.payload) ? this.payload : [this.payload];
        if (!rows.length) return { data: [], error: null };
        const cols = [...new Set(rows.flatMap((r: any) => Object.keys(r || {}).filter(k => r[k] !== undefined)))];
        const colSql = cols.map(safeIdent).join(", ");
        const valuesSql = rows.map((r: any) => {
          const ph = cols.map(c => {
            params.push(encodeVal(c, r[c]));
            return `$${params.length}`;
          });
          return `(${ph.join(", ")})`;
        }).join(", ");
        query = `INSERT INTO ${tbl} (${colSql}) VALUES ${valuesSql}`;
        if (this.op === "upsert") {
          const conflictSet = new Set(this.conflictCols);
          const updateCols = cols.filter(c => !conflictSet.has(c));
          const conflictSql = this.conflictCols.map(safeIdent).join(", ");
          if (updateCols.length) {
            query += ` ON CONFLICT (${conflictSql}) DO UPDATE SET ${updateCols.map(c => `${safeIdent(c)} = EXCLUDED.${safeIdent(c)}`).join(", ")}`;
          } else {
            query += ` ON CONFLICT (${conflictSql}) DO NOTHING`;
          }
        }
        if (this.returningCols) query += ` RETURNING ${safeSelectList(this.returningCols)}`;
      } else if (this.op === "update") {
        const entries = Object.entries(this.payload || {}).filter(([, v]) => v !== undefined);
        if (!entries.length) return { data: null, error: null };
        const sets = entries.map(([c, v]) => {
          params.push(encodeVal(c, v));
          return `${safeIdent(c)} = $${params.length}`;
        });
        query = `UPDATE ${tbl} SET ${sets.join(", ")}${this.buildWhere(params)}`;
        if (this.returningCols) query += ` RETURNING ${safeSelectList(this.returningCols)}`;
      } else if (this.op === "delete") {
        query = `DELETE FROM ${tbl}${this.buildWhere(params)}`;
        if (this.returningCols) query += ` RETURNING ${safeSelectList(this.returningCols)}`;
      }

      const rows = await this.sql(query, params);
      if (this.singleMode === "single") {
        if (!rows.length) return { data: null, error: { message: "Row not found" } };
        return { data: rows[0], error: null };
      }
      if (this.singleMode === "maybeSingle") {
        return { data: rows[0] ?? null, error: null };
      }
      return { data: rows, error: null };
    } catch (err: any) {
      return { data: null, error: { message: err?.message || String(err) } };
    }
  }
}

// AWS SigV4 Presigned URL 생성 (Cloudflare R2용, 외부 SDK 불필요)
const toHex = (buf: ArrayBuffer | Uint8Array) =>
  Array.from(buf instanceof Uint8Array ? buf : new Uint8Array(buf)).map(b => b.toString(16).padStart(2, "0")).join("");

async function hmacSha256(key: Uint8Array | ArrayBuffer, data: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", k, enc.encode(data));
}

async function sha256Hex(data: string): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", enc.encode(data)));
}

const encodeS3Path = (p: string) => p.split("/").map(seg => encodeURIComponent(seg)).join("/");

async function presignR2Url(env: Env, method: "GET" | "PUT", objectKey: string, expiresInSeconds = 3600): Promise<string> {
  const host = `${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`;
  const canonicalUri = `/${env.R2_BUCKET_NAME}/${encodeS3Path(objectKey)}`;
  const now = new Date();
  const amzDate = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const dateStamp = amzDate.slice(0, 8);
  const credentialScope = `${dateStamp}/auto/s3/aws4_request`;

  const qp = new URLSearchParams({
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${env.R2_ACCESS_KEY_ID}/${credentialScope}`,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(expiresInSeconds),
    "X-Amz-SignedHeaders": "host",
  });
  const sortedParams = [...qp.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const canonicalQuery = sortedParams.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&");
  const canonicalHeaders = `host:${host}\n`;
  const canonicalRequest = `${method}\n${canonicalUri}\n${canonicalQuery}\n${canonicalHeaders}\nhost\nUNSIGNED-PAYLOAD`;

  const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${credentialScope}\n${await sha256Hex(canonicalRequest)}`;
  const kDate = await hmacSha256(enc.encode("AWS4" + env.R2_SECRET_ACCESS_KEY), dateStamp);
  const kRegion = await hmacSha256(kDate, "auto");
  const kService = await hmacSha256(kRegion, "s3");
  const kSigning = await hmacSha256(kService, "aws4_request");
  const signature = toHex(await hmacSha256(kSigning, stringToSign));

  return `https://${host}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

function createNeonR2Client(env: Env) {
  const sql = neon(env.DATABASE_URL);
  const bucket = env.R2_BUCKET;

  return {
    from(table: string) {
      return new NeonQueryBuilder(sql, table);
    },
    storage: {
      from(_bucketName: string) {
        return {
          async list(prefix = "", opts?: { limit?: number; search?: string; sortBy?: { column?: string; order?: string } }) {
            try {
              const pfx = prefix ? (prefix.endsWith("/") ? prefix : prefix + "/") : "";
              const items: any[] = [];
              let cursor: string | undefined;
              do {
                const res = await bucket.list({ prefix: pfx, delimiter: "/", limit: 1000, cursor });
                for (const dir of res.delimitedPrefixes || []) {
                  const name = dir.slice(pfx.length).replace(/\/$/, "");
                  if (name) items.push({ name, id: null, created_at: null, metadata: null });
                }
                for (const obj of res.objects || []) {
                  const name = obj.key.slice(pfx.length);
                  if (name && !name.includes("/")) {
                    items.push({
                      name,
                      id: obj.key,
                      created_at: obj.uploaded ? obj.uploaded.toISOString() : new Date().toISOString(),
                      metadata: { size: obj.size },
                    });
                  }
                }
                cursor = res.truncated ? res.cursor : undefined;
              } while (cursor);

              let out = items;
              if (opts?.search) {
                const q = String(opts.search);
                out = out.filter(it => it.name.includes(q));
              }
              if (opts?.sortBy?.column === "name") {
                const dir = opts.sortBy.order === "desc" ? -1 : 1;
                out.sort((a, b) => a.name.localeCompare(b.name) * dir);
              } else if (opts?.sortBy?.column === "created_at") {
                const dir = opts.sortBy.order === "asc" ? 1 : -1;
                out.sort((a, b) => String(a.created_at || "").localeCompare(String(b.created_at || "")) * dir);
              }
              if (opts?.limit) out = out.slice(0, opts.limit);
              return { data: out, error: null };
            } catch (err: any) {
              return { data: null, error: { message: err?.message || String(err) } };
            }
          },
          async createSignedUrl(path: string, expiresIn = 3600) {
            try {
              const obj = await bucket.head(path);
              if (!obj) return { data: null, error: { message: "파일을 찾을 수 없습니다." } };
              const signedUrl = await presignR2Url(env, "GET", path, expiresIn);
              return { data: { signedUrl }, error: null };
            } catch (err: any) {
              return { data: null, error: { message: err?.message || String(err) } };
            }
          },
          async createSignedUploadUrl(path: string) {
            try {
              const signedUrl = await presignR2Url(env, "PUT", path, 3600);
              return { data: { signedUrl }, error: null };
            } catch (err: any) {
              return { data: null, error: { message: err?.message || String(err) } };
            }
          },
          async move(fromPath: string, toPath: string) {
            try {
              const obj = await bucket.get(fromPath);
              if (!obj) return { error: { message: "원본 파일을 찾을 수 없습니다." } };
              await bucket.put(toPath, obj.body, {
                httpMetadata: obj.httpMetadata,
                customMetadata: obj.customMetadata,
              });
              await bucket.delete(fromPath);
              return { error: null };
            } catch (err: any) {
              return { error: { message: err?.message || String(err) } };
            }
          },
          async remove(paths: string[]) {
            try {
              if (paths.length) await bucket.delete(paths);
              return { error: null };
            } catch (err: any) {
              return { error: { message: err?.message || String(err) } };
            }
          },
        };
      },
    },
  };
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
    const reqUrl = new URL(req.url);
    if (req.method === "GET" && reqUrl.pathname === "/health") return json({ ok: true });
    if (req.method !== "POST") return json({ error: "POST 요청만 허용됩니다." }, 405);

    try {
      const sessionSecret = env.ADMIN_SESSION_SECRET;
      const accountsRaw = env.ADMIN_ACCOUNTS_JSON;
      if (!env.DATABASE_URL || !sessionSecret || !accountsRaw || !env.R2_BUCKET || !env.R2_ACCOUNT_ID || !env.R2_ACCESS_KEY_ID || !env.R2_SECRET_ACCESS_KEY || !env.R2_BUCKET_NAME) {
        return json({ error: "서버 환경변수(DATABASE_URL, R2 키 등)가 완료되지 않았습니다. Cloudflare Secrets를 확인하시기 바랍니다." }, 500);
      }
      const db = createNeonR2Client(env);
    const body: any = await req.json().catch(() => ({}));
    const action = String(body?.action ?? "");

    const writeAudit = async (adminCode: string, adminName: string, act: string, summary: string) => {
      try { await db.from("admin_audit_log").insert({ admin_code: adminCode, admin_name: adminName, action: act, summary: String(summary).slice(0, 500) }); } catch { /* 기록 실패가 업무를 중단시키지 않도록 한다. */ }
    };

    // Student lookup is public, but identity is checked on the server.
    if (action === "lookup_student") {
      const verified = await verifyStudent(db, req, sessionSecret, body.student_code, body.birthdate);
      if (verified.failure) return verified.failure;
      const student = verified.student;
      // 학생이 직접 조회한 경우에만 접속 기록을 남긴다. (관리자 인증 토큰이 함께 온 미리보기는 제외)
      if (!(await isAdminRequest(req, sessionSecret))) await writeAudit(String(student.student_code ?? body.student_code ?? ""), String(student.name ?? ""), "student_login", "학생 로그인 (성적 조회)");
      const ownRes = await db.from("scores").select("id,subject,score,published_at,absent,answers").eq("student_id", student.id).order("subject");
      if (ownRes.error) return json({ error: "성적 자료를 조회하지 못하였습니다." }, 500);
      const nowMs = Date.now();
      // 공개 시점이 지난 성적만 학생에게 보인다. (비공개, 예약 상태의 성적은 제외)
      const own = (ownRes.data ?? []).filter((x: any) => x.published_at && new Date(x.published_at).getTime() <= nowMs);
      // 석차, 응시 인원 산출에는 본인이 응시한 시험 전체의 성적이 필요하므로, 시험 단위로 병렬 조회한다.
      const examGroups = new Map<string, ExamMeta>();
      for (const x of own as any[]) { const m = parseSubject(x.subject); if (m) examGroups.set(examOnlyKey(m), m); }
      const [cohortParts, cutRes] = await Promise.all([
        Promise.all([...examGroups.values()].map(m => fetchAll((a, b) => db.from("scores").select("student_id,subject,score,absent,answers").eq("academic_year", m.year).eq("school_grade", m.grade).eq("exam_type", m.examType).order("id").range(a, b)))),
        fetchAll((a, b) => db.from("grade_cutoffs").select("subject,grade,min_score").order("id").range(a, b)),
      ]);
      if (cutRes.error || cohortParts.some((r: any) => r.error)) return json({ error: "성적 자료를 조회하지 못하였습니다." }, 500);
      const cuts = cutRes.data ?? [];
      const all = cohortParts.flatMap((r: any) => r.data ?? []);
      const resolveSitting = sittingResolver([...all.map((x: any) => x.subject), ...own.map((x: any) => x.subject)]);
      const cutoffRows = (cuts ?? []).filter((c: any) => !isEnglish(c.subject));
      const cohorts = new Map<string, number[]>();
      for (const x of all as any[]) {
        if (x.absent === true || x.score === null || x.score === undefined || x.score === "" || !Number.isFinite(Number(x.score))) continue;
        const k = resolveSitting(x.subject);
        if (!cohorts.has(k)) cohorts.set(k, []);
        cohorts.get(k)!.push(Number(x.score));
      }
      const accessKeys = new Set<string>();
      const scores = own.map((s: any) => {
        const score = Number(s.score);
        if (s.absent === true || s.score === null || s.score === undefined || s.score === "" || !Number.isFinite(score)) {
          return { subject: s.subject, score: null, rank: null, tie_count: null, participant_count: 0, average: null, grade: null, cutoffs: [], attendance_status: "absent", attendance_label: "미응시", absent: true };
        }
        const key = resolveSitting(s.subject);
        const baseKey = examKey(s.subject);
        const ak = accessKeyOf(s.subject);
        if (ak) accessKeys.add(ak);
        const nums = cohorts.get(key) ?? [];
        const rank = 1 + nums.filter((n: number) => n > score).length;
        const tieCount = nums.filter((n: number) => n === score).length;
        const average = nums.length ? nums.reduce((a: number, b: number) => a + b, 0) / nums.length : null;
        let subjectCuts: any[] = [];
        let grade: number | null = null;
        if (isEnglish(s.subject)) {
          grade = absoluteGrade(score, true);
          // 절대평가 과목은 등록된 기준이 없으므로 고정 기준(90, 80, …, 20점)을 등급 기준 원점수로 보여 준다.
          subjectCuts = [90, 80, 70, 60, 50, 40, 30, 20].map((min_score, i) => ({ subject: s.subject, grade: i + 1, min_score }));
        } else {
          const byGrade = new Map<number, any>();
          for (const c of cutoffRows as any[]) {
            if (examKey(c.subject) !== baseKey || Number(c.grade) > 8) continue;
            if (!byGrade.has(Number(c.grade))) byGrade.set(Number(c.grade), c);
          }
          subjectCuts = [...byGrade.values()].sort((a: any, b: any) => Number(a.grade) - Number(b.grade));
          const qualified = subjectCuts.filter((c: any) => score >= Number(c.min_score)).sort((a: any, b: any) => Number(a.grade) - Number(b.grade));
          grade = subjectCuts.length === 0 ? null : (qualified.length ? Number(qualified[0].grade) : 9);
        }
        return { subject: s.subject, score, rank, tie_count: tieCount, participant_count: nums.length, average, grade, cutoffs: subjectCuts, attendance_status: "attended", attendance_label: "응시" };
      });
      // 정오표: 학생 본인의 답안과 등록된 정답, 같은 회차 응시자의 선택률(5명 이상일 때만)을 함께 내려 준다.
      const pools = new Map<string, any[]>();
      for (const x of all as any[]) {
        if (x.absent === true || !x.answers || !Array.isArray(x.answers.a)) continue;
        const pm = parseSubject(x.subject); if (!pm) continue;
        const pk = `${resolveSitting(x.subject)}|${pm.area}|${String(x.answers.variant ?? "")}`;
        if (!pools.has(pk)) pools.set(pk, []);
        pools.get(pk)!.push(x.answers.a);
      }
      const keyCache = new Map<string, Promise<any>>();
      const sheets = await Promise.all((own as any[]).map(async (s: any) => {
        try {
          if (s.absent === true || !s.answers || !Array.isArray(s.answers.a)) return null;
          const sm = parseSubject(s.subject); if (!sm) return null;
          const variant = String(s.answers.variant ?? "");
          const ck = `${examKey(s.subject)}|${variant}`;
          if (!keyCache.has(ck)) keyCache.set(ck, findAnswerKey(db, sm, variant));
          const key = await keyCache.get(ck);
          if (!key || !key.items?.length || !key.items.every((x: AnswerItem) => Number(x.pts) > 0 && String(x.ans) !== "")) return null;
          const mine = sanitizeAnswers(s.answers.a, key.items.length);
          const pool = pools.get(`${resolveSitting(s.subject)}|${sm.area}|${variant}`) ?? [];
          const rows = key.items.map((it: AnswerItem, i: number) => {
            const short = sm.area === "수학 영역" && mathShortAt(sm.grade, i);
            let p: number[] | null = null;
            if (!short && pool.length >= 5) {
              const cnt = [0, 0, 0, 0, 0];
              for (const arr of pool) { const n = Number(String(arr[i] ?? "").trim()); if (n >= 1 && n <= 5) cnt[n - 1]++; }
              p = cnt.map(c => Math.round(c / pool.length * 100));
            }
            return { a: String(it.ans), m: mine[i], s: short, p };
          });
          return { variant, rows };
        } catch { return null; }
      }));
      scores.forEach((sc: any, i: number) => { if (sheets[i]) sc.sheet = sheets[i]; });
      const natRows = await loadNational(db);
      if (natRows.length) {
        const nat = new Map<string, any>(natRows.map((r: any) => [nationalKey(r.academic_year, r.school_grade, r.exam_type, r.area), r]));
        (own as any[]).forEach((s: any, i: number) => {
          const pm = parseSubject(s.subject); if (!pm) return;
          const r = nat.get(nationalKey(pm.year, pm.grade, pm.examType, pm.area)); if (!r) return;
          (scores[i] as any).national = { mean: Number(r.mean), stdev: r.stdev == null ? null : Number(r.stdev), participants: r.participants == null ? null : Number(r.participants) };
        });
      }
      const fileResult = await listExamFiles(db, g => accessKeys.has(`${g.year}|${g.grade}|${g.typeCode}|${g.area}`));
      return json({ scores, files: fileResult.files });
    }

    // Student file download: identity and exam participation are verified on the server.
    if (action === "student_file_url") {
      const verified = await verifyStudent(db, req, sessionSecret, body.student_code, body.birthdate);
      if (verified.failure) return verified.failure;
      const path = String(body.path ?? "");
      const bits = path.split("/");
      if (!validPath(path) || bits.length !== 3) return json({ error: "파일 경로가 올바르지 않습니다." }, 400);
      const g = parseGroup(bits[0]);
      const { data: own, error: ownError } = await db.from("scores").select("subject,score,absent").eq("student_id", verified.student.id);
      if (ownError) return json({ error: "성적 자료를 조회하지 못하였습니다." }, 500);
      const keys = new Set<string>();
      for (const s of own ?? []) {
        if (s.absent === true || s.score === null || s.score === undefined || s.score === "" || !Number.isFinite(Number(s.score))) continue;
        const k = accessKeyOf(s.subject);
        if (k) keys.add(k);
      }
      if (!g || !keys.has(`${g.year}|${g.grade}|${g.typeCode}|${g.area}`)) return json({ error: "해당 파일에 대한 열람 권한이 없습니다." }, 403);
      const d = await signedDownload(db, path);
      if (!d) return json({ error: "다운로드 주소를 생성하지 못하였습니다." }, 404);
      return json(d);
    }

    // Admin sign-in uses the shared input screen; credentials remain server-side.
    if (action === "admin_login") {
      const code = String(body.admin_code ?? body.code ?? "").trim().toUpperCase();
      const birthdate = String(body.birthdate ?? "").trim();
      let accounts: Array<{ code: string; birthdate: string; name?: string }>;
      try { accounts = JSON.parse(accountsRaw); } catch { return json({ error: "관리자 계정 설정 형식이 올바르지 않습니다." }, 500); }
      const ip = clientIp(req);
      const ipHash = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(ip + sessionSecret))));
      const now = Date.now();
      const { data: attempt } = await db.from("admin_login_attempts").select("failed_count,window_start,blocked_until").eq("ip_hash", ipHash).maybeSingle();
      if (attempt?.blocked_until && new Date(attempt.blocked_until).getTime() > now) return json({ error: "인증 시도 횟수가 제한을 초과하였습니다. 잠시 후 다시 시도하여 주시기 바랍니다." }, 429);
      const matchedAdmin = accounts.find(a => String(a.code).trim().toUpperCase() === code && String(a.birthdate).trim() === birthdate);
      const valid = !!matchedAdmin;
      if (!valid) {
        const withinWindow = attempt?.window_start && now - new Date(attempt.window_start).getTime() < 15 * 60 * 1000;
        const count = withinWindow ? Number(attempt.failed_count || 0) + 1 : 1;
        const values = { ip_hash: ipHash, failed_count: count, window_start: withinWindow ? attempt.window_start : new Date(now).toISOString(), blocked_until: count >= 5 ? new Date(now + 15 * 60 * 1000).toISOString() : null };
        await db.from("admin_login_attempts").upsert(values, { onConflict: "ip_hash" });
        return json({ error: count >= 5 ? "인증 시도 횟수가 제한을 초과하였습니다. 15분 후 다시 시도하여 주시기 바랍니다." : "개인식별코드 또는 생년월일이 올바르지 않습니다." }, count >= 5 ? 429 : 401);
      }
      await db.from("admin_login_attempts").delete().eq("ip_hash", ipHash);
      const adminName = typeof matchedAdmin?.name === "string" ? matchedAdmin.name.trim() : "";
      const header = encodeJson({ alg: "HS256", typ: "JWT" });
      const payload = encodeJson({ sub: code, role: "admin", name: adminName, exp: Math.floor(now / 1000) + 2 * 60 * 60 });
      const unsigned = `${header}.${payload}`;
      const key = await crypto.subtle.importKey("raw", enc.encode(sessionSecret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
      const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(unsigned)));
      recordInBackground(db);
      await writeAudit(code, adminName, "admin_login", "관리자 로그인");
      return json({ token: `${unsigned}.${b64url(signature)}`, expires_in: 7200, admin_name: adminName });
    }

    // All management operations require a short-lived, server-signed token.
    const auth = req.headers.get("Authorization") ?? "";
    const token = auth.match(/^Bearer\s+(.+)$/i)?.[1] ?? "";
    const parts = token.split(".");
    if (parts.length !== 3) return json({ error: "관리자 인증이 필요합니다." }, 401);
    const unsigned = `${parts[0]}.${parts[1]}`;
    const key = await crypto.subtle.importKey("raw", enc.encode(sessionSecret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    let validSig = false;
    try { validSig = await crypto.subtle.verify("HMAC", key, fromB64url(parts[2]), enc.encode(unsigned)); } catch { validSig = false; } // 형식이 잘못된 토큰은 오류(500)가 아니라 인증 실패(401)로 처리한다.
    let claims: any;
    try { claims = JSON.parse(new TextDecoder().decode(fromB64url(parts[1]))); } catch { claims = null; }
    if (!validSig || claims?.role !== "admin" || !claims?.sub || Number(claims.exp) <= Math.floor(Date.now() / 1000)) return json({ error: "관리자 인증이 만료되었거나 유효하지 않습니다." }, 401);

    const adminCode = String(claims.sub);
    const adminDisplay = String(claims.name ?? "");
    recordInBackground(db); // 관리자 요청이 오는 즉시 빠진 변경 기록을 뒤에서 보충한다. (이미 기록된 줄은 건너뛴다.)
    const audit = (act: string, summary: string) => writeAudit(adminCode, adminDisplay, act, summary);
    const studentCodeOf = async (id: unknown) => {
      const r = await db.from("students").select("student_code").eq("id", id).maybeSingle();
      return String(r.data?.student_code ?? id ?? "");
    };


    switch (action) {
      case "create_exam_upload": {
        // 파일 본문은 Worker를 거치지 않고, 발급된 서명 URL로 브라우저가 Cloudflare R2에 직접 업로드한다.
        const originalName = String(body.fileName ?? "").replace(/[\\/\0-\x1f]/g, "_").trim();
        const ext = originalName.split(".").pop()?.toLowerCase() ?? "";
        if (!originalName || !["mp3", "pdf", "hwp", "hwpx", "zip"].includes(ext)) return json({ error: "MP3, PDF, HWP, HWPX, ZIP 파일만 업로드할 수 있습니다." }, 400);
        if (ext === "zip" && String(body.category) !== "audio") return json({ error: "ZIP 파일은 듣기평가 음원 자료로만 업로드할 수 있습니다." }, 400);
        const size = Number(body.fileSize);
        if (!Number.isFinite(size) || size < 1 || size > 500 * 1024 * 1024) return json({ error: "파일 크기는 1바이트 이상 500MB 이하여야 합니다." }, 400);
        const meta: any = validateFileMeta(body);
        if (meta.error) return json({ error: meta.error }, 400);
        const path = `${meta.group}/${meta.date}/${crypto.randomUUID()}-${b64url(enc.encode(originalName))}.${ext}`;
        const { data, error } = await db.storage.from(BUCKET).createSignedUploadUrl(path);
        if (error || !data?.signedUrl) return json({ error: "업로드 주소를 생성하지 못하였습니다." }, 500);
        return json({ path, signedUrl: data.signedUrl, name: originalName });
      }
      case "confirm_exam_upload": {
        const path = String(body.path ?? "");
        const bits = path.split("/");
        if (!validPath(path) || bits.length !== 3 || !parseGroup(bits[0])) return json({ error: "파일 경로가 올바르지 않습니다." }, 400);
        const { data, error } = await db.storage.from(BUCKET).list(`${bits[0]}/${bits[1]}`, { limit: 100, search: bits[2] });
        if (error || !(data ?? []).some((f: any) => f.name === bits[2])) return json({ error: "업로드된 파일을 확인하지 못하였습니다." }, 404);
        await audit("upload_exam_file", `파일 업로드: ${describePath(path)}`);
        return json({ success: true });
      }
      case "list_exam_files": {
        const r = await listExamFiles(db);
        if (r.error) return json({ error: "파일 목록을 불러오지 못하였습니다: " + r.error }, 400);
        return json({ files: r.files.sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? ""))) });
      }
      case "get_exam_file_url": {
        const path = String(body.path ?? "");
        if (!validPath(path)) return json({ error: "파일 경로가 올바르지 않습니다." }, 400);
        const d = await signedDownload(db, path);
        if (!d) return json({ error: "다운로드 주소를 생성하지 못하였습니다." }, 404);
        if (!body.quiet) await audit("download_exam_file", `파일 다운로드: ${describePath(path)}`);
        return json(d);
      }
      case "update_exam_file_category": {
        const path = String(body.path ?? "");
        const category = String(body.category ?? "");
        if (!validPath(path) || !["paper", "answer", "audio"].includes(category)) return json({ error: "파일 경로 또는 자료 종류가 올바르지 않습니다." }, 400);
        if (/\.zip$/i.test(path) && category !== "audio") return json({ error: "ZIP 파일은 듣기평가 음원 자료로만 분류할 수 있습니다." }, 400);
        const bits = path.split("/");
        const group = bits[0];
        if (!/^y20\d{2}-g[123]-m\d{2}-t(3n|4n|5n|6m|6n|7n|9m|9n|10n|11n|11s)-a[a-z-]+-c(paper|answer|audio)$/.test(group)) return json({ error: "파일 분류 경로를 확인할 수 없습니다." }, 400);
        const current = group.match(/-c(paper|answer|audio)$/)?.[1];
        if (current === category) return json({ success: true, unchanged: true });
        const newGroup = group.replace(/-c(paper|answer|audio)$/, `-c${category}`);
        const newPath = [newGroup, ...bits.slice(1)].join("/");
        const { error } = await db.storage.from(BUCKET).move(path, newPath);
        if (error) return json({ error: "자료 종류를 수정하지 못하였습니다: " + error.message }, 400);
        await audit("update_exam_file", `파일 정보 수정: ${describePath(path)} → ${describePath(newPath)}`);
        return json({ success: true, path: newPath, category });
      }
      case "update_exam_file": {
        const path = String(body.path ?? "");
        if (!validPath(path)) return json({ error: "파일 경로가 올바르지 않습니다." }, 400);
        const bits = path.split("/");
        if (bits.length !== 3 || !parseGroup(bits[0])) return json({ error: "파일 분류 경로를 확인할 수 없습니다." }, 400);
        const meta: any = validateFileMeta(body);
        if (meta.error) return json({ error: meta.error }, 400);
        if (/\.zip$/i.test(path) && meta.category !== "audio") return json({ error: "ZIP 파일은 듣기평가 음원 자료로만 분류할 수 있습니다." }, 400);
        const newPath = `${meta.group}/${bits[1]}/${bits[2]}`;
        if (newPath === path) return json({ success: true, unchanged: true, path });
        const { error } = await db.storage.from(BUCKET).move(path, newPath);
        if (error) return json({ error: "파일 정보를 수정하지 못하였습니다: " + error.message }, 400);
        await audit("update_exam_file", `파일 정보 수정: ${describePath(path)} → ${describePath(newPath)}`);
        return json({ success: true, path: newPath });
      }
      case "rename_exam_file": {
        const path = String(body.path ?? "");
        const name = String(body.name ?? "").trim().replace(/[\\/\0-\x1f]/g, "_");
        if (!path || path.includes("..") || !name || !/\.(mp3|pdf|hwp|hwpx|zip)$/i.test(path) || name.split(".").pop()?.toLowerCase() !== path.split(".").pop()?.toLowerCase()) return json({ error: "파일명 또는 확장자가 올바르지 않습니다." }, 400);
        const bits = path.split("/");
        bits.pop();
        const encodedName = b64url(enc.encode(name));
        const newPath = [...bits, `${crypto.randomUUID()}-${encodedName}.${name.split(".").pop()!.toLowerCase()}`].join("/");
        const { error } = await db.storage.from(BUCKET).move(path, newPath);
        if (error) return json({ error: "파일명을 수정하지 못하였습니다: " + error.message }, 400);
        await audit("rename_exam_file", `파일명 수정: ${describePath(path)} → ${name}`);
        return json({ success: true, path: newPath, name });
      }
      case "delete_exam_file": {
        const path = String(body.path ?? "");
        if (!validPath(path)) return json({ error: "파일 경로가 올바르지 않습니다." }, 400);
        const { error } = await db.storage.from(BUCKET).remove([path]);
        if (error) return json({ error: "파일을 삭제하지 못하였습니다: " + error.message }, 400);
        await audit("delete_exam_file", `파일 삭제: ${describePath(path)}`);
        return json({ success: true });
      }
      case "dashboard": {
        const [s, c, g, k] = await Promise.all([
          fetchAll((a, b) => db.from("students").select("id,student_code,birthdate").order("student_code").order("id").range(a, b)),
          fetchAll((a, b) => db.from("scores").select("id,student_id,subject,score,published_at,answers,absent").order("subject").order("id").range(a, b)),
          fetchAll((a, b) => db.from("grade_cutoffs").select("id,subject,grade,min_score").order("subject").order("grade").order("id").range(a, b)),
          fetchAll((a, b) => db.from("answer_keys").select("id,academic_year,school_grade,exam_type,area,variant,items").order("id").range(a, b)),
        ]);
        if (s.error || c.error || g.error || k.error) return json({ error: "관리 데이터를 불러오지 못하였습니다. docs/database-schema.md와 db/schema.sql의 테이블 설정을 확인하시기 바랍니다." }, 500);
        return json({ students: s.data ?? [], scores: c.data ?? [], answer_keys: k.data ?? [], cutoffs: (g.data ?? []).filter((cut: any) => !isEnglish(cut.subject) && Number(cut.grade) <= 8), issues: await loadIssues(db, k.data ?? []), national: await loadNational(db) });
      }
      case "pending_summary": {
        const k = await fetchAll((a, b) => db.from("answer_keys").select("id,academic_year,school_grade,exam_type,area,variant,items").order("id").range(a, b));
        if (k.error) return json({ error: "점검 항목 항목을 불러오지 못하였습니다." }, 500);
        const so = await db.from("admin_audit_log").select("summary").eq("action", "suspect_ok").limit(1000);
        return json({ answer_keys: k.data ?? [], issues: await loadIssues(db, k.data ?? []), suspect_ok: so.error ? [] : (so.data ?? []).map((x: any) => String(x.summary)) });
      }
      case "suspect_dismiss": {
        const sig = String(body.sig ?? "").replace(/[\u0000-\u001f]/g, "").slice(0, 300);
        if (sig.length < 3) return json({ error: "확인할 항목을 찾지 못하였습니다." }, 400);
        await db.from("admin_audit_log").delete().eq("action", "suspect_ok").eq("summary", sig);
        const ins = await db.from("admin_audit_log").insert({ admin_code: "suspect_ok", admin_name: adminDisplay || "관리자", action: "suspect_ok", summary: sig });
        if (ins.error) return json({ error: "처리하지 못하였습니다. 잠시 후 다시 시도하여 주시기 바랍니다." }, 500);
        await audit("resolve_issue", `정답 오류 의심 항목을 정답 이상 없음으로 확인하였습니다. (${String(body.title ?? "").replace(/\s+/g, " ").trim().slice(0, 120)})`);
        return json({ success: true });
      }
      case "save_national": {
        const m = parseSubject(String(body.subject ?? ""));
        if (!m) return json({ error: "시험 정보를 확인하여 주시기 바랍니다." }, 400);
        const mx = isInquiry(m.area) ? 50 : 100;
        const mean = Number(body.mean);
        if (body.mean === "" || body.mean == null || !Number.isFinite(mean) || mean < 0 || mean > mx) return json({ error: `전국 평균은 0점 이상 ${mx}점 이하로 입력하여 주시기 바랍니다.` }, 400);
        const sd = body.stdev === "" || body.stdev == null ? null : Number(body.stdev);
        if (sd !== null && (!Number.isFinite(sd) || sd < 0 || sd > mx)) return json({ error: "표준편차를 확인하여 주시기 바랍니다." }, 400);
        const pc = body.participants === "" || body.participants == null ? null : Number(body.participants);
        if (pc !== null && (!Number.isInteger(pc) || pc < 1 || pc > 2000000)) return json({ error: "전국 응시자 수를 확인하여 주시기 바랍니다." }, 400);
        const r = await db.from("national_stats").upsert({ academic_year: Number(m.year), school_grade: Number(m.grade), exam_type: m.examType, area: m.area, mean, stdev: sd, participants: pc, updated_at: new Date().toISOString() }, { onConflict: "academic_year,school_grade,exam_type,area" });
        if (r.error) return json({ error: "전국 통계를 저장하지 못하였습니다. national_stats 표를 만들었는지 확인하시기 바랍니다." }, 500);
        await audit("save_national", `${String(body.subject).slice(0, 120)}의 전국 평균 ${mean}점을 저장하였습니다.`);
        return json({ success: true });
      }
      case "delete_national": {
        const m = parseSubject(String(body.subject ?? ""));
        if (!m) return json({ error: "시험 정보를 확인하여 주시기 바랍니다." }, 400);
        const r = await db.from("national_stats").delete().eq("academic_year", Number(m.year)).eq("school_grade", Number(m.grade)).eq("exam_type", m.examType).eq("area", m.area);
        if (r.error) return json({ error: "전국 통계를 삭제하지 못하였습니다." }, 500);
        await audit("save_national", `${String(body.subject).slice(0, 120)}의 전국 통계를 삭제하였습니다.`);
        return json({ success: true });
      }
      case "record_changes": {
        const raw = Array.isArray(body.releases) ? body.releases.slice(0, 200) : [];
        const clean: ChangeRelease[] = raw.map((r: any) => ({
          version: String(r?.version ?? "").slice(0, 30),
          changes: (Array.isArray(r?.changes) ? r.changes : []).map((s: unknown) => String(s ?? "").trim().slice(0, 600)).filter(Boolean).slice(0, 60),
        })).filter((r: ChangeRelease) => /^\d{4}-\d{2}-\d{2}-\d{1,3}$/.test(r.version) && r.changes.length);
        await recordChanges(db, clean);
        return json({ success: true });
      }
      case "admin_logout": {
        await audit("admin_logout", body.auto ? "조작이 없어 자동으로 로그아웃되었습니다." : "관리자 로그아웃");
        return json({ success: true });
      }
      case "audit_log": {
        await recordSystemUpdate(db);
        const cleanQ = String(body.q ?? "").replace(/[%,()*\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
        const actQ = /^[a-z_]{1,40}$/.test(String(body.act ?? "")) ? String(body.act) : "";
        const fromQ = /^\d{4}-\d{2}-\d{2}$/.test(String(body.from ?? "")) ? String(body.from) : "";
        const toQ = /^\d{4}-\d{2}-\d{2}$/.test(String(body.to ?? "")) ? String(body.to) : "";
        let qb = db.from("admin_audit_log").select("id,created_at,admin_code,admin_name,action,summary").not("action", "in", "(pending_issue,issue_kept,file_checked,suspect_ok,cutoff_extra)");
        if (actQ) qb = qb.eq("action", actQ);
        if (fromQ) qb = qb.gte("created_at", `${fromQ}T00:00:00+09:00`);
        if (toQ) qb = qb.lte("created_at", `${toQ}T23:59:59.999+09:00`);
        if (cleanQ) qb = qb.or(`summary.ilike.%${cleanQ}%,admin_name.ilike.%${cleanQ}%,admin_code.ilike.%${cleanQ}%`);
        const r = await qb.order("created_at", { ascending: false }).limit(1500);
        if (r.error) return json({ error: "작업 기록을 불러오지 못하였습니다. docs/database-schema.md와 db/schema.sql의 테이블 설정을 확인하시기 바랍니다." }, 500);
        // 자동 점검이 한꺼번에 남기는 기록은 30분 이내에 이어진 같은 종류끼리 한 줄로 묶어 보여 준다. (관리자가 직접 한 작업은 묶지 않는다.)
        const FOLD = new Set(["auto_answer_key", "auto_points", "auto_read_failed", "answer_review"]);
        const out: any[] = [];
        for (const row of (r.data ?? []) as any[]) {
          const prev = out[out.length - 1];
          const gap = prev ? new Date(prev._oldest).getTime() - new Date(row.created_at).getTime() : 0;
          if (prev && FOLD.has(row.action) && prev.action === row.action && prev.admin_name === row.admin_name && gap >= 0 && gap <= 30 * 60 * 1000) {
            prev._n += 1; prev._oldest = row.created_at;
          } else out.push({ ...row, _n: 1, _oldest: row.created_at });
        }
        const logs = out.slice(0, 300).map(({ _n, _oldest, ...x }) => _n > 1 ? { ...x, summary: `${String(x.summary ?? "").slice(0, 120)} 외 ${_n - 1}건` } : x);
        return json({ logs });
      }
      case "save_student": {
        const s = body.student;
        const code = String(s?.student_code ?? "").trim().toUpperCase();
        const birthdate = String(s?.birthdate ?? "").trim();
        if (!/^M[A-Z0-9]{5}$/.test(code) || !/^\d{8}$/.test(birthdate)) return json({ error: "개인식별코드는 M으로 시작하는 영문, 숫자 6자리, 생년월일은 숫자 8자리여야 합니다." }, 400);
        const payload = { student_code: code, birthdate };
        const r = s.id ? await db.from("students").update(payload).eq("id", s.id).select("id").maybeSingle() : await db.from("students").insert(payload).select("id").single();
        if (r.error) return json({ error: "학생 정보를 저장하지 못하였습니다. 코드 중복 여부를 확인하여 주시기 바랍니다." }, 400);
        if (!r.data) return json({ error: "학생을 찾지 못하였습니다." }, 404);
        await audit("save_student", `학생 ${s.id ? "수정" : "등록"}: ${code}`);
        return json({ student: r.data });
      }
      case "delete_student": {
        const id = String(body.id ?? ""); if (!id) return json({ error: "학생 ID가 필요합니다." }, 400);
        const code = await studentCodeOf(id);
        const c = await db.from("scores").delete().eq("student_id", id); if (c.error) return json({ error: "연결된 성적을 삭제하지 못하였습니다." }, 400);
        const r = await db.from("students").delete().eq("id", id).select("id").maybeSingle(); if (r.error || !r.data) return json({ error: "학생을 삭제하지 못하였습니다." }, 400);
        await audit("delete_student", `학생 삭제: ${code} (연결된 성적 포함)`);
        return json({ success: true });
      }
      case "save_score": {
        const s = body.score;
        const subject = String(s?.subject ?? "").trim();
        if (!s?.student_id || !subject || subject.length > 160) return json({ error: "학생 또는 과목명을 확인하여 주시기 바랍니다." }, 400);
        const v = validateWritableSubject(subject);
        if (v.error || !v.meta) return json({ error: v.error }, 400);
        const maxScore = maxScoreForSubject(subject);
        const absent = s?.absent === true;
        let n: any = Number(s?.score);
        let answersToStore: any = null;
        let touchAnswers = true;
        if (absent) {
          // 결시: 답안을 비우고, 응시 인원과 석차 산출에서 제외한다.
          n = 0;
        } else if (s?.answers) {
          // 정답 채점: 서버가 등록된 정답, 배점으로 원점수를 다시 계산하며, 화면에서 전달된 점수는 사용하지 않는다.
          const keyRow = await findAnswerKey(db, v.meta, String(s.answers.variant ?? ""));
          if (!keyRow) return json({ error: "해당 시험, 영역의 정답이 등록되어 있지 않습니다. 정답 관리에서 먼저 등록하여 주시기 바랍니다." }, 400);
          const a = sanitizeAnswers(s.answers.a, keyRow.items.length);
          n = gradeAnswers(keyRow.items, a);
          answersToStore = { variant: keyRow.variant, a };
        } else if (s?.keep_answers && s?.id) {
          const prev = await db.from("scores").select("id,subject,score,answers").eq("id", s.id).maybeSingle();
          if (prev.error || !prev.data?.answers) return json({ error: "기존 답안 기록을 확인하지 못하였습니다." }, 400);
          if (examKey(prev.data.subject) !== examKey(subject)) return json({ error: "정답 채점으로 입력한 성적은 시험 종류와 영역을 변경할 수 없습니다. 채점 화면에서 다시 입력하여 주시기 바랍니다." }, 400);
          n = Number(prev.data.score);
          touchAnswers = false;
        } else if (!validScore(n, maxScore) || String(s.score ?? "").trim() === "") {
          return json({ error: `0~${maxScore}점 사이의 원점수(소수점 첫째 자리까지)를 확인하여 주시기 바랍니다.` }, 400);
        }
        if (!absent && !validScore(n, maxScore)) return json({ error: `원점수는 0~${maxScore}점 사이여야 합니다.` }, 400);
        const siblings = await db.from("scores").select("id,subject").eq("student_id", s.student_id);
        if (siblings.error) return json({ error: "성적을 저장하지 못하였습니다." }, 500);
        if ((siblings.data ?? []).some((x: any) => String(x.id) !== String(s.id ?? "") && sameSitting(x.subject, subject))) return json({ error: "동일한 학생, 시험, 영역의 성적이 이미 등록되어 있습니다." }, 409);
        // 결시는 원점수 열의 빈 값에 의존하지 않고 별도 구분 열로 저장한다. (원점수는 0으로 둔다.)
        const record: any = { student_id: s.student_id, subject, score: absent ? 0 : n, absent, ...metaColumns(v.meta) };
        if (touchAnswers) record.answers = answersToStore;
        const r = s.id ? await db.from("scores").update(record).eq("id", s.id).select("id").maybeSingle() : await db.from("scores").insert(record).select("id").single();
        if (r.error || !r.data) { console.error("save_score failed", r.error); return json({ error: "성적을 저장하지 못하였습니다." }, 400); }
        await audit("save_score", `성적 ${s.id ? "수정" : "등록"}: ${await studentCodeOf(s.student_id)} / ${subject} / ${absent ? "미응시" : `${n}점`}${answersToStore ? " (정답 채점)" : ""}${s.id ? "" : " / 비공개"}`);
        return json({ score: r.data, computed_score: n });
      }
      case "delete_score": {
        const id = String(body.id ?? ""); if (!id) return json({ error: "성적 ID가 필요합니다." }, 400);
        const prev = await db.from("scores").select("student_id,subject,score").eq("id", id).maybeSingle();
        const r = await db.from("scores").delete().eq("id", id).select("id").maybeSingle(); if (r.error || !r.data) return json({ error: "성적을 삭제하지 못하였습니다." }, 400);
        await audit("delete_score", prev.data ? `성적 삭제: ${await studentCodeOf(prev.data.student_id)} / ${prev.data.subject} / ${prev.data.score}점` : `성적 삭제: ${id}`);
        return json({ success: true });
      }
      case "save_cutoff": {
        const subject = String(body.subject ?? "").trim(), grade = Number(body.grade), min_score = Number(body.min_score);
        if (isEnglish(subject)) return json({ error: "영어 영역은 절대평가이므로 등록할 필요가 없습니다." }, 400);
        const maxScore = maxScoreForSubject(subject);
        if (!subject || subject.length > 160 || !Number.isInteger(grade) || grade < 1 || grade > 8 || !validScore(min_score, maxScore)) return json({ error: `과목, 1~8등급, 0~${maxScore}점 기준 원점수(소수점 첫째 자리까지)를 확인하여 주시기 바랍니다.` }, 400);
        const v = validateWritableSubject(subject, false);
        if (v.error || !v.meta) return json({ error: v.error }, 400);
        const sameGrade = await db.from("grade_cutoffs").select("id,subject").eq("grade", grade);
        if (sameGrade.error) return json({ error: "등급 컷을 저장하지 못하였습니다. docs/database-schema.md와 db/schema.sql의 테이블 설정을 확인하여 주시기 바랍니다." }, 400);
        const wanted = examKey(subject);
        const found = (sameGrade.data ?? []).find((x: any) => examKey(x.subject) === wanted);
        const editId = body.id ? String(body.id) : "";
        if (editId && found && String(found.id) !== editId) return json({ error: "동일한 시험, 영역, 등급의 기준 원점수가 이미 등록되어 있습니다." }, 409);
        const record = { subject, grade, min_score, ...metaColumns(v.meta) };
        const targetId = editId || (found ? String(found.id) : "");
        const r = targetId
          ? await db.from("grade_cutoffs").update(record).eq("id", targetId).select("id,subject,grade,min_score").single()
          : await db.from("grade_cutoffs").insert(record).select("id,subject,grade,min_score").single();
        if (r.error) return json({ error: "등급 컷을 저장하지 못하였습니다. docs/database-schema.md와 db/schema.sql의 테이블 설정을 확인하여 주시기 바랍니다." }, 400);
        await audit("save_cutoff", `등급 기준 ${editId ? "수정" : "등록"}: ${subject} / ${grade}등급 / ${min_score}점`);
        return json({ cutoff: r.data });
      }
      case "save_cutoffs": {
        // 한 영역의 1~8등급 기준 원점수를 한 번에 저장한다. 비어 있는 등급은 등록하지 않고, 이미 등록된 등급이 비어 있으면 삭제한다.
        const subject = String(body.subject ?? "").trim();
        if (!subject || subject.length > 160) return json({ error: "시험 정보가 올바르지 않습니다." }, 400);
        if (isEnglish(subject)) return json({ error: "영어 영역은 절대평가이므로 등록할 필요가 없습니다." }, 400);
        const v = validateWritableSubject(subject, false);
        if (v.error || !v.meta) return json({ error: v.error }, 400);
        const maxScore = maxScoreForSubject(subject);
        const wanted = new Map<number, number | null>();
        for (const c of Array.isArray(body.cuts) ? body.cuts : []) {
          const g = Number(c?.grade);
          if (!Number.isInteger(g) || g < 1 || g > 8) return json({ error: "등급은 1~8 사이여야 합니다." }, 400);
          const raw = c?.min_score;
          if (raw === null || raw === undefined || String(raw).trim() === "") { wanted.set(g, null); continue; }
          const n = Number(raw);
          if (!validScore(n, maxScore)) return json({ error: `기준 원점수는 0점 이상 ${maxScore}점 이하의 숫자(소수점 첫째 자리까지)여야 합니다.` }, 400);
          wanted.set(g, n);
        }
        let prev: { g: number; n: number } | null = null;
        for (let g = 1; g <= 8; g++) {
          const n = wanted.get(g);
          if (n === null || n === undefined) continue;
          if (prev && n >= prev.n) return json({ error: `${g}등급 기준 원점수(${n}점)는 ${prev.g}등급 기준 원점수(${prev.n}점)보다 낮아야 합니다.` }, 400);
          prev = { g, n };
        }
        const exRes = await fetchAll((a, b) => db.from("grade_cutoffs").select("id,subject,grade").lte("grade", 8).order("id").range(a, b));
        if (exRes.error) return json({ error: "등급 컷을 저장하지 못하였습니다. docs/database-schema.md와 db/schema.sql의 테이블 설정을 확인하여 주시기 바랍니다." }, 400);
        const key = examKey(subject);
        const existing = new Map<number, any>();
        const extras: any[] = [];
        // 이전에 응시 일자별로 중복 등록된 기준이 있으면 하나로 통합하고 나머지는 삭제한다.
        for (const x of exRes.data ?? []) {
          if (examKey(x.subject) !== key) continue;
          if (existing.has(Number(x.grade))) extras.push(x.id); else existing.set(Number(x.grade), x);
        }
        const toInsert: any[] = [], toUpdate: any[] = [], toDelete: any[] = [...extras];
        for (const [g, n] of wanted) {
          const ex = existing.get(g);
          if (n === null) { if (ex) toDelete.push(ex.id); continue; }
          const rec = { subject, grade: g, min_score: n, ...metaColumns(v.meta) };
          if (ex) toUpdate.push({ id: ex.id, ...rec }); else toInsert.push(rec);
        }
        if (toDelete.length) { const r = await db.from("grade_cutoffs").delete().in("id", toDelete); if (r.error) return json({ error: "등급 컷을 삭제하지 못하였습니다." }, 400); }
        if (toUpdate.length) { const r = await db.from("grade_cutoffs").upsert(toUpdate, { onConflict: "id" }); if (r.error) return json({ error: "등급 컷을 저장하지 못하였습니다." }, 400); }
        if (toInsert.length) { const r = await db.from("grade_cutoffs").insert(toInsert); if (r.error) return json({ error: "등급 컷을 저장하지 못하였습니다. docs/database-schema.md와 db/schema.sql의 테이블 설정을 확인하여 주시기 바랍니다." }, 400); }
        if (body.extras && typeof body.extras === "object") {
          const cleanEx: Record<string, any> = {};
          for (let g = 1; g <= 8; g++) {
            const row = body.extras[String(g)];
            if (!row) continue;
            const std = row.std !== "" && row.std != null && Number.isFinite(Number(row.std)) ? Number(row.std) : null;
            const pct = row.pct !== "" && row.pct != null && Number.isFinite(Number(row.pct)) ? Number(row.pct) : null;
            const cum = row.cum !== "" && row.cum != null && Number.isFinite(Number(row.cum)) ? Number(row.cum) : null;
            if (std !== null || pct !== null || cum !== null) cleanEx[String(g)] = { std, pct, cum };
          }
          await db.from("admin_audit_log").delete().eq("action", "cutoff_extra").eq("admin_code", key);
          if (Object.keys(cleanEx).length) {
            await db.from("admin_audit_log").insert({ admin_code: key, admin_name: "시스템", action: "cutoff_extra", summary: JSON.stringify(cleanEx) });
          }
        }
        await closeIssues(db, { y: v.meta.year, g: v.meta.grade, t: v.meta.examType, a: v.meta.area, v: "" }, "등급컷");
        await audit("save_cutoffs", `등급 기준 저장: ${subject} / 저장 ${toInsert.length + toUpdate.length}건, 삭제 ${toDelete.length}건`);
        return json({ saved: toInsert.length + toUpdate.length, deleted: toDelete.length });
      }
      case "delete_cutoff": {
        const id = String(body.id ?? ""); if (!id) return json({ error: "등급 컷 ID가 필요합니다." }, 400);
        const existing = await db.from("grade_cutoffs").select("id,subject,grade,min_score").eq("id", id).maybeSingle(); if (existing.error || !existing.data) return json({ error: "등급 컷을 찾지 못하였습니다." }, 404); if (isEnglish(existing.data.subject)) return json({ error: "영어 영역은 절대평가 과목이므로 관리 대상에 해당하지 않습니다." }, 400); const r = await db.from("grade_cutoffs").delete().eq("id", id).select("id").maybeSingle(); if (r.error || !r.data) return json({ error: "등급 컷을 삭제하지 못하였습니다." }, 400);
        await audit("delete_cutoff", `등급 기준 삭제: ${existing.data.subject} / ${existing.data.grade}등급 / ${existing.data.min_score}점`);
        return json({ success: true });
      }
      case "save_answer_key": {
        const m: ExamMeta = { year: String(body.year ?? ""), grade: String(body.grade ?? ""), examType: String(body.examType ?? "").trim(), date: "", dateEnd: "", area: String(body.area ?? "").trim() };
        const variant = String(body.variant ?? "").trim().slice(0, 30);
        const chk = validateWritableSubject(`${m.year}학년도 고등학교 ${m.grade}학년 ${m.examType} / ${m.area}`, false);
        if (chk.error) return json({ error: chk.error }, 400);
        if (hasVariantsFor(m.year, m.grade, m.area) ? !VARIANT_LIST[m.area].includes(variant) : variant !== "") return json({ error: hasVariantsFor(m.year, m.grade, m.area) ? "선택과목을 올바르게 선택하여 주시기 바랍니다." : "이 시험에는 선택과목이 없습니다." }, 400);
        const raw = Array.isArray(body.items) ? body.items : [];
        if (raw.length < 1 || raw.length > 60) return json({ error: "문항 수는 1~60개 사이여야 합니다." }, 400);
        if (isInquiry(m.area)) {
          const first = m.year === "2025" && m.grade === "1" && /^3월/.test(m.examType);
          if (raw.length !== (first ? 20 : 25)) return json({ error: `${m.area}의 문항 수는 ${first ? 20 : 25}문항이어야 합니다.` }, 400);
          for (let i = 0; i < raw.length; i++) {
            const p = Number(raw[i]?.pts);
            if (first ? !Number.isInteger(p) : ![1.5, 2, 2.5].includes(p)) return json({ error: first ? `${i + 1}번 문항의 배점은 정수여야 합니다.` : `${i + 1}번 문항의 배점은 1.5, 2, 2.5 중 하나여야 합니다.` }, 400);
          }
        }
        const items: AnswerItem[] = [];
        let total = 0;
        for (let i = 0; i < raw.length; i++) {
          const ans = String(raw[i]?.ans ?? "").replace(/\s+/g, "");
          const pts = Number(raw[i]?.pts);
          if (!/^\d{1,3}(,\d{1,3})*$/.test(ans)) return json({ error: `${i + 1}번 문항의 정답이 올바르지 않습니다. 숫자를 입력하고, 복수 정답은 쉼표로 구분하여 주시기 바랍니다.` }, 400);
          if (!Number.isFinite(pts) || pts <= 0 || pts > 10 || Math.abs(pts * 10 - Math.round(pts * 10)) > 1e-6) return json({ error: `${i + 1}번 문항의 배점은 0.1점 단위로 0보다 크고 10점 이하여야 합니다.` }, 400);
          items.push({ ans, pts }); total += pts;
        }
        const maxScore = maxScoreForSubject(m.area);
        if (total > maxScore + 1e-6) return json({ error: `배점의 합계(${Math.round(total * 10) / 10}점)가 ${maxScore}점을 넘을 수 없습니다.` }, 400);
        const rec = { academic_year: m.year, school_grade: m.grade, exam_type: m.examType, area: m.area, variant, items, updated_at: new Date().toISOString() };
        const up = await db.from("answer_keys").upsert(rec, { onConflict: "academic_year,school_grade,exam_type,area,variant" }).select("id").single();
        if (up.error) return json({ error: "정답을 저장하지 못하였습니다. docs/database-schema.md와 db/schema.sql의 테이블 설정을 확인하여 주시기 바랍니다." }, 400);
        const rg = await regradeScores(db, m, variant, items);
        await audit("save_answer_key", `정답 저장: ${m.year}학년도 ${m.grade}학년 ${m.examType} / ${m.area}${variant ? ` / ${variant}` : ""} / ${items.length}문항, 배점 합계 ${Math.round(total * 10) / 10}점 / 재채점 ${rg.regraded}건(점수 변경 ${rg.changed}건)`);
        return json({ saved: true, regraded: rg.regraded, changed: rg.changed, total: Math.round(total * 10) / 10 });
      }
      case "auto_answer_key":
      case "auto_points": {
        const m: ExamMeta = { year: String(body.year ?? ""), grade: String(body.grade ?? ""), examType: String(body.examType ?? "").trim(), date: "", dateEnd: "", area: String(body.area ?? "").trim() };
        const variant = String(body.variant ?? "").trim().slice(0, 30);
        const chk = validateWritableSubject(`${m.year}학년도 고등학교 ${m.grade}학년 ${m.examType} / ${m.area}`, false);
        if (chk.error) return json({ error: chk.error }, 400);
        const isPts = body.action === "auto_points";
        const answers = isPts ? null : (Array.isArray(body.answers) ? body.answers.map((x: unknown) => String(x ?? "").trim()) : []);
        const points = isPts ? (Array.isArray(body.points) ? body.points.map((x: unknown) => Number(x)) : []) : null;
        const r = await autoKey(db, m, variant, answers, points);
        if (r.error) return json({ error: r.error }, 400);
        const issueBase = { y: m.year, g: m.grade, t: m.examType, a: m.area, v: variant };
        const whatKo = isPts ? "배점" : "정답";
        if (r.status === "conflict") await openIssue(db, { ...issueBase, k: "conflict", w: whatKo, d: r.diff ?? [], f: (isPts ? points! : answers!).join(",") });
        else await closeIssues(db, issueBase, whatKo);
        const what = isPts ? "배점" : "정답";
        const exam = `${m.year}학년도 ${m.grade}학년 ${m.examType} / ${m.area}${variant ? ` / ${variant}` : ""}`;
        const diffText = r.diff && r.diff.length ? `(다른 문항: ${r.diff.slice(0, 8).map(n => `${n}번`).join(", ")}${r.diff.length > 8 ? ` 등 ${r.diff.length}개` : ""})` : "";
        const note: Record<string, string> = {
          saved: `${what}을 파일에서 자동으로 읽어 반영하였습니다. 정답과 배점이 모두 갖추어져 사용할 수 있습니다.`,
          draft: `${what}을 파일에서 자동으로 읽어 반영하였습니다. 배점 또는 일부 정답이 등록되지 않아 편집 대기 상태입니다.`,
          points_only: `${what}을 파일에서 자동으로 읽어 반영하였습니다. 정답이 등록되지 않아 편집 대기 상태입니다.`,
          same: `${what}을 파일에서 읽었으나 이미 같은 내용이 등록되어 있어 변경하지 않았습니다.`,
          conflict: `${what}을 파일에서 읽었으나 이미 등록된 내용과 달라 변경하지 않았으며, 점검 항목 항목에 등록하였습니다.${diffText}`,
        };
        if (r.status === "saved") {
          const completed = await findAnswerKey(db, m, variant);
          if (completed) await regradeScores(db, m, variant, completed.items);
        }
        if (r.status !== "same") await audit(isPts ? "auto_points" : "auto_answer_key", `${exam}: ${note[r.status ?? ""] ?? what}`); // 변경이 없었던 경우는 기록하지 않는다.
        return json({ status: r.status, diff: r.diff ?? [] });
      }
      case "log_auto_failure": {
        const clip = (v: unknown, n: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
        const exam = `${clip(body.year, 4)}학년도 ${clip(body.grade, 1)}학년 ${clip(body.examType, 40)} / ${clip(body.area, 20)}${clip(body.variant, 30) ? ` / ${clip(body.variant, 30)}` : ""}`;
        const what = body.what === "배점" ? "배점" : "정답";
        await audit("auto_read_failed", `${exam}: ${what}을 파일에서 자동으로 반영하지 못하였습니다. 사유: ${clip(body.reason, 200)}`);
        const fy = clip(body.year, 4), fg = clip(body.grade, 1), ft = clip(body.examType, 40), fa = clip(body.area, 20);
        if (fy && fg && ft && fa && !NET_ERR.test(String(body.reason ?? ""))) await openIssue(db, { k: "readfail", y: fy, g: fg, t: ft, a: fa, v: clip(body.variant, 30), w: what, r: clip(body.reason, 160) });
        return json({ success: true });
      }
      case "rename_exam_type": {
        const y = String(body.year ?? ""), g = String(body.grade ?? ""), from = String(body.from ?? ""), to = String(body.to ?? "");
        if (!/^20\d{2}$/.test(y) || !["1", "2", "3"].includes(g) || !has(TYPE_CODES, from) || !has(TYPE_CODES, to) || from === to) return json({ error: "변경할 시험 명칭이 올바르지 않습니다." }, 400);
        const fc = TYPE_CODES[from], tc = TYPE_CODES[to];
        if (examTypeFits(y, g, fc) || !examTypeFits(y, g, tc) || (g !== "3" && !LOWER_GRADE_CODES.includes(tc))) return json({ error: EXAM_NAME_RULE }, 400);
        const ak = await db.from("answer_keys").select("id,area,variant").eq("academic_year", y).eq("school_grade", g).eq("exam_type", from);
        const tk = await db.from("answer_keys").select("area,variant").eq("academic_year", y).eq("school_grade", g).eq("exam_type", to);
        if (ak.error || tk.error) return json({ error: "기존 정답을 확인하지 못하였습니다." }, 500);
        const clash = (ak.data ?? []).filter((a: any) => (tk.data ?? []).some((b: any) => b.area === a.area && String(b.variant ?? "") === String(a.variant ?? "")));
        if (clash.length) return json({ error: `변경하려는 명칭(${to})으로 이미 등록된 정답이 있어 합칠 수 없습니다. (${[...new Set(clash.map((c: any) => c.area))].join(", ")})` }, 400);
        const oldPrefix = `${y}학년도 고등학교 ${g}학년 ${from}`, newPrefix = `${y}학년도 고등학교 ${g}학년 ${to}`;
        // 등급 기준은 같은 이름이 이미 있으면 합치지 않는다.
        const cutRows = await fetchAll((a, b) => db.from("grade_cutoffs").select("id,subject").like("subject", `${oldPrefix} %`).order("id").range(a, b));
        if (cutRows.error) return json({ error: "등급 기준을 확인하지 못하였습니다." }, 500);
        const cutSubjects = [...new Set((cutRows.data ?? []).map((r: any) => String(r.subject)))].filter(s => s.startsWith(oldPrefix + " "));
        for (const s of cutSubjects) {
          const ex = await db.from("grade_cutoffs").select("id").eq("subject", newPrefix + s.slice(oldPrefix.length)).limit(1);
          if (!ex.error && (ex.data ?? []).length) return json({ error: "변경하려는 명칭으로 이미 등록된 등급 기준이 있어 합칠 수 없습니다." }, 400);
        }
        let keys = 0, scoresN = 0, cuts = 0;
        if ((ak.data ?? []).length) {
          const u = await db.from("answer_keys").update({ exam_type: to }).eq("academic_year", y).eq("school_grade", g).eq("exam_type", from);
          if (u.error) return json({ error: "정답의 시험 명칭을 변경하지 못하였습니다." }, 400);
          keys = (ak.data ?? []).length;
        }
        for (const [table, subjects] of [["scores", null], ["grade_cutoffs", cutSubjects]] as [string, string[] | null][]) {
          let list = subjects;
          if (!list) {
            const rows = await fetchAll((a, b) => db.from(table).select("id,subject").like("subject", `${oldPrefix} %`).order("id").range(a, b));
            if (rows.error) return json({ error: "성적을 확인하지 못하였습니다." }, 500);
            list = [...new Set((rows.data ?? []).map((r: any) => String(r.subject)))].filter(s => s.startsWith(oldPrefix + " "));
          }
          for (const s of list) {
            const u = await db.from(table).update({ subject: newPrefix + s.slice(oldPrefix.length) }).eq("subject", s).select("id");
            if (u.error) return json({ error: `${table === "scores" ? "성적" : "등급 기준"}의 시험 명칭을 변경하지 못하였습니다. 같은 이름의 자료가 이미 있는지 확인하여 주시기 바랍니다.` }, 400);
            if (table === "scores") scoresN += (u.data ?? []).length; else cuts += (u.data ?? []).length;
          }
        }
        // 파일 이동 (이미 옮긴 파일은 다시 옮기지 않으므로 중간에 실패해도 다시 실행할 수 있다.)
        const oldM = String(from.match(/^(\d+)월/)?.[1] ?? "3").padStart(2, "0"), newM = String(to.match(/^(\d+)월/)?.[1] ?? "3").padStart(2, "0");
        const listed = await listExamFiles(db);
        let moved = 0, failed = 0;
        const oldPaths: string[] = [];
        for (const f of listed.files) {
          const bits = String(f.path).split("/");
          const gp = bits.length === 3 ? parseGroup(bits[0]) : null;
          if (!gp || gp.year !== y || gp.grade !== g || gp.typeCode !== fc) continue;
          const ng = bits[0].replace(`-m${oldM}-t${fc}-`, `-m${newM}-t${tc}-`);
          if (ng === bits[0]) continue;
          const mv = await db.storage.from(BUCKET).move(f.path, [ng, bits[1], bits[2]].join("/"));
          if (mv.error) failed++; else { moved++; oldPaths.push(String(f.path)); }
        }
        if (oldPaths.length) { try { await db.from("admin_audit_log").delete().eq("action", "file_checked").in("summary", oldPaths); } catch { /* 무시 */ } }
        try {
          const pend = await db.from("admin_audit_log").select("id,summary").eq("action", "pending_issue").limit(500);
          const ids = (pend.data ?? []).filter((r: any) => { try { const p = JSON.parse(r.summary); return p.y === y && p.g === g && p.t === from; } catch { return false; } }).map((r: any) => r.id);
          if (ids.length) await db.from("admin_audit_log").delete().in("id", ids);
        } catch { /* 무시 */ }
        await audit("rename_exam_type", `시험 명칭 변경: ${oldPrefix} → ${to} (파일 ${moved}건, 정답 ${keys}건, 성적 ${scoresN}건, 등급 기준 ${cuts}건${failed ? `, 이동하지 못한 파일 ${failed}건` : ""})`);
        return json({ success: true, files: moved, keys, scores: scoresN, cuts, failed });
      }
      case "file_check_state": {
        const ver = /^p[0-9a-z]{1,8}$/.test(String(body.ver ?? "")) ? String(body.ver) : "p0";
        const r = await fetchAll((a, b) => db.from("admin_audit_log").select("summary").eq("action", "file_checked").eq("admin_code", ver).order("id").range(a, b));
        return json({ paths: r.error ? [] : (r.data ?? []).map((x: any) => String(x.summary)) });
      }
      case "mark_files_checked": {
        const ver = /^p[0-9a-z]{1,8}$/.test(String(body.ver ?? "")) ? String(body.ver) : "p0";
        const paths = (Array.isArray(body.paths) ? body.paths : []).map((x: unknown) => String(x ?? "").slice(0, 300)).filter(Boolean).slice(0, 60);
        if (paths.length) {
          await db.from("admin_audit_log").delete().eq("action", "file_checked").eq("admin_code", ver).in("summary", paths);
          await db.from("admin_audit_log").insert(paths.map((p: string) => ({ admin_code: ver, admin_name: "시스템", action: "file_checked", summary: p })));
        }
        return json({ success: true });
      }
      case "answer_review_status": {
        const ver = /^review-[a-z0-9-]{1,16}$/.test(String(body.version ?? "")) ? String(body.version) : "review-1";
        const f = await db.from("admin_audit_log").select("id").eq("action", "answer_review").eq("admin_code", ver).limit(1);
        return json({ done: !f.error && (f.data ?? []).length > 0 });
      }
      case "answer_review_done": {
        const clip = (v: unknown, n: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
        const ver = /^review-[a-z0-9-]{1,16}$/.test(String(body.version ?? "")) ? String(body.version) : "review-1";
        const files = Math.max(0, Math.min(9999, Number(body.files) || 0));
        await db.from("admin_audit_log").insert({ admin_code: ver, admin_name: (adminDisplay || "관리자"), action: "answer_review", summary: `기존에 등록된 정답 및 해설, 문제지 파일 ${files}건을 ${ver === "review-manual" ? "다시" : "자동으로"} 점검하였습니다. ${clip(body.summary, 300)}` });
        return json({ success: true });
      }
      case "resolve_issue": {
        const id = String(body.id ?? ""), mode = String(body.mode ?? "");
        if (!/^is-[0-9a-f]{12}$/.test(id) || !["apply", "keep"].includes(mode)) return json({ error: "처리 방식이 올바르지 않습니다." }, 400);
        const row = await db.from("admin_audit_log").select("id,summary").eq("action", "pending_issue").eq("admin_code", id).maybeSingle();
        if (row.error || !row.data) return json({ error: "이미 처리되었거나 찾을 수 없는 항목입니다." }, 404);
        let p: any = null;
        try { p = JSON.parse(row.data.summary); } catch { /* 아래에서 처리 */ }
        if (!p) { await db.from("admin_audit_log").delete().eq("id", row.data.id); return json({ error: "항목 정보를 읽지 못하여 목록에서 제거하였습니다." }, 400); }
        const label = `${p.y}학년도 ${p.g}학년 ${p.t} / ${p.a}${p.v ? ` / ${p.v}` : ""} / ${p.w}`;
        if (mode === "keep") {
          await db.from("admin_audit_log").insert({ admin_code: id, admin_name: "시스템", action: "issue_kept", summary: String((p.k === "conflict" ? p.f : p.r) ?? "") });
          await db.from("admin_audit_log").delete().eq("id", row.data.id);
          await audit("resolve_issue", `점검 항목 처리: ${label} / ${p.k === "conflict" ? "기존 값 유지" : "확인 완료로 표시"}`);
          return json({ success: true });
        }
        if (p.k !== "conflict") return json({ error: "파일 값으로 변경할 수 없는 항목입니다." }, 400);
        const m: ExamMeta = { year: p.y, grade: p.g, examType: p.t, date: "", dateEnd: "", area: p.a };
        const cur = await db.from("answer_keys").select("id,items").eq("academic_year", m.year).eq("school_grade", m.grade).eq("exam_type", m.examType).eq("area", m.area).eq("variant", p.v ?? "").maybeSingle();
        if (cur.error || !cur.data || !Array.isArray(cur.data.items)) return json({ error: "기존 정답을 찾지 못하였습니다." }, 404);
        const f = String(p.f ?? "").split(",");
        const items = cur.data.items.map((it: any, i: number) => {
          const v = f[i];
          if (v === undefined || v === "") return it;
          if (p.w === "배점") { const n = Number(v); return { ans: it.ans, pts: Number.isFinite(n) && n > 0 && n <= 10 ? n : it.pts }; }
          return { ans: v, pts: it.pts };
        });
        const sum = Math.round(items.reduce((a: number, x: any) => a + (Number(x.pts) || 0), 0) * 10) / 10;
        if (sum > maxScoreForSubject(m.area) + 1e-6) return json({ error: `변경 후 배점의 합계(${sum}점)가 만점을 넘어 변경하지 못하였습니다.` }, 400);
        const up = await db.from("answer_keys").upsert({ academic_year: m.year, school_grade: m.grade, exam_type: m.examType, area: m.area, variant: p.v ?? "", items, updated_at: new Date().toISOString() }, { onConflict: "academic_year,school_grade,exam_type,area,variant" }).select("id").single();
        if (up.error) return json({ error: "정답을 저장하지 못하였습니다." }, 400);
        const complete = items.every((x: any) => Number(x.pts) > 0 && String(x.ans ?? "") !== "");
        const rg = complete ? await regradeScores(db, m, p.v ?? "", items as AnswerItem[]) : { regraded: 0, changed: 0 };
        await db.from("admin_audit_log").delete().eq("id", row.data.id);
        await audit("resolve_issue", `점검 항목 처리: ${label} / 파일 값으로 변경(다른 문항 ${(p.d ?? []).length}개)${complete ? ` / 재채점 ${rg.regraded}건(점수 변경 ${rg.changed}건)` : ""}`);
        return json({ success: true, regraded: rg.regraded, changed: rg.changed });
      }
      case "delete_answer_key": {
        const id = String(body.id ?? ""); if (!id) return json({ error: "정답 ID가 필요합니다." }, 400);
        const prev = await db.from("answer_keys").select("academic_year,school_grade,exam_type,area,variant").eq("id", id).maybeSingle();
        const r = await db.from("answer_keys").delete().eq("id", id).select("id").maybeSingle();
        if (r.error || !r.data) return json({ error: "정답을 삭제하지 못하였습니다." }, 400);
        await audit("delete_answer_key", prev.data ? `정답 삭제: ${prev.data.academic_year}학년도 ${prev.data.school_grade}학년 ${prev.data.exam_type} / ${prev.data.area}${prev.data.variant ? ` / ${prev.data.variant}` : ""}` : `정답 삭제: ${id}`);
        return json({ success: true });
      }
      case "set_publication": {
        const ids = Array.isArray(body.ids) ? body.ids.map((x: unknown) => String(x)).filter(Boolean) : [];
        if (ids.length < 1 || ids.length > 3000) return json({ error: "대상 성적은 1~3000건이어야 합니다." }, 400);
        const mode = String(body.mode ?? "");
        let when: string | null;
        if (mode === "now") when = new Date().toISOString();
        else if (mode === "hide") when = null;
        else if (mode === "at") {
          const t = new Date(String(body.at ?? ""));
          if (!Number.isFinite(t.getTime())) return json({ error: "예약 일시가 올바르지 않습니다." }, 400);
          if (t.getTime() <= Date.now()) return json({ error: "예약 일시는 현재 시각 이후여야 합니다." }, 400);
          when = t.toISOString();
        } else return json({ error: "공개 방식이 올바르지 않습니다." }, 400);
        for (const part of chunk(ids, 200)) {
          const r = await db.from("scores").update({ published_at: when }).in("id", part);
          if (r.error) return json({ error: "공개 설정을 저장하지 못하였습니다." }, 400);
        }
        const label = mode === "now" ? "즉시 공개" : mode === "hide" ? "비공개 전환" : `예약 공개(${new Date(String(when)).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", hour12: false })})`;
        await audit("set_publication", `성적 공개 설정: ${label} / ${ids.length}건${body.label ? ` / ${String(body.label).slice(0, 120)}` : ""}`);
        return json({ updated: ids.length, published_at: when });
      }
      default: return json({ error: "지원하지 않는 작업입니다." }, 400);
    }
  } catch (e) {
    console.error("admin-management error", e);
    return json({ error: "요청을 처리하지 못하였습니다." }, 500);
  }
  }
};
