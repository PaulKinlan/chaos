// KV persistence layer for the relay server.
// Uses the active RelayContext's KvAdapter (Durable Object SQLite on
// Cloudflare Workers).
//
// Every KV operation is instrumented (instrumentKv): timed, slow ops warned,
// errors logged with context, and bounded by a hard timeout. Rolling counters +
// last error are exposed via kvStats() so /health can show storage health at a
// glance, and kvHealthCheck() does a live round-trip on demand (GET /health?deep=1).

import type { UserSession } from "./auth.ts";
import type { KvAdapter } from "./kv-adapter.ts";
import { logger } from "./logger.ts";
import { getEnv, getRelayContext, type KvStatsState } from "./runtime.ts";

const fallbackStats: KvStatsState = {
  ops: 0,
  errors: 0,
  timeouts: 0,
  lastError: null,
};

function getStatsState(): KvStatsState {
  return getRelayContext()?.kvStats ?? fallbackStats;
}

export class KvTimeoutError extends Error {
  constructor(op: string, ms: number) {
    super(`KV op "${op}" timed out after ${ms}ms`);
    this.name = "KvTimeoutError";
  }
}

/** Rolling KV health counters for /health — in-memory, instant. */
export function kvStats(): {
  ops: number;
  errors: number;
  timeouts: number;
  lastError: { op: string; error: string; ms: number; at: string } | null;
} {
  const s = getStatsState();
  return {
    ops: s.ops,
    errors: s.errors,
    timeouts: s.timeouts,
    lastError: s.lastError,
  };
}

/**
 * Run a single KV operation with timing, slow-op warnings, error logging, and a
 * hard timeout.
 */
export async function instrumentKv<T>(
  op: string,
  fn: () => Promise<T>,
): Promise<T> {
  const stats = getStatsState();
  const timeoutMs = Number(getEnv("KV_TIMEOUT_MS") || "5000");
  const slowMs = Number(getEnv("KV_SLOW_MS") || "1000");

  stats.ops++;
  const t = performance.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      fn(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new KvTimeoutError(op, timeoutMs)),
          timeoutMs,
        );
      }),
    ]);
    const ms = Math.round(performance.now() - t);
    if (ms >= slowMs) {
      logger.warn("kv", "Slow KV op", { op, ms });
    }
    return result;
  } catch (err) {
    const ms = Math.round(performance.now() - t);
    stats.errors++;
    if (err instanceof KvTimeoutError) stats.timeouts++;
    stats.lastError = {
      op,
      error: String(err),
      ms,
      at: new Date().toISOString(),
    };
    logger.error("kv", "KV op failed", { op, ms, error: String(err) });
    throw err;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Get the KV instance from the active RelayContext.
 * Returns null if no KV store is attached (e.g. standalone unit tests).
 */
export async function getKvAsync(): Promise<KvAdapter | null> {
  const ctx = getRelayContext();
  return ctx ? ctx.getKvAsync() : null;
}

/**
 * Check if KV is available synchronously.
 */
export function isKvAvailable(): boolean {
  const ctx = getRelayContext();
  return ctx ? ctx.isKvAvailable() : false;
}

/**
 * Get the KV instance synchronously (returns null if unavailable).
 * Prefer getKvAsync() for new code.
 */
export function getKv(): KvAdapter | null {
  const ctx = getRelayContext();
  return ctx ? ctx.getKv() : null;
}

/**
 * Live KV round-trip (write + read back), bounded by the op timeout.
 */
export async function kvHealthCheck(): Promise<
  { ok: boolean; ms: number; error?: string }
> {
  const store = await getKvAsync();
  if (!store) return { ok: false, ms: 0, error: "kv unavailable" };
  const t = performance.now();
  try {
    await instrumentKv("healthCheck", async () => {
      await store.set(["health", "ping"], Date.now());
      const r = await store.get<number>(["health", "ping"]);
      if (!r.value) throw new Error("ping readback empty");
    });
    return { ok: true, ms: Math.round(performance.now() - t) };
  } catch (err) {
    return {
      ok: false,
      ms: Math.round(performance.now() - t),
      error: String(err),
    };
  }
}

// ── Session operations ──

export async function kvSetSession(
  apiKey: string,
  session: UserSession,
): Promise<void> {
  const store = await getKvAsync();
  if (!store) return;
  await instrumentKv(
    "setSession",
    () => store.set(["sessions", apiKey], session),
  );
}

export async function kvGetSession(
  apiKey: string,
): Promise<UserSession | null> {
  const store = await getKvAsync();
  if (!store) return null;
  return instrumentKv(
    "getSession",
    async () => (await store.get<UserSession>(["sessions", apiKey])).value,
  );
}

export async function kvDeleteSession(apiKey: string): Promise<void> {
  const store = await getKvAsync();
  if (!store) return;
  await instrumentKv("deleteSession", () => store.delete(["sessions", apiKey]));
}

// ── User index operations (userId -> apiKey reverse lookup) ──

export async function kvSetUserIndex(
  userId: string,
  apiKey: string,
): Promise<void> {
  const store = await getKvAsync();
  if (!store) return;
  await instrumentKv(
    "setUserIndex",
    () => store.set(["users", userId], apiKey),
  );
}

export async function kvGetUserIndex(userId: string): Promise<string | null> {
  const store = await getKvAsync();
  if (!store) return null;
  return instrumentKv(
    "getUserIndex",
    async () => (await store.get<string>(["users", userId])).value,
  );
}

// ── Channel index operations (channelId -> userId lookup) ──

export async function kvSetChannelIndex(
  channelId: string,
  userId: string,
): Promise<void> {
  const store = await getKvAsync();
  if (!store) return;
  await instrumentKv(
    "setChannelIndex",
    () => store.set(["channels", channelId], userId),
  );
}

export async function kvGetChannelOwner(
  channelId: string,
): Promise<string | null> {
  const store = await getKvAsync();
  if (!store) return null;
  return instrumentKv(
    "getChannelOwner",
    async () => (await store.get<string>(["channels", channelId])).value,
  );
}

export async function kvDeleteChannelIndex(channelId: string): Promise<void> {
  const store = await getKvAsync();
  if (!store) return;
  await instrumentKv(
    "deleteChannelIndex",
    () => store.delete(["channels", channelId]),
  );
}

// ── Public key index (fingerprint -> apiKey, for session reclaim) ──

export async function kvSetPubKeyIndex(
  fingerprint: string,
  apiKey: string,
): Promise<void> {
  const store = await getKvAsync();
  if (!store) return;
  await instrumentKv(
    "setPubKeyIndex",
    () => store.set(["pubkeys", fingerprint], apiKey),
  );
}

export async function kvGetPubKeyIndex(
  fingerprint: string,
): Promise<string | null> {
  const store = await getKvAsync();
  if (!store) return null;
  return instrumentKv(
    "getPubKeyIndex",
    async () => (await store.get<string>(["pubkeys", fingerprint])).value,
  );
}

// ── Server keypair operations ──

export interface StoredKeyPair {
  privateKey: JsonWebKey;
  publicKey: JsonWebKey;
}

export async function kvGetServerKeyPair(): Promise<StoredKeyPair | null> {
  const store = await getKvAsync();
  if (!store) return null;
  return instrumentKv(
    "getServerKeyPair",
    async () => (await store.get<StoredKeyPair>(["server", "keypair"])).value,
  );
}

export async function kvSetServerKeyPair(
  keypair: StoredKeyPair,
): Promise<void> {
  const store = await getKvAsync();
  if (!store) return;
  await instrumentKv(
    "setServerKeyPair",
    () => store.set(["server", "keypair"], keypair),
  );
}
