// Email channel handler
// Single inbound webhook routes by "to" address. Sender allowlist filtering.
// Uses Resend for sending verification emails and replies.

import {
  addInboundAttachmentRef,
  addMessage,
  type InboundAttachmentRef,
  type StoredMessage,
} from "../store.ts";
import { getSessionByChannelId } from "../auth.ts";
import { getKv, isKvAvailable } from "../kv.ts";
import { logger } from "../logger.ts";
import type { ReplyAttachment } from "./responder.ts";
import {
  buildResendInboundAttachmentRefs,
  listResendAttachments,
  MAX_INBOUND_ATTACHMENT_BYTES,
  MAX_INBOUND_ATTACHMENTS,
  publicAttachment,
} from "../inbound-attachments.ts";
import {
  getEnv,
  getRelayContext,
  type OutboundEmailMessage,
} from "../runtime.ts";

// ── Resend inbound webhook types ──

interface ResendEmailHeader {
  name: string;
  value: string;
}

interface ResendInboundEmail {
  from: string;
  to: string | string[];
  subject: string;
  text?: string;
  html?: string;
  headers?: ResendEmailHeader[];
}

interface ResendWebhookPayload {
  type: string;
  data: ResendInboundEmail & { id?: string };
}

interface ResendFetchedEmail {
  id: string;
  from: string;
  to: string[];
  subject: string;
  text?: string;
  html?: string;
  headers?: ResendEmailHeader[];
}

// ── Address generation ──

function sanitizeChannelName(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9._-]/g, "")
    .replace(/^[-._]+|[-._]+$/g, "");
}

function generateSuffix(): string {
  // 10 alphanumeric chars — low collision risk
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  return Array.from(bytes).map((b) => chars[b % chars.length]).join("");
}

/**
 * Generate a unique inbound address and check KV for collisions.
 */
async function generateUniqueAddress(
  name: string,
  domain: string,
): Promise<string> {
  const sanitized = sanitizeChannelName(name);
  if (!sanitized) {
    throw new Error(
      "Invalid channel name — must contain at least one alphanumeric character",
    );
  }

  for (let attempt = 0; attempt < 5; attempt++) {
    const suffix = generateSuffix();
    const address = `${sanitized}-${suffix}@${domain}`;

    // Check KV for collision
    if (isKvAvailable() && getKv()) {
      const existing = await getKv()!.get(["email_addresses", address]);
      if (existing.value) continue; // Collision, try again
    }

    return address;
  }

  throw new Error("Failed to generate unique email address after 5 attempts");
}

/**
 * Store the inbound address → channelId mapping in KV for webhook routing.
 */
async function storeAddressMapping(
  address: string,
  channelId: string,
): Promise<void> {
  if (isKvAvailable() && getKv()) {
    await getKv()!.set(["email_addresses", address], channelId);
    logger.info("email", "Address mapping stored", { address, channelId });
  }
}

/**
 * Look up a channelId by inbound address.
 */
export async function lookupChannelByAddress(
  address: string,
): Promise<string | null> {
  if (!isKvAvailable() || !getKv()) return null;
  const result = await getKv()!.get<string>(["email_addresses", address]);
  return result.value;
}

// ── Registration ──

export async function registerEmailChannel(
  userId: string,
  userEmail: string,
  channelName: string,
  domain: string,
  serverBaseUrl: string,
  channelId: string,
): Promise<{
  inboundAddress: string;
  verificationToken: string;
}> {
  logger.info("email", "Registering email channel", {
    userId,
    userEmail,
    channelName,
  });

  const inboundAddress = await generateUniqueAddress(channelName, domain);
  const verificationToken = crypto.randomUUID();

  // Store the address → channelId mapping in KV
  await storeAddressMapping(inboundAddress, channelId);

  // Send verification email via Resend
  const verifyUrl =
    `${serverBaseUrl}/email/verify?token=${verificationToken}&channelId=${channelId}`;

  await sendVerificationEmail(userEmail, inboundAddress, verifyUrl);

  logger.info("email", "Email channel registered (pending verification)", {
    userId,
    userEmail,
    inboundAddress,
  });

  return { inboundAddress, verificationToken };
}

// ── Verification ──

export async function handleEmailVerification(
  token: string,
  channelId: string,
  getSession: (
    channelId: string,
  ) => Promise<
    | {
      userId: string;
      channels: {
        id: string;
        type: string;
        metadata: Record<string, unknown>;
      }[];
    }
    | null
  >,
  updateMetadata: (
    userId: string,
    channelId: string,
    metadata: Record<string, unknown>,
  ) => Promise<void>,
): Promise<Response> {
  const session = await getSession(channelId);
  if (!session) {
    return htmlResponse("Verification failed: channel not found.", 404);
  }

  const channel = session.channels.find((ch) => ch.id === channelId);
  if (!channel || channel.type !== "email") {
    return htmlResponse("Verification failed: not an email channel.", 400);
  }

  const storedToken = channel.metadata["verificationToken"] as
    | string
    | undefined;
  if (!storedToken || storedToken !== token) {
    return htmlResponse("Verification failed: invalid or expired token.", 400);
  }

  // Mark as verified and add user email to allowedSenders
  const userEmail = channel.metadata["userEmail"] as string;
  const existingSenders = (channel.metadata["allowedSenders"] as string[]) ||
    [];
  const allowedSenders = existingSenders.includes(userEmail)
    ? existingSenders
    : [...existingSenders, userEmail];

  await updateMetadata(session.userId, channelId, {
    ...channel.metadata,
    verified: true,
    verificationToken: "", // Clear the token
    allowedSenders,
  });

  logger.info("email", "Email channel verified", { channelId, userEmail });

  const inboundAddress = (channel.metadata["inboundAddress"] as string) || "";
  const safeAddress = escapeHtml(inboundAddress);
  const mailtoBlock = inboundAddress
    ? `<p>Send your first email to your agent:</p>
        <p><a href="mailto:${encodeURIComponent(inboundAddress)}?subject=${
      encodeURIComponent("Hello from CHAOS")
    }" style="display:inline-block;padding:10px 18px;background:#22c55e;color:#fff;text-decoration:none;border-radius:8px;font-weight:600;">Email ${safeAddress}</a></p>
        <p style="color:#6b7280;font-size:13px;">or copy the address: <code>${safeAddress}</code></p>`
    : "";

  return htmlResponse(
    `<html lang="en"><head><meta charset="utf-8"><title>Email verified</title></head>
    <body style="font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;">
      <main style="text-align:center;max-width:32rem;padding:1rem;">
        <h1 style="color:#22c55e;">Email verified!</h1>
        <p>Your email address has been verified. You can now send emails to your CHAOS agent.</p>
        ${mailtoBlock}
        <p>You can close this tab.</p>
      </main>
    </body></html>`,
    200,
  );
}

// ── Single inbound webhook — routes by "to" address ──

export interface CloudflareInboundAttachment {
  filename: string;
  mimeType: string;
  bytes: Uint8Array;
}

export interface CloudflareInboundEmailPayload {
  from: string;
  to: string[];
  subject: string;
  text?: string;
  html?: string;
  headers?: ResendEmailHeader[] | Record<string, string>;
  attachments?: CloudflareInboundAttachment[];
}

export async function handleCloudflareEmailInbound(
  payload: CloudflareInboundEmailPayload,
): Promise<{ ok: boolean; messageId?: string; reason?: string }> {
  return processInboundEmail({
    inbound: {
      from: payload.from,
      to: payload.to,
      subject: payload.subject,
      text: payload.text,
      html: payload.html,
      headers: payload.headers as ResendEmailHeader[] | undefined,
    },
    rawAttachments: payload.attachments,
  });
}

export async function handleEmailInbound(
  req: Request,
): Promise<Response> {
  logger.info("email", "Incoming email inbound webhook");

  // Verify Resend/Svix webhook signature if signing secret is configured
  const signingSecret = getEnv("RESEND_WEBHOOK_SECRET");
  const bodyText = await req.text();

  if (signingSecret) {
    const svixId = req.headers.get("svix-id");
    const svixTimestamp = req.headers.get("svix-timestamp");
    const svixSignature = req.headers.get("svix-signature");

    if (!svixId || !svixTimestamp || !svixSignature) {
      logger.warn("email", "Missing Svix signature headers");
      return jsonResponse({ error: "Missing signature headers" }, 401);
    }

    // Verify timestamp freshness (within 5 minutes)
    const ts = parseInt(svixTimestamp, 10);
    const now = Math.floor(Date.now() / 1000);
    if (Math.abs(now - ts) > 300) {
      logger.warn("email", "Svix timestamp too old", { svixTimestamp });
      return jsonResponse({ error: "Timestamp too old" }, 401);
    }

    // Compute expected signature: HMAC-SHA256 of "{svix-id}.{svix-timestamp}.{body}"
    // The signing secret from Resend starts with "whsec_" and is base64-encoded after that prefix
    const secretBytes = Uint8Array.from(
      atob(signingSecret.replace(/^whsec_/, "")),
      (c) => c.charCodeAt(0),
    );
    const signPayload = `${svixId}.${svixTimestamp}.${bodyText}`;
    const key = await crypto.subtle.importKey(
      "raw",
      secretBytes,
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const sig = await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(signPayload),
    );
    const expectedSig = btoa(String.fromCharCode(...new Uint8Array(sig)));

    // Svix sends multiple signatures separated by spaces, each prefixed with version
    const signatures = svixSignature.split(" ");
    const valid = signatures.some((s) => {
      const parts = s.split(",");
      return parts.length === 2 && parts[1] === expectedSig;
    });

    if (!valid) {
      logger.warn("email", "Invalid Svix signature");
      return jsonResponse({ error: "Invalid signature" }, 401);
    }

    logger.info("email", "Svix signature verified");
  }

  let rawPayload: unknown;
  try {
    rawPayload = JSON.parse(bodyText);
  } catch {
    logger.error("email", "Invalid JSON body in email inbound webhook");
    return jsonResponse({ error: "Invalid JSON body" }, 400);
  }

  // Resend sends { type, data: { id, from, to, ... } } for email.received events.
  // Also support the flat format for backwards compatibility.
  let inbound: ResendInboundEmail;
  let resendEmailId: string | undefined;

  const payload = rawPayload as Record<string, unknown>;
  logger.info("email", "Webhook payload format", {
    hasType: !!payload.type,
    hasData: !!payload.data,
    topLevelKeys: Object.keys(payload).join(","),
    payloadType: payload.type,
    payloadPreview: JSON.stringify(payload).slice(0, 500),
  });

  if (
    payload.type && payload.data &&
    typeof payload.data === "object"
  ) {
    const webhookPayload = rawPayload as ResendWebhookPayload;
    inbound = webhookPayload.data;
    // Resend uses email_id or id depending on version
    const dataObj = payload.data as Record<string, unknown>;
    resendEmailId = (dataObj.email_id as string) ||
      (dataObj.id as string) || webhookPayload.data.id;
    logger.info("email", "Parsed as Resend webhook format", {
      emailId: resendEmailId,
    });
  } else {
    inbound = rawPayload as ResendInboundEmail;
    // Try to extract ID from flat format
    resendEmailId = (payload.email_id as string) ||
      (payload.id as string) || undefined;
    logger.info("email", "Parsed as flat format", {
      emailId: resendEmailId,
      hasFrom: !!inbound.from,
      hasTo: !!inbound.to,
    });
  }

  // Always fetch full content from Resend API (webhook often has empty body)
  if (resendEmailId) {
    logger.info("email", "Fetching full email from Resend API", {
      emailId: resendEmailId,
    });
    const fetched = await fetchEmailFromResend(resendEmailId);
    if (fetched) {
      // Prefer API content over webhook content (more complete)
      if (fetched.text) inbound.text = fetched.text;
      if (fetched.html) inbound.html = fetched.html;
      if (
        fetched.headers && (!inbound.headers || inbound.headers.length === 0)
      ) {
        inbound.headers = fetched.headers;
      }
      logger.info("email", "Fetched content from Resend API", {
        hasText: !!inbound.text,
        hasHtml: !!inbound.html,
        textLength: inbound.text?.length || 0,
      });
    } else {
      logger.warn(
        "email",
        "Failed to fetch from Resend API, using webhook data",
      );
    }
  } else {
    logger.info("email", "No email ID available, using webhook data only");
  }

  const result = await processInboundEmail({ inbound, resendEmailId });
  return jsonResponse(
    result.messageId ? { ok: true, messageId: result.messageId } : { ok: true },
  );
}

async function processInboundEmail(params: {
  inbound: ResendInboundEmail;
  resendEmailId?: string;
  rawAttachments?: CloudflareInboundAttachment[];
}): Promise<{ ok: boolean; messageId?: string; reason?: string }> {
  const { inbound, resendEmailId, rawAttachments } = params;

  // Extract the "to" address(es)
  const toAddresses = Array.isArray(inbound.to) ? inbound.to : [inbound.to];
  logger.info("email", "Email received", {
    from: inbound.from,
    to: toAddresses,
    subject: inbound.subject,
  });

  // Try each "to" address to find a matching channel
  let channelId: string | null = null;
  let matchedAddress: string | null = null;

  for (const addr of toAddresses) {
    if (!addr) continue;
    const normalized = extractEmail(addr).toLowerCase();
    channelId = await lookupChannelByAddress(normalized);
    if (channelId) {
      matchedAddress = normalized;
      break;
    }
  }

  // Fallback: if KV lookup failed, scan sessions for a channel with matching inboundAddress
  if (!channelId) {
    for (const addr of toAddresses) {
      if (!addr) continue;
      const normalized = extractEmail(addr).toLowerCase();
      // Scan all sessions in KV for a channel with this inboundAddress
      if (isKvAvailable() && getKv()) {
        const iter = getKv()!.list<{
          channels: Array<{
            id: string;
            type: string;
            metadata: Record<string, unknown>;
          }>;
        }>({ prefix: ["sessions"] });
        for await (const entry of iter) {
          const session = entry.value;
          if (!session?.channels) continue;
          const match = session.channels.find(
            (ch) =>
              ch.type === "email" &&
              (ch.metadata["inboundAddress"] as string || "").toLowerCase() ===
                normalized,
          );
          if (match) {
            channelId = match.id;
            matchedAddress = normalized;
            // Re-store the address mapping for future lookups
            await storeAddressMapping(normalized, match.id);
            logger.info("email", "Recovered address mapping via session scan", {
              address: normalized,
              channelId: match.id,
            });
            break;
          }
        }
      }
      if (channelId) break;
    }
  }

  if (!channelId || !matchedAddress) {
    logger.warn("email", "No channel found for inbound address", {
      to: toAddresses,
    });
    return { ok: true, reason: "no_matching_channel" };
  }

  // Look up the channel
  logger.info("email", "Channel found", { channelId, matchedAddress });
  const session = await getSessionByChannelId(channelId);
  if (!session) {
    logger.error("email", "Channel owner session not found", { channelId });
    return { ok: true, reason: "session_not_found" };
  }

  const channel = session.channels.find((ch) => ch.id === channelId);
  if (!channel || channel.type !== "email") {
    logger.error("email", "Channel not found in session or wrong type", {
      channelId,
      type: channel?.type,
    });
    return { ok: true, reason: "wrong_channel_type" };
  }

  // Reject unverified channels
  if (!channel.metadata["verified"]) {
    logger.warn("email", "Rejecting email for unverified channel", {
      channelId,
    });
    return { ok: true, reason: "channel_unverified" };
  }
  logger.info("email", "Channel verified, checking sender", { channelId });

  // Sender allowlist check
  const senderAddress = inbound.from || "unknown";
  const senderEmail = extractEmail(senderAddress).toLowerCase();
  const allowlist = channel.metadata["allowedSenders"] as string[] | undefined;

  if (allowlist && allowlist.length > 0) {
    const allowed = allowlist.some((a) => a.toLowerCase() === senderEmail);
    if (!allowed) {
      logger.warn("email", "Sender not in allowlist", {
        channelId,
        sender: senderAddress,
        senderEmail,
        allowlist,
      });
      return { ok: true, reason: "sender_not_allowed" };
    }
    logger.info("email", "Sender allowed", { senderEmail });
  } else {
    logger.info("email", "No allowlist configured, accepting all senders");
  }

  // Extract content
  const subject = inbound.subject || "(no subject)";
  const content = inbound.text || stripHtml(inbound.html || "") || subject;

  if (!content) {
    if (subject && subject !== "(no subject)") {
      logger.info("email", "Using subject as content (body empty)", {
        channelId,
        subject,
      });
    } else {
      logger.warn("email", "Email has no text content and no subject", {
        channelId,
        hasText: !!inbound.text,
        hasHtml: !!inbound.html,
      });
      return { ok: true, reason: "empty_email" };
    }
  }
  logger.info("email", "Content extracted", {
    channelId,
    subject,
    contentLength: content.length,
  });

  const messageId = crypto.randomUUID();

  // Extract bounded attachment descriptors.
  // - For Resend webhooks: keep private provider refs (never bytes in KV).
  // - For Cloudflare Email Routing: store bounded bytes in R2 (if configured).
  const inboundAttachmentRefs: InboundAttachmentRef[] = resendEmailId
    ? buildResendInboundAttachmentRefs(
      await listResendAttachments(resendEmailId),
      resendEmailId,
      channelId,
    )
    : [];

  if (rawAttachments && rawAttachments.length > 0) {
    const bucket = getRelayContext()?.env.CHAOS_ATTACHMENTS;
    if (bucket) {
      for (const rawAtt of rawAttachments) {
        if (inboundAttachmentRefs.length >= MAX_INBOUND_ATTACHMENTS) break;
        if (rawAtt.bytes.byteLength > MAX_INBOUND_ATTACHMENT_BYTES) continue;
        const attachment = publicAttachment(
          rawAtt.filename ||
            `email-attachment-${inboundAttachmentRefs.length + 1}`,
          rawAtt.mimeType,
          rawAtt.bytes.byteLength,
        );
        const r2Key =
          `attachments/${session.userId}/${messageId}/${attachment.id}`;
        await bucket.put(r2Key, rawAtt.bytes, {
          httpMetadata: { contentType: attachment.mimeType },
          customMetadata: {
            userId: session.userId,
            messageId,
            filename: attachment.filename,
          },
        });
        inboundAttachmentRefs.push({
          provider: "r2",
          channelId,
          r2Key,
          attachment,
        });
      }
    }
  }

  // Extract email threading headers
  const emailMessageId = getHeader(inbound.headers, "Message-ID") ||
    getHeader(inbound.headers, "Message-Id") || "";
  const inReplyTo = getHeader(inbound.headers, "In-Reply-To") || "";
  const references = getHeader(inbound.headers, "References") || "";

  // threadId: use In-Reply-To to tie to existing thread, otherwise start new thread with Message-ID
  const threadId = inReplyTo || emailMessageId;
  const isReply = !!inReplyTo;

  const metadata: Record<string, unknown> = {
    channelDirection: channel.direction || "bidirectional",
    channelName: channel.name,
    ...(channel.agentId ? { channelAgentId: channel.agentId } : {}),
    ...(channel.runInBackground ? { channelRunInBackground: true } : {}),
    ...(channel.notifyOnComplete !== undefined
      ? { channelNotifyOnComplete: channel.notifyOnComplete }
      : {}),
    senderAddress: senderEmail,
    subject,
    toAddress: matchedAddress,
    // Threading metadata
    threadId,
    isReply,
    emailMessageId,
    inReplyTo,
    references,
  };

  const message: StoredMessage = {
    id: messageId,
    userId: session.userId,
    channelType: "email",
    channelId,
    from: senderEmail,
    content: `Subject: ${subject}\n\n${content}`,
    timestamp: new Date().toISOString(),
    ...(inboundAttachmentRefs.length
      ? { attachments: inboundAttachmentRefs.map((ref) => ref.attachment) }
      : {}),
    metadata,
  };

  for (const ref of inboundAttachmentRefs) {
    await addInboundAttachmentRef(session.userId, message.id, ref);
  }
  await addMessage(session.userId, message);

  // Record who to reply to. The agent never sees the sender address, so the
  // reply path falls back to this when the reply payload doesn't carry one.
  if (senderEmail) {
    const { setReplyTarget } = await import("../store.ts");
    await setReplyTarget(channelId, senderEmail);
  }

  logger.info("email", "Email message stored", {
    channelId,
    messageId: message.id,
    userId: session.userId,
    from: senderEmail,
    subject,
    threadId,
    isReply,
  });

  return { ok: true, messageId: message.id };
}

// ── Send outbound email (Cloudflare Email Sending primary, Resend fallback) ──

async function dispatchOutboundEmail(
  msg: OutboundEmailMessage,
  kind: "verification" | "reply",
): Promise<void> {
  const sendEmail = getRelayContext()?.sendEmail;
  if (sendEmail) {
    await sendEmail(msg);
    logger.info("email", `Outbound ${kind} email sent via Cloudflare Email Sending`, {
      from: msg.from,
      to: msg.to,
      subject: msg.subject,
    });
    return;
  }

  const apiKey = getEnv("RESEND_API_KEY");
  if (!apiKey) {
    throw new Error(
      "Email sending is not configured (bind Cloudflare EMAIL or set RESEND_API_KEY)",
    );
  }

  const body: Record<string, unknown> = {
    from: msg.from,
    to: msg.to,
    subject: msg.subject,
    text: msg.text,
  };
  if (msg.html) body.html = msg.html;
  if (msg.headers && Object.keys(msg.headers).length > 0) {
    body.headers = msg.headers;
  }
  if (msg.attachments && msg.attachments.length > 0) {
    body.attachments = msg.attachments.map((a) => ({
      filename: a.filename,
      content: a.dataBase64,
      content_type: a.mimeType,
    }));
  }

  const resp = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
  });

  if (!resp.ok) {
    const respBody = await resp.text();
    logger.error("email", `Resend ${kind} send failed`, {
      from: msg.from,
      to: msg.to,
      status: resp.status,
      body: respBody,
    });
    throw new Error(`Resend ${kind} send failed: ${resp.status} ${respBody}`);
  }

  logger.info("email", `Outbound ${kind} email sent via Resend`, {
    from: msg.from,
    to: msg.to,
    subject: msg.subject,
  });
}

async function sendVerificationEmail(
  toAddress: string,
  inboundAddress: string,
  verifyUrl: string,
): Promise<void> {
  const domain = inboundAddress.split("@")[1];
  const fromAddress = `noreply@${domain}`;
  const subject = "Verify your CHAOS email channel";
  const text =
    `Click the link below to verify your email address for CHAOS.\n\nYour inbound address: ${inboundAddress}\n\n${verifyUrl}\n\nAfter verification, emails you send to ${inboundAddress} will be processed by your CHAOS agent.\n\nIf you did not request this, you can ignore this email.`;
  const html =
    `<p>Click the link below to verify your email address for CHAOS.</p>
        <p>Your inbound address: <strong>${inboundAddress}</strong></p>
        <p><a href="${verifyUrl}" style="display:inline-block;padding:10px 20px;background:#238636;color:white;text-decoration:none;border-radius:6px;">Verify Email</a></p>
        <p>After verification, emails you send to <strong>${inboundAddress}</strong> will be processed by your CHAOS agent.</p>
        <p style="color:#888;">If you did not request this, you can ignore this email.</p>`;

  await dispatchOutboundEmail(
    { from: fromAddress, to: toAddress, subject, text, html },
    "verification",
  );
}

// ── Send reply ──

export async function sendEmailReply(
  fromAddress: string,
  toAddress: string,
  subject: string,
  content: string,
  threadingHeaders?: {
    inReplyTo?: string;
    references?: string;
  },
  attachments?: ReplyAttachment[],
): Promise<void> {
  const headers: Record<string, string> = {};
  if (threadingHeaders?.inReplyTo) {
    headers["In-Reply-To"] = threadingHeaders.inReplyTo;
  }
  if (threadingHeaders?.references) {
    headers["References"] = threadingHeaders.references;
  }

  await dispatchOutboundEmail(
    {
      from: fromAddress,
      to: toAddress,
      subject,
      text: content,
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
      ...(attachments && attachments.length > 0 ? { attachments } : {}),
    },
    "reply",
  );
}

// ── Resend API helpers ──

/**
 * Fetch full email content from Resend API by email ID.
 */
async function fetchEmailFromResend(
  emailId: string,
): Promise<ResendFetchedEmail | null> {
  const apiKey = getEnv("RESEND_API_KEY");
  if (!apiKey) {
    logger.warn("email", "Cannot fetch email: RESEND_API_KEY not set");
    return null;
  }

  try {
    // Resend received emails use /emails/receiving/{id} not /emails/{id}
    const resp = await fetch(
      `https://api.resend.com/emails/receiving/${emailId}`,
      {
        method: "GET",
        headers: { "Authorization": `Bearer ${apiKey}` },
      },
    );

    if (!resp.ok) {
      const body = await resp.text();
      logger.error("email", "Failed to fetch email from Resend", {
        emailId,
        status: resp.status,
        body,
      });
      return null;
    }

    return await resp.json() as ResendFetchedEmail;
  } catch (err) {
    logger.error("email", "Error fetching email from Resend", {
      emailId,
      error: String(err),
    });
    return null;
  }
}

/**
 * Extract a header value from the headers array by name (case-insensitive).
 */
function getHeader(
  headers: ResendEmailHeader[] | Record<string, string> | undefined,
  name: string,
): string | undefined {
  if (!headers) return undefined;
  const lower = name.toLowerCase();
  // Handle array format: [{ name: "Message-ID", value: "..." }]
  if (Array.isArray(headers)) {
    const header = headers.find((h) => h.name?.toLowerCase() === lower);
    return header?.value;
  }
  // Handle object format: { "Message-ID": "..." }
  if (typeof headers === "object") {
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === lower) return v;
    }
  }
  return undefined;
}

// ── Utility ──

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function htmlResponse(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

/** Escape text for safe interpolation into HTML. */
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Extract bare email from "Display Name <email@example.com>" format */
function extractEmail(address: string): string {
  const match = address.match(/<([^>]+)>/);
  return match ? match[1].toLowerCase() : address.trim().toLowerCase();
}

/** Strip HTML tags for plain-text fallback */
function stripHtml(html: string): string {
  return html.replace(/<[^>]*>/g, "").trim();
}
