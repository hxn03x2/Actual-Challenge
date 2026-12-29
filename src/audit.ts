import { RELEASES } from "./releases";
// 변경 기록은 줄마다 "버전#번호" 키로 저장한다. 문구를 고쳐도 키가 같으면 다시 기록하지 않아 중복이 생기지 않고,
// 여러 번 수정한 끝에 마지막 파일 하나만 반영해도 그 파일에 들어 있는 모든 줄이 빠짐없이 기록된다.
// 서버 파일(RELEASES)과 화면 파일(CHANGELOG)이 같은 키를 쓰므로, 어느 쪽을 반영하든 같은 결과가 된다.
// (규칙: 기존 줄은 지우거나 순서를 바꾸지 않고, 새 내용은 새 버전으로 추가한다.)
// author가 있는 버전은 시스템이 아니라 해당 관리자 이름으로 기록한다(시험 자료 업로드 완료 기록 등).
export type ChangeRelease = { version: string; changes: string[]; author?: string };
export const recordedKeys = new Set<string>();
export let changeLogChain: Promise<void> = Promise.resolve();
export function recordChanges(db: any, releases: ChangeRelease[]): Promise<void> {
  changeLogChain = changeLogChain.then(() => doRecordChanges(db, releases)).catch(() => {});
  return changeLogChain;
}
export async function recordSystemUpdate(db: any) { await recordChanges(db, RELEASES); }
// 응답을 기다리게 하지 않고 뒤에서 기록한다. (어떤 오류가 나도 로그인과 관리자 요청에는 영향을 주지 않는다.)
export function recordInBackground(db: any) {
  try {
    void recordSystemUpdate(db).catch(() => {});
  } catch { /* 무시 */ }
}
export function mergeReleases(releases: ChangeRelease[]): ChangeRelease[] {
  const flat: ChangeRelease[] = [];
  const walk = (r: any) => { if (!r || typeof r !== "object") return; const changes: string[] = []; for (const c of (Array.isArray(r.changes) ? r.changes : [])) { if (typeof c === "string") changes.push(c); else walk(c); } flat.push({ version: String(r.version ?? ""), changes, author: typeof r.author === "string" && r.author.trim() ? r.author.trim() : undefined }); };
  releases.forEach(walk);
  const map = new Map<string, ChangeRelease>();
  for (const r of flat) {
    const cur = map.get(r.version) ?? { version: r.version, changes: [], author: r.author };
    for (const c of r.changes) if (!cur.changes.includes(c)) cur.changes.push(c);
    map.set(r.version, cur);
  }
  return [...map.values()];
}
export async function doRecordChanges(db: any, releasesIn: ChangeRelease[]) {
  const releases = mergeReleases(releasesIn);
  const all = releases.flatMap(r => r.changes.map((summary, i) => ({ r, summary: String(summary).slice(0, 500), i, key: `${r.version}#${i + 1}` })));
  if (all.every(x => recordedKeys.has(x.key))) return; // 이 서버에서 이미 확인한 내용이면 조회 없이 끝낸다.
  const found = await fetchAll((a, b) => db.select("admin_audit_log", "admin_code", { where: [["in", "action", ["system_update", "upload_exam_file"]]], range: [a, b], order: [["id", "asc"]] }));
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
      rows.push({ admin_code: key, admin_name: r.author || "시스템", action: r.author ? "upload_exam_file" : "system_update", summary: String(summary).slice(0, 500), created_at: new Date(Math.min(baseMs + ri * 60000 - i * 1000, nowMs - i * 1000)).toISOString() });
    });
  });
  let allOk = true;
  for (const part of chunk(rows, 20)) {
    let ins = await db.insert("admin_audit_log", part);
    if (ins.error) ins = await db.insert("admin_audit_log", part.map(({ created_at, ...rest }) => rest));
    if (ins.error) {
      for (const row of part) {
        let single = await db.insert("admin_audit_log", row);
        if (single.error) {
          const { created_at, ...rest } = row;
          single = await db.insert("admin_audit_log", rest);
        }
        if (single.error) allOk = false;
      }
    }
  }
  if (allOk) all.forEach(x => recordedKeys.add(x.key));
}

// 전체 조회가 필요한 곳은 응답 크기를 일정하게 유지하기 위해 1000행 단위 페이지로 나누어 모두 읽는다.
export async function fetchAll(build: (from: number, to: number) => any): Promise<{ data: any[] | null; error: any }> {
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

export function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

