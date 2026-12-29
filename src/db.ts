import { enc } from "./http";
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
// 데이터 접근: Neon Postgres SQL과 Cloudflare R2 바인딩을 직접 사용합니다.
// 모든 쿼리는 파라미터 바인딩으로 실행하며, 식별자는 허용 문자만 통과시킵니다.
// 결과 형식은 { data, error }로 통일하고, 오류는 던지지 않고 error로 반환합니다.
// ---------------------------------------------------------------------------

export type WhereClause =
  | ["eq" | "neq" | "gte" | "lte" | "like" | "ilike", string, unknown]
  | ["in", string, unknown[]]
  | ["not", string, string, unknown]
  | ["or", string];

export interface QueryOptions {
  where?: WhereClause[];
  order?: Array<[string, "asc" | "desc"]>;
  limit?: number;
  range?: [number, number];
  returning?: string;
  single?: "single" | "maybe";
  onConflict?: string;
}

export interface QueryResult {
  data: any;
  error: { message: string } | null;
}

export interface DataAccess {
  select(table: string, columns: string, opts?: QueryOptions): Promise<QueryResult>;
  insert(table: string, rows: any, opts?: QueryOptions): Promise<QueryResult>;
  update(table: string, values: Record<string, unknown>, opts?: QueryOptions): Promise<QueryResult>;
  upsert(table: string, rows: any, opts?: QueryOptions): Promise<QueryResult>;
  delete(table: string, opts?: QueryOptions): Promise<QueryResult>;
  listFiles(prefix?: string, opts?: { limit?: number; search?: string; sortBy?: { column?: string; order?: string } }): Promise<QueryResult>;
  listObjectKeys(): Promise<QueryResult>;
  listObjects(): Promise<QueryResult>;
  signedDownloadUrl(path: string, expiresIn?: number, downloadName?: string): Promise<QueryResult>;
  signedUploadUrl(path: string): Promise<QueryResult>;
  moveFile(fromPath: string, toPath: string): Promise<{ error: { message: string } | null }>;
  removeFiles(paths: string[]): Promise<{ error: { message: string } | null }>;
}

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

// jsonb 컬럼은 객체를 JSON 문자열로 인코딩해 바인딩합니다.
const JSONB_COLS = new Set(["items", "answers"]);

const encodeVal = (col: string, val: unknown) => {
  if (val === undefined) return null;
  if (val !== null && JSONB_COLS.has(col) && typeof val === "object") return JSON.stringify(val);
  return val;
};

// WHERE 절을 SQL과 파라미터 목록으로 바꿉니다. 파라미터 번호는 params 배열 위치를 따릅니다.
function buildWhere(where: WhereClause[] | undefined, params: any[]): string {
  if (!where?.length) return "";
  const clauses: string[] = [];
  const bind = (val: unknown) => { params.push(val); return `$${params.length}`; };
  for (const clause of where) {
    const [op, col, val, extra] = clause as [string, string, any, any];
    if (op === "or") {
      // "col.ilike.%term%,col2.eq.value" 형태의 OR 조건을 해석합니다.
      const parts = String(col || "").split(",").map(s => s.trim()).filter(Boolean);
      const sub: string[] = [];
      for (const part of parts) {
        const m = part.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\.(ilike|like|eq|neq)\.(.+)$/);
        if (!m) continue;
        const opMap: Record<string, string> = { ilike: "ILIKE", like: "LIKE", eq: "=", neq: "<>" };
        sub.push(`${safeIdent(m[1])} ${opMap[m[2]]} ${bind(m[3])}`);
      }
      if (sub.length) clauses.push(`(${sub.join(" OR ")})`);
      continue;
    }
    const c = safeIdent(col);
    if (op === "eq") clauses.push(val === null ? `${c} IS NULL` : `${c} = ${bind(val)}`);
    else if (op === "neq") clauses.push(val === null ? `${c} IS NOT NULL` : `${c} <> ${bind(val)}`);
    else if (op === "gte") clauses.push(`${c} >= ${bind(val)}`);
    else if (op === "lte") clauses.push(`${c} <= ${bind(val)}`);
    else if (op === "like") clauses.push(`${c} LIKE ${bind(val)}`);
    else if (op === "ilike") clauses.push(`${c} ILIKE ${bind(val)}`);
    else if (op === "in") {
      const vals = Array.isArray(val) ? val : [];
      clauses.push(vals.length ? `${c} IN (${vals.map(v => bind(v)).join(", ")})` : "FALSE");
    } else if (op === "not") {
      if (val === "is" && extra === null) clauses.push(`${c} IS NOT NULL`);
      else if (val === "in") {
        const list = Array.isArray(extra)
          ? extra
          : String(extra || "").replace(/^\(|\)$/g, "").split(",").map(s => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
        if (list.length) clauses.push(`${c} NOT IN (${list.map(v => bind(v)).join(", ")})`);
      } else if (val === "eq") clauses.push(`${c} <> ${bind(extra)}`);
    }
  }
  return clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "";
}

function finish(rows: any[], opts?: QueryOptions): QueryResult {
  if (opts?.single === "single") {
    if (!rows.length) return { data: null, error: { message: "Row not found" } };
    return { data: rows[0], error: null };
  }
  if (opts?.single === "maybe") return { data: rows[0] ?? null, error: null };
  return { data: rows, error: null };
}

const fail = (err: any): QueryResult => ({ data: null, error: { message: err?.message || String(err) } });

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

const encodeS3QueryValue = (v: string) => encodeURIComponent(v).replace(/[!'()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());

async function presignR2Url(env: Env, method: "GET" | "PUT", objectKey: string, expiresInSeconds = 3600, downloadName?: string): Promise<string> {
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
  // 다운로드 파일명은 서명 전에 쿼리에 포함하여야 합니다. 서명한 뒤에 값을 덧붙이면 서명이 일치하지 않습니다.
  if (downloadName) {
    qp.set("response-content-disposition", `attachment; filename*=UTF-8''${encodeS3QueryValue(downloadName)}`);
  }
  // 서명 규격은 매개변수 이름을 바이트 순서로 정렬합니다. localeCompare는 대소문자를
  // 구분하지 않아 소문자 response-content-disposition이 X-Amz-*보다 앞에 놓이고,
  // 저장소가 계산한 서명과 달라져 서명 불일치 오류가 발생합니다.
  const sortedParams = [...qp.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const canonicalQuery = sortedParams.map(([k, v]) => `${encodeS3QueryValue(k)}=${encodeS3QueryValue(v)}`).join("&");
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

export function createDataAccess(env: Env): DataAccess {
  const sql = neon(env.DATABASE_URL);
  const bucket = env.R2_BUCKET;

  const run = async (query: string, params: any[], opts?: QueryOptions): Promise<QueryResult> => {
    try {
      const rows = await sql(query, params);
      return finish(rows as any[], opts);
    } catch (err: any) {
      return fail(err);
    }
  };

  // INSERT와 UPSERT의 공통 실행. 충돌 대상이 지정되지 않으면 id를 기본값으로 삼습니다.
  const insertRows = async (table: string, payload: any, opts?: QueryOptions, upsert = false): Promise<QueryResult> => {
    try {
      const rows = Array.isArray(payload) ? payload : [payload];
      if (!rows.length) return { data: [], error: null };
      const cols = [...new Set(rows.flatMap((r: any) => Object.keys(r || {}).filter(k => r[k] !== undefined)))];
      const params: any[] = [];
      const valuesSql = rows.map((r: any) =>
        `(${cols.map(c => { params.push(encodeVal(c, r[c])); return `$${params.length}`; }).join(", ")})`
      ).join(", ");
      let query = `INSERT INTO ${safeIdent(table)} (${cols.map(safeIdent).join(", ")}) VALUES ${valuesSql}`;
      if (upsert) {
        const conflictCols = opts?.onConflict ? opts.onConflict.split(",").map(s => s.trim()).filter(Boolean) : ["id"];
        const conflictSet = new Set(conflictCols);
        const updateCols = cols.filter(c => !conflictSet.has(c));
        const conflictSql = conflictCols.map(safeIdent).join(", ");
        query += updateCols.length
          ? ` ON CONFLICT (${conflictSql}) DO UPDATE SET ${updateCols.map(c => `${safeIdent(c)} = EXCLUDED.${safeIdent(c)}`).join(", ")}`
          : ` ON CONFLICT (${conflictSql}) DO NOTHING`;
      }
      if (opts?.returning) query += ` RETURNING ${safeSelectList(opts.returning)}`;
      return run(query, params, opts);
    } catch (err: any) {
      return fail(err);
    }
  };

  return {
    async select(table, columns, opts) {
      try {
        const params: any[] = [];
        let query = `SELECT ${safeSelectList(columns)} FROM ${safeIdent(table)}${buildWhere(opts?.where, params)}`;
        if (opts?.order?.length) {
          query += ` ORDER BY ${opts.order.map(([col, dir]) => `${safeIdent(col)} ${dir === "desc" ? "DESC" : "ASC"}`).join(", ")}`;
        }
        // range는 양 끝을 포함하는 구간으로, limit과 offset으로 바꿔 실행합니다.
        let limit = opts?.limit;
        let offset: number | undefined;
        if (opts?.range) {
          const from = Math.max(0, Math.floor(opts.range[0]));
          const to = Math.max(from, Math.floor(opts.range[1]));
          offset = from;
          limit = to - from + 1;
        }
        if (limit !== undefined && limit !== null) query += ` LIMIT ${Math.max(0, Math.floor(limit))}`;
        if (offset !== undefined) query += ` OFFSET ${offset}`;
        return run(query, params, opts);
      } catch (err: any) {
        return fail(err);
      }
    },

    insert(table, rows, opts) {
      return insertRows(table, rows, opts, false);
    },

    upsert(table, rows, opts) {
      return insertRows(table, rows, opts, true);
    },

    async update(table, values, opts) {
      try {
        const entries = Object.entries(values || {}).filter(([, v]) => v !== undefined);
        if (!entries.length) return { data: null, error: null };
        const params: any[] = [];
        const sets = entries.map(([c, v]) => {
          params.push(encodeVal(c, v));
          return `${safeIdent(c)} = $${params.length}`;
        });
        let query = `UPDATE ${safeIdent(table)} SET ${sets.join(", ")}${buildWhere(opts?.where, params)}`;
        if (opts?.returning) query += ` RETURNING ${safeSelectList(opts.returning)}`;
        return run(query, params, opts);
      } catch (err: any) {
        return fail(err);
      }
    },

    async delete(table, opts) {
      try {
        const params: any[] = [];
        let query = `DELETE FROM ${safeIdent(table)}${buildWhere(opts?.where, params)}`;
        if (opts?.returning) query += ` RETURNING ${safeSelectList(opts.returning)}`;
        return run(query, params, opts);
      } catch (err: any) {
        return fail(err);
      }
    },

    // R2 바인딩으로 한 단계 아래의 폴더와 파일만 나열합니다.
    async listFiles(prefix = "", opts) {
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
                metadata: { size: obj.size, etag: obj.etag ?? null },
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
        return fail(err);
      }
    },

    // 폴더 구분 없이 전체 객체 키만 페이지 단위로 나열합니다. 운영 현황처럼 개수만
    // 필요한 경우 폴더마다 나누어 조회하지 않아 훨씬 빠르고 응답이 늦어지지 않습니다.
    async listObjectKeys() {
      try {
        const keys: string[] = [];
        let cursor: string | undefined;
        do {
          const res = await bucket.list({ limit: 1000, cursor });
          for (const obj of res.objects || []) keys.push(obj.key);
          cursor = res.truncated ? res.cursor : undefined;
        } while (cursor);
        return { data: keys, error: null };
      } catch (err: any) {
        return fail(err);
      }
    },

    // 폴더 구분 없이 전체 객체를 페이지 단위로 나열합니다. 파일 목록처럼 전체가
    // 필요한 경우 분류 폴더마다 따로 조회하면 조회 횟수가 파일 수만큼 늘어나
    // 일부 폴더 조회가 실패한 채 목록에서 조용히 빠질 수 있으므로 한 번에 읽습니다.
    async listObjects() {
      try {
        const objects: any[] = [];
        let cursor: string | undefined;
        do {
          const res = await bucket.list({ limit: 1000, cursor });
          for (const obj of res.objects || []) {
            objects.push({ key: obj.key, size: obj.size, etag: obj.etag ?? null, uploaded: obj.uploaded ? obj.uploaded.toISOString() : null });
          }
          cursor = res.truncated ? res.cursor : undefined;
        } while (cursor);
        return { data: objects, error: null };
      } catch (err: any) {
        return fail(err);
      }
    },

    async signedDownloadUrl(path, expiresIn = 3600, downloadName) {
      try {
        const obj = await bucket.head(path);
        if (!obj) return { data: null, error: { message: "파일을 찾을 수 없습니다." } };
        const signedUrl = await presignR2Url(env, "GET", path, expiresIn, downloadName);
        return { data: { signedUrl }, error: null };
      } catch (err: any) {
        return fail(err);
      }
    },

    async signedUploadUrl(path) {
      try {
        const signedUrl = await presignR2Url(env, "PUT", path, 3600);
        return { data: { signedUrl }, error: null };
      } catch (err: any) {
        return fail(err);
      }
    },

    async moveFile(fromPath, toPath) {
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

    async removeFiles(paths) {
      try {
        if (paths.length) await bucket.delete(paths);
        return { error: null };
      } catch (err: any) {
        return { error: { message: err?.message || String(err) } };
      }
    },
  };
}
