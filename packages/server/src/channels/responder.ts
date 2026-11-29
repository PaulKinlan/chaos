// Response delivery handler
// When the extension sends a reply, route it to the appropriate channel

import type { ChannelConfig } from "@chaos/shared";
import { addResponse, type StoredMessage } from "../store.ts";
import { getSessionByUserId } from "../auth.ts";
import { sendTelegramReply } from "./telegram.ts";
import { sendDiscordReply } from "./discord.ts";
import { sendEmailReply } from "./email.ts";
import { logger } from "../logger.ts";
import { getRelayContext } from "../runtime.ts";

/**
 * An outbound attachment (image or file) riding on a reply. PASS-THROUGH ONLY:
 * attachments are forwarded straight to the channel API (Telegram sendPhoto /
 * sendDocument, Resend attachments) and are never written to KV — replies are
 * stored as text only, so the KV 64KB value limit is never in play.
 */
export interface ReplyAttachment {
  filename: string;
  mimeType: string;
  /** Base64-encoded file bytes. */
  dataBase64: string;
}

export interface ReplyPayload {
  channelType: string;
  channelId: string;
  replyTo?: string;
  content: string;
  attachments?: ReplyAttachment[];
  metadata?: Record<string, unknown>;
}

const MAX_ATTACHMENTS = 3;
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024; // 5MB decoded, per attachment

/** Validate reply attachments. Returns an error string, or null when fine. */
export function validateAttachments(
  attachments: unknown,
): string | null {
  if (attachments === undefined) return null;
  if (!Array.isArray(attachments)) return "attachments must be an array";
  if (attachments.length > MAX_ATTACHMENTS) {
    return `too many attachments (max ${MAX_ATTACHMENTS})`;
  }
  for (const a of attachments) {
    if (!a || typeof a !== "object") return "attachment must be an object";
    const { filename, mimeType, dataBase64 } = a as Record<string, unknown>;
    if (typeof filename !== "string" || !filename.trim()) {
      return "attachment.filename is required";
    }
    if (filename.length > 255 || /[\\/\0]/.test(filename)) {
      return "attachment.filename is invalid";
    }
    if (
      typeof mimeType !== "string" || !/^[\w.+-]+\/[\w.+-]+$/.test(mimeType)
    ) {
      return "attachment.mimeType is invalid";
    }
    if (typeof dataBase64 !== "string" || dataBase64.length === 0) {
      return "attachment.dataBase64 is required";
    }
    // Base64 expands bytes by ~4/3; check the decoded size without decoding.
    const approxBytes = Math.floor(dataBase64.length * 3 / 4);
    if (approxBytes > MAX_ATTACHMENT_BYTES) {
      return `attachment ${filename} is too large (max ${
        MAX_ATTACHMENT_BYTES / (1024 * 1024)
      }MB)`;
    }
  }
  return null;
}

/** Decode a base64 attachment into bytes for multipart upload. */
export function decodeAttachment(a: ReplyAttachment): Uint8Array {
  const bin = atob(a.dataBase64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/**
 * The channel a reply was actually resolved against. The success result
 * carries this so a client's confirmation is an observation of what the
 * relay dispatched to — not an echo of the ids the client already had.
 */
export interface ResolvedReplyChannel {
  id: string;
  type: ChannelConfig["type"];
  label: string;
}

export type ReplyChannelCheck =
  | { ok: true; channel: ResolvedReplyChannel }
  | { ok: false; error: string };

/** Best human-facing label for a channel: name, then a identifying metadata
 * value, then the id as a last resort (so the label is never empty). */
export function channelLabel(ch: ChannelConfig): string {
  const meta = ch.metadata ?? {};
  for (
    const key of ["botUsername", "inboundAddress", "webhookName", "address"]
  ) {
    const v = meta[key];
    if (typeof v === "string" && v.trim()) {
      const display = key === "botUsername" ? `@${v.replace(/^@/, "")}` : v;
      return ch.name ? `${ch.name} (${display})` : display;
    }
  }
  return ch.name ?? ch.id;
}

/**
 * Resolve a reply's target against the session's registered channels.
 *
 * THE GUARD (journal-xk4): a channelId that names no registered channel must
 * be refused BY NAME, before anything is stored or sent. Without this, an
 * accepted send to a non-existent channel is indistinguishable from delivery,
 * and a mistyped id silently swallows the reply. An id that exists under a
 * different type is refused too — that is the near-miss typo shape. A missing
 * session fails closed: nothing is verified, so nothing may be reported as
 * accepted.
 */
export function checkReplyChannel(
  channels: ChannelConfig[],
  payload: Pick<ReplyPayload, "channelType" | "channelId">,
): ReplyChannelCheck {
  const channel = channels.find((ch) => ch.id === payload.channelId);
  if (!channel) {
    const known = channels.slice(0, 10).map((ch) =>
      `${ch.type} "${channelLabel(ch)}" (${ch.id})`
    );
    const listing = known.length
      ? ` Registered channels: ${known.join("; ")}`
      : " This session has no registered channels";
    return {
      ok: false,
      error:
        `Unknown channel ${payload.channelId}: no ${
          payload.channelType || "any-type"
        } channel with that id is registered for this session.` +
        ` Refused — nothing was sent.${listing}`,
    };
  }
  if (payload.channelType && payload.channelType !== channel.type) {
    return {
      ok: false,
      error:
        `Channel type mismatch on ${channel.id}: requested channelType "${payload.channelType}" ` +
        `but the registered channel is type "${channel.type}" ("${
          channelLabel(channel)
        }"). Refused — nothing was sent.`,
    };
  }
  return {
    ok: true,
    channel: {
      id: channel.id,
      type: channel.type,
      label: channelLabel(channel),
    },
  };
}

export async function handleReply(
  userId: string,
  payload: ReplyPayload,
): Promise<
  { ok: true; responseId: string; channel: ResolvedReplyChannel } | {
    ok: false;
    error: string;
  }
> {
  const session = await getSessionByUserId(userId);
  const check = checkReplyChannel(session?.channels ?? [], payload);
  if (!check.ok) {
    logger.warn("responder", "Reply refused: channel check failed", {
      userId,
      channelId: payload.channelId,
      channelType: payload.channelType,
      error: check.error,
    });
    return { ok: false, error: check.error };
  }
  // Keep records consistent with what was verified; an absent channelType is
  // filled from the resolved channel rather than stored as "".
  payload.channelType = check.channel.type;

  const response: StoredMessage = {
    id: crypto.randomUUID(),
    userId,
    channelType: payload.channelType,
    channelId: payload.channelId,
    from: "agent",
    content: payload.content,
    timestamp: new Date().toISOString(),
    metadata: {
      ...payload.metadata,
      replyTo: payload.replyTo,
      // Attachments are pass-through (never stored); record only the count.
      ...(payload.attachments?.length
        ? { attachmentCount: payload.attachments.length }
        : {}),
    },
  };

  // Store the response for polling
  await addResponse(payload.channelId, response);

  logger.info("responder", "Outgoing reply stored", {
    userId,
    channelId: payload.channelId,
    channelType: payload.channelType,
    responseId: response.id,
  });

  const scheduleBg = (p: Promise<unknown>) => {
    const ctx = getRelayContext();
    if (ctx) {
      ctx.waitUntil(p);
    } else {
      p.catch(() => {});
    }
  };

  // For Telegram channels, also send the reply immediately via Telegram API
  if (payload.channelType === "telegram") {
    scheduleBg(sendTelegramReplyAsync(userId, payload));
  }

  // For Discord channels, also send the reply immediately via Discord API
  if (payload.channelType === "discord") {
    scheduleBg(sendDiscordReplyAsync(userId, payload));
  }

  // For Email channels, send the reply immediately via Resend / Email binding
  if (payload.channelType === "email") {
    scheduleBg(sendEmailReplyAsync(userId, payload));
  }

  return { ok: true, responseId: response.id, channel: check.channel };
}

async function sendTelegramReplyAsync(
  userId: string,
  payload: ReplyPayload,
): Promise<void> {
  try {
    const session = await getSessionByUserId(userId);
    if (!session) return;

    const channel = session.channels.find((ch) => ch.id === payload.channelId);
    if (!channel || channel.type !== "telegram") {
      logger.error(
        "responder",
        "Telegram reply: channel not found/wrong type",
        {
          userId,
          channelId: payload.channelId,
          found: !!channel,
          type: channel?.type,
        },
      );
      return;
    }

    // Use plaintext token if available (in-memory), otherwise decrypt. The
    // plaintext token is lost on isolate restart, so the decrypt path is the
    // normal case after a redeploy.
    let tokenSource = "plain";
    let botToken = channel.metadata["botTokenPlain"] as string | undefined;
    if (!botToken) {
      const encrypted = channel.metadata["botToken"] as string | undefined;
      if (encrypted) {
        try {
          const { decryptToken } = await import("../crypto.ts");
          botToken = await decryptToken(encrypted);
          tokenSource = "decrypted";
        } catch (err) {
          logger.error("responder", "Telegram reply: botToken decrypt failed", {
            userId,
            channelId: payload.channelId,
            error: String(err),
          });
          return;
        }
      }
    }

    // chatId: prefer what the reply carries, else the recorded inbound target.
    let chatId = payload.metadata?.["chatId"] as string | number | undefined;
    let chatIdSource = "payload";
    if (chatId === undefined) {
      const { getReplyTarget } = await import("../store.ts");
      chatId = await getReplyTarget(payload.channelId);
      chatIdSource = "replyTarget";
    }

    if (!botToken || chatId === undefined) {
      logger.error("responder", "Telegram reply: cannot send", {
        userId,
        channelId: payload.channelId,
        hasBotToken: !!botToken,
        tokenSource: botToken ? tokenSource : "(none)",
        hasChatId: chatId !== undefined,
        triedReplyTarget: chatIdSource === "replyTarget",
      });
      return;
    }

    logger.info("responder", "Sending Telegram reply", {
      userId,
      channelId: payload.channelId,
      chatId,
      chatIdSource,
      tokenSource,
      contentLength: payload.content.length,
    });
    await sendTelegramReply(
      botToken,
      chatId,
      payload.content,
      payload.attachments,
    );
    logger.info("responder", "Telegram reply delivered", {
      userId,
      channelId: payload.channelId,
      chatId,
    });
  } catch (err) {
    logger.error("responder", "Failed to send Telegram reply", {
      userId,
      channelId: payload.channelId,
      error: String(err),
    });
  }
}

async function sendDiscordReplyAsync(
  userId: string,
  payload: ReplyPayload,
): Promise<void> {
  try {
    const session = await getSessionByUserId(userId);
    if (!session) return;

    const channel = session.channels.find((ch) => ch.id === payload.channelId);
    if (!channel || channel.type !== "discord") {
      logger.error("responder", "Discord reply: channel not found/wrong type", {
        userId,
        channelId: payload.channelId,
        found: !!channel,
        type: channel?.type,
      });
      return;
    }

    // Use plaintext token if available (in-memory), otherwise decrypt. The
    // plaintext token is lost on isolate restart, so the decrypt path is the
    // normal case after a redeploy.
    let tokenSource = "plain";
    let botToken = channel.metadata["botTokenPlain"] as string | undefined;
    if (!botToken) {
      const encrypted = channel.metadata["botToken"] as string | undefined;
      if (encrypted) {
        try {
          const { decryptToken } = await import("../crypto.ts");
          botToken = await decryptToken(encrypted);
          tokenSource = "decrypted";
        } catch (err) {
          logger.error("responder", "Discord reply: botToken decrypt failed", {
            userId,
            channelId: payload.channelId,
            error: String(err),
          });
          return;
        }
      }
    }

    // discordChannelId: prefer the reply payload, else the recorded inbound
    // target (the agent never sees it).
    let discordChannelId = payload.metadata?.["discordChannelId"] as
      | string
      | undefined;
    let idSource = "payload";
    if (!discordChannelId) {
      const { getReplyTarget } = await import("../store.ts");
      discordChannelId = await getReplyTarget(payload.channelId);
      idSource = "replyTarget";
    }

    if (!botToken || !discordChannelId) {
      logger.error("responder", "Discord reply: cannot send", {
        userId,
        channelId: payload.channelId,
        hasBotToken: !!botToken,
        tokenSource: botToken ? tokenSource : "(none)",
        hasDiscordChannelId: !!discordChannelId,
        triedReplyTarget: idSource === "replyTarget",
      });
      return;
    }

    logger.info("responder", "Sending Discord reply", {
      userId,
      channelId: payload.channelId,
      discordChannelId,
      idSource,
      tokenSource,
      contentLength: payload.content.length,
    });
    await sendDiscordReply(botToken, discordChannelId, payload.content);
    logger.info("responder", "Discord reply delivered", {
      userId,
      channelId: payload.channelId,
      discordChannelId,
    });
  } catch (err) {
    logger.error("responder", "Failed to send Discord reply", {
      userId,
      channelId: payload.channelId,
      error: String(err),
    });
  }
}

async function sendEmailReplyAsync(
  userId: string,
  payload: ReplyPayload,
): Promise<void> {
  try {
    const session = await getSessionByUserId(userId);
    if (!session) return;

    const channel = session.channels.find((ch) => ch.id === payload.channelId);
    if (!channel || channel.type !== "email") return;

    const fromAddress = (channel.metadata["inboundAddress"] as string) ||
      (channel.metadata["fromAddress"] as string) || undefined;
    // toAddress: prefer the reply payload, else the recorded inbound sender
    // (the agent never sees the sender address).
    let toAddress = payload.metadata?.["senderAddress"] as string | undefined;
    let toSource = "payload";
    if (!toAddress) {
      const { getReplyTarget } = await import("../store.ts");
      toAddress = await getReplyTarget(payload.channelId);
      toSource = "replyTarget";
    }
    const originalSubject = payload.metadata?.["subject"] as
      | string
      | undefined;

    if (!fromAddress || !toAddress) {
      logger.error(
        "responder",
        "Email reply missing fromAddress or toAddress",
        {
          userId,
          channelId: payload.channelId,
          fromAddress: fromAddress || "(missing)",
          toAddress: toAddress || "(missing)",
          toSource,
          metadataKeys: Object.keys(channel.metadata).join(","),
          payloadMetadataKeys: payload.metadata
            ? Object.keys(payload.metadata).join(",")
            : "(none)",
        },
      );
      return;
    }
    logger.info("responder", "Sending email reply", {
      userId,
      channelId: payload.channelId,
      toAddress,
      toSource,
      fromAddress,
    });

    const subject = originalSubject
      ? `Re: ${originalSubject.replace(/^Re:\s*/i, "")}`
      : "Re: (no subject)";

    // Build threading headers from the original message metadata
    const originalMessageId = payload.metadata?.["emailMessageId"] as
      | string
      | undefined;
    const originalReferences = payload.metadata?.["references"] as
      | string
      | undefined;

    const threadingHeaders = originalMessageId
      ? {
        inReplyTo: originalMessageId,
        // Append original Message-ID to existing References chain
        references: originalReferences
          ? `${originalReferences} ${originalMessageId}`
          : originalMessageId,
      }
      : undefined;

    await sendEmailReply(
      fromAddress,
      toAddress,
      subject,
      payload.content,
      threadingHeaders,
      payload.attachments,
    );
    logger.info("responder", "Email reply delivered", {
      userId,
      channelId: payload.channelId,
      toAddress,
    });
  } catch (err) {
    logger.error("responder", "Failed to send email reply", {
      userId,
      channelId: payload.channelId,
      error: String(err),
    });
  }
}
