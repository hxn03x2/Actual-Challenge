import { corsHeaders, json, enc, clientIp, b64url, fromB64url, encodeJson } from "./src/http";
import { isEnglish, isInquiry, absoluteGrade, validScore, maxScoreForArea, TYPE_CODES, LOWER_GRADE_CODES, examTypeFits, EXAM_NAME_RULE, has, ExamMeta, metaFromFields, displayLabel, displayLabelOfRow, examKey, examOnlyKey, nationalKey, loadNational, sameSitting, metaColumns, rowMeta, examKeyOfRow, sittingResolverRows, validateWritableMeta, CUTOFF_VARIANTS, parseCutoffArea, encodeCutoffArea, normalizeCutoffRow, cutoffVariantRequired } from "./src/exam-meta";
import { isAdminRequest, verifyStudent } from "./src/auth";
import { parseGroup, describePath, validPath, validateFileMeta, listExamFiles, countExamFiles, accessKeyOfRow, signedDownload, replaceSameClassification } from "./src/files";
import { AnswerItem, findAnswerKey, AUTO_N, INQ_AREAS, autoCount, VARIANT_LIST, hasVariantsFor, MATH_PTS_OLD, mathShortAt, mathPtsAt, NET_ERR, Issue, sha12, issueId, openIssue, closeIssues, loadIssues, autoKey, sanitizeAnswers, gradeAnswers, regradeScores } from "./src/answer-keys";
import { recordChanges, recordInBackground, recordSystemUpdate, fetchAll, chunk, ChangeRelease } from "./src/audit";
import { createDataAccess, Env } from "./src/db";
// 운영 데이터베이스에 표시 문자열 컬럼(subject)이 남아 있고 빈 값을 허용하지 않으면,
// 구조화 컬럼만으로 새 행을 넣을 때 데이터베이스가 삽입을 거부합니다. 그 경우에만
// 표시 문자열을 함께 넣어 다시 저장하여, 컬럼 삭제 전후 모두 저장할 수 있게 합니다.
const insertWithLegacySubject = async (db: any, table: string, rows: any, label: string | ((row: any) => string), opts?: any) => {
  const first = await db.insert(table, rows, opts);
  if (!first.error || !/subject/i.test(String(first.error.message || ""))) return first;
  const labelOf = (r: any) => typeof label === "function" ? label(r) : label;
  const withSubject = Array.isArray(rows) ? rows.map((r: any) => ({ ...r, subject: labelOf(r) })) : { ...rows, subject: labelOf(rows) };
  return db.insert(table, withSubject, opts);
};

// 관리자 권한은 세 단계로 구분한다. 모든 관리자는 전체 운영 권한을 가지며, 차이는 관리자 계정 관리 범위뿐이다.
// 관리자 계정 관리 총괄 권한 보유 관리자는 다른 총괄 권한 보유 관리자를 포함해 모든 관리자를 수정 및 삭제할 수 있고,
// 관리자 계정 관리 권한 보유자는 권한 미보유자만 수정 및 삭제할 수 있으며, 권한 미보유자는 계정을 관리할 수 없다.
type AdminTier = "super" | "manage" | "none";
const TIER_LABEL: Record<AdminTier, string> = { super: "관리자 계정 관리 총괄 권한 보유", manage: "관리자 계정 관리 권한 보유", none: "관리자 계정 관리 권한 미보유" };
const TIER_RANK: Record<AdminTier, number> = { super: 0, manage: 1, none: 2 };
const TIER_SCOPE: Record<AdminTier, string> = { super: "모든 관리자 수정 및 삭제 가능", manage: "권한 미보유 관리자만 수정 및 삭제 가능", none: "관리자 계정 관리 불가" };
// 기존 관리자 세 명의 권한과 목록 순서는 확정된 기준을 따른다.
const CONFIRMED_TIER: Record<string, AdminTier> = { "김현겸": "super", "박민화": "super", "모아리": "none" };
const CONFIRMED_ORDER: Record<string, number> = { "김현겸": 0, "박민화": 1, "모아리": 2 };
const asTier = (v: unknown): AdminTier | null => v === "super" || v === "manage" || v === "none" ? v : null;
const tierOf = (name: string, rawTier: unknown, canManage: unknown): AdminTier => asTier(rawTier) ?? CONFIRMED_TIER[name] ?? (canManage === false ? "none" : "manage");
const canEditTier = (actor: AdminTier, target: AdminTier, isSelf: boolean) => !isSelf && (actor === "super" || (actor === "manage" && target === "none"));
const canCreateTier = (actor: AdminTier, target: AdminTier) => actor === "super" || (actor === "manage" && target === "none");
export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
    const reqUrl = new URL(req.url);
    // 배포 표시: 2026-12-30-20. 배포 워크플로의 변경 감지 목록에 src 폴더가 없어
    // src 안의 파일만 바뀌면 배포가 실행되지 않으므로, 서버 수정 시에는 이 표시를 함께 갱신합니다.
    if (req.method === "GET" && reqUrl.pathname === "/health") return json({ ok: true, version: "2026-12-30-20" });
    if (req.method !== "POST") return json({ error: "POST 요청만 허용됩니다." }, 405);

    try {
      const sessionSecret = env.ADMIN_SESSION_SECRET;
      const accountsRaw = env.ADMIN_ACCOUNTS_JSON;
      if (!env.DATABASE_URL || !sessionSecret || !accountsRaw || !env.R2_BUCKET || !env.R2_ACCOUNT_ID || !env.R2_ACCESS_KEY_ID || !env.R2_SECRET_ACCESS_KEY || !env.R2_BUCKET_NAME) {
        return json({ error: "서버 환경변수(DATABASE_URL, R2 키 등)가 완료되지 않았습니다. Cloudflare Secrets를 확인하시기 바랍니다." }, 500);
      }
      const db = createDataAccess(env);
    const body: any = await req.json().catch(() => ({}));
    const action = String(body?.action ?? "");

    const writeAudit = async (adminCode: string, adminName: string, act: string, summary: string): Promise<boolean> => {
      // db.insert는 실패해도 예외를 던지지 않고 error를 돌려주므로, 결과를 확인하지 않으면
      // 작업 기록이 조용히 누락됩니다. 실패하면 다시 시도하고 성공 여부를 돌려줍니다.
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const r = await db.insert("admin_audit_log", { admin_code: adminCode, admin_name: adminName, action: act, summary: String(summary).slice(0, 500) });
          if (!r.error) return true;
        } catch { /* 아래에서 다시 시도합니다. */ }
      }
      return false;
    };


    // Student lookup is public, but identity is checked on the server.
    if (action === "lookup_student") {
      const verified = await verifyStudent(db, req, sessionSecret, body.student_code, body.birthdate);
      if (verified.failure) {
        // 실패한 학생 접속 시도는 작업 기록과 구분되는 접근 기록으로 남긴다. 생년월일은 기록하지 않는다.
        if (!(await isAdminRequest(req, sessionSecret))) {
          const attempted = String(body.student_code ?? "").trim().toUpperCase();
          await writeAudit(/^M[A-Z0-9]{5}$/.test(attempted) ? attempted : "", "", "student_login_failed", "학생 로그인 실패");
        }
        return verified.failure;
      }
      const student = verified.student;
      // 학생이 직접 조회한 경우에만 접속 기록을 남긴다. (관리자 인증 토큰이 함께 온 미리보기는 제외)
      if (!(await isAdminRequest(req, sessionSecret))) await writeAudit(String(student.student_code ?? body.student_code ?? ""), String(student.name ?? ""), "student_login", "학생 로그인 (성적 조회)");
      const ownRes = await db.select("scores", "id,score,published_at,absent,answers,academic_year,school_grade,exam_type,exam_date,area", { where: [["eq", "student_id", student.id]], order: [["academic_year", "asc"], ["school_grade", "asc"], ["exam_type", "asc"], ["exam_date", "asc"], ["area", "asc"], ["id", "asc"]] });
      if (ownRes.error) return json({ error: "성적 자료를 조회하지 못하였습니다." }, 500);
      const nowMs = Date.now();
      // 공개 시점이 지난 성적만 학생에게 보인다. (비공개, 예약 상태의 성적은 제외)
      const own = (ownRes.data ?? []).filter((x: any) => x.published_at && new Date(x.published_at).getTime() <= nowMs);
      // 석차, 응시 인원 산출에는 본인이 응시한 시험 전체의 성적이 필요하므로, 시험 단위로 병렬 조회한다.
      const examGroups = new Map<string, ExamMeta>();
      for (const x of own as any[]) { const m = rowMeta(x); if (m) examGroups.set(examOnlyKey(m), m); }
      const [cohortParts, cutRes] = await Promise.all([
        Promise.all([...examGroups.values()].map(m => fetchAll((a, b) => db.select("scores", "student_id,score,absent,answers,academic_year,school_grade,exam_type,exam_date,area", { where: [["eq", "academic_year", m.year], ["eq", "school_grade", m.grade], ["eq", "exam_type", m.examType]], range: [a, b], order: [["id", "asc"]] })))),
        fetchAll((a, b) => db.select("grade_cutoffs", "grade,min_score,academic_year,school_grade,exam_type,exam_date,area", { range: [a, b], order: [["id", "asc"]] })),
      ]);
      if (cutRes.error || cohortParts.some((r: any) => r.error)) return json({ error: "성적 자료를 조회하지 못하였습니다." }, 500);
      const cuts = cutRes.data ?? [];
      const all = cohortParts.flatMap((r: any) => r.data ?? []);
      const resolveSitting = sittingResolverRows([...all, ...own]);
      const cutoffRows = (cuts ?? []).map((c: any) => normalizeCutoffRow(c)).filter((c: any) => !isEnglish(c.area));
      const cohorts = new Map<string, number[]>();
      for (const x of all as any[]) {
        if (x.absent === true || x.score === null || x.score === undefined || x.score === "" || !Number.isFinite(Number(x.score))) continue;
        const k = resolveSitting(x);
        if (!cohorts.has(k)) cohorts.set(k, []);
        cohorts.get(k)!.push(Number(x.score));
      }
      const accessKeys = new Set<string>();
      const scores = own.map((s: any) => {
        const score = Number(s.score);
        if (s.absent === true || s.score === null || s.score === undefined || s.score === "" || !Number.isFinite(score)) {
          return { academic_year: s.academic_year ?? null, school_grade: s.school_grade ?? null, exam_type: s.exam_type ?? null, exam_date: s.exam_date ?? null, area: s.area ?? null, score: null, rank: null, tie_count: null, participant_count: 0, average: null, grade: null, cutoffs: [], attendance_status: "absent", attendance_label: "미응시", absent: true };
        }
        const key = resolveSitting(s);
        const baseKey = examKeyOfRow(s);
        const ak = accessKeyOfRow(s);
        if (ak) accessKeys.add(ak);
        const nums = cohorts.get(key) ?? [];
        const rank = 1 + nums.filter((n: number) => n > score).length;
        const tieCount = nums.filter((n: number) => n === score).length;
        const average = nums.length ? nums.reduce((a: number, b: number) => a + b, 0) / nums.length : null;
        let areaCuts: any[] = [];
        let grade: number | null = null;
        if (isEnglish(s.area)) {
          grade = absoluteGrade(score, true);
          // 절대평가 과목은 등록된 기준이 없으므로 고정 기준(90, 80, …, 20점)을 등급 기준 원점수로 보여 준다.
          areaCuts = [90, 80, 70, 60, 50, 40, 30, 20].map((min_score, i) => ({ academic_year: s.academic_year ?? null, school_grade: s.school_grade ?? null, exam_type: s.exam_type ?? null, exam_date: null, area: s.area ?? null, grade: i + 1, min_score }));
        } else {
          const sm = rowMeta(s);
          const studentVariant = String(s.answers?.variant ?? "").trim();
          const variantRequired = !!sm && cutoffVariantRequired(sm.year, sm.grade, sm.area);
          const matching = (cutoffRows as any[]).filter((c: any) => {
            const cm = rowMeta(c);
            if (!cm || !sm || cm.year !== sm.year || cm.grade !== sm.grade || cm.examType !== sm.examType || cm.area !== sm.area || Number(c.grade) > 8) return false;
            return !variantRequired || !studentVariant || String(c.variant ?? "") === studentVariant;
          });
          if (variantRequired && studentVariant) {
            const byGrade = new Map<number, any>();
            for (const c of matching) if (!byGrade.has(Number(c.grade))) byGrade.set(Number(c.grade), c);
            areaCuts = [...byGrade.values()].sort((a: any, b: any) => Number(a.grade) - Number(b.grade));
            const qualified = areaCuts.filter((c: any) => score >= Number(c.min_score)).sort((a: any, b: any) => Number(a.grade) - Number(b.grade));
            grade = areaCuts.length === 0 ? null : (qualified.length ? Number(qualified[0].grade) : 9);
          } else if (variantRequired && !studentVariant) {
            // 선택과목이 기록되지 않은 성적은 임의의 선택과목 기준으로 판정하지 않습니다.
            // 등급컷 표에는 등록된 선택과목별 기준을 모두 표시하고 예상 등급은 비워 둡니다.
            areaCuts = matching.sort((a: any, b: any) => String(a.variant ?? "").localeCompare(String(b.variant ?? ""), "ko") || Number(a.grade) - Number(b.grade));
            grade = null;
          } else {
            const byGrade = new Map<number, any>();
            for (const c of matching) if (!byGrade.has(Number(c.grade))) byGrade.set(Number(c.grade), c);
            areaCuts = [...byGrade.values()].sort((a: any, b: any) => Number(a.grade) - Number(b.grade));
            const qualified = areaCuts.filter((c: any) => score >= Number(c.min_score)).sort((a: any, b: any) => Number(a.grade) - Number(b.grade));
            grade = areaCuts.length === 0 ? null : (qualified.length ? Number(qualified[0].grade) : 9);
          }
        }
        return { academic_year: s.academic_year ?? null, school_grade: s.school_grade ?? null, exam_type: s.exam_type ?? null, exam_date: s.exam_date ?? null, area: s.area ?? null, variant: String(s.answers?.variant ?? ""), score, rank, tie_count: tieCount, participant_count: nums.length, average, grade, cutoffs: areaCuts, attendance_status: "attended", attendance_label: "응시" };
      });
      // 정오표: 학생 본인의 답안과 등록된 정답, 같은 회차 응시자의 선택률(5명 이상일 때만)을 함께 내려 준다.
      const pools = new Map<string, any[]>();
      for (const x of all as any[]) {
        if (x.absent === true || !x.answers || !Array.isArray(x.answers.a)) continue;
        const pm = rowMeta(x); if (!pm) continue;
        const pk = `${resolveSitting(x)}|${pm.area}|${String(x.answers.variant ?? "")}`;
        if (!pools.has(pk)) pools.set(pk, []);
        pools.get(pk)!.push(x.answers.a);
      }
      const keyCache = new Map<string, Promise<any>>();
      const sheets = await Promise.all((own as any[]).map(async (s: any) => {
        try {
          if (s.absent === true || !s.answers || !Array.isArray(s.answers.a)) return null;
          const sm = rowMeta(s); if (!sm) return null;
          const variant = String(s.answers.variant ?? "");
          const ck = `${examKeyOfRow(s)}|${variant}`;
          if (!keyCache.has(ck)) keyCache.set(ck, findAnswerKey(db, sm, variant));
          const key = await keyCache.get(ck);
          if (!key || !key.items?.length || !key.items.every((x: AnswerItem) => Number(x.pts) > 0 && String(x.ans) !== "")) return null;
          const mine = sanitizeAnswers(s.answers.a, key.items.length);
          const pool = pools.get(`${resolveSitting(s)}|${sm.area}|${variant}`) ?? [];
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
          const pm = rowMeta(s); if (!pm) return;
          const r = nat.get(nationalKey(pm.year, pm.grade, pm.examType, pm.area)); if (!r) return;
          (scores[i] as any).national = { mean: Number(r.mean), stdev: r.stdev == null ? null : Number(r.stdev), participants: r.participants == null ? null : Number(r.participants) };
        });
      }
      const fileResult = await listExamFiles(db, g => accessKeys.has(`${g.year}|${g.grade}|${g.typeCode}|${g.area}`));
      const pending = (ownRes.data ?? []).filter((x: any) => !x.published_at || new Date(x.published_at).getTime() > nowMs).map((x: any) => ({ academic_year: x.academic_year ?? null, school_grade: x.school_grade ?? null, exam_type: x.exam_type ?? null, area: x.area ?? null, published_at: x.published_at ?? null }));
      return json({ scores, files: fileResult.files, pending_publications: pending });
    }

    // Student file download: identity and exam participation are verified on the server.
    if (action === "student_file_url" || action === "student_file_urls") {
      const verified = await verifyStudent(db, req, sessionSecret, body.student_code, body.birthdate);
      if (verified.failure) {
        // 실패한 학생 접속 시도는 작업 기록과 구분되는 접근 기록으로 남긴다. 생년월일은 기록하지 않는다.
        if (!(await isAdminRequest(req, sessionSecret))) {
          const attempted = String(body.student_code ?? "").trim().toUpperCase();
          await writeAudit(/^M[A-Z0-9]{5}$/.test(attempted) ? attempted : "", "", "student_login_failed", "학생 로그인 실패");
        }
        return verified.failure;
      }
      const paths = action === "student_file_urls" ? (Array.isArray(body.paths) ? body.paths.map((x: any) => String(x)).slice(0, 100) : []) : [String(body.path ?? "")];
      if (!paths.length) return json({ error: "파일 경로가 올바르지 않습니다." }, 400);
      const { data: own, error: ownError } = await db.select("scores", "score,absent,academic_year,school_grade,exam_type,exam_date,area", { where: [["eq", "student_id", verified.student.id]] });
      if (ownError) return json({ error: "성적 자료를 조회하지 못하였습니다." }, 500);
      const keys = new Set<string>();
      for (const s of own ?? []) {
        if (s.absent === true || s.score === null || s.score === undefined || s.score === "" || !Number.isFinite(Number(s.score))) continue;
        const k = accessKeyOfRow(s);
        if (k) keys.add(k);
      }
      const urls: any[] = [];
      for (const path of paths) {
        const bits = path.split("/");
        const g = bits.length === 3 ? parseGroup(bits[0]) : null;
        if (!validPath(path) || !g || !keys.has(`${g.year}|${g.grade}|${g.typeCode}|${g.area}`)) return json({ error: "해당 파일에 대한 열람 권한이 없습니다." }, 403);
        const d = await signedDownload(db, path);
        if (!d) return json({ error: "다운로드 주소를 생성하지 못하였습니다." }, 404);
        urls.push({ path, url: (d as any).url });
      }
      return action === "student_file_urls" ? json({ urls }) : json(urls[0]);
    }

    // Admin sign-in uses the shared input screen; credentials remain server-side.
    if (action === "admin_login") {
      const code = String(body.admin_code ?? body.code ?? "").trim().toUpperCase();
      const birthdate = String(body.birthdate ?? "").trim();
      let accounts: Array<{ code: string; birthdate: string; name?: string; role?: string; permission?: string }>;
      try { accounts = JSON.parse(accountsRaw); } catch { return json({ error: "관리자 계정 설정 형식이 올바르지 않습니다." }, 500); }
      const ip = clientIp(req);
      const ipHash = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(ip + sessionSecret))));
      const now = Date.now();
      const { data: attempt } = await db.select("admin_login_attempts", "failed_count,window_start,blocked_until", { where: [["eq", "ip_hash", ipHash]], single: "maybe" });
      if (attempt?.blocked_until && new Date(attempt.blocked_until).getTime() > now) {
        await writeAudit(/^[A-Z0-9]{1,20}$/.test(code) ? code : "", "", "admin_login_failed", "관리자 로그인 실패 (시도 제한 중)");
        return json({ error: "인증 시도 횟수가 제한을 초과하였습니다. 잠시 후 다시 시도하여 주시기 바랍니다." }, 429);
      }
      let matchedAdmin: any = accounts.find(a => String(a.code).trim().toUpperCase() === code && String(a.birthdate).trim() === birthdate);
      let storedAdmin: any = null;
      if (!matchedAdmin) {
        // 추가된 관리자 계정은 데이터베이스에 저장된다. 조회가 실패해도 기존 관리자는 로그인할 수 있다.
        try {
          const sr = await db.select("admin_audit_log", "admin_code,admin_name,summary", { where: [["eq", "action", "admin_account"], ["eq", "admin_code", code]], limit: 1, single: "maybe" });
          if (!sr.error && sr.data) { const parsed = JSON.parse(String(sr.data.summary || "{}")); if (String(parsed.birthdate || "") === birthdate) storedAdmin = { code, name: String(sr.data.admin_name || parsed.name || ""), tier: parsed.tier, can_manage: parsed.can_manage === true }; }
        } catch { storedAdmin = null; }
        if (storedAdmin) matchedAdmin = storedAdmin;
      }
      let envOverride: any = null;
      if (matchedAdmin && !storedAdmin) {
        // 기본 관리자의 권한 수정 및 삭제는 별도 기록으로 반영한다. 조회가 실패하면 기존 계정으로 로그인할 수 있게 둔다.
        try {
          const ov = await db.select("admin_audit_log", "admin_name,summary", { where: [[ "eq", "action", "admin_account_override" ], [ "eq", "admin_code", code ]], limit: 1, single: "maybe" });
          if (!ov.error && ov.data) envOverride = JSON.parse(String(ov.data.summary || "{}"));
        } catch { envOverride = null; }
        if (envOverride?.deleted === true) matchedAdmin = null;
      }
      const valid = !!matchedAdmin;
      if (!valid) {
        const withinWindow = attempt?.window_start && now - new Date(attempt.window_start).getTime() < 15 * 60 * 1000;
        const count = withinWindow ? Number(attempt.failed_count || 0) + 1 : 1;
        const values = { ip_hash: ipHash, failed_count: count, window_start: withinWindow ? attempt.window_start : new Date(now).toISOString(), blocked_until: count >= 5 ? new Date(now + 15 * 60 * 1000).toISOString() : null };
        await db.upsert("admin_login_attempts", values, { onConflict: "ip_hash" });
        await writeAudit(/^[A-Z0-9]{1,20}$/.test(code) ? code : "", "", "admin_login_failed", count >= 5 ? "관리자 로그인 실패 (시도 제한 도달)" : "관리자 로그인 실패");
        return json({ error: count >= 5 ? "인증 시도 횟수가 제한을 초과하였습니다. 15분 후 다시 시도하여 주시기 바랍니다." : "개인식별코드 또는 생년월일이 올바르지 않습니다." }, count >= 5 ? 429 : 401);
      }
      try { await db.delete("admin_login_attempts", { where: [["eq", "ip_hash", ipHash]] }); } catch { /* 연결 서비스 상태와 관계없이 로그인은 가능해야 한다. */ }
      const adminName = String(envOverride?.name || matchedAdmin?.name || "").trim();
      const tier = tierOf(adminName, envOverride?.tier ?? matchedAdmin?.tier ?? matchedAdmin?.role, storedAdmin ? storedAdmin.can_manage : matchedAdmin?.can_manage);
      const canManage = tier !== "none";
      const permission = "full";
      const permissionLabel = TIER_LABEL[tier];
      const header = encodeJson({ alg: "HS256", typ: "JWT" });
      const payload = encodeJson({ sub: code, role: "admin", perm: permission, tier, can_manage: canManage, name: adminName, exp: Math.floor(now / 1000) + 2 * 60 * 60 });
      const unsigned = `${header}.${payload}`;
      const key = await crypto.subtle.importKey("raw", enc.encode(sessionSecret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
      const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(unsigned)));
      recordInBackground(db);
      let previousLogin: any = null;
      try { const pl = await db.select("admin_audit_log", "created_at", { where: [["eq", "admin_code", code], ["eq", "action", "admin_login"]], order: [["created_at", "desc"]], limit: 1, single: "maybe" }); previousLogin = pl.data ?? null; } catch { previousLogin = null; }
      try { await writeAudit(code, adminName, "admin_login", `관리자 로그인 (${permissionLabel})`); } catch { /* 기록 실패가 로그인을 막지 않는다. */ }
      return json({ token: `${unsigned}.${b64url(signature)}`, expires_in: 7200, admin_name: adminName, permission, tier, can_manage: canManage, permission_label: permissionLabel, last_login_at: previousLogin?.created_at ?? null });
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
    // 권한별 쓰기 제한은 화면이 아니라 서버에서 강제한다. 옛 토큰에 권한 정보가 없으면 기존 전체 권한으로 본다.
    const permission = "full";
    const actorTier = tierOf(String(claims.name ?? ""), claims.tier, claims.can_manage);
    const canManageAdmins = actorTier !== "none";
    if (["add_admin", "update_admin", "delete_admin"].includes(action) && !canManageAdmins) return json({ error: "관리자 계정 관리 권한 미보유 계정으로는 관리자 계정을 관리할 수 없습니다." }, 403);
    const adminDisplay = String(claims.name ?? "");
    recordInBackground(db); // 관리자 요청이 오는 즉시 빠진 변경 기록을 뒤에서 보충한다. (이미 기록된 줄은 건너뛴다.)
    const audit = (act: string, summary: string) => writeAudit(adminCode, adminDisplay, act, summary);
    // 정답 및 배점 자동 반영처럼 시스템이 수행한 작업은 관리자가 아니라 시스템으로 기록한다.
    const systemAudit = (act: string, summary: string) => writeAudit("system", "시스템", act, summary);
    const studentCodeOf = async (id: unknown) => {
      const r = await db.select("students", "student_code", { where: [["eq", "id", id]], single: "maybe" });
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
        const { data, error } = await db.signedUploadUrl(path);
        if (error || !data?.signedUrl) return json({ error: "업로드 주소를 생성하지 못하였습니다." }, 500);
        return json({ path, signedUrl: data.signedUrl, name: originalName });
      }
      case "confirm_exam_upload": {
        const path = String(body.path ?? "");
        const bits = path.split("/");
        if (!validPath(path) || bits.length !== 3 || !parseGroup(bits[0])) return json({ error: "파일 경로가 올바르지 않습니다." }, 400);
        // 새 파일이 저장소에 들어간 것을 확인한 뒤, 같은 분류의 기존 동일 파일만 교체한다.
        // 분류가 다른 시험의 파일은 내용이 같아도 별도 항목으로 남는다.
        const replaced = await replaceSameClassification(db, path);
        if (replaced.missing) return json({ error: "업로드된 파일을 확인하지 못하였습니다." }, 404);
        if (replaced.error) return json({ error: "파일은 업로드되었으나 같은 분류의 기존 파일을 교체하지 못하였습니다. 다시 시도하여 주시기 바랍니다." }, 500);
        const summary = `파일 업로드: ${describePath(path)}`;
        // 확인 요청이 재시도되어도 같은 업로드가 두 번 기록되지 않게 합니다.
        const existing = await db.select("admin_audit_log", "id", { where: [["eq", "action", "upload_exam_file"], ["eq", "summary", summary]], limit: 1 });
        if (!existing.error && (existing.data ?? []).length) return json({ success: true, already_recorded: true });
        const recorded = await audit("upload_exam_file", summary);
        if (!recorded) return json({ error: "파일은 업로드되었으나 작업 기록을 남기지 못하였습니다. 다시 시도하여 주시기 바랍니다." }, 500);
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
        const { error } = await db.moveFile(path, newPath);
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
        const { error } = await db.moveFile(path, newPath);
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
        const { error } = await db.moveFile(path, newPath);
        if (error) return json({ error: "파일명을 수정하지 못하였습니다: " + error.message }, 400);
        await audit("rename_exam_file", `파일명 수정: ${describePath(path)} → ${name}`);
        return json({ success: true, path: newPath, name });
      }
      case "delete_exam_file": {
        const path = String(body.path ?? "");
        if (!validPath(path)) return json({ error: "파일 경로가 올바르지 않습니다." }, 400);
        const { error } = await db.removeFiles([path]);
        if (error) return json({ error: "파일을 삭제하지 못하였습니다: " + error.message }, 400);
        await audit("delete_exam_file", `파일 삭제: ${describePath(path)}`);
        return json({ success: true });
      }
      case "list_admins":
      case "add_admin":
      case "update_admin":
      case "delete_admin": {
        // 관리자 목록은 이름과 권한만 화면에 전달한다. 개인식별코드와 생년월일은 전달하지 않는다.
        type AdminRow = { name: string; tier: AdminTier; source: string; ref: string; code: string; rowId?: any; parsed?: any };
        const loadAdmins = async (): Promise<AdminRow[]> => {
          let envAccounts: any[] = [];
          try { envAccounts = JSON.parse(accountsRaw); } catch { envAccounts = []; }
          const ovr = await db.select("admin_audit_log", "admin_code,admin_name,summary", { where: [["eq", "action", "admin_account_override"]], limit: 200 });
          const overrides = new Map<string, any>();
          if (!ovr.error) for (const row of ovr.data ?? []) { try { overrides.set(String(row.admin_code).trim().toUpperCase(), JSON.parse(String(row.summary || "{}"))); } catch { /* 형식이 올바르지 않은 행은 건너뛴다. */ } }
          const rows: AdminRow[] = [];
          for (const a of envAccounts) {
            const code = String(a.code || "").trim().toUpperCase();
            const ov = overrides.get(code);
            if (ov?.deleted === true) continue;
            const name = String(ov?.name || a.name || "").trim();
            rows.push({ name, tier: tierOf(name, ov?.tier ?? a.tier ?? a.role, a.can_manage), source: "기본 관리자", ref: `env:${name}`, code });
          }
          const sr = await db.select("admin_audit_log", "id,admin_code,admin_name,summary,created_at", { where: [["eq", "action", "admin_account"]], limit: 200, order: [["created_at", "asc"]] });
          if (!sr.error) for (const row of sr.data ?? []) {
            try {
              const parsed = JSON.parse(String(row.summary || "{}"));
              const name = String(row.admin_name || parsed.name || "").trim();
              rows.push({ name, tier: tierOf(name, parsed.tier, parsed.can_manage === true), source: "추가 관리자", ref: `db:${row.id}`, code: String(row.admin_code || "").trim().toUpperCase(), rowId: row.id, parsed });
            } catch { /* 형식이 올바르지 않은 행은 건너뛴다. */ }
          }
          rows.sort((x, y) => TIER_RANK[x.tier] - TIER_RANK[y.tier] || (CONFIRMED_ORDER[x.name] ?? 99) - (CONFIRMED_ORDER[y.name] ?? 99) || x.name.localeCompare(y.name, "ko"));
          return rows;
        };
        if (action === "list_admins") {
          const rows = await loadAdmins();
          return json({
            admins: rows.map(r => {
              const editable = canEditTier(actorTier, r.tier, r.code === adminCode);
              return { name: r.name, tier: r.tier, tier_label: TIER_LABEL[r.tier], can_manage: r.tier !== "none", source: r.source, scope: TIER_SCOPE[r.tier], ref: r.ref, editable, deletable: editable, is_self: r.code === adminCode };
            }),
            can_manage: canManageAdmins, actor_tier: actorTier, actor_tier_label: TIER_LABEL[actorTier],
          });
        }
        if (action === "add_admin") {
          const name = String(body.name ?? "").trim().slice(0, 30);
          const newCode = String(body.code ?? "").trim().toUpperCase();
          const newBirth = String(body.birthdate ?? "").trim();
          const newTier = asTier(body.tier) ?? (body.can_manage === true ? "manage" : "none");
          if (!canCreateTier(actorTier, newTier)) return json({ error: "관리자 계정 관리 권한 보유 계정으로는 권한 미보유 관리자만 추가할 수 있습니다. 관리자 계정 관리 총괄 권한 보유 관리자 또는 권한 보유 관리자는 총괄 권한 보유 관리자만 추가할 수 있습니다." }, 403);
          if (!name) return json({ error: "관리자 이름을 입력하여 주시기 바랍니다." }, 400);
          if (!/^[A-Z0-9]{6}$/.test(newCode) || newCode.startsWith("M")) return json({ error: "개인식별코드는 M으로 시작하지 않는 영문 및 숫자 6자리로 입력하여 주시기 바랍니다." }, 400);
          if (!/^\d{8}$/.test(newBirth)) return json({ error: "생년월일은 숫자 8자리로 입력하여 주시기 바랍니다." }, 400);
          let envAccounts: any[] = [];
          try { envAccounts = JSON.parse(accountsRaw); } catch { envAccounts = []; }
          if (envAccounts.some((a: any) => String(a.code).trim().toUpperCase() === newCode)) return json({ error: "이미 등록된 개인식별코드입니다." }, 400);
          const ex = await db.select("admin_audit_log", "id", { where: [["eq", "action", "admin_account"], ["eq", "admin_code", newCode]], limit: 1 });
          if (ex.error) return json({ error: "관리자 계정을 확인하지 못하였습니다. 잠시 후 다시 시도하여 주시기 바랍니다." }, 500);
          if ((ex.data ?? []).length) return json({ error: "이미 등록된 개인식별코드입니다." }, 400);
          const ins = await db.insert("admin_audit_log", { admin_code: newCode, admin_name: name, action: "admin_account", summary: JSON.stringify({ name, birthdate: newBirth, tier: newTier, can_manage: newTier !== "none" }) });
          if (ins.error) return json({ error: "관리자 계정을 저장하지 못하였습니다. 잠시 후 다시 시도하여 주시기 바랍니다." }, 500);
          await audit("add_admin", `관리자 추가: ${name} (${TIER_LABEL[newTier]})`);
          return json({ success: true });
        }
        // 수정 및 삭제: 총괄 권한 보유 관리자는 모든 관리자를, 권한 보유자는 권한 미보유자만 대상으로 할 수 있다.
        const rows = await loadAdmins();
        const target = rows.find(r => r.ref === String(body.ref ?? ""));
        if (!target) return json({ error: "관리자를 찾지 못하였습니다. 목록을 다시 불러와 주시기 바랍니다." }, 404);
        if (target.code === adminCode) return json({ error: "본인 계정은 수정하거나 삭제할 수 없습니다." }, 403);
        if (!canEditTier(actorTier, target.tier, false)) return json({ error: actorTier === "manage" ? "관리자 계정 관리 권한 보유 계정으로는 권한 미보유 관리자만 수정 및 삭제할 수 있습니다." : "관리자 계정을 수정하거나 삭제할 수 있는 권한이 없습니다." }, 403);
        const superCount = rows.filter(r => r.tier === "super").length;
        if (action === "delete_admin") {
          if (target.tier === "super" && superCount <= 1) return json({ error: "마지막 관리자 계정 관리 총괄 권한 보유 관리자는 삭제할 수 없습니다." }, 403);
          if (target.rowId) {
            const del = await db.delete("admin_audit_log", { where: [["eq", "id", target.rowId]] });
            if (del.error) return json({ error: "관리자 계정을 삭제하지 못하였습니다. 잠시 후 다시 시도하여 주시기 바랍니다." }, 500);
          } else {
            await db.delete("admin_audit_log", { where: [["eq", "action", "admin_account_override"], ["eq", "admin_code", target.code]] });
            const ins = await db.insert("admin_audit_log", { admin_code: target.code, admin_name: target.name, action: "admin_account_override", summary: JSON.stringify({ name: target.name, tier: target.tier, deleted: true }) });
            if (ins.error) return json({ error: "관리자 계정을 삭제하지 못하였습니다. 잠시 후 다시 시도하여 주시기 바랍니다." }, 500);
          }
          await audit("delete_admin", `관리자 삭제: ${target.name} (${TIER_LABEL[target.tier]})`);
          return json({ success: true });
        }
        const name = String(body.name ?? target.name).trim().slice(0, 30);
        const newTier = asTier(body.tier) ?? target.tier;
        if (!name) return json({ error: "관리자 이름을 입력하여 주시기 바랍니다." }, 400);
        if (!canCreateTier(actorTier, newTier) && newTier !== target.tier) return json({ error: "관리자 계정 관리 권한 보유 계정으로는 권한 미보유 관리자만 수정할 수 있으며, 권한을 높일 수 없습니다." }, 403);
        if (target.tier === "super" && newTier !== "super" && superCount <= 1) return json({ error: "마지막 관리자 계정 관리 총괄 권한 보유 관리자의 권한은 낮출 수 없습니다." }, 403);
        if (target.rowId) {
          const upd = await db.update("admin_audit_log", { admin_name: name, summary: JSON.stringify({ ...target.parsed, name, tier: newTier, can_manage: newTier !== "none" }) }, { where: [["eq", "id", target.rowId]] });
          if (upd.error) return json({ error: "관리자 계정을 수정하지 못하였습니다. 잠시 후 다시 시도하여 주시기 바랍니다." }, 500);
        } else {
          await db.delete("admin_audit_log", { where: [["eq", "action", "admin_account_override"], ["eq", "admin_code", target.code]] });
          const ins = await db.insert("admin_audit_log", { admin_code: target.code, admin_name: name, action: "admin_account_override", summary: JSON.stringify({ name, tier: newTier, deleted: false }) });
          if (ins.error) return json({ error: "관리자 계정을 수정하지 못하였습니다. 잠시 후 다시 시도하여 주시기 바랍니다." }, 500);
        }
        await audit("update_admin", `관리자 수정: ${target.name} (${TIER_LABEL[target.tier]}) → ${name} (${TIER_LABEL[newTier]})`);
        return json({ success: true });
      }
      case "operation_status": {
        // 운영 현황은 실제 조회 결과로만 표시합니다. 확인하지 못한 서비스는 정상으로 단정하지 않습니다.
        // 파일 개수는 폴더를 일일이 열지 않고 한 번에 세며, 조회가 늦어져도 제한 시간 안에
        // 응답을 돌려주어 브라우저가 연결을 끊고 Load failed 오류를 표시하지 않게 합니다.
        const operationStartedAt = Date.now();
        const withTimeout = async <T,>(work: Promise<T>, fallback: T, ms = 8000) => {
          const startedAt = Date.now();
          let timer: any;
          const value = await Promise.race([
            work.catch(() => fallback),
            new Promise<T>(resolve => { timer = setTimeout(() => resolve(fallback), ms); }),
          ]);
          clearTimeout(timer);
          return { value, elapsedMs: Date.now() - startedAt };
        };
        const countRows = (table: string, cols: string) => withTimeout(fetchAll((a, b) => db.select(table, cols, { range: [a, b], order: [["id", "asc"]] })), { data: null, error: { message: "timeout" } } as any);
        const [studentCheck, fileCheck, scoreCheck, answerCheck, cutoffCheck] = await Promise.all([
          countRows("students", "id"),
          withTimeout(countExamFiles(db), { counts: null, error: "timeout" } as any),
          countRows("scores", "id,published_at"),
          countRows("answer_keys", "id"),
          countRows("grade_cutoffs", "id"),
        ]);
        const scoreRows = scoreCheck.value, answerRows = answerCheck.value, cutoffRows = cutoffCheck.value;
        const studentRows = studentCheck.value;
        const fileResult = fileCheck.value;
        return json({
          checked_at: new Date().toISOString(),
          student_total: studentRows.error ? null : (studentRows.data ?? []).length,
          score_total: scoreRows.error ? null : (scoreRows.data ?? []).length,
          published_total: scoreRows.error ? null : (scoreRows.data ?? []).filter((s: any) => s.published_at && new Date(s.published_at).getTime() <= Date.now()).length,
          answer_key_total: answerRows.error ? null : (answerRows.data ?? []).length,
          cutoff_total: cutoffRows.error ? null : (cutoffRows.data ?? []).length,
          files: fileResult.error ? null : fileResult.counts,
          services: [
            { name: "Cloudflare Workers", role: "서버 기능", status: "정상", stability: "안정", response_ms: Date.now() - operationStartedAt, detail: "요청에 응답하였습니다." },
            { name: "Cloudflare R2", role: "시험 자료 파일 저장소", status: fileResult.error ? "점검 필요" : "정상", stability: fileResult.error ? "확인 필요" : "안정", response_ms: fileCheck.elapsedMs, detail: fileResult.error ? "파일 목록 조회에 실패하였습니다." : "파일 목록을 불러왔습니다." },
            { name: "Neon Postgres", role: "학생 및 성적 데이터베이스", status: studentRows.error ? "점검 필요" : "정상", stability: studentRows.error ? "확인 필요" : "안정", response_ms: studentCheck.elapsedMs, detail: studentRows.error ? "학생 자료 조회에 실패하였습니다." : "학생 자료를 조회하였습니다." },
          ],
        });
      }
      case "dashboard": {
        const [s, c, g, k] = await Promise.all([
          fetchAll((a, b) => db.select("students", "id,student_code,birthdate,name", { range: [a, b], order: [["student_code", "asc"], ["id", "asc"]] })).then(async (r: any) => r.error ? fetchAll((a, b) => db.select("students", "id,student_code,birthdate", { range: [a, b], order: [["student_code", "asc"], ["id", "asc"]] })) : r),
          fetchAll((a, b) => db.select("scores", "id,student_id,score,published_at,answers,absent,academic_year,school_grade,exam_type,exam_date,area", { range: [a, b], order: [["academic_year", "asc"], ["school_grade", "asc"], ["exam_type", "asc"], ["exam_date", "asc"], ["area", "asc"], ["id", "asc"]] })),
          fetchAll((a, b) => db.select("grade_cutoffs", "id,grade,min_score,academic_year,school_grade,exam_type,exam_date,area", { range: [a, b], order: [["academic_year", "asc"], ["school_grade", "asc"], ["exam_type", "asc"], ["area", "asc"], ["grade", "asc"], ["id", "asc"]] })),
          fetchAll((a, b) => db.select("answer_keys", "id,academic_year,school_grade,exam_type,area,variant,items", { range: [a, b], order: [["id", "asc"]] })),
        ]);
        if (s.error || c.error || g.error || k.error) return json({ error: "관리 데이터를 불러오지 못하였습니다. docs/database-schema.md와 db/schema.sql의 테이블 설정을 확인하시기 바랍니다." }, 500);
        const recentLogins = await db.select("admin_audit_log", "admin_code,created_at", { where: [["eq", "action", "student_login"]], order: [["created_at", "desc"]], limit: 5 });
        return json({ recent_student_logins: recentLogins.error ? [] : (recentLogins.data ?? []), students: s.data ?? [], scores: c.data ?? [], answer_keys: k.data ?? [], cutoffs: (g.data ?? []).map((cut: any) => normalizeCutoffRow(cut)).filter((cut: any) => !isEnglish(cut.area) && Number(cut.grade) <= 8), issues: await loadIssues(db, k.data ?? []), national: await loadNational(db), permission });
      }
      case "pending_summary": {
        const k = await fetchAll((a, b) => db.select("answer_keys", "id,academic_year,school_grade,exam_type,area,variant,items", { range: [a, b], order: [["id", "asc"]] }));
        if (k.error) return json({ error: "점검 항목 항목을 불러오지 못하였습니다." }, 500);
        const so = await db.select("admin_audit_log", "summary", { where: [["eq", "action", "suspect_ok"]], limit: 1000 });
        return json({ answer_keys: k.data ?? [], issues: await loadIssues(db, k.data ?? []), suspect_ok: so.error ? [] : (so.data ?? []).map((x: any) => String(x.summary)) });
      }
      case "suspect_dismiss": {
        const sig = String(body.sig ?? "").replace(/[\u0000-\u001f]/g, "").slice(0, 300);
        if (sig.length < 3) return json({ error: "확인할 항목을 찾지 못하였습니다." }, 400);
        await db.delete("admin_audit_log", { where: [["eq", "action", "suspect_ok"], ["eq", "summary", sig]] });
        const ins = await db.insert("admin_audit_log", { admin_code: "suspect_ok", admin_name: adminDisplay || "관리자", action: "suspect_ok", summary: sig });
        if (ins.error) return json({ error: "처리하지 못하였습니다. 잠시 후 다시 시도하여 주시기 바랍니다." }, 500);
        await audit("resolve_issue", `정답 오류 의심 항목을 정답 이상 없음으로 확인하였습니다. (${String(body.title ?? "").replace(/\s+/g, " ").trim().slice(0, 120)})`);
        return json({ success: true });
      }
      case "save_national": {
        const m = metaFromFields(body);
        if (!/^20\d{2}$/.test(m.year) || !["1", "2", "3"].includes(m.grade) || !m.examType || !m.area) return json({ error: "시험 정보를 확인하여 주시기 바랍니다." }, 400);
        const mx = isInquiry(m.area) ? 50 : 100;
        const mean = Number(body.mean);
        if (body.mean === "" || body.mean == null || !Number.isFinite(mean) || mean < 0 || mean > mx) return json({ error: `전국 평균은 0점 이상 ${mx}점 이하로 입력하여 주시기 바랍니다.` }, 400);
        const sd = body.stdev === "" || body.stdev == null ? null : Number(body.stdev);
        if (sd !== null && (!Number.isFinite(sd) || sd < 0 || sd > mx)) return json({ error: "표준편차를 확인하여 주시기 바랍니다." }, 400);
        const pc = body.participants === "" || body.participants == null ? null : Number(body.participants);
        if (pc !== null && (!Number.isInteger(pc) || pc < 1 || pc > 2000000)) return json({ error: "전국 응시자 수를 확인하여 주시기 바랍니다." }, 400);
        const r = await db.upsert("national_stats", { academic_year: Number(m.year), school_grade: Number(m.grade), exam_type: m.examType, area: m.area, mean, stdev: sd, participants: pc, updated_at: new Date().toISOString() }, { onConflict: "academic_year,school_grade,exam_type,area" });
        if (r.error) return json({ error: "전국 통계를 저장하지 못하였습니다. national_stats 표를 만들었는지 확인하시기 바랍니다." }, 500);
        await audit("save_national", `${displayLabel({ ...m, date: "", dateEnd: "" })}의 전국 평균 ${mean}점을 저장하였습니다.`);
        return json({ success: true });
      }
      case "delete_national": {
        const m = metaFromFields(body);
        if (!/^20\d{2}$/.test(m.year) || !["1", "2", "3"].includes(m.grade) || !m.examType || !m.area) return json({ error: "시험 정보를 확인하여 주시기 바랍니다." }, 400);
        const r = await db.delete("national_stats", { where: [["eq", "academic_year", Number(m.year)], ["eq", "school_grade", Number(m.grade)], ["eq", "exam_type", m.examType], ["eq", "area", m.area]] });
        if (r.error) return json({ error: "전국 통계를 삭제하지 못하였습니다." }, 500);
        await audit("save_national", `${displayLabel({ ...m, date: "", dateEnd: "" })}의 전국 통계를 삭제하였습니다.`);
        return json({ success: true });
      }
      case "record_changes": {
        const raw = Array.isArray(body.releases) ? body.releases.slice(0, 200) : [];
        const clean: ChangeRelease[] = raw.map((r: any) => ({
          version: String(r?.version ?? "").slice(0, 30),
          // 작성자 이름 기록은 시험 자료 업로드 완료 기록(김현겸)만 허용한다.
          author: r?.author === "김현겸" ? "김현겸" : undefined,
          changes: (Array.isArray(r?.changes) ? r.changes : []).filter((s: unknown) => typeof s === "string").map((s: unknown) => String(s).trim().slice(0, 600)).filter(Boolean).slice(0, 60),
        })).filter((r: ChangeRelease) => /^\d{4}-\d{2}-\d{2}-\d{1,3}$/.test(r.version) && r.changes.length);
        await recordChanges(db, clean);
        return json({ success: true });
      }
      case "admin_logout": {
        await audit("admin_logout", body.auto ? "조작이 없어 자동으로 로그아웃되었습니다." : "관리자 로그아웃");
        return json({ success: true });
      }
      case "access_log": {
        // 접근 기록은 작업 기록과 구분하여, 학생과 관리자의 로그인과 실패한 시도만 모아 보여 준다.
        const r = await db.select("admin_audit_log", "id,created_at,admin_code,admin_name,action,summary", { where: [["in", "action", ["student_login", "student_login_failed", "admin_login", "admin_login_failed", "admin_logout"]]], limit: 500, order: [["created_at", "desc"]] });
        if (r.error) return json({ error: "접근 기록을 불러오지 못하였습니다." }, 500);
        return json({ logs: r.data ?? [] });
      }
      case "audit_log": {
        await recordSystemUpdate(db);
        const cleanQ = String(body.q ?? "").replace(/[%,()*\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
        const actQ = /^[a-z_]{1,40}$/.test(String(body.act ?? "")) ? String(body.act) : "";
        const fromQ = /^\d{4}-\d{2}-\d{2}$/.test(String(body.from ?? "")) ? String(body.from) : "";
        const toQ = /^\d{4}-\d{2}-\d{2}$/.test(String(body.to ?? "")) ? String(body.to) : "";
        const auditWhere: any[] = [["not", "action", "in", "(pending_issue,issue_kept,file_checked,suspect_ok,cutoff_extra,student_login_failed,admin_login_failed,notice_store,admin_account,admin_account_override)"]];
        if (actQ) auditWhere.push(["eq", "action", actQ]);
        if (fromQ) auditWhere.push(["gte", "created_at", `${fromQ}T00:00:00+09:00`]);
        if (toQ) auditWhere.push(["lte", "created_at", `${toQ}T23:59:59.999+09:00`]);
        if (cleanQ) auditWhere.push(["or", `summary.ilike.%${cleanQ}%,admin_name.ilike.%${cleanQ}%,admin_code.ilike.%${cleanQ}%`]);
        const r = await db.select("admin_audit_log", "id,created_at,admin_code,admin_name,action,summary", { where: auditWhere, limit: 1500, order: [["created_at", "desc"]] });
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
        const name = String(s?.name ?? "").trim().slice(0, 30);
        const payload: any = { student_code: code, birthdate, name: name || null };
        let r = s.id ? await db.update("students", payload, { where: [["eq", "id", s.id]], single: "maybe", returning: "id" }) : await db.insert("students", payload, { single: "single", returning: "id" });
        if (r.error && !name) { delete payload.name; r = s.id ? await db.update("students", payload, { where: [["eq", "id", s.id]], single: "maybe", returning: "id" }) : await db.insert("students", payload, { single: "single", returning: "id" }); }
        if (r.error && name) return json({ error: "학생 이름을 저장하지 못하였습니다. db/migrations/2026-12-28-student-name.sql을 먼저 실행하여 주시기 바랍니다." }, 400);
        if (r.error) return json({ error: "학생 정보를 저장하지 못하였습니다. 코드 중복 여부를 확인하여 주시기 바랍니다." }, 400);
        if (!r.data) return json({ error: "학생을 찾지 못하였습니다." }, 404);
        await audit("save_student", `학생 ${s.id ? "수정" : "등록"}: ${code}`);
        return json({ student: r.data });
      }
      case "delete_student": {
        const id = String(body.id ?? ""); if (!id) return json({ error: "학생 ID가 필요합니다." }, 400);
        const code = await studentCodeOf(id);
        const c = await db.delete("scores", { where: [["eq", "student_id", id]] }); if (c.error) return json({ error: "연결된 성적을 삭제하지 못하였습니다." }, 400);
        const r = await db.delete("students", { where: [["eq", "id", id]], single: "maybe", returning: "id" }); if (r.error || !r.data) return json({ error: "학생을 삭제하지 못하였습니다." }, 400);
        await audit("delete_student", `학생 삭제: ${code} (연결된 성적 포함)`);
        return json({ success: true });
      }
      case "save_score": {
        const s = body.score;
        const label = displayLabel(metaFromFields(s));
        if (!s?.student_id || (!s?.academic_year && !s?.exam_type && !s?.area) || label.length > 160) return json({ error: "학생 또는 과목명을 확인하여 주시기 바랍니다." }, 400);
        const v = validateWritableMeta(metaFromFields(s));
        if (v.error || !v.meta) return json({ error: v.error }, 400);
        const maxScore = maxScoreForArea(v.meta.area);
        const absent = s?.absent === true;
        let n: any = Number(s?.score);
        let answersToStore: any = null;
        let touchAnswers = true;
        if (absent) {
          // 결시: 답안을 비우고, 응시 인원과 석차 산출에서 제외한다.
          n = 0;
        } else if (s?.answers && Array.isArray(s.answers.a)) {
          // 정답 채점: 서버가 등록된 정답, 배점으로 원점수를 다시 계산하며, 화면에서 전달된 점수는 사용하지 않는다.
          const keyRow = await findAnswerKey(db, v.meta, String(s.answers.variant ?? ""));
          if (!keyRow) return json({ error: "해당 시험, 영역의 정답이 등록되어 있지 않습니다. 정답 관리에서 먼저 등록하여 주시기 바랍니다." }, 400);
          const a = sanitizeAnswers(s.answers.a, keyRow.items.length);
          n = gradeAnswers(keyRow.items, a);
          answersToStore = { variant: keyRow.variant, a };
        } else if (s?.keep_answers && s?.id) {
          const prev = await db.select("scores", "id,score,answers,academic_year,school_grade,exam_type,exam_date,area", { where: [["eq", "id", s.id]], single: "maybe" });
          if (prev.error || !prev.data?.answers) return json({ error: "기존 답안 기록을 확인하지 못하였습니다." }, 400);
          if (examKeyOfRow(prev.data) !== examKey(v.meta)) return json({ error: "정답 채점으로 입력한 성적은 시험 종류와 영역을 변경할 수 없습니다. 채점 화면에서 다시 입력하여 주시기 바랍니다." }, 400);
          n = Number(prev.data.score);
          touchAnswers = false;
        } else if (!validScore(n, maxScore) || String(s.score ?? "").trim() === "") {
          return json({ error: `0~${maxScore}점 사이의 원점수(소수점 첫째 자리까지)를 확인하여 주시기 바랍니다.` }, 400);
        } else {
          const variant = String(s?.variant ?? s?.answers?.variant ?? "").trim();
          if (cutoffVariantRequired(v.meta.year, v.meta.grade, v.meta.area)) {
            if (!CUTOFF_VARIANTS[v.meta.area].includes(variant)) return json({ error: "선택과목을 선택하여 주시기 바랍니다. 고등학교 3학년 국어 영역과 수학 영역은 선택과목별 예상 등급컷으로 판정합니다." }, 400);
            answersToStore = { variant };
          } else if (variant) return json({ error: "이 시험에는 선택과목이 없습니다." }, 400);
        }
        if (!absent && !validScore(n, maxScore)) return json({ error: `원점수는 0~${maxScore}점 사이여야 합니다.` }, 400);
        const siblings = await db.select("scores", "id,academic_year,school_grade,exam_type,exam_date,area", { where: [["eq", "student_id", s.student_id]] });
        if (siblings.error) return json({ error: "성적을 저장하지 못하였습니다." }, 500);
        if ((siblings.data ?? []).some((x: any) => String(x.id) !== String(s.id ?? "") && sameSitting(rowMeta(x), v.meta))) return json({ error: "동일한 학생, 시험, 영역의 성적이 이미 등록되어 있습니다." }, 409);
        // 결시는 원점수 열의 빈 값에 의존하지 않고 별도 구분 열로 저장한다. (원점수는 0으로 둔다.)
        const record: any = { student_id: s.student_id, score: absent ? 0 : n, absent, ...metaColumns(v.meta) };
        if (touchAnswers) record.answers = answersToStore;
        const r = s.id ? await db.update("scores", record, { where: [["eq", "id", s.id]], single: "maybe", returning: "id" }) : await insertWithLegacySubject(db, "scores", record, label, { single: "single", returning: "id" });
        if (r.error || !r.data) { console.error("save_score failed", r.error); return json({ error: "성적을 저장하지 못하였습니다." }, 400); }
        await audit("save_score", `성적 ${s.id ? "수정" : "등록"}: ${await studentCodeOf(s.student_id)} / ${label} / ${absent ? "미응시" : `${n}점`}${answersToStore ? " (정답 채점)" : ""}${s.id ? "" : " / 비공개"}`);
        return json({ score: r.data, computed_score: n });
      }
      case "delete_score": {
        const id = String(body.id ?? ""); if (!id) return json({ error: "성적 ID가 필요합니다." }, 400);
        const prev = await db.select("scores", "student_id,score,academic_year,school_grade,exam_type,exam_date,area", { where: [["eq", "id", id]], single: "maybe" });
        const r = await db.delete("scores", { where: [["eq", "id", id]], single: "maybe", returning: "id" }); if (r.error || !r.data) return json({ error: "성적을 삭제하지 못하였습니다." }, 400);
        await audit("delete_score", prev.data ? `성적 삭제: ${await studentCodeOf(prev.data.student_id)} / ${displayLabelOfRow(prev.data)} / ${prev.data.score}점` : `성적 삭제: ${id}`);
        return json({ success: true });
      }
      case "save_cutoff": {
        const label = displayLabel(metaFromFields(body)), grade = Number(body.grade), min_score = Number(body.min_score);
        if (isEnglish(body.area)) return json({ error: "영어 영역은 절대평가이므로 등록할 필요가 없습니다." }, 400);
        const maxScore = maxScoreForArea(body.area);
        if ((!body.academic_year && !body.exam_type && !body.area) || label.length > 160 || !Number.isInteger(grade) || grade < 1 || grade > 8 || !validScore(min_score, maxScore)) return json({ error: `과목, 1~8등급, 0~${maxScore}점 기준 원점수(소수점 첫째 자리까지)를 확인하여 주시기 바랍니다.` }, 400);
        const v = validateWritableMeta(metaFromFields(body), false);
        if (v.error || !v.meta) return json({ error: v.error }, 400);
        const variant = String(v.meta.variant ?? "");
        if (cutoffVariantRequired(v.meta.year, v.meta.grade, v.meta.area) ? !CUTOFF_VARIANTS[v.meta.area].includes(variant) : variant !== "") return json({ error: cutoffVariantRequired(v.meta.year, v.meta.grade, v.meta.area) ? "선택과목을 선택하여 주시기 바랍니다." : "이 시험에는 선택과목이 없습니다." }, 400);
        const sameGrade = await db.select("grade_cutoffs", "id,academic_year,school_grade,exam_type,exam_date,area", { where: [["eq", "grade", grade]] });
        if (sameGrade.error) return json({ error: "등급 컷을 저장하지 못하였습니다. docs/database-schema.md와 db/schema.sql의 테이블 설정을 확인하여 주시기 바랍니다." }, 400);
        const wanted = examKey(v.meta);
        const found = (sameGrade.data ?? []).find((x: any) => examKeyOfRow(x) === wanted);
        const editId = body.id ? String(body.id) : "";
        if (editId && found && String(found.id) !== editId) return json({ error: "동일한 시험, 영역, 등급의 기준 원점수가 이미 등록되어 있습니다." }, 409);
        const record = { grade, min_score, ...metaColumns(v.meta), area: encodeCutoffArea(v.meta.area, variant) };
        const targetId = editId || (found ? String(found.id) : "");
        const r = targetId
          ? await db.update("grade_cutoffs", record, { where: [["eq", "id", targetId]], single: "single", returning: "id,grade,min_score,academic_year,school_grade,exam_type,exam_date,area" })
          : await insertWithLegacySubject(db, "grade_cutoffs", record, label, { single: "single", returning: "id,grade,min_score,academic_year,school_grade,exam_type,exam_date,area" });
        if (r.error) return json({ error: "등급 컷을 저장하지 못하였습니다. docs/database-schema.md와 db/schema.sql의 테이블 설정을 확인하여 주시기 바랍니다." }, 400);
        await audit("save_cutoff", `등급 기준 ${editId ? "수정" : "등록"}: ${label} / ${grade}등급 / ${min_score}점`);
        return json({ cutoff: normalizeCutoffRow(r.data) });
      }

      case "preview_sample_cutoffs": {
        // 표본 기관(대성마이맥)의 예상 등급컷을 읽어 미리보기만 반환한다. 저장은 관리자가 확인한 뒤 save_cutoffs로 한다.
        const year = String(body.academic_year ?? body.year ?? ""), grade = String(body.school_grade ?? body.grade ?? "");
        const examType = String(body.exam_type ?? body.examType ?? "").trim(), area = String(body.area ?? "").trim(), variant = String(body.variant ?? "").trim();
        if (grade !== "3" || !["국어 영역", "수학 영역"].includes(area)) return json({ error: "표본 기관의 예상 등급컷 불러오기는 고등학교 3학년 국어 영역과 수학 영역에서만 사용할 수 있습니다." }, 400);
        const known: Record<string, number> = {
          "2023|3월 전국연합학력평가": 362, "2023|4월 전국연합학력평가": 366, "2023|7월 전국연합학력평가": 373, "2023|10월 전국연합학력평가": 377,
          "2024|6월 대학수학능력시험 모의평가": 370, "2024|9월 대학수학능력시험 모의평가": 374, "2024|11월 대학수학능력시험": 378,
          "2024|3월 전국연합학력평가": 388, "2024|5월 전국연합학력평가": 391, "2024|7월 전국연합학력평가": 395, "2024|10월 전국연합학력평가": 399,
          "2025|6월 대학수학능력시험 모의평가": 392, "2025|9월 대학수학능력시험 모의평가": 396, "2025|11월 대학수학능력시험": 402,
          "2025|3월 전국연합학력평가": 413, "2025|5월 전국연합학력평가": 416, "2025|7월 전국연합학력평가": 420, "2025|10월 전국연합학력평가": 424,
          "2026|6월 대학수학능력시험 모의평가": 417, "2026|9월 대학수학능력시험 모의평가": 421, "2026|11월 대학수학능력시험": 427,
          "2026|3월 전국연합학력평가": 438, "2026|5월 전국연합학력평가": 441, "2026|7월 전국연합학력평가": 445, "2026|10월 전국연합학력평가": 449,
          "2027|6월 대학수학능력시험 모의평가": 442, "2027|9월 대학수학능력시험 모의평가": 446, "2027|11월 대학수학능력시험": 452
        };
        const fetchPage = async (groupNo: number) => {
          const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), 12000);
          try {
            const r = await fetch(`https://www.mimacstudy.com/hmockTest/HmockAnalysisExamPointCut.ds?groupNo=${groupNo}`, { signal: ctrl.signal, headers: { "User-Agent": "Mozilla/5.0 (compatible; CheongunChallenge/1.0)" } });
            if (!r.ok) throw new Error(`표본 기관 페이지 응답 ${r.status}`);
            const buf = await r.arrayBuffer();
            if (buf.byteLength > 3000000) throw new Error("표본 기관 페이지가 지나치게 큽니다.");
            const utf8 = new TextDecoder("utf-8").decode(buf);
            if (utf8.includes("등급컷") || utf8.includes("국어")) return utf8;
            return new TextDecoder("euc-kr").decode(buf);
          } finally { clearTimeout(timer); }
        };
        let groupNo = known[`${year}|${examType}`];
        let html = "";
        try {
          if (!groupNo) {
            // 새 시험은 가장 최근에 확인된 페이지의 날짜 탭에서 같은 달의 시험을 찾는다.
            html = await fetchPage(452);
            const month = Number((examType.match(/^(\d+)월/) || [])[1] || 0);
            const tabs = [...html.matchAll(/groupNo=(\d+)[^>]*>([^<]{1,30})</g)].map(m => ({ no: Number(m[1]), label: m[2].trim() }));
            const hit = examType.includes("대학수학능력시험") && !examType.includes("모의평가")
              ? tabs.find(t => t.label === "수능")
              : tabs.find(t => Number((t.label.match(/^(\d+)\./) || [])[1] || 0) === month);
            if (!hit) return json({ error: "표본 기관 페이지에서 선택한 시험을 찾지 못하였습니다. 시험이 시행된 뒤 다시 시도하거나 기준 원점수를 직접 입력하여 주시기 바랍니다." }, 404);
            groupNo = hit.no; html = "";
          }
          if (!html) html = await fetchPage(groupNo);
        } catch (e: any) {
          return json({ error: `표본 기관 페이지를 읽지 못하였습니다. (${String(e?.message || e)}) 기준 원점수를 직접 입력하여 주시기 바랍니다.` }, 502);
        }
        const text = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ");
        const status = text.includes("확정 등급컷") ? "확정 등급컷" : text.includes("예상 등급컷") ? "예상 등급컷" : "등급컷";
        const updated = (text.match(/UPDATE\s*([0-9]{1,2}-[0-9]{1,2}\s*[0-9]{1,2}:[0-9]{2})/) || [])[1] || "";
        const title = (text.match(/고3\s*([^\s]{0,20}(?:수능|학력평가|모의평가))/) || [])[1] || "";
        const subject = area.replace(" 영역", "");
        const heading = variant ? `${subject} - ${variant}` : subject;
        const headingPattern = new RegExp(heading.split("").map((c) => c === " " ? "\\s*" : c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(""));
        const headingMatch = text.match(headingPattern);
        if (!headingMatch || headingMatch.index === undefined) return json({ error: `표본 기관 페이지에서 '${heading}' 표를 찾지 못하였습니다. 선택과목을 확인하여 주시기 바랍니다.` }, 404);
        const section = text.slice(headingMatch.index, headingMatch.index + 1200);
        const cuts: { grade: number; min_score: number }[] = [];
        for (let g = 1; g <= 8; g++) {
          const m = section.match(new RegExp(`${g}등급\\s+(\\d{1,3})(?:\\s*-\\s*(\\d{1,3}))?(?=\\s|$)`));
          if (!m) return json({ error: `표본 기관 페이지에서 ${g}등급 기준 원점수를 읽지 못하였습니다. 값을 채우지 않았으므로 직접 입력하여 주시기 바랍니다.` }, 502);
          cuts.push({ grade: g, min_score: Number(m[2] ?? m[1]) });
        }
        for (let i = 1; i < cuts.length; i++) {
          if (cuts[i].min_score < 0 || cuts[i].min_score > 100 || cuts[0].min_score > 100 || cuts[i].min_score >= cuts[i - 1].min_score) return json({ error: "불러온 기준 원점수가 등급 순서와 맞지 않아 값을 채우지 않았습니다. 직접 입력하여 주시기 바랍니다." }, 502);
        }
        return json({ cuts, status, updated, title, group_no: groupNo });
      }
      case "save_cutoffs": {
        // 한 영역의 1~8등급 기준 원점수를 한 번에 저장한다. 비어 있는 등급은 등록하지 않고, 이미 등록된 등급이 비어 있으면 삭제한다.
        const label = displayLabel(metaFromFields(body));
        if ((!body.academic_year && !body.exam_type && !body.area) || label.length > 160) return json({ error: "시험 정보가 올바르지 않습니다." }, 400);
        if (isEnglish(body.area)) return json({ error: "영어 영역은 절대평가이므로 등록할 필요가 없습니다." }, 400);
        const allDelete = Array.isArray(body.cuts) && body.cuts.length > 0 && body.cuts.every((c: any) => c?.min_score === null || c?.min_score === undefined || String(c?.min_score).trim() === "");
        const v = validateWritableMeta(metaFromFields(body), false, allDelete);
        if (v.error || !v.meta) return json({ error: v.error }, 400);
        const variant = String(v.meta.variant ?? "");
        if (cutoffVariantRequired(v.meta.year, v.meta.grade, v.meta.area) ? !CUTOFF_VARIANTS[v.meta.area].includes(variant) : variant !== "") return json({ error: cutoffVariantRequired(v.meta.year, v.meta.grade, v.meta.area) ? "선택과목을 선택하여 주시기 바랍니다." : "이 시험에는 선택과목이 없습니다." }, 400);
        const maxScore = maxScoreForArea(v.meta.area);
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
        const exRes = await fetchAll((a, b) => db.select("grade_cutoffs", "id,grade,academic_year,school_grade,exam_type,exam_date,area", { where: [["lte", "grade", 8]], range: [a, b], order: [["id", "asc"]] }));
        if (exRes.error) return json({ error: "등급 컷을 저장하지 못하였습니다. docs/database-schema.md와 db/schema.sql의 테이블 설정을 확인하여 주시기 바랍니다." }, 400);
        const key = examKey(v.meta);
        const existing = new Map<number, any>();
        const extras: any[] = [];
        // 이전에 응시 일자별로 중복 등록된 기준이 있으면 하나로 통합하고 나머지는 삭제한다.
        for (const x of exRes.data ?? []) {
          if (examKeyOfRow(x) !== key) continue;
          if (existing.has(Number(x.grade))) extras.push(x.id); else existing.set(Number(x.grade), x);
        }
        const toInsert: any[] = [], toUpdate: any[] = [], toDelete: any[] = [...extras];
        for (const [g, n] of wanted) {
          const ex = existing.get(g);
          if (n === null) { if (ex) toDelete.push(ex.id); continue; }
          const rec = { grade: g, min_score: n, ...metaColumns(v.meta), area: encodeCutoffArea(v.meta.area, variant) };
          if (ex) toUpdate.push({ id: ex.id, ...rec }); else toInsert.push(rec);
        }
        if (toDelete.length) { const r = await db.delete("grade_cutoffs", { where: [["in", "id", toDelete]] }); if (r.error) return json({ error: "등급 컷을 삭제하지 못하였습니다." }, 400); }
        for (const row of toUpdate) { const { id, ...values } = row; const r = await db.update("grade_cutoffs", values, { where: [["eq", "id", id]] }); if (r.error) return json({ error: "등급 기준 원점수를 저장하지 못하였습니다." }, 400); }
        if (toInsert.length) { const r = await insertWithLegacySubject(db, "grade_cutoffs", toInsert, label); if (r.error) return json({ error: "등급 컷을 저장하지 못하였습니다. docs/database-schema.md와 db/schema.sql의 테이블 설정을 확인하여 주시기 바랍니다." }, 400); }
        if (body.extras && typeof body.extras === "object") {
          const cleanEx: Record<string, any> = {};
          for (let g = 1; g <= 8; g++) {
            const row = body.extras[String(g)];
            if (!row) continue;
            const std = row.std !== "" && row.std != null && Number.isFinite(Number(row.std)) ? Number(row.std) : null;
            const cum = row.cum !== "" && row.cum != null && Number.isFinite(Number(row.cum)) ? Number(row.cum) : null;
            if (std !== null || cum !== null) cleanEx[String(g)] = { std, cum };
          }
          await db.delete("admin_audit_log", { where: [["eq", "action", "cutoff_extra"], ["eq", "admin_code", key]] });
          if (Object.keys(cleanEx).length) {
            await db.insert("admin_audit_log", { admin_code: key, admin_name: "시스템", action: "cutoff_extra", summary: JSON.stringify(cleanEx) });
          }
        }
        await closeIssues(db, { y: v.meta.year, g: v.meta.grade, t: v.meta.examType, a: v.meta.area, v: variant }, "등급컷");
        await audit("save_cutoffs", `등급 기준 저장: ${label} / 저장 ${toInsert.length + toUpdate.length}건, 삭제 ${toDelete.length}건`);
        return json({ saved: toInsert.length + toUpdate.length, deleted: toDelete.length });
      }
      case "delete_cutoff": {
        const id = String(body.id ?? ""); if (!id) return json({ error: "등급 컷 ID가 필요합니다." }, 400);
        const existing = await db.select("grade_cutoffs", "id,grade,min_score,academic_year,school_grade,exam_type,exam_date,area", { where: [["eq", "id", id]], single: "maybe" }); if (existing.error || !existing.data) return json({ error: "등급 컷을 찾지 못하였습니다." }, 404); if (isEnglish(existing.data.area)) return json({ error: "영어 영역은 절대평가 과목이므로 관리 대상에 해당하지 않습니다." }, 400); const r = await db.delete("grade_cutoffs", { where: [["eq", "id", id]], single: "maybe", returning: "id" }); if (r.error || !r.data) return json({ error: "등급 컷을 삭제하지 못하였습니다." }, 400);
        await audit("delete_cutoff", `등급 기준 삭제: ${displayLabelOfRow(existing.data)} / ${existing.data.grade}등급 / ${existing.data.min_score}점`);
        return json({ success: true });
      }
      case "save_answer_key": {
        const m: ExamMeta = { year: String(body.year ?? ""), grade: String(body.grade ?? ""), examType: String(body.examType ?? "").trim(), date: "", dateEnd: "", area: String(body.area ?? "").trim() };
        const variant = String(body.variant ?? "").trim().slice(0, 30);
        const chk = validateWritableMeta(m, false);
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
        const maxScore = maxScoreForArea(m.area);
        if (total > maxScore + 1e-6) return json({ error: `배점의 합계(${Math.round(total * 10) / 10}점)가 ${maxScore}점을 넘을 수 없습니다.` }, 400);
        const rec = { academic_year: m.year, school_grade: m.grade, exam_type: m.examType, area: m.area, variant, items, updated_at: new Date().toISOString() };
        const up = await db.upsert("answer_keys", rec, { onConflict: "academic_year,school_grade,exam_type,area,variant", single: "single", returning: "id" });
        if (up.error) return json({ error: "정답을 저장하지 못하였습니다. docs/database-schema.md와 db/schema.sql의 테이블 설정을 확인하여 주시기 바랍니다." }, 400);
        const rg = await regradeScores(db, m, variant, items);
        await audit("save_answer_key", `정답 저장: ${m.year}학년도 ${m.grade}학년 ${m.examType} / ${m.area}${variant ? ` / ${variant}` : ""} / ${items.length}문항, 배점 합계 ${Math.round(total * 10) / 10}점 / 재채점 ${rg.regraded}건(점수 변경 ${rg.changed}건)`);
        return json({ saved: true, regraded: rg.regraded, changed: rg.changed, total: Math.round(total * 10) / 10 });
      }
      case "auto_answer_key":
      case "auto_points": {
        const m: ExamMeta = { year: String(body.year ?? ""), grade: String(body.grade ?? ""), examType: String(body.examType ?? "").trim(), date: "", dateEnd: "", area: String(body.area ?? "").trim() };
        const variant = String(body.variant ?? "").trim().slice(0, 30);
        const chk = validateWritableMeta(m, false);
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
        if (r.status !== "same") await systemAudit(isPts ? "auto_points" : "auto_answer_key", `${exam}: ${note[r.status ?? ""] ?? what}`); // 변경이 없었던 경우는 기록하지 않는다.
        return json({ status: r.status, diff: r.diff ?? [] });
      }
      case "log_auto_failure": {
        const clip = (v: unknown, n: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
        const exam = `${clip(body.year, 4)}학년도 ${clip(body.grade, 1)}학년 ${clip(body.examType, 40)} / ${clip(body.area, 20)}${clip(body.variant, 30) ? ` / ${clip(body.variant, 30)}` : ""}`;
        const what = body.what === "배점" ? "배점" : "정답";
        await systemAudit("auto_read_failed", `${exam}: ${what}을 파일에서 자동으로 반영하지 못하였습니다. 사유: ${clip(body.reason, 200)}`);
        const fy = clip(body.year, 4), fg = clip(body.grade, 1), ft = clip(body.examType, 40), fa = clip(body.area, 20);
        if (fy && fg && ft && fa && !NET_ERR.test(String(body.reason ?? ""))) await openIssue(db, { k: "readfail", y: fy, g: fg, t: ft, a: fa, v: clip(body.variant, 30), w: what, r: clip(body.reason, 160) });
        return json({ success: true });
      }
      case "rename_exam_type": {
        const y = String(body.year ?? ""), g = String(body.grade ?? ""), from = String(body.from ?? ""), to = String(body.to ?? "");
        if (!/^20\d{2}$/.test(y) || !["1", "2", "3"].includes(g) || !has(TYPE_CODES, from) || !has(TYPE_CODES, to) || from === to) return json({ error: "변경할 시험 명칭이 올바르지 않습니다." }, 400);
        const fc = TYPE_CODES[from], tc = TYPE_CODES[to];
        if (examTypeFits(y, g, fc) || !examTypeFits(y, g, tc) || (g !== "3" && !LOWER_GRADE_CODES.includes(tc))) return json({ error: EXAM_NAME_RULE }, 400);
        const ak = await db.select("answer_keys", "id,area,variant", { where: [["eq", "academic_year", y], ["eq", "school_grade", g], ["eq", "exam_type", from]] });
        const tk = await db.select("answer_keys", "area,variant", { where: [["eq", "academic_year", y], ["eq", "school_grade", g], ["eq", "exam_type", to]] });
        if (ak.error || tk.error) return json({ error: "기존 정답을 확인하지 못하였습니다." }, 500);
        const clash = (ak.data ?? []).filter((a: any) => (tk.data ?? []).some((b: any) => b.area === a.area && String(b.variant ?? "") === String(a.variant ?? "")));
        if (clash.length) return json({ error: `변경하려는 명칭(${to})으로 이미 등록된 정답이 있어 합칠 수 없습니다. (${[...new Set(clash.map((c: any) => c.area))].join(", ")})` }, 400);
        const oldPrefix = `${y}학년도 고등학교 ${g}학년 ${from}`;
        // 등급 기준은 같은 이름이 이미 있으면 합치지 않는다. (시험, 영역 단위)
        const cutRows = await fetchAll((a, b) => db.select("grade_cutoffs", "id,area", { where: [["eq", "academic_year", y], ["eq", "school_grade", g], ["eq", "exam_type", from]], range: [a, b], order: [["id", "asc"]] }));
        if (cutRows.error) return json({ error: "등급 기준을 확인하지 못하였습니다." }, 500);
        const cutUnits = [...new Map((cutRows.data ?? []).map((r: any) => [String(r.area), r])).values()];
        for (const unit of cutUnits) {
          const ex = await db.select("grade_cutoffs", "id", { where: [["eq", "academic_year", y], ["eq", "school_grade", g], ["eq", "exam_type", to], ["eq", "area", unit.area]], limit: 1 });
          if (!ex.error && (ex.data ?? []).length) return json({ error: "변경하려는 명칭으로 이미 등록된 등급 기준이 있어 합칠 수 없습니다." }, 400);
        }
        let keys = 0, scoresN = 0, cuts = 0;
        if ((ak.data ?? []).length) {
          const u = await db.update("answer_keys", { exam_type: to }, { where: [["eq", "academic_year", y], ["eq", "school_grade", g], ["eq", "exam_type", from]] });
          if (u.error) return json({ error: "정답의 시험 명칭을 변경하지 못하였습니다." }, 400);
          keys = (ak.data ?? []).length;
        }
        for (const table of ["scores", "grade_cutoffs"]) {
          const u = await db.update(table, { exam_type: to }, { where: [["eq", "academic_year", y], ["eq", "school_grade", g], ["eq", "exam_type", from]], returning: "id" });
          if (u.error) return json({ error: `${table === "scores" ? "성적" : "등급 기준"}의 시험 명칭을 변경하지 못하였습니다. 같은 이름의 자료가 이미 있는지 확인하여 주시기 바랍니다.` }, 400);
          if (table === "scores") scoresN = (u.data ?? []).length; else cuts = (u.data ?? []).length;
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
          const mv = await db.moveFile(f.path, [ng, bits[1], bits[2]].join("/"));
          if (mv.error) failed++; else { moved++; oldPaths.push(String(f.path)); }
        }
        if (oldPaths.length) { try { await db.delete("admin_audit_log", { where: [["eq", "action", "file_checked"], ["in", "summary", oldPaths]] }); } catch { /* 무시 */ } }
        try {
          const pend = await db.select("admin_audit_log", "id,summary", { where: [["eq", "action", "pending_issue"]], limit: 500 });
          const ids = (pend.data ?? []).filter((r: any) => { try { const p = JSON.parse(r.summary); return p.y === y && p.g === g && p.t === from; } catch { return false; } }).map((r: any) => r.id);
          if (ids.length) await db.delete("admin_audit_log", { where: [["in", "id", ids]] });
        } catch { /* 무시 */ }
        await audit("rename_exam_type", `시험 명칭 변경: ${oldPrefix} → ${to} (파일 ${moved}건, 정답 ${keys}건, 성적 ${scoresN}건, 등급 기준 ${cuts}건${failed ? `, 이동하지 못한 파일 ${failed}건` : ""})`);
        return json({ success: true, files: moved, keys, scores: scoresN, cuts, failed });
      }
      case "file_check_state": {
        const ver = /^p[0-9a-z]{1,8}$/.test(String(body.ver ?? "")) ? String(body.ver) : "p0";
        const r = await fetchAll((a, b) => db.select("admin_audit_log", "summary", { where: [["eq", "action", "file_checked"], ["eq", "admin_code", ver]], range: [a, b], order: [["id", "asc"]] }));
        return json({ paths: r.error ? [] : (r.data ?? []).map((x: any) => String(x.summary)) });
      }
      case "mark_files_checked": {
        const ver = /^p[0-9a-z]{1,8}$/.test(String(body.ver ?? "")) ? String(body.ver) : "p0";
        const paths = (Array.isArray(body.paths) ? body.paths : []).map((x: unknown) => String(x ?? "").slice(0, 300)).filter(Boolean).slice(0, 60);
        if (paths.length) {
          await db.delete("admin_audit_log", { where: [["eq", "action", "file_checked"], ["eq", "admin_code", ver], ["in", "summary", paths]] });
          await db.insert("admin_audit_log", paths.map((p: string) => ({ admin_code: ver, admin_name: "시스템", action: "file_checked", summary: p })));
        }
        return json({ success: true });
      }
      case "answer_review_status": {
        const ver = /^review-[a-z0-9-]{1,16}$/.test(String(body.version ?? "")) ? String(body.version) : "review-1";
        const f = await db.select("admin_audit_log", "id", { where: [["eq", "action", "answer_review"], ["eq", "admin_code", ver]], limit: 1 });
        return json({ done: !f.error && (f.data ?? []).length > 0 });
      }
      case "answer_review_done": {
        const clip = (v: unknown, n: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
        const ver = /^review-[a-z0-9-]{1,16}$/.test(String(body.version ?? "")) ? String(body.version) : "review-1";
        const files = Math.max(0, Math.min(9999, Number(body.files) || 0));
        await db.insert("admin_audit_log", { admin_code: ver, admin_name: "시스템", action: "answer_review", summary: `기존에 등록된 정답 및 해설, 문제지 파일 ${files}건을 ${ver === "review-manual" ? "다시" : "자동으로"} 점검하였습니다. ${clip(body.summary, 300)}` });
        return json({ success: true });
      }
      case "resolve_issue": {
        const id = String(body.id ?? ""), mode = String(body.mode ?? "");
        if (!/^is-[0-9a-f]{12}$/.test(id) || !["apply", "keep"].includes(mode)) return json({ error: "처리 방식이 올바르지 않습니다." }, 400);
        const row = await db.select("admin_audit_log", "id,summary", { where: [["eq", "action", "pending_issue"], ["eq", "admin_code", id]], single: "maybe" });
        if (row.error || !row.data) return json({ error: "이미 처리되었거나 찾을 수 없는 항목입니다." }, 404);
        let p: any = null;
        try { p = JSON.parse(row.data.summary); } catch { /* 아래에서 처리 */ }
        if (!p) { await db.delete("admin_audit_log", { where: [["eq", "id", row.data.id]] }); return json({ error: "항목 정보를 읽지 못하여 목록에서 제거하였습니다." }, 400); }
        const label = `${p.y}학년도 ${p.g}학년 ${p.t} / ${p.a}${p.v ? ` / ${p.v}` : ""} / ${p.w}`;
        if (mode === "keep") {
          await db.insert("admin_audit_log", { admin_code: id, admin_name: "시스템", action: "issue_kept", summary: String((p.k === "conflict" ? p.f : p.r) ?? "") });
          await db.delete("admin_audit_log", { where: [["eq", "id", row.data.id]] });
          await audit("resolve_issue", `점검 항목 처리: ${label} / ${p.k === "conflict" ? "기존 값 유지" : "확인 완료로 표시"}`);
          return json({ success: true });
        }
        if (p.k !== "conflict") return json({ error: "파일 값으로 변경할 수 없는 항목입니다." }, 400);
        const m: ExamMeta = { year: p.y, grade: p.g, examType: p.t, date: "", dateEnd: "", area: p.a };
        const cur = await db.select("answer_keys", "id,items", { where: [["eq", "academic_year", m.year], ["eq", "school_grade", m.grade], ["eq", "exam_type", m.examType], ["eq", "area", m.area], ["eq", "variant", p.v ?? ""]], single: "maybe" });
        if (cur.error || !cur.data || !Array.isArray(cur.data.items)) return json({ error: "기존 정답을 찾지 못하였습니다." }, 404);
        const f = String(p.f ?? "").split(",");
        const items = cur.data.items.map((it: any, i: number) => {
          const v = f[i];
          if (v === undefined || v === "") return it;
          if (p.w === "배점") { const n = Number(v); return { ans: it.ans, pts: Number.isFinite(n) && n > 0 && n <= 10 ? n : it.pts }; }
          return { ans: v, pts: it.pts };
        });
        const sum = Math.round(items.reduce((a: number, x: any) => a + (Number(x.pts) || 0), 0) * 10) / 10;
        if (sum > maxScoreForArea(m.area) + 1e-6) return json({ error: `변경 후 배점의 합계(${sum}점)가 만점을 넘어 변경하지 못하였습니다.` }, 400);
        const up = await db.upsert("answer_keys", { academic_year: m.year, school_grade: m.grade, exam_type: m.examType, area: m.area, variant: p.v ?? "", items, updated_at: new Date().toISOString() }, { onConflict: "academic_year,school_grade,exam_type,area,variant", single: "single", returning: "id" });
        if (up.error) return json({ error: "정답을 저장하지 못하였습니다." }, 400);
        const complete = items.every((x: any) => Number(x.pts) > 0 && String(x.ans ?? "") !== "");
        const rg = complete ? await regradeScores(db, m, p.v ?? "", items as AnswerItem[]) : { regraded: 0, changed: 0 };
        await db.delete("admin_audit_log", { where: [["eq", "id", row.data.id]] });
        await audit("resolve_issue", `점검 항목 처리: ${label} / 파일 값으로 변경(다른 문항 ${(p.d ?? []).length}개)${complete ? ` / 재채점 ${rg.regraded}건(점수 변경 ${rg.changed}건)` : ""}`);
        return json({ success: true, regraded: rg.regraded, changed: rg.changed });
      }
      case "delete_answer_key": {
        const id = String(body.id ?? ""); if (!id) return json({ error: "정답 ID가 필요합니다." }, 400);
        const prev = await db.select("answer_keys", "academic_year,school_grade,exam_type,area,variant", { where: [["eq", "id", id]], single: "maybe" });
        const r = await db.delete("answer_keys", { where: [["eq", "id", id]], single: "maybe", returning: "id" });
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
          const r = await db.update("scores", { published_at: when }, { where: [["in", "id", part]] });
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
