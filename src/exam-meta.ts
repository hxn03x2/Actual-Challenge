import { fetchAll } from "./audit";
export const normalizeArea = (v: unknown) => String(v ?? "").replace(/\s+/g, "").toLowerCase();
export const isEnglish = (v: unknown) => ["영어영역", "english"].includes(normalizeArea(v));
export const isInquiry = (v: unknown) => ["사회탐구영역", "과학탐구영역"].includes(normalizeArea(v));
export const absoluteGrade = (score: number, english: boolean) => {
  const cuts = english ? [90,80,70,60,50,40,30,20] : [40,35,30,25,20,15,10,5];
  const found = cuts.findIndex(c => score >= c);
  return found < 0 ? 9 : found + 1;
};
export const validScore = (v: number, max: number) => Number.isFinite(v) && v >= 0 && v <= max && Math.abs(v * 10 - Math.round(v * 10)) < 1e-6;
export const maxScoreForArea = (area: unknown) => isInquiry(area) ? 50 : 100;

// ---------------------------------------------------------------------------
// 시험 정보 (학년도, 학년, 시험 종류, 응시 일자, 영역) 처리
// ---------------------------------------------------------------------------
// 실제 Cloudflare R2 버킷 이름입니다. 파일 저장소는 R2_BUCKET 바인딩으로 고정되어 있습니다.
export const TYPE_CODES: Record<string, string> = {"3월 전국연합학력평가":"3n","4월 전국연합학력평가":"4n","5월 전국연합학력평가":"5n","6월 대학수학능력시험 모의평가":"6m","6월 전국연합학력평가":"6n","7월 전국연합학력평가":"7n","8월 대학수학능력시험 모의평가":"8m","8월 전국연합학력평가":"8n","9월 대학수학능력시험 모의평가":"9m","9월 전국연합학력평가":"9n","10월 전국연합학력평가":"10n","11월 전국연합학력평가":"11n","11월 대학수학능력시험":"11s"};
export const TYPE_LABELS: Record<string, string> = Object.fromEntries(Object.entries(TYPE_CODES).map(([k, v]) => [v, k]));
export const LOWER_GRADE_CODES = ["3n", "6n", "8n", "9n", "10n", "11n"];
// 시험 명칭은 시행 연도에 따라 달라진다.
// 전국연합학력평가는 학년도와 시행 연도가 같고, 대학수학능력시험 모의평가와
// 대학수학능력시험은 학년도가 시행 연도보다 한 해 앞선다.
// 2023년까지 시행: 고등학교 3학년은 4월, 고등학교 1학년과 2학년은 11월 전국연합학력평가이다.
// 2024년부터 시행: 고등학교 3학년은 5월, 고등학교 1학년과 2학년은 10월 전국연합학력평가이다.
// 2027년부터 시행: 9월 시험이 8월로 앞당겨져 고등학교 1학년과 2학년은 8월 전국연합학력평가,
// 고등학교 3학년은 8월 대학수학능력시험 모의평가이다. 따라서 전국연합학력평가는
// 2026학년도까지 9월, 2027학년도부터 8월이고, 모의평가는 2027학년도(2026년 시행)까지
// 9월, 2028학년도(2027년 시행)부터 8월 명칭을 사용한다.
// 시행 일자가 연기되어 실시월이 달라진 해에도 명칭은 그대로 유지되었다.
export const examTypeFits = (year: string, grade: string, code: string): boolean => {
  const y = Number(year);
  if (code === "4n") return grade === "3" && y < 2024;
  if (code === "5n") return grade === "3" && y >= 2024;
  if (code === "10n") return grade === "3" ? true : y >= 2024;
  if (code === "11n") return grade !== "3" && y < 2024;
  if (code === "8n") return y >= 2027;
  if (code === "9n") return y <= 2026;
  if (code === "8m") return y >= 2028;
  if (code === "9m") return y <= 2027;
  return true;
};
export const EXAM_NAME_RULE = "해당 학년도에 사용하지 않는 시험 명칭입니다. 2023학년도까지는 고등학교 3학년은 4월, 고등학교 1학년과 2학년은 11월 전국연합학력평가로 등록하고, 2024학년도부터는 고등학교 3학년은 5월, 고등학교 1학년과 2학년은 10월 전국연합학력평가로 등록합니다. 9월 전국연합학력평가는 2026학년도까지, 9월 대학수학능력시험 모의평가는 2027학년도까지 사용하고, 8월 전국연합학력평가는 2027학년도부터, 8월 대학수학능력시험 모의평가는 2028학년도부터 등록합니다.";
export const AREA_LABELS: Record<string, string> = { korean: "국어 영역", math: "수학 영역", english: "영어 영역", social: "사회탐구 영역", science: "과학탐구 영역" };
export const AREA_CODES: Record<string, string> = Object.fromEntries(Object.entries(AREA_LABELS).map(([k, v]) => [v, k]));
export const CUTOFF_VARIANTS: Record<string, string[]> = { "국어 영역": ["화법과 작문", "언어와 매체"], "수학 영역": ["확률과 통계", "미적분", "기하"] };
// 등급 기준 표에는 선택과목 열이 아직 없어, 고등학교 3학년 국어 및 수학의 선택과목은
// 영역 값에 "국어 영역(화법과 작문)" 형식으로 함께 저장합니다. 화면과 응답에서는
// 영역과 선택과목을 분리하여 표시하므로 저장 형식이 그대로 노출되지 않습니다.
// 고등학교 1학년과 2학년의 기존 영역별 기준은 종전 영역 값 그대로 유지합니다.
export const parseCutoffArea = (area: unknown): { area: string; variant: string } => {
  const raw = String(area ?? "").trim();
  const m = raw.match(/^(국어 영역|수학 영역)\((.+)\)$/);
  if (m && CUTOFF_VARIANTS[m[1]].includes(m[2])) return { area: m[1], variant: m[2] };
  return { area: raw, variant: "" };
};
export const encodeCutoffArea = (area: string, variant: string) => variant ? `${area}(${variant})` : area;
export const normalizeCutoffRow = (row: any) => {
  if (!row || typeof row !== "object") return row;
  const parsed = parseCutoffArea(row.area);
  return { ...row, area: parsed.area, variant: String(row.variant ?? parsed.variant ?? "") };
};
export const cutoffVariantRequired = (year: unknown, grade: unknown, area: unknown) =>
  has(CUTOFF_VARIANTS, String(area ?? "")) && String(grade) === "3" && Number(year) >= 2022 && Number(year) <= 2027;
export const AREA_LABELS_LEGACY: Record<string, string> = { ...AREA_LABELS, inquiry: "탐구" };
// 옛 파일 경로의 전체 과목 영역 코드(all-로 시작)도 기존 표시명으로 보여 준다.
export const legacyAreaLabel = (code: string) => AREA_LABELS_LEGACY[code] ?? (code.startsWith("all-") ? "전체 과목" : code);
export const CATEGORY_LABELS: Record<string, string> = { paper: "문제지", answer: "정답 및 해설", audio: "듣기평가 음원", other: "기타 자료" };
export const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

export type ExamMeta = { year: string; grade: string; examType: string; date: string; dateEnd: string; area: string; variant?: string };

// 구조화 필드(academic_year, school_grade, exam_type, exam_date, area)를 시험 정보로 바꾼다.
// 저장 API 입력과 데이터베이스 행이 같은 필드명을 사용한다.
export const metaFromFields = (src: any): ExamMeta => {
  const rawDate = src?.exam_date == null ? "" : String(src.exam_date).trim();
  const dates = rawDate.match(/\d{4}-\d{2}-\d{2}/g) ?? [];
  return {
    year: src?.academic_year == null ? "" : String(src.academic_year).trim(),
    grade: src?.school_grade == null ? "" : String(src.school_grade).trim(),
    examType: String(src?.exam_type ?? "").trim(),
    date: dates[0] ?? rawDate.slice(0, 10),
    dateEnd: dates.length > 1 && dates[1] !== dates[0] ? dates[1] : "",
    area: parseCutoffArea(src?.area).area,
    variant: String(src?.variant ?? parseCutoffArea(src?.area).variant ?? "").trim(),
  };
};
// 표시 문자열은 구조화 필드에서 생성한다. 기존 표시 형식과 동일하다.
// 예: "2025학년도 고등학교 1학년 3월 전국연합학력평가 (응시일 2025-03-01) / 국어 영역"
export const displayLabel = (m: ExamMeta | null): string => {
  if (!m || !m.year || !m.examType || !m.area) return "기타 시험";
  const title = m.grade ? `${m.year}학년도 고등학교 ${m.grade}학년 ${m.examType}` : `${m.year}학년도 ${m.examType}`;
  const span = m.date ? `${m.date}${m.dateEnd && m.dateEnd !== m.date ? ` ~ ${m.dateEnd}` : ""}` : "";
  return `${title}${span ? ` (응시일 ${span})` : ""} / ${m.area}${m.variant ? ` / ${m.variant}` : ""}`;
};
export const displayLabelOfRow = (row: any): string => {
  const m = rowMeta(row);
  if (m) return displayLabel(m);
  const area = String(row?.area ?? "").trim();
  return area ? `기타 시험 / ${area}` : "기타 시험";
};
// 시험, 영역을 식별하는 키(응시 일자 제외). 등급 기준과 시험 자료는 이 키 단위로 한 번만 등록하여 모든 응시 회차가 공유한다.
export const examKey = (m: ExamMeta) => `${m.year}|${m.grade}|${m.examType}|${m.area}${m.variant ? `|${m.variant}` : ""}`;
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

export async function loadCutoffExtras(db: any): Promise<Record<string, Record<string, { std?: number | null; cum?: number | null }>>> {
  try {
    const r = await fetchAll((a, b) => db.select("admin_audit_log", "admin_code,summary", { where: [["eq", "action", "cutoff_extra"]], range: [a, b], order: [["id", "asc"]] }));
    if (r.error) return {};
    const out: Record<string, any> = {};
    for (const row of r.data ?? []) {
      try { const parsed = JSON.parse(String(row.summary)); for (const grade of Object.values(parsed ?? {})) if (grade && typeof grade === "object") delete (grade as any).pct; out[String(row.admin_code)] = parsed; } catch { /* ignore */ }
    }
    return out;
  } catch { return {}; }
}
export function estimateFromCutoffs(score: number, areaCuts: any[], extraMap: any) {
  if (!areaCuts.length || !extraMap) return { est_std: null, est_cum: null };
  const pts = areaCuts
    .map((c: any) => {
      const ex = extraMap[String(c.grade)] ?? {};
      return { g: Number(c.grade), min: Number(c.min_score), std: ex.std != null ? Number(ex.std) : null, cum: ex.cum != null ? Number(ex.cum) : null };
    })
    .sort((a: any, b: any) => b.min - a.min);
  const pick = (key: "std" | "cum") => {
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
  return { est_std: pick("std"), est_cum: pick("cum") };
}

// 같은 시험, 영역이면서 응시 일자가 7일 이내이면 같은 응시 회차로 본다. (성적 중복 판정)
export const sameSitting = (x: ExamMeta | null, y: ExamMeta | null) => {
  if (!x || !y) return false;
  if (examOnlyKey(x) !== examOnlyKey(y) || x.area !== y.area) return false;
  const dx = dayNum(x.date), dy = dayNum(y.date);
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return x.date === y.date;
  return Math.abs(dx - dy) <= SITTING_SPAN_DAYS;
};
// 구조화 컬럼만 읽는다. 학년도, 시험 종류, 영역 중 하나라도 비어 있으면 시험 정보를 확정할 수 없는 행으로 본다.
// (학년은 없는 행도 있을 수 있어 필수로 보지 않는다. 누락 판정은 metaColumnsMissing이 따로 한다.)
export const rowMeta = (row: any): ExamMeta | null => {
  if (row && typeof row === "object" && row.academic_year != null && String(row.academic_year) !== "" && row.exam_type && row.area) {
    return metaFromFields(row);
  }
  return null;
};
// 구조화 컬럼이 비어 있어 수동 확인이 필요한 행인지 판정한다. (등급 기준은 응시일이 없는 것이 정상)
export const metaColumnsMissing = (row: any, requireDate = true): boolean => {
  if (!row || row.academic_year == null || String(row.academic_year) === "" || row.school_grade == null || String(row.school_grade) === "" || !row.exam_type || !row.area) return true;
  if (requireDate && !row.exam_date) return true;
  return false;
};
export const examKeyOfRow = (row: any) => {
  const m = rowMeta(row);
  return m ? examKey(m) : `raw|${String(row?.id ?? "")}`;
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
    if (!m) return `raw|${String(row?.id ?? "")}`;
    const n = dayNum(m.date);
    const st = Number.isFinite(n) ? starts.get(`${examOnlyKey(m)}|${m.area}`)?.get(n) : undefined;
    return `${examOnlyKey(m)}|${st === undefined ? "" : st}|${m.area}`;
  };
}
export const metaColumns = (m: ExamMeta) => ({ academic_year: m.year, school_grade: m.grade, exam_type: m.examType, exam_date: m.date || null, area: m.area });
// 저장 시 요구되는 시험 정보 검증 (구조화 필드 입력)
export const validateWritableMeta = (m: ExamMeta, requireDate = true, allowLegacyName = false): { meta?: ExamMeta; error?: string } => {
  if (!m || !/^20\d{2}$/.test(m.year) || !["1", "2", "3"].includes(m.grade) || !has(TYPE_CODES, m.examType)) {
    return { error: "시험 정보의 형식이 올바르지 않습니다. 학년도, 학년, 시험 종류, 응시 일자, 영역을 확인하여 주시기 바랍니다." };
  }
  if (["1", "2"].includes(m.grade) && !LOWER_GRADE_CODES.includes(TYPE_CODES[m.examType])) return { error: "고등학교 1, 2학년에서 시행하지 않는 시험 종류입니다." };
  if (!allowLegacyName && !examTypeFits(m.year, m.grade, TYPE_CODES[m.examType])) return { error: EXAM_NAME_RULE };
  if (requireDate && !/^\d{4}-\d{2}-\d{2}$/.test(m.date)) return { error: "응시 일자를 입력하여 주시기 바랍니다." };
  if (m.dateEnd) return { error: "응시 일자는 하루만 입력할 수 있습니다. 영역마다 실제 응시한 날짜를 입력하여 주시기 바랍니다." };
  if (!requireDate && (m.date || m.dateEnd)) return { error: "등급 기준은 응시 일자 없이 시험, 영역 단위로 등록하여야 합니다." };
  if (!Object.values(AREA_LABELS).includes(m.area)) return { error: "영역이 올바르지 않습니다." };
  return { meta: m };
};
