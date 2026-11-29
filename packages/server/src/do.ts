// ChaosRelayDO: Durable Object hosting SQLite-backed KV state, WebSocket
// Hibernation, cross-channel delivery, and MCP correlation for CHAOS Relay.

import { DurableObject } from "cloudflare:workers";
import { getSessionByApiKey } from "./auth.ts";
import {
  type CloudflareInboundEmailPayload,
  handleCloudflareEmailInbound,
} from "./channels/email.ts";
import { handleMcpResponse } from "./channels/mcp.ts";
import {
  handleReply,
  type ReplyPayload,
  validateAttachments,
} from "./channels/responder.ts";
import {
  initKvSchema,
  nextExpiryTimestamp,
  purgeExpiredKvEntries,
  SqliteKvAdapter,
} from "./kv-sqlite.ts";
import { logger } from "./logger.ts";
import { errorResponse, handleRelayRequest } from "./router.ts";
import {
  createBaseRelayContext,
  getEnv,
  type OutboundEmailMessage,
  type RelayContext,
  type RuntimeEnv,
  runWithRelayContext,
} from "./runtime.ts";
import { sanitizeMessage } from "./sanitize.ts";
import { claimDelivery, getMessages, type StoredMessage } from "./store.ts";

interface WsAttachment {
  userId: string;
  connId: string;
  connectedAt: number;
}

const DELIVERY_CLAIM_TTL_MS = 10 * 60 * 1000;
const DEFAULT_ALARM_INTERVAL_MS = 10 * 60 * 1000;

export class ChaosRelayDO extends DurableObject<Env> {
  private readonly kv: SqliteKvAdapter;
  private readonly relayCtx: RelayContext;
  private alarmPending = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);

    this.kv = new SqliteKvAdapter(this.ctx.storage.sql, this.ctx.storage);

    this.ctx.blockConcurrencyWhile(async () => {
      initKvSchema(this.ctx.storage.sql);
    });

    // Respond to exact {"type":"ping"} heartbeats at the edge without waking DO
    this.ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair('{"type":"ping"}', '{"type":"pong"}'),
    );

    const runtimeEnv = env as unknown as RuntimeEnv;
    const self = this;

    this.relayCtx = createBaseRelayContext({
      runtime: "cloudflare-workers",
      env: runtimeEnv,
      deploymentId: runtimeEnv.CF_VERSION_METADATA?.id ||
        runtimeEnv.CF_VERSION_METADATA?.tag ||
        "workers",
      getKv: () => this.kv,
      getKvAsync: async () => this.kv,
      isKvAvailable: () => true,
      waitUntil: (promise) => {
        this.ctx.waitUntil(promise);
      },
      sendEmail: runtimeEnv.EMAIL
        ? async (msg: OutboundEmailMessage) => {
          await self.sendViaEmailBinding(msg);
        }
        : undefined,
      ws: {
        getConnectionCount(userId?: string): number {
          if (userId) {
            return self.ctx.getWebSockets(`user:${userId}`).length;
          }
          return self.ctx.getWebSockets().length;
        },
        pushToUser(userId: string, message: unknown): void {
          self.pushToUserSockets(userId, message);
        },
      },
    });
  }

  private async sendViaEmailBinding(msg: OutboundEmailMessage): Promise<void> {
    const emailBinding = (this.env as unknown as RuntimeEnv).EMAIL;
    if (!emailBinding) {
      throw new Error("Cloudflare EMAIL binding is not configured");
    }

    // Use Cloudflare Email Service structured EmailMessageBuilder payload so
    // HTML verification emails, threading headers, and base64 attachments work.
    const payload: {
      from: string;
      to: string;
      subject: string;
      text: string;
      html?: string;
      headers?: Record<string, string>;
      attachments?: Array<{
        content: string;
        filename: string;
        type: string;
        disposition: "attachment";
      }>;
    } = {
      from: msg.from,
      to: msg.to,
      subject: msg.subject,
      text: msg.text,
    };

    if (msg.html) {
      payload.html = msg.html;
    }

    if (msg.headers) {
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(msg.headers)) {
        const cleanKey = k.replace(/[\r\n:]/g, "");
        const cleanVal = v.replace(/[\r\n]/g, " ");
        if (cleanKey && cleanVal) {
          headers[cleanKey] = cleanVal;
        }
      }
      if (Object.keys(headers).length > 0) {
        payload.headers = headers;
      }
    }

    if (msg.attachments && msg.attachments.length > 0) {
      payload.attachments = msg.attachments.map((a) => ({
        content: a.dataBase64,
        filename: a.filename,
        type: a.mimeType,
        disposition: "attachment",
      }));
    }

    await emailBinding.send(payload);
  }

  /**
   * Synchronous atomic delivery claim for real-time WebSocket push inside DO
   * so multiple sockets sharing one userId never execute the same message twice.
   */
  private claimDeliverySync(
    userId: string,
    messageId: string,
    connId: string,
  ): boolean {
    const key = ["delivery_claim", userId, messageId];
    const encodedKey = this.encodeClaimKey(userId, messageId);
    const now = Date.now();
    return this.ctx.storage.transactionSync(() => {
      const existing = this.ctx.storage.sql.exec(
        "SELECT expires_at FROM kv_store WHERE encoded_key = ?",
        encodedKey,
      ).toArray()[0] as { expires_at: number | null } | undefined;

      if (
        existing &&
        (existing.expires_at === null || existing.expires_at > now)
      ) {
        return false;
      }

      this.ctx.storage.sql.exec(
        `INSERT INTO kv_store (encoded_key, key_json, value_json, versionstamp, expires_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(encoded_key) DO UPDATE SET
           value_json = excluded.value_json,
           versionstamp = excluded.versionstamp,
           expires_at = excluded.expires_at`,
        encodedKey,
        JSON.stringify(key),
        JSON.stringify(connId),
        `${now.toString(36)}-claim`,
        now + DELIVERY_CLAIM_TTL_MS,
      );
      return true;
    });
  }

  private encodeClaimKey(userId: string, messageId: string): string {
    const esc = (s: string) => s.replace(/[\x01\x02\x03]/g, (c) => "\x01" + c);
    return `sdelivery_claim\x02s${esc(userId)}\x02s${esc(messageId)}\x02`;
  }

  private pushToUserSockets(userId: string, payload: unknown): void {
    const sockets = this.ctx.getWebSockets(`user:${userId}`);
    if (sockets.length === 0) {
      logger.warn(
        "ws",
        "No WebSocket connections for user — message will wait for poll",
        {
          userId,
          totalTrackedUsers: this.ctx.getWebSockets().length,
        },
      );
      return;
    }

    const data = JSON.stringify(payload);
    const isInboundMessage = typeof payload === "object" &&
      payload !== null &&
      (payload as { type?: string }).type === "message" &&
      typeof (payload as { message?: StoredMessage }).message?.id === "string";

    if (isInboundMessage) {
      const msg = (payload as { message: StoredMessage }).message;
      // Deliver each inbound message to at most one open connection for this user
      for (const ws of sockets) {
        if (ws.readyState !== WebSocket.OPEN) continue;
        const att = ws.deserializeAttachment() as WsAttachment | null;
        const connId = att?.connId || crypto.randomUUID();
        if (!this.claimDeliverySync(userId, msg.id, connId)) {
          return;
        }
        try {
          ws.send(data);
          logger.info("ws", "Pushed message to user", {
            userId,
            messageId: msg.id,
            connId,
          });
          return;
        } catch (err) {
          logger.error("ws", "Failed to send message", {
            userId,
            error: String(err),
          });
        }
      }
      return;
    }

    let sent = 0;
    for (const ws of sockets) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      try {
        ws.send(data);
        sent++;
      } catch (err) {
        logger.error("ws", "Failed to send control frame", {
          userId,
          error: String(err),
        });
      }
    }
    logger.info("ws", "Pushed frame to user", { userId, sent });
  }

  private async scheduleCleanupAlarmIfNeeded(): Promise<void> {
    if (this.alarmPending) return;
    const existingAlarm = await this.ctx.storage.getAlarm();
    if (existingAlarm !== null) {
      this.alarmPending = true;
      return;
    }
    const nextExp = nextExpiryTimestamp(this.ctx.storage.sql);
    if (nextExp !== null) {
      this.alarmPending = true;
      await this.ctx.storage.setAlarm(
        Math.max(Date.now() + DEFAULT_ALARM_INTERVAL_MS, nextExp),
      );
    }
  }

  override async alarm(): Promise<void> {
    this.alarmPending = false;
    runWithRelayContext(this.relayCtx, () => {
      const removed = purgeExpiredKvEntries(this.ctx.storage.sql);
      if (removed > 0) {
        logger.debug("store", "DO alarm purged expired KV entries", {
          removed,
        });
      }
    });
    const nextExp = nextExpiryTimestamp(this.ctx.storage.sql);
    if (nextExp !== null) {
      this.alarmPending = true;
      await this.ctx.storage.setAlarm(
        Math.max(Date.now() + DEFAULT_ALARM_INTERVAL_MS, nextExp),
      );
    }
  }

  private async replayMissedMessages(
    socket: WebSocket,
    userId: string,
    connId: string,
  ): Promise<void> {
    try {
      const lookback = new Date(Date.now() - 5 * 60 * 1000).toISOString();
      const missed = await getMessages(userId, lookback);
      if (missed.length === 0) return;

      for (const msg of missed) {
        if (await claimDelivery(this.kv, userId, msg.id, connId)) {
          socket.send(JSON.stringify({ type: "message", message: msg }));
        }
      }
    } catch (err) {
      logger.error("server", "Failed to replay missed messages on WS connect", {
        userId,
        error: String(err),
      });
    }
  }

  private async handleWebSocketUpgrade(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const token = url.searchParams.get("token");
    if (!token) {
      return errorResponse("Missing token query parameter", 401);
    }

    const wsSession = await getSessionByApiKey(token);
    if (!wsSession) {
      return errorResponse("Invalid token", 401);
    }

    const wsUserId = wsSession.userId;
    const cap = Number(getEnv("WS_MAX_CONN_PER_USER") || "5");
    const existing = this.ctx.getWebSockets(`user:${wsUserId}`);
    if (existing.length >= cap) {
      const sorted = [...existing].sort((a, b) => {
        const at = (a.deserializeAttachment() as WsAttachment | null)
          ?.connectedAt ?? 0;
        const bt = (b.deserializeAttachment() as WsAttachment | null)
          ?.connectedAt ?? 0;
        return at - bt;
      });
      const toClose = sorted.slice(0, existing.length - cap + 1);
      for (const oldWs of toClose) {
        try {
          oldWs.close(4001, "Too many connections for this session");
        } catch { /* ignore */ }
      }
      logger.warn("ws", "Per-user connection cap exceeded; closed oldest", {
        userId: wsUserId,
        cap,
        closed: toClose.length,
      });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const connId = crypto.randomUUID();

    this.ctx.acceptWebSocket(server, [`user:${wsUserId}`, `conn:${connId}`]);
    server.serializeAttachment(
      {
        userId: wsUserId,
        connId,
        connectedAt: Date.now(),
      } satisfies WsAttachment,
    );

    logger.info("server", "WebSocket connected (hibernatable)", {
      userId: wsUserId,
      connId,
      total: this.ctx.getWebSockets(`user:${wsUserId}`).length,
    });

    await this.replayMissedMessages(server, wsUserId, connId);

    return new Response(null, { status: 101, webSocket: client });
  }

  override async fetch(request: Request): Promise<Response> {
    return runWithRelayContext(this.relayCtx, async () => {
      const url = new URL(request.url);
      if (
        url.pathname === "/ws" &&
        request.headers.get("upgrade")?.toLowerCase() === "websocket"
      ) {
        return this.handleWebSocketUpgrade(request);
      }

      const response = await handleRelayRequest(request, this.relayCtx);
      this.ctx.waitUntil(this.scheduleCleanupAlarmIfNeeded());
      return response;
    });
  }

  override async webSocketMessage(
    ws: WebSocket,
    message: string | ArrayBuffer,
  ): Promise<void> {
    await runWithRelayContext(this.relayCtx, async () => {
      const att = ws.deserializeAttachment() as WsAttachment | null;
      const wsUserId = att?.userId;
      if (!wsUserId) {
        ws.send(
          JSON.stringify({ type: "error", error: "Unauthenticated socket" }),
        );
        ws.close(1008, "Unauthenticated");
        return;
      }

      const rawText = typeof message === "string"
        ? message
        : new TextDecoder().decode(message);

      try {
        const data = JSON.parse(rawText) as Record<string, unknown>;
        if (data.type === "reply") {
          const payload: ReplyPayload = {
            channelType: String(data.channelType ?? ""),
            channelId: String(data.channelId ?? ""),
            replyTo: data.replyTo ? String(data.replyTo) : undefined,
            content: String(data.content ?? ""),
            attachments: data.attachments as ReplyPayload["attachments"],
            metadata: data.metadata as Record<string, unknown> | undefined,
          };
          if (!payload.channelId || !payload.content) {
            ws.send(
              JSON.stringify({
                type: "error",
                error: "Missing channelId or content",
              }),
            );
            return;
          }
          const attErr = validateAttachments(payload.attachments);
          if (attErr) {
            ws.send(JSON.stringify({ type: "error", error: attErr }));
            return;
          }
          const sanitized = sanitizeMessage(payload.content);
          if (!sanitized.valid) {
            ws.send(
              JSON.stringify({
                type: "error",
                error: sanitized.error || "Invalid message content",
              }),
            );
            return;
          }
          payload.content = sanitized.content;
          const result = await handleReply(wsUserId, payload);
          ws.send(JSON.stringify({ type: "reply_ack", ...result }));
        } else if (data.type === "mcp-response") {
          if (data.correlationId && data.jsonrpc) {
            handleMcpResponse(
              String(data.correlationId),
              data.jsonrpc as Parameters<typeof handleMcpResponse>[1],
            );
          }
        } else if (data.type === "ping") {
          ws.send(JSON.stringify({ type: "pong" }));
        }
      } catch {
        ws.send(JSON.stringify({ type: "error", error: "Invalid JSON" }));
      }
    });
  }

  override async webSocketClose(
    ws: WebSocket,
    code: number,
    reason: string,
    wasClean: boolean,
  ): Promise<void> {
    await runWithRelayContext(this.relayCtx, async () => {
      const att = ws.deserializeAttachment() as WsAttachment | null;
      logger.info("server", "WebSocket disconnected", {
        userId: att?.userId,
        connId: att?.connId,
        code,
        reason,
        wasClean,
      });
      // Complete the RFC 6455 closing handshake for hibernatable WebSockets
      // so clients receive the close completion immediately instead of timing out.
      try {
        const safeCode = code === 1000 || (code >= 3000 && code <= 4999)
          ? code
          : 1000;
        ws.close(safeCode, reason);
      } catch { /* socket already closed */ }
    });
  }

  override async webSocketError(ws: WebSocket, error: unknown): Promise<void> {
    await runWithRelayContext(this.relayCtx, async () => {
      const att = ws.deserializeAttachment() as WsAttachment | null;
      logger.error("server", "WebSocket error", {
        userId: att?.userId,
        connId: att?.connId,
        error: String(error),
      });
      try {
        ws.close(1011, "WebSocket error");
      } catch { /* ignore */ }
    });
  }

  /**
   * RPC entrypoint called by the Worker's email() handler for Cloudflare Email Routing.
   */
  async ingestCloudflareEmail(
    payload: CloudflareInboundEmailPayload,
  ): Promise<{ ok: boolean; messageId?: string; reason?: string }> {
    return runWithRelayContext(this.relayCtx, async () => {
      const result = await handleCloudflareEmailInbound(payload);
      this.ctx.waitUntil(this.scheduleCleanupAlarmIfNeeded());
      return result;
    });
  }
}
