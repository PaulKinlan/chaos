// Cloudflare Workers entrypoint for CHAOS Relay.
// Exports ChaosRelayDO (SQLite + WebSocket Hibernation) and handles HTTP +
// Cloudflare Email Routing (email handler).

import PostalMime from "postal-mime";
import { ChaosRelayDO } from "./do.ts";
import type { CloudflareInboundAttachment } from "./channels/email.ts";
import {
  MAX_INBOUND_ATTACHMENT_BYTES,
  MAX_INBOUND_ATTACHMENTS,
} from "./inbound-attachments.ts";
import { CORS_HEADERS } from "./router.ts";

export { ChaosRelayDO };

function toUint8Array(
  content: ArrayBuffer | Uint8Array | string | undefined,
): Uint8Array {
  if (!content) return new Uint8Array();
  if (typeof content === "string") return new TextEncoder().encode(content);
  if (content instanceof Uint8Array) return content;
  return new Uint8Array(content);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    // Edge fast-path for CORS preflight and favicon without waking DO
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    if (url.pathname === "/favicon.ico" && request.method === "GET") {
      const svg =
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="14" fill="#238636"/><text x="16" y="22" text-anchor="middle" font-size="18" font-family="sans-serif" fill="white">C</text></svg>';
      return new Response(svg, {
        headers: {
          "Content-Type": "image/svg+xml",
          "Cache-Control": "public, max-age=86400",
        },
      });
    }

    const stub = env.CHAOS_RELAY.get(env.CHAOS_RELAY.idFromName("primary"));
    return stub.fetch(request);
  },

  async email(
    message: ForwardableEmailMessage,
    env: Env,
    _ctx: ExecutionContext,
  ): Promise<void> {
    // Buffer raw MIME once (message.raw is a single-use ReadableStream)
    const rawBuffer = await new Response(message.raw).arrayBuffer();
    const parsed = await PostalMime.parse(rawBuffer);

    const toSet = new Set<string>();
    if (message.to) toSet.add(message.to);
    for (const recipient of parsed.to ?? []) {
      if (recipient.address) toSet.add(recipient.address);
    }
    const to = Array.from(toSet);

    const headers: Array<{ name: string; value: string }> = [];
    for (const h of parsed.headers ?? []) {
      if (h.key && h.value) {
        headers.push({ name: h.key, value: h.value });
      }
    }
    for (const headerName of ["Message-ID", "In-Reply-To", "References"]) {
      const val = message.headers.get(headerName);
      if (
        val &&
        !headers.some((h) => h.name.toLowerCase() === headerName.toLowerCase())
      ) {
        headers.push({ name: headerName, value: val });
      }
    }

    const attachments: CloudflareInboundAttachment[] = [];
    for (const att of parsed.attachments ?? []) {
      if (attachments.length >= MAX_INBOUND_ATTACHMENTS) break;
      const bytes = toUint8Array(att.content);
      if (
        bytes.byteLength === 0 ||
        bytes.byteLength > MAX_INBOUND_ATTACHMENT_BYTES
      ) {
        continue;
      }
      attachments.push({
        filename: att.filename || `attachment-${attachments.length + 1}`,
        mimeType: att.mimeType || "application/octet-stream",
        bytes,
      });
    }

    const stub = env.CHAOS_RELAY.get(env.CHAOS_RELAY.idFromName("primary"));
    await stub.ingestCloudflareEmail({
      from: message.from || parsed.from?.address || "unknown",
      to,
      subject: parsed.subject || message.headers.get("subject") ||
        "(no subject)",
      text: parsed.text,
      html: parsed.html,
      headers,
      attachments,
    });
  },
} satisfies ExportedHandler<Env>;
