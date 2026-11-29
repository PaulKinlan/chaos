// Durable Object SQLite-backed implementation of KvAdapter.
// Preserves tuple-ordering, prefix/range scans, TTL expiration, and
// atomic check-and-set semantics (used by claimDelivery and redeemDeviceLink).

import type {
  KvAdapter,
  KvAtomicOperation,
  KvCheck,
  KvCommitResult,
  KvEntry,
  KvKey,
  KvKeyPart,
  KvListOptions,
  KvListSelector,
  KvSetOptions,
} from "./kv-adapter.ts";

export interface SqlCursorLike {
  toArray(): Record<string, unknown>[];
}

export interface SqlStorageLike {
  exec(query: string, ...bindings: unknown[]): SqlCursorLike;
}

export interface TransactionRunner {
  transactionSync<T>(fn: () => T): T;
}

const PART_END = "\x02";
const PREFIX_END = "\x03";

function escapeStringPart(value: string): string {
  // Escape \x01, \x02, \x03 so PART_END / PREFIX_END never collide with data
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code === 1 || code === 2 || code === 3) {
      out += "\x01" + String.fromCharCode(code);
    } else {
      out += value[i];
    }
  }
  return out;
}

function encodeNumber(n: number): string {
  const buf = new ArrayBuffer(8);
  const view = new DataView(buf);
  view.setFloat64(0, n, false);
  const bytes = new Uint8Array(buf);
  // Flip sign bit for positives, or all bits for negatives (IEEE-754 order)
  if ((bytes[0] & 0x80) !== 0) {
    for (let i = 0; i < 8; i++) bytes[i] ^= 0xff;
  } else {
    bytes[0] ^= 0x80;
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function encodePart(part: KvKeyPart): string {
  if (typeof part === "string") {
    return "s" + escapeStringPart(part) + PART_END;
  }
  if (typeof part === "number") {
    return "n" + encodeNumber(part) + PART_END;
  }
  if (typeof part === "boolean") {
    return "b" + (part ? "1" : "0") + PART_END;
  }
  if (typeof part === "bigint") {
    const sign = part < 0n ? "0" : "1";
    const absHex = (part < 0n ? -part : part).toString(16).padStart(32, "0");
    return "i" + sign + absHex + PART_END;
  }
  const hex = Array.from(part, (b) => b.toString(16).padStart(2, "0")).join("");
  return "u" + hex + PART_END;
}

export function encodeKvKey(key: KvKey): string {
  let out = "";
  for (const part of key) {
    out += encodePart(part);
  }
  return out;
}

function serializeKeyJson(key: KvKey): string {
  return JSON.stringify(
    key.map((p) => {
      if (typeof p === "bigint") return { __type: "bigint", v: p.toString() };
      if (p instanceof Uint8Array) {
        return { __type: "bytes", v: Array.from(p) };
      }
      return p;
    }),
  );
}

function deserializeKeyJson(raw: string): KvKey {
  const parsed = JSON.parse(raw) as unknown[];
  return parsed.map((item) => {
    if (item && typeof item === "object" && "__type" in item) {
      const typed = item as { __type: string; v: unknown };
      if (typed.__type === "bigint") return BigInt(String(typed.v));
      if (typed.__type === "bytes") {
        return new Uint8Array(typed.v as number[]);
      }
    }
    return item as KvKeyPart;
  });
}

export function initKvSchema(sql: SqlStorageLike): void {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS kv_store (
      encoded_key TEXT PRIMARY KEY,
      key_json TEXT NOT NULL,
      value_json TEXT NOT NULL,
      versionstamp TEXT NOT NULL,
      expires_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_kv_expires
      ON kv_store (expires_at)
      WHERE expires_at IS NOT NULL;
  `);
}

export function purgeExpiredKvEntries(
  sql: SqlStorageLike,
  now = Date.now(),
): number {
  const existing = sql.exec(
    "SELECT COUNT(*) AS cnt FROM kv_store WHERE expires_at IS NOT NULL AND expires_at <= ?",
    now,
  ).toArray()[0] as { cnt?: number } | undefined;
  const count = Number(existing?.cnt ?? 0);
  if (count > 0) {
    sql.exec(
      "DELETE FROM kv_store WHERE expires_at IS NOT NULL AND expires_at <= ?",
      now,
    );
  }
  return count;
}

export function nextExpiryTimestamp(sql: SqlStorageLike): number | null {
  const row = sql.exec(
    "SELECT MIN(expires_at) AS next_exp FROM kv_store WHERE expires_at IS NOT NULL",
  ).toArray()[0] as { next_exp?: number | null } | undefined;
  return typeof row?.next_exp === "number" ? row.next_exp : null;
}

type Mutation =
  | { type: "set"; key: KvKey; value: unknown; expireIn?: number }
  | { type: "delete"; key: KvKey };

export class SqliteKvAdapter implements KvAdapter {
  private seq = 0;

  constructor(
    private readonly sql: SqlStorageLike,
    private readonly txRunner?: TransactionRunner,
  ) {}

  private nextVersionstamp(): string {
    this.seq = (this.seq + 1) % 1_000_000;
    return `${Date.now().toString(36).padStart(10, "0")}-${
      this.seq.toString(36).padStart(5, "0")
    }`;
  }

  private runInTx<T>(fn: () => T): T {
    if (this.txRunner) {
      return this.txRunner.transactionSync(fn);
    }
    return fn();
  }

  private readActiveRow(
    encodedKey: string,
    now: number,
  ): { value_json: string; versionstamp: string } | null {
    const row = this.sql.exec(
      "SELECT value_json, versionstamp, expires_at FROM kv_store WHERE encoded_key = ?",
      encodedKey,
    ).toArray()[0] as
      | {
        value_json: string;
        versionstamp: string;
        expires_at: number | null;
      }
      | undefined;

    if (!row) return null;
    if (row.expires_at !== null && row.expires_at <= now) {
      this.sql.exec("DELETE FROM kv_store WHERE encoded_key = ?", encodedKey);
      return null;
    }
    return row;
  }

  async get<T = unknown>(key: KvKey): Promise<KvEntry<T>> {
    const encodedKey = encodeKvKey(key);
    const row = this.readActiveRow(encodedKey, Date.now());
    if (!row) {
      return { key, value: null, versionstamp: null };
    }
    return {
      key,
      value: JSON.parse(row.value_json) as T,
      versionstamp: row.versionstamp,
    };
  }

  async set(
    key: KvKey,
    value: unknown,
    options?: KvSetOptions,
  ): Promise<{ ok: boolean; versionstamp: string }> {
    const encodedKey = encodeKvKey(key);
    const versionstamp = this.nextVersionstamp();
    const expiresAt = options?.expireIn && options.expireIn > 0
      ? Date.now() + options.expireIn
      : null;
    this.sql.exec(
      `INSERT INTO kv_store (encoded_key, key_json, value_json, versionstamp, expires_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(encoded_key) DO UPDATE SET
         key_json = excluded.key_json,
         value_json = excluded.value_json,
         versionstamp = excluded.versionstamp,
         expires_at = excluded.expires_at`,
      encodedKey,
      serializeKeyJson(key),
      JSON.stringify(value),
      versionstamp,
      expiresAt,
    );
    return { ok: true, versionstamp };
  }

  async delete(key: KvKey): Promise<void> {
    this.sql.exec(
      "DELETE FROM kv_store WHERE encoded_key = ?",
      encodeKvKey(key),
    );
  }

  async *list<T = unknown>(
    selector: KvListSelector,
    options?: KvListOptions,
  ): AsyncIterable<KvEntry<T>> {
    const now = Date.now();
    const order = options?.reverse ? "DESC" : "ASC";
    const limit = options?.limit;

    let rows: Record<string, unknown>[];
    if ("prefix" in selector) {
      if (selector.prefix.length === 0) {
        const query = `SELECT key_json, value_json, versionstamp FROM kv_store
           WHERE (expires_at IS NULL OR expires_at > ?)
           ORDER BY encoded_key ${order}` +
          (limit !== undefined ? " LIMIT ?" : "");
        rows = limit !== undefined
          ? this.sql.exec(query, now, limit).toArray()
          : this.sql.exec(query, now).toArray();
      } else {
        const startEnc = encodeKvKey(selector.prefix);
        const endEnc = startEnc.slice(0, -1) + PREFIX_END;
        const query = `SELECT key_json, value_json, versionstamp FROM kv_store
           WHERE encoded_key >= ? AND encoded_key < ?
             AND (expires_at IS NULL OR expires_at > ?)
           ORDER BY encoded_key ${order}` +
          (limit !== undefined ? " LIMIT ?" : "");
        rows = limit !== undefined
          ? this.sql.exec(query, startEnc, endEnc, now, limit).toArray()
          : this.sql.exec(query, startEnc, endEnc, now).toArray();
      }
    } else {
      const startEnc = encodeKvKey(selector.start);
      const endEnc = encodeKvKey(selector.end);
      const query = `SELECT key_json, value_json, versionstamp FROM kv_store
         WHERE encoded_key >= ? AND encoded_key < ?
           AND (expires_at IS NULL OR expires_at > ?)
         ORDER BY encoded_key ${order}` +
        (limit !== undefined ? " LIMIT ?" : "");
      rows = limit !== undefined
        ? this.sql.exec(query, startEnc, endEnc, now, limit).toArray()
        : this.sql.exec(query, startEnc, endEnc, now).toArray();
    }

    for (const row of rows) {
      yield {
        key: deserializeKeyJson(row.key_json as string),
        value: JSON.parse(row.value_json as string) as T,
        versionstamp: row.versionstamp as string,
      };
    }
  }

  atomic(): KvAtomicOperation {
    const checks: KvCheck[] = [];
    const mutations: Mutation[] = [];
    const self = this;

    const op: KvAtomicOperation = {
      check(...items: KvCheck[]) {
        checks.push(...items);
        return op;
      },
      set(key: KvKey, value: unknown, options?: KvSetOptions) {
        mutations.push({
          type: "set",
          key,
          value,
          expireIn: options?.expireIn,
        });
        return op;
      },
      delete(key: KvKey) {
        mutations.push({ type: "delete", key });
        return op;
      },
      async commit(): Promise<KvCommitResult> {
        return self.runInTx(() => {
          const now = Date.now();
          for (const chk of checks) {
            const existing = self.readActiveRow(encodeKvKey(chk.key), now);
            const currentVs = existing ? existing.versionstamp : null;
            if (currentVs !== chk.versionstamp) {
              return { ok: false };
            }
          }

          const vs = self.nextVersionstamp();
          for (const m of mutations) {
            const encodedKey = encodeKvKey(m.key);
            if (m.type === "delete") {
              self.sql.exec(
                "DELETE FROM kv_store WHERE encoded_key = ?",
                encodedKey,
              );
            } else {
              const expiresAt = m.expireIn && m.expireIn > 0
                ? now + m.expireIn
                : null;
              self.sql.exec(
                `INSERT INTO kv_store (encoded_key, key_json, value_json, versionstamp, expires_at)
                 VALUES (?, ?, ?, ?, ?)
                 ON CONFLICT(encoded_key) DO UPDATE SET
                   key_json = excluded.key_json,
                   value_json = excluded.value_json,
                   versionstamp = excluded.versionstamp,
                   expires_at = excluded.expires_at`,
                encodedKey,
                serializeKeyJson(m.key),
                JSON.stringify(m.value),
                vs,
                expiresAt,
              );
            }
          }
          return { ok: true, versionstamp: vs };
        });
      },
    };

    return op;
  }
}
