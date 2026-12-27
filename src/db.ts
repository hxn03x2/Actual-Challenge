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
// Neon Postgres + Cloudflare R2 어댑터 (기존 db.from / db.storage 호환)
// ---------------------------------------------------------------------------
export const safeIdent = (name: string) => {
  const clean = String(name || "").trim();
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(clean)) throw new Error(`Invalid SQL identifier: ${clean}`);
  return `"${clean}"`;
};

export const safeSelectList = (cols: string) => {
  const s = String(cols || "*").trim();
  if (s === "*") return "*";
  return s.split(",").map(c => safeIdent(c.trim())).join(", ");
};

export const JSONB_COLS = new Set(["items", "answers"]);

export const encodeVal = (col: string, val: unknown) => {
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
export const toHex = (buf: ArrayBuffer | Uint8Array) =>
  Array.from(buf instanceof Uint8Array ? buf : new Uint8Array(buf)).map(b => b.toString(16).padStart(2, "0")).join("");

export async function hmacSha256(key: Uint8Array | ArrayBuffer, data: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", k, enc.encode(data));
}

export async function sha256Hex(data: string): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", enc.encode(data)));
}

export const encodeS3Path = (p: string) => p.split("/").map(seg => encodeURIComponent(seg)).join("/");

export async function presignR2Url(env: Env, method: "GET" | "PUT", objectKey: string, expiresInSeconds = 3600): Promise<string> {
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

export function createNeonR2Client(env: Env) {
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

