import { fetchAll } from "./audit";
export const normalizeSubject = (v: unknown) => String(v ?? "").replace(/\s+/g, "").toLowerCase();
export const subjectArea = (v: unknown) => {
  const s = String(v ?? "");
  return s.split(/\s*[\/\u00b7]\s*/).pop()?.trim() ?? s.trim();
};
export const isEnglish = (v: unknown) => ["영어영역", "english"].includes(normalizeSubject(subjectArea(v)));
export const isInquiry = (v: unknown) => ["사회탐구영역", "과학탐구영역"].includes(normalizeSubject(subjectArea(v)));
export const absoluteGrade = (score: number, english: boolean) => {
  const cuts = english ? [90,80,70,60,50,40,30,20] : [40,35,30,25,20,15,10,5];
  const found = cuts.findIndex(c => score >= c);
  return found < 0 ? 9 : found + 1;
};
export const validScore = (v: number, max: number) => Number.isFinite(v) && v >= 0 && v <= max && Math.abs(v * 10 - Math.round(v * 10)) < 1e-6;
export const maxScoreForSubject = (subject: unknown) => isInquiry(subject) ? 50 : 100;

// ---------------------------------------------------------------------------
// 시험 정보 (학년도, 학년, 시험 종류, 응시 일자, 영역) 처리
// ---------------------------------------------------------------------------
// 실제 Cloudflare R2 버킷 이름입니다. 파일 저장소는 R2_BUCKET 바인딩으로 고정되어 있습니다.
export const TYPE_CODES: Record<string, string> = {"3월 전국연합학력평가":"3n","4월 전국연합학력평가":"4n","5월 전국연합학력평가":"5n","6월 대학수학능력시험 모의평가":"6m","6월 전국연합학력평가":"6n","7월 전국연합학력평가":"7n","9월 대학수학능력시험 모의평가":"9m","9월 전국연합학력평가":"9n","10월 전국연합학력평가":"10n","11월 전국연합학력평가":"11n","11월 대학수학능력시험":"11s"};
export const TYPE_LABELS: Record<string, string> = Object.fromEntries(Object.entries(TYPE_CODES).map(([k, v]) => [v, k]));
export const LOWER_GRADE_CODES = ["3n", "6n", "9n", "10n", "11n"];
// 시험 명칭: 2024학년도부터 고3은 5월, 고1과 고2는 10월 전국연합학력평가이며, 그 이전 학년도는 고3 4월, 고1과 고2 11월 전국연합학력평가이다.
export const examTypeFits = (year: string, grade: string, code: string): boolean => {
  const y = Number(year);
  if (code === "4n") return grade === "3" && y < 2024;
  if (code === "5n") return grade === "3" && y >= 2024;
  if (code === "10n") return grade === "3" ? true : y >= 2024;
  if (code === "11n") return grade !== "3" && y < 2024;
  return true;
};
export const EXAM_NAME_RULE = "해당 학년도에 사용하지 않는 시험 명칭입니다. 2024학년도부터 고등학교 3학년은 5월, 고등학교 1학년과 2학년은 10월 전국연합학력평가로 등록하며, 2023학년도까지는 고등학교 3학년은 4월, 고등학교 1학년과 2학년은 11월 전국연합학력평가로 등록합니다.";
export const AREA_LABELS: Record<string, string> = { korean: "국어 영역", math: "수학 영역", english: "영어 영역", social: "사회탐구 영역", science: "과학탐구 영역" };
export const AREA_CODES: Record<string, string> = Object.fromEntries(Object.entries(AREA_LABELS).map(([k, v]) => [v, k]));
export const AREA_LABELS_LEGACY: Record<string, string> = { ...AREA_LABELS, inquiry: "탐구", "all-subjects": "전체 과목" };
export const CATEGORY_LABELS: Record<string, string> = { paper: "문제지", answer: "정답 및 해설", audio: "듣기평가 음원", other: "기타 자료" };
export const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

export type ExamMeta = { year: string; grade: string; examType: string; date: string; dateEnd: string; area: string };

// 저장된 과목 문자열("2025학년도 고등학교 1학년 3월 전국연합학력평가 (응시일 2025-03-01) / 국어 영역")을 분해한다.
export const parseSubject = (v: unknown): ExamMeta | null => {
  const raw = String(v ?? "").trim();
  let m = raw.match(/^(\d{4})학년도\s+고등학교\s*([123])학년\s+(.+?)(?:\s*\(응시일\s*(\d{4}-\d{2}-\d{2})(?:\s*~\s*(\d{4}-\d{2}-\d{2}))?\))?\s+[\/\u00b7]\s+(.+)$/);
  if (m) return { year: m[1], grade: m[2], examType: m[3].trim(), date: m[4] ?? "", dateEnd: m[5] ?? "", area: m[6].trim() };
  m = raw.match(/^(\d{4})학년도\s+(.+?)(?:\s*\(응시일\s*(\d{4}-\d{2}-\d{2})(?:\s*~\s*(\d{4}-\d{2}-\d{2}))?\))?\s+[\/\u00b7]\s+(.+)$/);
  if (m) return { year: m[1], grade: "", examType: m[2].trim(), date: m[3] ?? "", dateEnd: m[4] ?? "", area: m[5].trim() };
  return null;
};
// 시험, 영역을 식별하는 키(응시 일자 제외). 등급 기준과 시험 자료는 이 키 단위로 한 번만 등록하여 모든 응시 회차가 공유한다.
export const examKey = (subject: unknown) => {
  const m = parseSubject(subject);
  return m ? `${m.year}|${m.grade}|${m.examType}|${m.area}` : `raw|${String(subject ?? "")}`;
};
// 응시 회차 판정: 같은 시험(학년도, 학년, 시험 종류)이면서 같은 영역의 응시 일자를 가까운 순으로 묶는다.
// 한 회차의 처음 응시 일자로부터 7일 이내에 응시한 성적은 응시 일자가 달라도 같은 회차로 합쳐서, 석차와 응시 인원, 평균을 산출한다.
export const DAY_MS = 86400000;
export const SITTING_SPAN_DAYS = 7;
export const dayNum = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) ? Date.parse(d + "T00:00:00Z") / DAY_MS : NaN;
export const examOnlyKey = (m: ExamMeta) => `${m.year}|${m.grade}|${m.examType}`;
// 관리자가 직접 입력한 전국 통계(전국 평균, 표준편차, 응시자 수). 표가 아직 없거나 오류가 나도 빈 목록으로 처리하여 다른 기능에 영향을 주지 않는다.
export const nationalKey = (y: unknown, g: unknown, e: unknown, a: unknown) => `${y}|${g}|${e}|${a}`;
export async function loadNational(db: any): Promise<any[]> {
  try {
    const r = await fetchAll((a, b) => db.select("national_stats", "academic_year,school_grade,exam_type,area,mean,stdev,participants", { range: [a, b], order: [["id", "asc"]] }));
    return r.error ? [] : (r.data ?? []);
  } catch { return []; }
}
// 웹 페이지의 HTML을 줄 단위 글자로 바꾼다. (등급 표를 읽기 위한 용도)
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(tr|p|div|li|h[1-6]|table|section|article|dd|dt)>/gi, "\n")
    .replace(/<\/(td|th)>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"')
    .split("\n").map(l => l.replace(/[ \t\u00a0]+/g, " ").trim()).filter(Boolean).join("\n");
}
export const CUTOFF_HOST = /(^|\.)(megastudy\.net|ebsi\.co\.kr)$/i;

export async function loadCutoffExtras(db: any): Promise<Record<string, Record<string, { std?: number | null; pct?: number | null; cum?: number | null }>>> {
  try {
    const r = await fetchAll((a, b) => db.select("admin_audit_log", "admin_code,summary", { where: [["eq", "action", "cutoff_extra"]], range: [a, b], order: [["id", "asc"]] }));
    if (r.error) return {};
    const out: Record<string, any> = {};
    for (const row of r.data ?? []) {
      try { out[String(row.admin_code)] = JSON.parse(String(row.summary)); } catch { /* ignore */ }
    }
    return out;
  } catch { return {}; }
}
export function estimateFromCutoffs(score: number, subjectCuts: any[], extraMap: any) {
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

export function sittingResolver(subjects: unknown[]) {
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
export const sameSitting = (a: unknown, b: unknown) => {
  const x = parseSubject(a), y = parseSubject(b);
  if (!x || !y) return String(a) === String(b);
  if (examOnlyKey(x) !== examOnlyKey(y) || x.area !== y.area) return false;
  const dx = dayNum(x.date), dy = dayNum(y.date);
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return x.date === y.date;
  return Math.abs(dx - dy) <= SITTING_SPAN_DAYS;
};
// 구조화 컬럼 우선 읽기: 행에 구조화 값이 있으면 그것을 쓰고, 비어 있을 때만 subject 문자열을 파싱한다.
export const rowMeta = (row: any): ExamMeta | null => {
  if (row && typeof row === "object" && row.academic_year != null && String(row.academic_year) !== "" && row.exam_type && row.area) {
    return { year: String(row.academic_year), grade: row.school_grade == null ? "" : String(row.school_grade), examType: String(row.exam_type), date: row.exam_date ? String(row.exam_date).slice(0, 10) : "", dateEnd: "", area: String(row.area) };
  }
  return parseSubject(row?.subject);
};
// 구조화 컬럼이 비어 있어 백필이 필요한 행인지 판정한다. (등급 기준은 응시일이 없는 것이 정상)
export const metaColumnsMissing = (row: any, requireDate = true): boolean => {
  if (!row || row.academic_year == null || String(row.academic_year) === "" || row.school_grade == null || String(row.school_grade) === "" || !row.exam_type || !row.area) return true;
  if (requireDate && !row.exam_date) return true;
  return false;
};
export const examKeyOfRow = (row: any) => {
  const m = rowMeta(row);
  return m ? `${m.year}|${m.grade}|${m.examType}|${m.area}` : `raw|${String(row?.subject ?? "")}`;
};
export function sittingResolverRows(rows: any[]) {
  const dates = new Map<string, Set<number>>();
  for (const row of rows) {
    const m = rowMeta(row); if (!m) continue;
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
  return (row: any) => {
    const m = rowMeta(row);
    if (!m) return `raw|${String(row?.subject ?? "")}`;
    const n = dayNum(m.date);
    const st = Number.isFinite(n) ? starts.get(`${examOnlyKey(m)}|${m.area}`)?.get(n) : undefined;
    return `${examOnlyKey(m)}|${st === undefined ? "" : st}|${m.area}`;
  };
}
export const metaColumns = (m: ExamMeta) => ({ academic_year: m.year, school_grade: m.grade, exam_type: m.examType, exam_date: m.date || null, area: m.area });
// 저장 시 요구되는 시험 정보 검증
export const validateWritableSubject = (subject: unknown, requireDate = true): { meta?: ExamMeta; error?: string } => {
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

