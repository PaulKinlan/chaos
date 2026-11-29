// Structured tuple-keyed KV adapter interface for Chaos Relay.
// Implemented by SqliteKvAdapter on Cloudflare Durable Object SQLite (and by
// in-memory test doubles in unit tests).

export type KvKeyPart = string | number | boolean | bigint | Uint8Array;
export type KvKey = readonly KvKeyPart[];

export interface KvEntry<T = unknown> {
  key: KvKey;
  value: T | null;
  versionstamp: string | null;
}

export type KvListSelector =
  | { prefix: KvKey }
  | { start: KvKey; end: KvKey };

export interface KvListOptions {
  limit?: number;
  reverse?: boolean;
}

export interface KvSetOptions {
  expireIn?: number;
}

export interface KvCheck {
  key: KvKey;
  versionstamp: string | null;
}

export interface KvCommitResult {
  ok: boolean;
  versionstamp?: string;
}

export interface KvAtomicOperation {
  check(...checks: KvCheck[]): KvAtomicOperation;
  set(key: KvKey, value: unknown, options?: KvSetOptions): KvAtomicOperation;
  delete(key: KvKey): KvAtomicOperation;
  commit(): Promise<KvCommitResult>;
}

export interface KvAdapter {
  get<T = unknown>(key: KvKey): Promise<KvEntry<T>>;
  set(
    key: KvKey,
    value: unknown,
    options?: KvSetOptions,
  ): Promise<{ ok: boolean; versionstamp: string }>;
  delete(key: KvKey): Promise<void>;
  list<T = unknown>(
    selector: KvListSelector,
    options?: KvListOptions,
  ): AsyncIterable<KvEntry<T>>;
  atomic(): KvAtomicOperation;
}
