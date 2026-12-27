import { json, enc, clientIp, b64url, fromB64url } from "./http";
// 요청에 유효한 관리자 인증 토큰이 있는지 확인한다. (오류가 나도 관리자가 아닌 것으로 본다.)
export async function isAdminRequest(req: Request, sessionSecret: string): Promise<boolean> {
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

// 학생 본인 확인 (시도 횟수 제한 포함)
export async function verifyStudent(db: any, req: Request, sessionSecret: string, rawCode: unknown, rawBirth: unknown): Promise<{ student?: any; failure?: Response }> {
  const code = String(rawCode ?? "").trim().toUpperCase();
  const birthdate = String(rawBirth ?? "").trim();
  if (!/^M[A-Z0-9]{5}$/.test(code) || !/^\d{8}$/.test(birthdate)) return { failure: json({ error: "개인식별코드 또는 생년월일이 올바르지 않습니다." }, 400) };
  const ip = clientIp(req);
  const ipHash = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(`${ip}|student|${code}|${sessionSecret}`))));
  const now = Date.now();
  const { data: attempt } = await db.select("admin_login_attempts", "failed_count,window_start,blocked_until", { where: [["eq", "ip_hash", ipHash]], single: "maybe" });
  if (attempt?.blocked_until && new Date(attempt.blocked_until).getTime() > now) return { failure: json({ error: "조회 시도 횟수가 제한을 초과하였습니다. 15분 후 다시 시도하여 주시기 바랍니다." }, 429) };
  const { data: student, error: studentError } = await db.select("students", "id,student_code", { where: [["eq", "student_code", code], ["eq", "birthdate", birthdate]], single: "maybe" });
  if (studentError || !student) {
    const withinWindow = attempt?.window_start && now - new Date(attempt.window_start).getTime() < 15 * 60 * 1000;
    const count = withinWindow ? Number(attempt.failed_count || 0) + 1 : 1;
    await db.upsert("admin_login_attempts", { ip_hash: ipHash, failed_count: count, window_start: withinWindow ? attempt.window_start : new Date(now).toISOString(), blocked_until: count >= 8 ? new Date(now + 15 * 60 * 1000).toISOString() : null }, { onConflict: "ip_hash" });
    return { failure: json({ error: count >= 8 ? "조회 시도 횟수가 제한을 초과하였습니다. 15분 후 다시 시도하여 주시기 바랍니다." : "개인식별코드 또는 생년월일이 올바르지 않습니다." }, count >= 8 ? 429 : 401) };
  }
  await db.delete("admin_login_attempts", { where: [["eq", "ip_hash", ipHash]] });
  return { student };
}

