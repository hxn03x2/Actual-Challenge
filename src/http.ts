// apikey는 이전 화면이 보내던 헤더로, 캐시된 옛 화면의 사전 요청(preflight)이 막히지 않도록 허용 목록에만 남겨 둡니다. 서버는 값을 검사하지 않습니다.
export const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
export const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...corsHeaders, "Content-Type": "application/json" },
});
export const enc = new TextEncoder();
// 접속자 IP: Cloudflare가 확인한 값을 우선 사용하고, 없으면 x-forwarded-for의 첫 값을 사용한다. (시도 횟수 제한 우회 방지)
export const clientIp = (req: Request) => (req.headers.get("cf-connecting-ip") ?? req.headers.get("x-forwarded-for") ?? "unknown").split(",")[0].trim() || "unknown";
export const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
export const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - s.length % 4) % 4)), c => c.charCodeAt(0));
export const encodeJson = (v: unknown) => b64url(enc.encode(JSON.stringify(v)));
