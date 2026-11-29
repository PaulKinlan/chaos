// HTTP request router for the CHAOS Relay Server.
// Executed inside ChaosRelayDO on Cloudflare Workers.

import type { ChannelConfig } from "@chaos/shared";
import {
  addChannel,
  createSession,
  evictSessionFromCache,
  getCachedSessions,
  getChannels,
  getSessionByChannelId,
  removeChannel,
  updateChannelMetadata,
  type UserSession,
  validateAuth,
  warmSessionCache,
} from "./auth.ts";
import {
  getCachedRecentMessages,
  getInboundAttachmentRef,
  getMessages,
  getMessagesForUser,
  getReplyTarget,
  getResponses,
  warmMessageCache,
} from "./store.ts";
import { handleWebhook } from "./channels/webhook.ts";
import {
  handleReply,
  type ReplyPayload,
  validateAttachments,
} from "./channels/responder.ts";
import {
  handleTelegramWebhook,
  registerTelegramBot,
  sendTelegramChatAction,
} from "./channels/telegram.ts";
import {
  handleDiscordWebhook,
  registerDiscordBot,
  sendDiscordTyping,
} from "./channels/discord.ts";
import {
  handleEmailInbound,
  handleEmailVerification,
  registerEmailChannel,
} from "./channels/email.ts";
import { decryptToken, encryptToken, getServerPublicKey } from "./crypto.ts";
import { VERSION } from "./version.ts";
import { getKv, isKvAvailable, kvHealthCheck, kvStats } from "./kv.ts";
import type { KvKey } from "./kv-adapter.ts";
import { RATE_LIMITS, RateLimiter } from "./rate-limit.ts";
import { sanitizeMessage } from "./sanitize.ts";
import { logger, requestLog } from "./logger.ts";
import { downloadInboundAttachment } from "./inbound-attachments.ts";
import { getConnectionCount, pushToUser } from "./ws.ts";
import {
  handleMcpDelete,
  handleMcpGet,
  handleMcpPost,
} from "./channels/mcp.ts";
import {
  appBearer,
  deleteUserChannel,
  getAppSessionUser,
  listUserChannels,
  maskChannel,
  mintDeviceLink,
  patchUserChannel,
  redeemDeviceLink,
  renderAppPage,
} from "./app.ts";
import {
  registerDiscordForUser,
  registerEmailForUser,
  registerTelegramForUser,
  registerWebhookForUser,
} from "./registration.ts";
import { getEnv, type RelayContext } from "./runtime.ts";
import { renderLandingPage } from "./landing.ts";
import { ADMIN_DASHBOARD_HTML, adminLoginHtml } from "./admin-ui.ts";

export const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Authorization, X-Timestamp, X-Nonce, X-Signature",
};

export function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS },
  });
}

export function errorResponse(message: string, status = 400): Response {
  return jsonResponse({ error: message }, status);
}

function getClientIP(req: Request): string {
  return req.headers.get("CF-Connecting-IP")?.trim() ||
    req.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ||
    req.headers.get("X-Real-IP") ||
    "unknown";
}

async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const ba = new Uint8Array(ha);
  const bb = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < ba.length; i++) {
    diff |= ba[i] ^ bb[i];
  }
  return diff === 0;
}

function getPublicBaseUrl(req: Request, url: URL): string {
  const configured = getEnv("CHAOS_PUBLIC_URL");
  if (configured) return configured.replace(/\/+$/, "");
  const forwardedHost = req.headers.get("x-forwarded-host");
  const host = forwardedHost || req.headers.get("host");
  if (
    host &&
    (host.startsWith("localhost") ||
      host.startsWith("127.0.0.1") ||
      host.startsWith("[::1]"))
  ) {
    const proto = req.headers.get("x-forwarded-proto") ||
      url.protocol.replace(/:$/, "") ||
      "http";
    return `${proto}://${host}`;
  }
  return url.origin;
}

const ADMIN_SESSION_TTL = 24 * 60 * 60 * 1000; // 24 hours

async function verifyAdminSession(
  req: Request,
  ctx: RelayContext,
): Promise<boolean> {
  const t = performance.now();
  const cookie = req.headers.get("cookie") || "";
  const match = cookie.match(/chaos_admin=([^;]+)/);
  if (!match) {
    logger.debug("admin", "No admin cookie found");
    return false;
  }
  const token = match[1];

  const cached = ctx.adminSessionCache.get(token);
  if (cached && Date.now() - cached < ADMIN_SESSION_TTL) {
    logger.debug("admin", "Session verified from cache", {
      ms: Math.round(performance.now() - t),
    });
    return true;
  }

  if (isKvAvailable() && getKv()) {
    const result = await getKv()!.get<number>(["admin_sessions", token]);
    if (result.value && Date.now() - result.value < ADMIN_SESSION_TTL) {
      ctx.adminSessionCache.set(token, result.value);
      logger.info("admin", "Session verified from KV", {
        ms: Math.round(performance.now() - t),
      });
      return true;
    }
  }

  logger.warn("admin", "Session verification failed", {
    ms: Math.round(performance.now() - t),
  });
  ctx.adminSessionCache.delete(token);
  return false;
}

export interface RouterOptions {
  /** Optional readiness promise (for warmup / custom hosts). */
  waitForReady?: () => Promise<boolean>;
  isInitialized?: () => boolean;
}

export async function handleRelayRequest(
  req: Request,
  ctx: RelayContext,
  options: RouterOptions = {},
): Promise<Response> {
  const reqStart = performance.now();
  const url = new URL(req.url);
  const method = req.method;
  const rateLimiter = new RateLimiter({
    windows: ctx.rateLimiterWindows,
    autoCleanup: false,
  });

  // ── Fast path ──

  if (method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  if (url.pathname === "/" && method === "GET") {
    return new Response(renderLandingPage(url.origin, VERSION), {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-cache",
        ...CORS_HEADERS,
      },
    });
  }

  if (url.pathname === "/favicon.ico") {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="14" fill="#238636"/><text x="16" y="22" text-anchor="middle" font-size="18" font-family="sans-serif" fill="white">C</text></svg>';
    return new Response(svg, {
      headers: {
        "Content-Type": "image/svg+xml",
        "Cache-Control": "public, max-age=86400",
      },
    });
  }

  if (url.pathname === "/health" && method === "GET") {
    const deep = url.searchParams.get("deep") === "1";
    const live = deep ? await kvHealthCheck() : null;
    return jsonResponse({
      status: live && !live.ok ? "degraded" : "ok",
      version: VERSION,
      deploymentId: ctx.deploymentId,
      runtime: ctx.runtime,
      kv: isKvAvailable(),
      kvStats: kvStats(),
      ...(live ? { kvLive: live } : {}),
      initialized: options.isInitialized ? options.isInitialized() : true,
      websockets: getConnectionCount(),
      uptime: Math.floor((Date.now() - ctx.startedAt) / 1000),
    });
  }

  if (url.pathname === "/admin/login" && method === "GET") {
    const adminKey = getEnv("CHAOS_ADMIN_KEY");
    if (!adminKey) {
      return errorResponse(
        "Admin not configured (set CHAOS_ADMIN_KEY env var)",
        503,
      );
    }
    return new Response(adminLoginHtml(), {
      headers: { "Content-Type": "text/html; charset=utf-8", ...CORS_HEADERS },
    });
  }

  if (url.pathname === "/admin" && method === "GET") {
    if (await verifyAdminSession(req, ctx)) {
      return new Response(ADMIN_DASHBOARD_HTML, {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          ...CORS_HEADERS,
        },
      });
    }
    return new Response(null, {
      status: 302,
      headers: { Location: "/admin/login" },
    });
  }

  const reqData = requestLog(req, "server", "request");
  logger.info("server", "Incoming request", reqData);

  if (options.waitForReady) {
    await options.waitForReady();
  }

  // ── Admin routes ──

  if (url.pathname === "/admin/login" && method === "POST") {
    const adminKey = getEnv("CHAOS_ADMIN_KEY");
    if (!adminKey) return errorResponse("Admin not configured", 503);
    try {
      let password: string | undefined;
      const contentType = req.headers.get("Content-Type") || "";
      if (contentType.includes("application/x-www-form-urlencoded")) {
        const formData = await req.formData();
        password = formData.get("password")?.toString();
      } else {
        const body = await req.json() as { password?: string };
        password = body.password;
      }

      if (!password || !(await constantTimeEqual(password, adminKey))) {
        if (contentType.includes("application/x-www-form-urlencoded")) {
          return new Response(adminLoginHtml("Invalid password"), {
            status: 401,
            headers: {
              "Content-Type": "text/html; charset=utf-8",
              ...CORS_HEADERS,
            },
          });
        }
        return jsonResponse({ error: "Invalid password" }, 401);
      }

      const token = crypto.randomUUID();
      const now = Date.now();
      ctx.adminSessionCache.set(token, now);
      if (isKvAvailable() && getKv()) {
        await getKv()!.set(["admin_sessions", token], now, {
          expireIn: ADMIN_SESSION_TTL,
        });
      }

      if (contentType.includes("application/x-www-form-urlencoded")) {
        return new Response(null, {
          status: 303,
          headers: {
            Location: "/admin",
            "Set-Cookie":
              `chaos_admin=${token}; Path=/admin; HttpOnly; SameSite=Strict; Max-Age=86400`,
            ...CORS_HEADERS,
          },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Set-Cookie":
            `chaos_admin=${token}; Path=/admin; HttpOnly; SameSite=Strict; Max-Age=86400`,
          ...CORS_HEADERS,
        },
      });
    } catch (err) {
      logger.error("server", "Admin login error", { error: String(err) });
      return errorResponse("Invalid request body");
    }
  }

  if (url.pathname === "/admin/status" && method === "GET") {
    if (!(await verifyAdminSession(req, ctx))) {
      return errorResponse("Unauthorized", 401);
    }

    const t0 = performance.now();
    // Ensure caches are warm on cold DO wakeup
    if (ctx.sessionCache.size === 0 && isKvAvailable()) {
      await Promise.all([warmSessionCache(), warmMessageCache()]);
    }

    const cachedSessions = getCachedSessions();
    const sessions = cachedSessions.map((s) => ({
      userId: s.userId,
      channels: s.channels.map((ch) => ({
        id: ch.id,
        type: ch.type,
        agentId: ch.agentId || "(default)",
        enabled: ch.enabled,
        botUsername: ch.metadata["botUsername"] as string | undefined,
        allowedUsers: ch.metadata["allowedUsers"] as string[] | undefined,
        allowedSenders: ch.metadata["allowedSenders"] as
          | string[]
          | undefined,
        inboundAddress: ch.metadata["inboundAddress"] as
          | string
          | undefined,
        verified: ch.metadata["verified"] as boolean | undefined,
        hasPairingCode: !!ch.metadata["pairingCode"],
      })),
      createdAt: s.createdAt,
      wsConnections: getConnectionCount(s.userId),
    }));

    const allMsgs = getCachedRecentMessages(30);
    const adminMs = Math.round(performance.now() - t0);
    const recentMessages = allMsgs.map((m) => ({
      id: m.id,
      userId: m.userId.slice(0, 8),
      channelType: m.channelType,
      channelId: m.channelId.slice(0, 8),
      from: m.from,
      direction: m.from === "agent" ? "out" : "in",
      content: m.content.slice(0, 100) + (m.content.length > 100 ? "..." : ""),
      timestamp: m.timestamp,
    }));

    return jsonResponse({
      status: "ok",
      version: VERSION,
      runtime: ctx.runtime,
      kv: isKvAvailable(),
      cached: true,
      queryMs: adminMs,
      websockets: getConnectionCount(),
      uptime: Math.floor((Date.now() - ctx.startedAt) / 1000),
      sessions,
      recentMessages,
    });
  }

  if (
    url.pathname.match(/^\/admin\/sessions\/[^/]+\/messages$/) &&
    method === "GET"
  ) {
    if (!(await verifyAdminSession(req, ctx))) {
      return errorResponse("Unauthorized", 401);
    }
    const parts = url.pathname.split("/");
    const targetUserId = parts[3];
    const limit = Math.min(
      parseInt(url.searchParams.get("limit") || "50"),
      200,
    );
    const cursor = url.searchParams.get("cursor") || undefined;
    try {
      const result = await getMessagesForUser(targetUserId, limit, cursor);
      return jsonResponse(result);
    } catch (err) {
      logger.error("admin", "Failed to fetch session messages", {
        userId: targetUserId,
        error: String(err),
      });
      return jsonResponse({ messages: [], error: String(err) });
    }
  }

  if (url.pathname.startsWith("/admin/sessions/") && method === "DELETE") {
    if (!(await verifyAdminSession(req, ctx))) {
      return errorResponse("Unauthorized", 401);
    }
    const targetUserId = url.pathname.split("/").pop()!;
    if (isKvAvailable() && getKv()) {
      const iter = getKv()!.list<UserSession>({ prefix: ["sessions"] });
      for await (const entry of iter) {
        if (entry.value && entry.value.userId === targetUserId) {
          await getKv()!.delete(entry.key);
          await getKv()!.delete(["users", targetUserId]);
          for (const ch of entry.value.channels) {
            await getKv()!.delete(["channels", ch.id]);
            await getKv()!.delete(["reply_target", ch.id]);
          }
          evictSessionFromCache(targetUserId);
          logger.info("admin", "Session deleted", { userId: targetUserId });
          return jsonResponse({ ok: true, deleted: targetUserId });
        }
      }
    }
    return errorResponse("Session not found", 404);
  }

  if (url.pathname === "/admin/kv" && method === "GET") {
    if (!(await verifyAdminSession(req, ctx))) {
      return errorResponse("Unauthorized", 401);
    }
    if (!isKvAvailable() || !getKv()) {
      return jsonResponse({ error: "KV not available", entries: [] });
    }

    const prefix = url.searchParams.get("prefix") || "";
    const limit = Math.min(
      parseInt(url.searchParams.get("limit") || "50"),
      200,
    );
    const prefixKey: KvKey = prefix ? prefix.split(",") : [];

    const entries: Array<
      { key: string[]; value: unknown; versionstamp: string | null }
    > = [];
    const t = performance.now();
    const iter = getKv()!.list({ prefix: prefixKey }, { limit });
    for await (const entry of iter) {
      entries.push({
        key: entry.key.map(String),
        value: entry.value,
        versionstamp: entry.versionstamp,
      });
    }
    const ms = Math.round(performance.now() - t);
    logger.info("admin", "KV browse", { prefix, entries: entries.length, ms });
    return jsonResponse({
      prefix: prefixKey,
      entries,
      count: entries.length,
      ms,
    });
  }

  if (url.pathname === "/admin/kv/prefixes" && method === "GET") {
    if (!(await verifyAdminSession(req, ctx))) {
      return errorResponse("Unauthorized", 401);
    }
    if (!isKvAvailable() || !getKv()) {
      return jsonResponse({ error: "KV not available", prefixes: [] });
    }

    const prefixes = new Map<string, number>();
    const t = performance.now();
    const iter = getKv()!.list({ prefix: [] }, { limit: 1000 });
    for await (const entry of iter) {
      const topKey = String(entry.key[0]);
      prefixes.set(topKey, (prefixes.get(topKey) || 0) + 1);
    }
    const ms = Math.round(performance.now() - t);
    const result = Array.from(prefixes.entries()).map(([prefix, count]) => ({
      prefix,
      count,
    }));
    return jsonResponse({ prefixes: result, ms });
  }

  if (url.pathname === "/admin/logout" && method === "POST") {
    const cookie = req.headers.get("cookie") || "";
    const match = cookie.match(/chaos_admin=([^;]+)/);
    if (match) {
      ctx.adminSessionCache.delete(match[1]);
      if (isKvAvailable() && getKv()) {
        await getKv()!.delete(["admin_sessions", match[1]]);
      }
    }
    return new Response(null, {
      status: 302,
      headers: {
        Location: "/admin/login",
        "Set-Cookie": "chaos_admin=; Path=/admin; HttpOnly; Max-Age=0",
      },
    });
  }

  // ── Public relay endpoints ──

  if (url.pathname === "/auth/register" && method === "POST") {
    const ip = getClientIP(req);
    if (
      !rateLimiter.check(
        `register:${ip}`,
        RATE_LIMITS.register.limit,
        RATE_LIMITS.register.windowMs,
      )
    ) {
      logger.warn("server", "Rate limit hit for registration", { ip });
      return errorResponse(
        "Too many registration attempts. Try again later.",
        429,
      );
    }

    let publicKey: JsonWebKey | undefined;
    try {
      const body = await req.json() as { publicKey?: JsonWebKey };
      if (body.publicKey) {
        publicKey = body.publicKey;
      }
    } catch {
      // No body or invalid JSON — publicKey is optional
    }

    let session: { userId: string; apiKey: string };
    let serverPublicKey: JsonWebKey | null;
    try {
      session = await createSession(publicKey);
      serverPublicKey = await getServerPublicKey();
    } catch (err) {
      logger.error("server", "Registration failed", {
        ip,
        hasPublicKey: !!publicKey,
        error: String(err),
      });
      return errorResponse(
        "Registration temporarily unavailable (storage error). Please retry.",
        503,
      );
    }

    logger.info("server", "New session registered", {
      userId: session.userId,
      hasPublicKey: !!publicKey,
    });

    return jsonResponse({
      userId: session.userId,
      apiKey: session.apiKey,
      serverPublicKey,
    });
  }

  const webhookMatch = url.pathname.match(/^\/webhook\/([^/]+)$/);
  if (webhookMatch && method === "POST") {
    const channelId = webhookMatch[1];
    if (
      !rateLimiter.check(
        `webhook:${channelId}`,
        RATE_LIMITS.webhook.limit,
        RATE_LIMITS.webhook.windowMs,
      )
    ) {
      logger.warn("server", "Rate limit hit for webhook", { channelId });
      return errorResponse("Too many webhook requests. Try again later.", 429);
    }

    const resp = await handleWebhook(channelId, req);
    const body = await resp.text();
    logger.info("server", "Webhook response", {
      channelId,
      status: resp.status,
    });
    return new Response(body, {
      status: resp.status,
      headers: {
        ...Object.fromEntries(resp.headers.entries()),
        ...CORS_HEADERS,
      },
    });
  }

  const responsesMatch = url.pathname.match(/^\/responses\/([^/]+)$/);
  if (responsesMatch && method === "GET") {
    const channelId = responsesMatch[1];
    const since = url.searchParams.get("since") || undefined;
    const responses = await getResponses(channelId, since);
    logger.info("server", "Responses polled", {
      channelId,
      count: responses.length,
    });
    return jsonResponse({ responses, since: new Date().toISOString() });
  }

  const telegramMatch = url.pathname.match(/^\/telegram\/([^/]+)$/);
  if (telegramMatch && method === "POST") {
    const channelId = telegramMatch[1];
    if (
      !rateLimiter.check(
        `webhook:${channelId}`,
        RATE_LIMITS.webhook.limit,
        RATE_LIMITS.webhook.windowMs,
      )
    ) {
      logger.warn("server", "Rate limit hit for Telegram webhook", {
        channelId,
      });
      return errorResponse("Too many webhook requests. Try again later.", 429);
    }

    const resp = await handleTelegramWebhook(channelId, req);
    const body = await resp.text();
    logger.info("server", "Telegram webhook response", {
      channelId,
      status: resp.status,
    });
    return new Response(body, {
      status: resp.status,
      headers: {
        ...Object.fromEntries(resp.headers.entries()),
        ...CORS_HEADERS,
      },
    });
  }

  if (url.pathname === "/email/verify" && method === "GET") {
    const token = url.searchParams.get("token");
    const channelId = url.searchParams.get("channelId");
    if (!token || !channelId) {
      return new Response("Missing token or channelId", {
        status: 400,
        headers: { "Content-Type": "text/plain", ...CORS_HEADERS },
      });
    }

    const resp = await handleEmailVerification(
      token,
      channelId,
      getSessionByChannelId,
      updateChannelMetadata,
    );
    const body = await resp.text();
    return new Response(body, {
      status: resp.status,
      headers: {
        ...Object.fromEntries(resp.headers.entries()),
        ...CORS_HEADERS,
      },
    });
  }

  if (url.pathname === "/email/inbound" && method === "POST") {
    if (
      !rateLimiter.check(
        "email-inbound",
        RATE_LIMITS.webhook.limit,
        RATE_LIMITS.webhook.windowMs,
      )
    ) {
      logger.warn("server", "Rate limit hit for email inbound");
      return errorResponse("Too many requests. Try again later.", 429);
    }

    const resp = await handleEmailInbound(req);
    const body = await resp.text();
    return new Response(body, {
      status: resp.status,
      headers: {
        ...Object.fromEntries(resp.headers.entries()),
        ...CORS_HEADERS,
      },
    });
  }

  const discordMatch = url.pathname.match(/^\/discord\/([^/]+)$/);
  if (discordMatch && method === "POST") {
    const channelId = discordMatch[1];
    if (
      !rateLimiter.check(
        `webhook:${channelId}`,
        RATE_LIMITS.webhook.limit,
        RATE_LIMITS.webhook.windowMs,
      )
    ) {
      logger.warn("server", "Rate limit hit for Discord webhook", {
        channelId,
      });
      return errorResponse("Too many webhook requests. Try again later.", 429);
    }

    const resp = await handleDiscordWebhook(channelId, req);
    const body = await resp.text();
    logger.info("server", "Discord webhook response", {
      channelId,
      status: resp.status,
    });
    return new Response(body, {
      status: resp.status,
      headers: {
        ...Object.fromEntries(resp.headers.entries()),
        ...CORS_HEADERS,
      },
    });
  }

  // ── Per-user admin app (/app) ──

  if (url.pathname === "/app" && method === "GET") {
    return new Response(renderAppPage(), {
      headers: { "Content-Type": "text/html; charset=utf-8", ...CORS_HEADERS },
    });
  }

  if (url.pathname === "/app/api/session" && method === "POST") {
    try {
      const { token } = await req.json() as { token?: unknown };
      if (typeof token !== "string" || !token) {
        return errorResponse("Missing token");
      }
      const sessionToken = await redeemDeviceLink(token);
      if (!sessionToken) return errorResponse("Invalid or expired link", 401);
      return jsonResponse({ sessionToken });
    } catch {
      return errorResponse("Invalid JSON body");
    }
  }

  if (url.pathname.startsWith("/app/api/channels")) {
    const appUser = await getAppSessionUser(appBearer(req));
    if (!appUser) return errorResponse("Unauthorized", 401);
    if (!rateLimiter.check(`app:${appUser}`, 120, 60_000)) {
      return errorResponse("Too many requests. Try again later.", 429);
    }
    if (url.pathname === "/app/api/channels" && method === "GET") {
      return jsonResponse(await listUserChannels(appUser));
    }
    if (url.pathname === "/app/api/channels" && method === "POST") {
      if (
        !rateLimiter.check(
          `app-add:${appUser}`,
          RATE_LIMITS.channels.limit,
          RATE_LIMITS.channels.windowMs,
        )
      ) {
        return errorResponse(
          "Too many channel additions. Try again later.",
          429,
        );
      }
      try {
        const b = await req.json() as Record<string, unknown>;
        const base = getPublicBaseUrl(req, url);
        const name = typeof b.name === "string" ? b.name : "";
        let result;
        switch (b.type) {
          case "telegram":
            if (typeof b.botToken !== "string" || !b.botToken) {
              return errorResponse("botToken is required");
            }
            result = await registerTelegramForUser(appUser, b.botToken, base);
            break;
          case "discord":
            if (typeof b.botToken !== "string" || !b.botToken) {
              return errorResponse("botToken is required");
            }
            result = await registerDiscordForUser(appUser, b.botToken, base);
            break;
          case "email":
            if (typeof b.userEmail !== "string" || !b.userEmail) {
              return errorResponse("userEmail is required");
            }
            result = await registerEmailForUser(
              appUser,
              b.userEmail,
              name,
              base,
            );
            break;
          case "webhook":
            result = await registerWebhookForUser(appUser, base, { name });
            break;
          default:
            return errorResponse("Unknown or missing channel type");
        }
        return jsonResponse({
          channel: maskChannel(result.channel),
          botUsername: result.botUsername,
          pairingCode: result.pairingCode,
          inboundAddress: result.inboundAddress,
          webhookUrl: result.webhookUrl,
        }, 201);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        logger.warn("app", "Channel add failed", { userId: appUser, msg });
        return errorResponse(`Could not add channel: ${msg}`);
      }
    }
    const chMatch = url.pathname.match(/^\/app\/api\/channels\/([^/]+)$/);
    if (chMatch) {
      const channelId = decodeURIComponent(chMatch[1]);
      if (method === "DELETE") {
        const ok = await deleteUserChannel(appUser, channelId);
        return ok
          ? jsonResponse({ ok: true })
          : errorResponse("Channel not found", 404);
      }
      if (method === "PATCH") {
        try {
          const patch = await req.json() as Record<string, unknown>;
          const clean: {
            enabled?: boolean;
            name?: string;
            prompt?: string;
          } = {};
          if (typeof patch.enabled === "boolean") clean.enabled = patch.enabled;
          if (typeof patch.name === "string") clean.name = patch.name;
          if (typeof patch.prompt === "string") clean.prompt = patch.prompt;
          const ok = await patchUserChannel(appUser, channelId, clean);
          return ok
            ? jsonResponse({ ok: true })
            : errorResponse("Channel not found", 404);
        } catch {
          return errorResponse("Invalid JSON body");
        }
      }
    }
    return errorResponse("Not found", 404);
  }

  // ── Authenticated endpoints ──

  const authResult = await validateAuth(req);
  if (!authResult) {
    logger.warn("server", "Unauthorized request", reqData);
    return errorResponse(
      "Unauthorized. Include Authorization: Bearer <apiKey>",
      401,
    );
  }

  const { session } = authResult;

  if (url.pathname === "/app/device-link" && method === "POST") {
    if (!rateLimiter.check(`devicelink:${session.userId}`, 10, 60_000)) {
      return errorResponse(
        "Too many device-link requests. Try again later.",
        429,
      );
    }
    const base = getPublicBaseUrl(req, url);
    const link = await mintDeviceLink(session.userId, base);
    if (!link) return errorResponse("KV unavailable", 503);
    return jsonResponse(link);
  }

  const mcpMatch = url.pathname.match(/^\/mcp\/([^/]+)$/);
  if (mcpMatch) {
    const agentId = mcpMatch[1];
    const mcpRateKey = `mcp:${session.userId}`;
    if (!rateLimiter.check(mcpRateKey, 120, 60_000)) {
      return errorResponse("Too many MCP requests. Try again later.", 429);
    }

    if (method === "POST") {
      const resp = await handleMcpPost(agentId, req, session);
      for (const [k, v] of Object.entries(CORS_HEADERS)) resp.headers.set(k, v);
      return resp;
    }
    if (method === "GET") {
      const resp = handleMcpGet(agentId, req, session);
      for (const [k, v] of Object.entries(CORS_HEADERS)) resp.headers.set(k, v);
      return resp;
    }
    if (method === "DELETE") {
      const resp = await handleMcpDelete(agentId, req, session);
      for (const [k, v] of Object.entries(CORS_HEADERS)) resp.headers.set(k, v);
      return resp;
    }
  }

  if (url.pathname === "/mcp/agents" && method === "GET") {
    pushToUser(session.userId, {
      type: "mcp-list-agents",
      correlationId: crypto.randomUUID(),
    });
    return jsonResponse({
      info:
        "Use POST /mcp/{agentId} with JSON-RPC initialize to connect to a specific agent. Agent IDs are configured in the Chrome extension.",
    });
  }

  const inboundAttachmentMatch = url.pathname.match(
    /^\/messages\/([A-Za-z0-9_-]{1,128})\/attachments\/([A-Za-z0-9_-]{1,128})$/,
  );
  if (inboundAttachmentMatch && method === "GET") {
    if (!authResult.verified) {
      return errorResponse(
        "A signed request is required for attachment retrieval",
        401,
      );
    }
    if (!rateLimiter.check(`attachments:${session.userId}`, 30, 60_000)) {
      return errorResponse(
        "Too many attachment requests. Try again later.",
        429,
      );
    }
    const [, messageId, attachmentId] = inboundAttachmentMatch;
    const ref = await getInboundAttachmentRef(
      session.userId,
      messageId,
      attachmentId,
    );
    if (!ref) return errorResponse("Attachment not found", 404);
    try {
      const resp = await downloadInboundAttachment(session, ref);
      for (const [k, v] of Object.entries(CORS_HEADERS)) {
        resp.headers.set(k, v);
      }
      return resp;
    } catch {
      logger.warn("attachments", "Inbound attachment retrieval failed", {
        userId: session.userId,
        messageId,
        attachmentId,
        provider: ref.provider,
      });
      return errorResponse("Attachment is unavailable", 502);
    }
  }

  if (url.pathname === "/messages" && method === "GET") {
    if (
      !rateLimiter.check(
        `messages:${session.userId}`,
        RATE_LIMITS.messages.limit,
        RATE_LIMITS.messages.windowMs,
      )
    ) {
      logger.warn("server", "Rate limit hit for messages poll", {
        userId: session.userId,
      });
      return errorResponse("Too many poll requests. Try again later.", 429);
    }

    const since = url.searchParams.get("since") || undefined;
    const messages = await getMessages(session.userId, since);
    logger.info("server", "Messages polled", {
      userId: session.userId,
      since: since || "(all)",
      count: messages.length,
      wsConnections: getConnectionCount(session.userId),
    });
    return jsonResponse({ messages, since: new Date().toISOString() });
  }

  if (url.pathname === "/reply" && method === "POST") {
    if (
      !rateLimiter.check(
        `reply:${session.userId}`,
        RATE_LIMITS.reply.limit,
        RATE_LIMITS.reply.windowMs,
      )
    ) {
      logger.warn("server", "Rate limit hit for reply", {
        userId: session.userId,
      });
      return errorResponse("Too many reply requests. Try again later.", 429);
    }

    try {
      const payload: ReplyPayload = await req.json();
      if (!payload.channelId || !payload.content) {
        logger.warn("server", "Reply missing required fields", {
          userId: session.userId,
        });
        return errorResponse("Missing channelId or content");
      }

      const sanitized = sanitizeMessage(payload.content);
      if (!sanitized.valid) {
        logger.warn("server", "Reply content failed sanitization", {
          userId: session.userId,
        });
        return errorResponse(sanitized.error || "Invalid message content");
      }
      payload.content = sanitized.content;

      const attErr = validateAttachments(payload.attachments);
      if (attErr) {
        logger.warn("server", "Reply attachments failed validation", {
          userId: session.userId,
          error: attErr,
        });
        return errorResponse(attErr);
      }

      const result = await handleReply(session.userId, payload);
      if (!result.ok) {
        logger.warn("server", "Reply refused", {
          userId: session.userId,
          channelId: payload.channelId,
          error: result.error,
        });
        return errorResponse(result.error, 400);
      }
      logger.info("server", "Reply sent", {
        userId: session.userId,
        channelId: result.channel.id,
        channelType: result.channel.type,
      });
      return jsonResponse(result);
    } catch {
      return errorResponse("Invalid JSON body");
    }
  }

  if (url.pathname === "/typing" && method === "POST") {
    try {
      const body = await req.json() as {
        channelId?: string;
        channelType?: string;
      };
      const channelId = body.channelId;
      const channelType = body.channelType;
      if (!channelId) return errorResponse("Missing channelId");

      if (channelType === "telegram") {
        const channel = session.channels.find((ch) => ch.id === channelId);
        if (!channel || channel.type !== "telegram") {
          return errorResponse("Channel not found", 404);
        }
        let botToken = channel.metadata["botTokenPlain"] as string | undefined;
        if (!botToken) {
          const encrypted = channel.metadata["botToken"] as string | undefined;
          if (encrypted) {
            try {
              botToken = await decryptToken(encrypted);
            } catch { /* fall through */ }
          }
        }
        const chatId = await getReplyTarget(channelId);
        if (botToken && chatId) {
          await sendTelegramChatAction(botToken, chatId);
        }
      } else if (channelType === "discord") {
        const channel = session.channels.find((ch) => ch.id === channelId);
        if (!channel || channel.type !== "discord") {
          return errorResponse("Channel not found", 404);
        }
        let botToken = channel.metadata["botTokenPlain"] as string | undefined;
        if (!botToken) {
          const encrypted = channel.metadata["botToken"] as string | undefined;
          if (encrypted) {
            try {
              botToken = await decryptToken(encrypted);
            } catch { /* fall through */ }
          }
        }
        const discordChannelId = await getReplyTarget(channelId);
        if (botToken && discordChannelId) {
          await sendDiscordTyping(botToken, discordChannelId);
        }
      }
      return jsonResponse({ ok: true });
    } catch {
      return errorResponse("Invalid JSON body");
    }
  }

  if (url.pathname === "/channels/telegram/register" && method === "POST") {
    if (
      !rateLimiter.check(
        `channels:${session.userId}`,
        RATE_LIMITS.channels.limit,
        RATE_LIMITS.channels.windowMs,
      )
    ) {
      return errorResponse(
        "Too many channel registration requests. Try again later.",
        429,
      );
    }

    try {
      const body = await req.json() as {
        botToken?: unknown;
        agentId?: string;
      };
      const botToken = body.botToken;
      if (!botToken || typeof botToken !== "string") {
        return errorResponse("Missing or invalid botToken");
      }

      const channelId = crypto.randomUUID();
      const serverBaseUrl = getPublicBaseUrl(req, url);

      const { botUsername, webhookSecret } = await registerTelegramBot(
        session.userId,
        botToken,
        serverBaseUrl,
        channelId,
      );

      const encryptedToken = await encryptToken(botToken);
      const pairingCode = crypto.randomUUID().slice(0, 8).toUpperCase();

      const channel: ChannelConfig = {
        id: channelId,
        type: "telegram",
        direction: "bidirectional",
        agentId: body.agentId || "",
        enabled: true,
        metadata: {
          botToken: encryptedToken,
          botTokenPlain: botToken,
          botUsername,
          webhookSecret,
          pairingCode,
        },
      };

      await addChannel(session.userId, channel);
      return jsonResponse({ channelId, botUsername, pairingCode }, 201);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error("server", "Telegram registration failed", {
        userId: session.userId,
        error: message,
      });
      return errorResponse(`Telegram registration failed: ${message}`);
    }
  }

  if (url.pathname === "/channels/discord/register" && method === "POST") {
    if (
      !rateLimiter.check(
        `channels:${session.userId}`,
        RATE_LIMITS.channels.limit,
        RATE_LIMITS.channels.windowMs,
      )
    ) {
      return errorResponse(
        "Too many channel registration requests. Try again later.",
        429,
      );
    }

    try {
      const body = await req.json() as {
        botToken?: unknown;
        agentId?: string;
      };
      const botToken = body.botToken;
      if (!botToken || typeof botToken !== "string") {
        return errorResponse("Missing or invalid botToken");
      }

      const channelId = crypto.randomUUID();
      const serverBaseUrl = getPublicBaseUrl(req, url);

      const { botUsername, webhookSecret } = await registerDiscordBot(
        session.userId,
        botToken,
        serverBaseUrl,
        channelId,
      );

      const encryptedToken = await encryptToken(botToken);
      const pairingCode = crypto.randomUUID().slice(0, 8).toUpperCase();

      const channel: ChannelConfig = {
        id: channelId,
        type: "discord",
        direction: "bidirectional",
        agentId: body.agentId || "",
        enabled: true,
        metadata: {
          botToken: encryptedToken,
          botTokenPlain: botToken,
          botUsername,
          webhookSecret,
          pairingCode,
        },
      };

      await addChannel(session.userId, channel);
      return jsonResponse({ channelId, botUsername, pairingCode }, 201);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error("server", "Discord registration failed", {
        userId: session.userId,
        error: message,
      });
      return errorResponse(`Discord registration failed: ${message}`);
    }
  }

  if (url.pathname === "/channels/email/register" && method === "POST") {
    if (
      !rateLimiter.check(
        `channels:${session.userId}`,
        RATE_LIMITS.channels.limit,
        RATE_LIMITS.channels.windowMs,
      )
    ) {
      return errorResponse(
        "Too many channel registration requests. Try again later.",
        429,
      );
    }

    try {
      const body = await req.json() as {
        userEmail?: unknown;
        channelName?: unknown;
        agentId?: string;
      };
      const userEmail = body.userEmail;
      if (!userEmail || typeof userEmail !== "string") {
        return errorResponse("Missing or invalid userEmail");
      }

      const channelName =
        (typeof body.channelName === "string" && body.channelName.trim())
          ? body.channelName.trim()
          : (userEmail.split("@")[0].replace(/[^a-z0-9]+/gi, "-")
            .replace(/^-+|-+$/g, "").toLowerCase() || "agent");

      const domain = getEnv("CHAOS_EMAIL_DOMAIN");
      if (!domain) {
        return errorResponse(
          "Email not configured (set CHAOS_EMAIL_DOMAIN env var)",
          503,
        );
      }

      const channelId = crypto.randomUUID();
      const serverBaseUrl = getPublicBaseUrl(req, url);

      const { inboundAddress, verificationToken } = await registerEmailChannel(
        session.userId,
        userEmail,
        channelName,
        domain,
        serverBaseUrl,
        channelId,
      );

      const channel: ChannelConfig = {
        id: channelId,
        type: "email",
        direction: "bidirectional",
        agentId: body.agentId || "",
        enabled: true,
        metadata: {
          userEmail,
          inboundAddress,
          verificationToken,
          verified: false,
          allowedSenders: [],
        },
      };

      await addChannel(session.userId, channel);
      return jsonResponse({ channelId, inboundAddress }, 201);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error("server", "Email registration failed", {
        userId: session.userId,
        error: message,
      });
      return errorResponse(`Email registration failed: ${message}`);
    }
  }

  if (url.pathname === "/channels" && method === "POST") {
    if (
      !rateLimiter.check(
        `channels:${session.userId}`,
        RATE_LIMITS.channels.limit,
        RATE_LIMITS.channels.windowMs,
      )
    ) {
      return errorResponse(
        "Too many channel registration requests. Try again later.",
        429,
      );
    }

    try {
      const body = await req.json() as Record<string, unknown>;
      const channelType = (body.type as ChannelConfig["type"]) || "webhook";
      const directionMap: Record<string, string> = {
        webhook: "inbound",
        telegram: "bidirectional",
        discord: "bidirectional",
        email: "bidirectional",
        slack: "bidirectional",
      };
      const channel: ChannelConfig = {
        id: (body.id as string) || crypto.randomUUID(),
        ...(typeof body.name === "string" && body.name.trim()
          ? { name: body.name.trim().slice(0, 80) }
          : {}),
        type: channelType,
        direction: ((body.direction as string) || directionMap[channelType] ||
          "inbound") as ChannelConfig["direction"],
        agentId: (body.agentId as string) || "",
        enabled: body.enabled !== false,
        metadata: (body.metadata as Record<string, unknown>) || {},
      };

      if (channel.type === "webhook" && !channel.metadata["webhookSecret"]) {
        channel.metadata["webhookSecret"] = crypto.randomUUID();
      }

      await addChannel(session.userId, channel);

      const webhookUrl = channel.type === "webhook"
        ? `${getPublicBaseUrl(req, url)}/webhook/${channel.id}?token=${
          channel.metadata["webhookSecret"]
        }`
        : undefined;

      logger.info("server", "Channel registered", {
        userId: session.userId,
        channelId: channel.id,
        type: channel.type,
      });
      return jsonResponse({ channel, webhookUrl }, 201);
    } catch {
      return errorResponse("Invalid JSON body");
    }
  }

  if (url.pathname === "/channels" && method === "GET") {
    const channels = await getChannels(session.userId);
    logger.info("server", "Channels listed", {
      userId: session.userId,
      count: channels.length,
    });
    return jsonResponse({ channels });
  }

  const channelPatchMatch = url.pathname.match(/^\/channels\/([^/]+)$/);
  if (channelPatchMatch && method === "PATCH") {
    try {
      const channelId = channelPatchMatch[1];
      const body = await req.json() as {
        name?: unknown;
        prompt?: unknown;
        metadata?: {
          allowedUsers?: unknown;
          allowedSenders?: unknown;
        };
      };
      const channels = await getChannels(session.userId);
      const channel = channels.find((ch) => ch.id === channelId);
      if (!channel) {
        return errorResponse("Channel not found", 404);
      }
      if (typeof body.name === "string") channel.name = body.name;
      if (typeof body.prompt === "string") channel.prompt = body.prompt;
      if (body.metadata) {
        if (Array.isArray(body.metadata.allowedUsers)) {
          channel.metadata["allowedUsers"] = body.metadata.allowedUsers.map(
            String,
          );
        }
        if (Array.isArray(body.metadata.allowedSenders)) {
          channel.metadata["allowedSenders"] = body.metadata.allowedSenders.map(
            String,
          );
        }
      }
      await removeChannel(session.userId, channelId);
      await addChannel(session.userId, channel);
      return jsonResponse({ ok: true, channel });
    } catch {
      return errorResponse("Invalid JSON body");
    }
  }

  const channelDeleteMatch = url.pathname.match(/^\/channels\/([^/]+)$/);
  if (channelDeleteMatch && method === "DELETE") {
    const channelId = channelDeleteMatch[1];
    const removed = await removeChannel(session.userId, channelId);
    if (!removed) {
      return errorResponse("Channel not found", 404);
    }
    return jsonResponse({ ok: true });
  }

  const totalMs = Math.round(performance.now() - reqStart);
  logger.warn("server", "Route not found", { ...reqData, totalMs });
  return errorResponse("Not found", 404);
}
