import { enc } from "./http";
import { has, ExamMeta, examKey, metaColumns } from "./exam-meta";
import { fetchAll, chunk } from "./audit";
// ---------------------------------------------------------------------------
// 정답 및 배점 / 정답 채점
// ---------------------------------------------------------------------------
export type AnswerItem = { ans: string; pts: number };
export async function findAnswerKey(db: any, m: ExamMeta, variant: string): Promise<{ id: any; variant: string; items: AnswerItem[] } | null> {
  const r = await db.select("answer_keys", "id,variant,items", { where: [["eq", "academic_year", m.year], ["eq", "school_grade", m.grade], ["eq", "exam_type", m.examType], ["eq", "area", m.area], ["eq", "variant", variant]], single: "maybe" });
  if (r.error || !r.data || !Array.isArray(r.data.items)) return null;
  if (!r.data.items.every((x: any) => Number(x?.pts) > 0 && String(x?.ans ?? "") !== "")) return null; // 배점이 등록되지 않은 편집 대기 정답은 채점에 사용하지 않는다.
  return { id: r.data.id, variant: String(r.data.variant ?? ""), items: r.data.items as AnswerItem[] };
}
// 정답 및 해설 PDF, 문제지 PDF에서 읽은 값을 정답 정보에 합쳐 저장한다. (정답과 배점 중 한쪽만 있으면 편집 대기 상태가 된다.)
export const AUTO_N: Record<string, number> = { "국어 영역": 45, "수학 영역": 30, "영어 영역": 45 };
export const INQ_AREAS = ["사회탐구 영역", "과학탐구 영역"];
// 탐구 영역은 고등학교 1, 2학년의 단일 시험(통합사회, 통합과학)만 자동으로 저장하며, 만점은 50점이다.
export const autoCount = (m: ExamMeta): number => {
  if (INQ_AREAS.includes(m.area)) return ["1", "2"].includes(m.grade) ? (m.year === "2025" && m.grade === "1" && /^3월/.test(m.examType) ? 20 : 25) : 0;
  return AUTO_N[m.area] ?? 0;
};
// 선택과목이 있는 시험: 2022학년도부터 2026학년도까지 고등학교 3학년의 국어, 수학 (1, 2학년은 선택과목이 없다.)
export const VARIANT_LIST: Record<string, string[]> = { "국어 영역": ["화법과 작문", "언어와 매체"], "수학 영역": ["확률과 통계", "미적분", "기하"] };
export const hasVariantsFor = (year: string, grade: string, area: string) => has(VARIANT_LIST, area) && String(grade) === "3" && Number(year) >= 2022 && Number(year) <= 2026;
export const MATH_PTS_OLD = [2,2,3,3,3,3,3,3,4,4,4,4,4,4,4,3,3,3,3,4,4,4,2,3,3,3,3,4,4,4];
export const mathShortAt = (grade: string, i: number) => { const k = i + 1; return String(grade) === "3" ? (k >= 16 && k <= 22) || k >= 29 : k >= 22; };
// 수학 문항별 기본 배점: 고등학교 3학년(수능 구조)과 1, 2학년(공통 30문항)이 서로 다르다.
export const mathPtsAt = (grade: string, i: number) => String(grade) === "3" ? MATH_PTS_OLD[i] : (i < 3 ? 2 : i < 13 ? 3 : i < 21 ? 4 : i < 25 ? 3 : 4);
// ---------------------------------------------------------------------------
// 점검 항목 항목: 파일에서 읽은 값이 저장된 값과 다르거나(conflict), 파일을 읽지 못한 경우(readfail)를 작업 기록 테이블에 상태 행으로 보관한다.
// 별도 테이블 없이 동작하며, 작업 기록 화면에는 표시되지 않고, 값이 일치하거나 정답이 모두 갖추어지면 자동으로 삭제된다.
// ---------------------------------------------------------------------------
export const NET_ERR = /Load failed|Failed to fetch|NetworkError|network|내려받지|PDF 읽기 기능/i;
export type Issue = { k: "conflict" | "readfail"; y: string; g: string; t: string; a: string; v: string; w: string; d?: number[]; f?: string; r?: string };
export const sha12 = async (v: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(v)))].slice(0, 6).map(x => x.toString(16).padStart(2, "0")).join("");
export const issueId = async (i: { k: string; y: string; g: string; t: string; a: string; v: string; w: string }) => "is-" + await sha12([i.k, i.y, i.g, i.t, i.a, i.v, i.w].join("|"));
export async function openIssue(db: any, i: Issue) {
  try {
    const id = await issueId(i);
    const sig = String((i.k === "conflict" ? i.f : i.r) ?? "");
    const kept = await db.select("admin_audit_log", "id", { where: [["eq", "action", "issue_kept"], ["eq", "admin_code", id], ["eq", "summary", sig]], limit: 1 });
    if (!kept.error && (kept.data ?? []).length) return; // 이미 '기존 값 유지'로 확인한 동일한 내용은 다시 등록하지 않는다.
    const body = JSON.stringify(i);
    const ex = await db.select("admin_audit_log", "id", { where: [["eq", "action", "pending_issue"], ["eq", "admin_code", id]], limit: 1 });
    if (!ex.error && (ex.data ?? []).length) await db.update("admin_audit_log", { summary: body }, { where: [["eq", "id", ex.data[0].id]] });
    else await db.insert("admin_audit_log", { admin_code: id, admin_name: "시스템", action: "pending_issue", summary: body });
  } catch { /* 점검 항목 표시 실패가 업무를 중단시키지 않도록 한다. */ }
}
export async function closeIssues(db: any, base: { y: string; g: string; t: string; a: string; v: string }, w: string) {
  try {
    const vs = base.v !== "" ? [base.v, ""] : [""];
    const ids: string[] = [];
    for (const k of ["conflict", "readfail"]) for (const v of vs) ids.push(await issueId({ k, ...base, v, w }));
    await db.delete("admin_audit_log", { where: [["eq", "action", "pending_issue"], ["in", "admin_code", ids]] });
  } catch { /* 무시 */ }
}
// 열려 있는 점검 항목 항목을 읽으면서, 이미 해결된 항목은 자동으로 삭제한다.
export async function loadIssues(db: any, keys: any[]): Promise<any[]> {
  const r = await db.select("admin_audit_log", "id,admin_code,summary,created_at", { where: [["eq", "action", "pending_issue"]], limit: 500, order: [["created_at", "desc"]] });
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
  if (del.length) { try { await db.delete("admin_audit_log", { where: [["in", "id", del]] }); } catch { /* 무시 */ } }
  return out;
}

// 파일에서 읽은 정답, 배점을 문항 단위로 기존 값과 비교한다.
// - 기존 값이 비어 있는 칸만 파일의 값으로 채운다. 기존 값이 있고 파일과 다르면 어떤 값도 바꾸지 않고 conflict로 알린다.
export async function autoKey(db: any, m: ExamMeta, variant: string, answers: string[] | null, points: number[] | null): Promise<{ status?: string; error?: string; diff?: number[] }> {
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
  const ex = await db.select("answer_keys", "id,items", { where: [["eq", "academic_year", m.year], ["eq", "school_grade", m.grade], ["eq", "exam_type", m.examType], ["eq", "area", m.area], ["eq", "variant", variant]], single: "maybe" });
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
  const up = await db.upsert("answer_keys", { academic_year: m.year, school_grade: m.grade, exam_type: m.examType, area: m.area, variant, items, updated_at: new Date().toISOString() }, { onConflict: "academic_year,school_grade,exam_type,area,variant", single: "single", returning: "id" });
  if (up.error) return { error: "정답을 저장하지 못하였습니다. docs/database-schema.md와 db/schema.sql의 테이블 설정을 확인하여 주시기 바랍니다." };
  const complete = items.every(x => Number(x.pts) > 0 && x.ans !== "");
  return { status: complete ? "saved" : (answers ? "draft" : "points_only") };
}
export const sanitizeAnswers = (a: unknown, len: number): string[] => {
  const arr = Array.isArray(a) ? a : [];
  return Array.from({ length: len }, (_, i) => String(arr[i] ?? "").replace(/[^0-9]/g, "").slice(0, 6));
};
// 학생이 마킹한 답이 정답(복수 정답 포함)과 일치하는 문항의 배점을 합산한다. 빈칸은 오답으로 처리한다.
export const gradeAnswers = (items: AnswerItem[], a: string[]) => {
  let sum = 0;
  items.forEach((it, i) => {
    const given = String(a[i] ?? "").trim();
    if (!given) return;
    if (String(it.ans).split(",").map(x => x.trim()).includes(given)) sum += Number(it.pts);
  });
  return Math.round(sum * 10) / 10;
};
export async function regradeScores(db: any, m: ExamMeta, variant: string, items: AnswerItem[]) {
  const r = await fetchAll((a, b) => db.select("scores", "id,score,answers", { where: [["eq", "academic_year", m.year], ["eq", "school_grade", m.grade], ["eq", "exam_type", m.examType], ["eq", "area", m.area], ["not", "answers", "is", null]], range: [a, b], order: [["id", "asc"]] }));
  if (r.error) return { regraded: 0, changed: 0, failed: true };
  const targets = (r.data ?? []).filter((x: any) => String(x.answers?.variant ?? "") === variant);
  let changed = 0;
  for (const part of chunk(targets, 10)) {
    await Promise.all(part.map(async (x: any) => {
      const n = gradeAnswers(items, sanitizeAnswers(x.answers?.a, items.length));
      if (Math.abs(n - Number(x.score)) > 1e-9) { const u = await db.update("scores", { score: n }, { where: [["eq", "id", x.id]] }); if (!u.error) changed++; }
    }));
  }
  return { regraded: targets.length, changed, failed: false };
}


