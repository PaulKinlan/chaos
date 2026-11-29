// Runtime context abstraction for Chaos Relay.
// Isolates state per Durable Object instance (and per unit test) via
// AsyncLocalStorage.

import { AsyncLocalStorage } from "node:async_hooks";
import type { KvAdapter } from "./kv-adapter.ts";

export interface R2BucketLike {
  put(
    key: string,
    value: ArrayBuffer | Uint8Array | string,
    options?: {
      httpMetadata?: { contentType?: string };
      customMetadata?: Record<string, string>;
    },
  ): Promise<unknown>;
  get(key: string): Promise<
    {
      arrayBuffer(): Promise<ArrayBuffer>;
      httpMetadata?: { contentType?: string };
      size?: number;
    } | null
  >;
  delete(keys: string | string[]): Promise<void>;
}

export interface SendEmailLike {
  send(message: unknown): Promise<void>;
}

export interface RuntimeEnv {
  CHAOS_ADMIN_KEY?: string;
  CHAOS_ENCRYPTION_KEY?: string;
  CHAOS_EMAIL_DOMAIN?: string;
  CHAOS_PUBLIC_URL?: string;
  RESEND_API_KEY?: string;
  RESEND_WEBHOOK_SECRET?: string;
  LOG_LEVEL?: string;
  LOG_FORMAT?: string;
  WS_MAX_CONN_PER_USER?: string;
  WS_REAP_INTERVAL_MS?: string;
  KV_TIMEOUT_MS?: string;
  KV_SLOW_MS?: string;
  KV_OPEN_RETRY_MS?: string;
  PORT?: string;
  CF_VERSION_METADATA?: { id?: string; tag?: string };
  CHAOS_ATTACHMENTS?: R2BucketLike;
  EMAIL?: SendEmailLike;
  [key: string]: unknown;
}

export interface KvStatsState {
  ops: number;
  errors: number;
  timeouts: number;
  lastError: { op: string; error: string; ms: number; at: string } | null;
}

export interface WsTransport {
  pushToUser(userId: string, message: unknown): void;
  getConnectionCount(userId?: string): number;
}

export interface OutboundEmailMessage {
  from: string;
  to: string;
  subject: string;
  text: string;
  html?: string;
  headers?: Record<string, string>;
  attachments?: Array<{
    filename: string;
    mimeType: string;
    dataBase64: string;
  }>;
}

export interface RelayContext {
  runtime: "cloudflare-workers";
  env: RuntimeEnv;
  startedAt: number;
  deploymentId: string;
  getKv(): KvAdapter | null;
  getKvAsync(): Promise<KvAdapter | null>;
  isKvAvailable(): boolean;
  ws: WsTransport;
  waitUntil(promise: Promise<unknown>): void;
  sendEmail?: (msg: OutboundEmailMessage) => Promise<void>;
  kvStats: KvStatsState;
  // Per-context in-memory caches and state (isolated per DO / test)
  sessionCache: Map<string, unknown>;
  userIndexCache: Map<string, string>;
  channelIndexCache: Map<string, string>;
  messageCache: Map<string, unknown[]>;
  responseCache: Map<string, unknown[]>;
  replyTargetCache: Map<string, string>;
  attachmentRefCache: Map<string, { ref: unknown; expiresAt: number }>;
  adminSessionCache: Map<string, number>;
  pendingMcpRequests: Map<
    string,
    {
      resolve: (result: unknown) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >;
  rateLimiterWindows: Map<string, { count: number; resetAt: number }>;
  nonceSeen: Map<string, number>;
  serverKeyPair: { privateKey: CryptoKey; publicKey: CryptoKey } | null;
  serverPublicKeyJwk: JsonWebKey | null;
  keyPairInitPromise: Promise<void> | null;
  encryptionKey: CryptoKey | null;
  encryptionKeySource: string | undefined;
}

const contextStorage = new AsyncLocalStorage<RelayContext>();

export function createBaseRelayContext(
  partial: Partial<RelayContext> & {
    runtime: "cloudflare-workers";
    env: RuntimeEnv;
    getKv: () => KvAdapter | null;
    getKvAsync: () => Promise<KvAdapter | null>;
    isKvAvailable: () => boolean;
    ws: WsTransport;
  },
): RelayContext {
  return {
    startedAt: Date.now(),
    deploymentId: partial.deploymentId ?? "local",
    waitUntil: partial.waitUntil ?? ((p) => {
      p.catch(() => {});
    }),
    kvStats: { ops: 0, errors: 0, timeouts: 0, lastError: null },
    sessionCache: new Map(),
    userIndexCache: new Map(),
    channelIndexCache: new Map(),
    messageCache: new Map(),
    responseCache: new Map(),
    replyTargetCache: new Map(),
    attachmentRefCache: new Map(),
    adminSessionCache: new Map(),
    pendingMcpRequests: new Map(),
    rateLimiterWindows: new Map(),
    nonceSeen: new Map(),
    serverKeyPair: null,
    serverPublicKeyJwk: null,
    keyPairInitPromise: null,
    encryptionKey: null,
    encryptionKeySource: undefined,
    ...partial,
  };
}

export function getRelayContext(): RelayContext | null {
  return contextStorage.getStore() ?? null;
}

export function runWithRelayContext<T>(
  ctx: RelayContext,
  fn: () => T,
): T {
  return contextStorage.run(ctx, fn);
}

/** Read an environment variable from the active RelayContext (or process.env in standalone tests). */
export function getEnv(key: string): string | undefined {
  const ctx = contextStorage.getStore();
  if (ctx) {
    const val = ctx.env[key];
    return typeof val === "string" ? val : undefined;
  }
  if (typeof process !== "undefined" && process.env) {
    return process.env[key];
  }
  return undefined;
}
