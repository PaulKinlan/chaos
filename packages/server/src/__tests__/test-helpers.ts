// Shared in-memory KvAdapter and RelayContext harness for Node unit tests.

import type {
  KvAdapter,
  KvAtomicOperation,
  KvCheck,
  KvCommitResult,
  KvEntry,
  KvKey,
  KvListOptions,
  KvListSelector,
  KvSetOptions,
} from "../kv-adapter.ts";
import { encodeKvKey } from "../kv-sqlite.ts";
import { handleRelayRequest } from "../router.ts";
import {
  createBaseRelayContext,
  type RelayContext,
  type RuntimeEnv,
  runWithRelayContext,
} from "../runtime.ts";

interface StoredEntry {
  key: KvKey;
  value: unknown;
  versionstamp: string;
  expiresAt: number | null;
}

const PREFIX_END = "\x03";

export class InMemoryKvAdapter implements KvAdapter {
  private readonly entries = new Map<string, StoredEntry>();
  private seq = 0;

  private nextVersionstamp(): string {
    this.seq += 1;
    return `${Date.now().toString(36).padStart(10, "0")}-${
      this.seq.toString(36).padStart(5, "0")
    }`;
  }

  private getActive(encoded: string, now: number): StoredEntry | null {
    const item = this.entries.get(encoded);
    if (!item) return null;
    if (item.expiresAt !== null && item.expiresAt <= now) {
      this.entries.delete(encoded);
      return null;
    }
    return item;
  }

  async get<T = unknown>(key: KvKey): Promise<KvEntry<T>> {
    const item = this.getActive(encodeKvKey(key), Date.now());
    if (!item) return { key, value: null, versionstamp: null };
    return {
      key,
      value: structuredClone(item.value) as T,
      versionstamp: item.versionstamp,
    };
  }

  async set(
    key: KvKey,
    value: unknown,
    options?: KvSetOptions,
  ): Promise<{ ok: boolean; versionstamp: string }> {
    const encoded = encodeKvKey(key);
    const versionstamp = this.nextVersionstamp();
    const expiresAt = options?.expireIn && options.expireIn > 0
      ? Date.now() + options.expireIn
      : null;
    this.entries.set(encoded, {
      key,
      value: structuredClone(value),
      versionstamp,
      expiresAt,
    });
    return { ok: true, versionstamp };
  }

  async delete(key: KvKey): Promise<void> {
    this.entries.delete(encodeKvKey(key));
  }

  async *list<T = unknown>(
    selector: KvListSelector,
    options?: KvListOptions,
  ): AsyncIterable<KvEntry<T>> {
    const now = Date.now();
    let startEnc: string | null = null;
    let endEnc: string | null = null;

    if ("prefix" in selector) {
      if (selector.prefix.length > 0) {
        startEnc = encodeKvKey(selector.prefix);
        endEnc = startEnc.slice(0, -1) + PREFIX_END;
      }
    } else {
      startEnc = encodeKvKey(selector.start);
      endEnc = encodeKvKey(selector.end);
    }

    const matched: Array<[string, StoredEntry]> = [];
    for (const [encoded, item] of this.entries) {
      if (item.expiresAt !== null && item.expiresAt <= now) {
        this.entries.delete(encoded);
        continue;
      }
      if (startEnc !== null && encoded < startEnc) continue;
      if (endEnc !== null && encoded >= endEnc) continue;
      matched.push([encoded, item]);
    }

    matched.sort((a, b) =>
      options?.reverse
        ? b[0].localeCompare(a[0])
        : a[0].localeCompare(b[0])
    );

    const limited = options?.limit !== undefined
      ? matched.slice(0, options.limit)
      : matched;

    for (const [, item] of limited) {
      yield {
        key: item.key,
        value: structuredClone(item.value) as T,
        versionstamp: item.versionstamp,
      };
    }
  }

  atomic(): KvAtomicOperation {
    const checks: KvCheck[] = [];
    const mutations: Array<
      | { type: "set"; key: KvKey; value: unknown; expireIn?: number }
      | { type: "delete"; key: KvKey }
    > = [];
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
        const now = Date.now();
        for (const chk of checks) {
          const active = self.getActive(encodeKvKey(chk.key), now);
          const currentVs = active ? active.versionstamp : null;
          if (currentVs !== chk.versionstamp) {
            return { ok: false };
          }
        }
        const vs = self.nextVersionstamp();
        for (const m of mutations) {
          const encoded = encodeKvKey(m.key);
          if (m.type === "delete") {
            self.entries.delete(encoded);
          } else {
            const expiresAt = m.expireIn && m.expireIn > 0
              ? now + m.expireIn
              : null;
            self.entries.set(encoded, {
              key: m.key,
              value: structuredClone(m.value),
              versionstamp: vs,
              expiresAt,
            });
          }
        }
        return { ok: true, versionstamp: vs };
      },
    };

    return op;
  }
}

export function createTestRelay(env: RuntimeEnv = {}) {
  const kv = new InMemoryKvAdapter();
  const backgroundTasks: Promise<unknown>[] = [];
  const ctx: RelayContext = createBaseRelayContext({
    runtime: "cloudflare-workers",
    deploymentId: "unit-test",
    env: {
      CHAOS_ADMIN_KEY: "test-admin-key",
      CHAOS_ENCRYPTION_KEY: "test-encryption-key",
      ...env,
    },
    getKv: () => kv,
    getKvAsync: async () => kv,
    isKvAvailable: () => true,
    waitUntil: (promise) => {
      backgroundTasks.push(promise.catch(() => {}));
    },
    ws: {
      pushToUser: () => {},
      getConnectionCount: () => 0,
    },
  });

  const baseUrl = "http://localhost:8787";

  const request = async (
    pathOrUrl: string,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = pathOrUrl.startsWith("http")
      ? pathOrUrl
      : `${baseUrl}${pathOrUrl}`;
    const req = new Request(url, init);
    return runWithRelayContext(ctx, () => handleRelayRequest(req, ctx));
  };

  const authRequest = (
    apiKey: string,
    path: string,
    init: RequestInit = {},
  ): Promise<Response> => {
    return request(path, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
        ...(init.headers || {}),
      },
    });
  };

  const flushBackground = async (): Promise<void> => {
    await Promise.allSettled(backgroundTasks.splice(0));
  };

  return { baseUrl, kv, ctx, request, authRequest, flushBackground };
}
