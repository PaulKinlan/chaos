import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { ChannelConfig } from "@chaos/shared";
import { maskChannel } from "../src/app.ts";
import {
  channelLabel,
  checkReplyChannel,
  decodeAttachment,
  validateAttachments,
} from "../src/channels/responder.ts";
import { extractTelegramInboundAttachments } from "../src/channels/telegram.ts";
import {
  buildResendInboundAttachmentRefs,
  MAX_INBOUND_ATTACHMENT_BYTES,
  publicAttachment,
  readBoundedResponse,
  sanitizeInboundFilename,
  sanitizeMimeType,
} from "../src/inbound-attachments.ts";
import {
  registerLegacySession,
  registerSignedSession,
  signedFetch,
} from "./helpers.ts";

function makeChannel(over: Partial<ChannelConfig>): ChannelConfig {
  return {
    id: "ch-1",
    type: "webhook",
    direction: "bidirectional",
    agentId: "",
    enabled: true,
    metadata: {},
    ...over,
  };
}

describe("Reply channel validation (journal-xk4)", () => {
  it("refuses unknown channelId by name and lists known channels", () => {
    const res = checkReplyChannel(
      [makeChannel({ id: "real-id", type: "telegram", name: "Main" })],
      { channelType: "telegram", channelId: "typo-id" },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain("typo-id");
      expect(res.error).toContain("real-id");
      expect(res.error).toContain("Refused");
    }
  });

  it("refuses type mismatches naming both types", () => {
    const res = checkReplyChannel(
      [makeChannel({ id: "wh-1", type: "webhook" })],
      { channelType: "telegram", channelId: "wh-1" },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain('"telegram"');
      expect(res.error).toContain('"webhook"');
    }
  });

  it("resolves matching channel and formats human labels", () => {
    expect(
      channelLabel(
        makeChannel({ name: "Alerts", metadata: { botUsername: "my_bot" } }),
      ),
    ).toBe("Alerts (@my_bot)");
    expect(
      channelLabel(
        makeChannel({ metadata: { inboundAddress: "a@relay.chaos.test" } }),
      ),
    ).toBe("a@relay.chaos.test");
    const res = checkReplyChannel(
      [makeChannel({ id: "wh", type: "webhook", name: "Deploys" })],
      { channelType: "webhook", channelId: "wh" },
    );
    expect(res).toEqual({
      ok: true,
      channel: { id: "wh", type: "webhook", label: "Deploys" },
    });
  });
});

describe("Inbound and outbound attachments", () => {
  it("sanitizes filenames, mime types, and enforces size/count caps", () => {
    expect(sanitizeInboundFilename("../../etc/passwd")).toBe("passwd");
    expect(sanitizeInboundFilename("..\\evil\u0000.png")).toBe("evil.png");
    expect(sanitizeMimeType("IMAGE/PNG; charset=utf-8")).toBe("image/png");
    expect(sanitizeMimeType("bad mime")).toBe("application/octet-stream");

    const pub = publicAttachment("../photo.png", "image/png", 42);
    expect(pub.filename).toBe("photo.png");
    expect(pub.kind).toBe("image");
    expect(pub.size).toBe(42);
  });

  it("rejects oversize declared and streamed responses in readBoundedResponse", async () => {
    await expect(
      readBoundedResponse(
        new Response("x", {
          headers: {
            "content-length": String(MAX_INBOUND_ATTACHMENT_BYTES + 1),
          },
        }),
      ),
    ).rejects.toThrow("exceeds");

    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new Uint8Array(4));
        c.enqueue(new Uint8Array(4));
        c.close();
      },
    });
    await expect(readBoundedResponse(new Response(stream), 7)).rejects.toThrow(
      "exceeds",
    );
  });

  it("extracts bounded Telegram and Resend attachment descriptors", () => {
    const tg = extractTelegramInboundAttachments(
      {
        message_id: 9,
        chat: { id: 1, type: "private" },
        date: 1,
        photo: [
          { file_id: "small", file_size: 10, width: 10, height: 10 },
          { file_id: "large", file_size: 20, width: 20, height: 20 },
        ],
        document: {
          file_id: "doc",
          file_name: "../../notes.txt",
          mime_type: "text/plain",
          file_size: 30,
        },
      },
      "ch-1",
    );
    expect(tg).toHaveLength(2);
    expect(tg[0].provider === "telegram" && tg[0].fileId).toBe("large");
    expect(tg[1].attachment.filename).toBe("notes.txt");

    const resend = buildResendInboundAttachmentRefs(
      [
        { id: "a", filename: "../../a.png", size: 3, content_type: "image/png" },
        { id: "oversize", size: MAX_INBOUND_ATTACHMENT_BYTES + 1 },
        { id: "b", filename: "b.txt", size: 2, content_type: "text/plain" },
        { id: "c", filename: "c.txt", size: 2, content_type: "text/plain" },
        { id: "d", filename: "d.txt", size: 2, content_type: "text/plain" },
      ],
      "email-1",
      "ch-1",
    );
    expect(resend).toHaveLength(3);
    expect(resend[0].attachment.filename).toBe("a.png");
  });

  it("validates and decodes outbound reply attachments", () => {
    expect(validateAttachments(undefined)).toBeNull();
    expect(
      validateAttachments([
        { filename: "ok.png", mimeType: "image/png", dataBase64: btoa("abc") },
      ]),
    ).toBeNull();
    expect(
      typeof validateAttachments([
        { filename: "../../etc/passwd", mimeType: "image/png", dataBase64: btoa("x") },
      ]),
    ).toBe("string");
    const decoded = decodeAttachment({
      filename: "t.txt",
      mimeType: "text/plain",
      dataBase64: btoa("chaos"),
    });
    expect(new TextDecoder().decode(decoded)).toBe("chaos");
  });

  it("masks secrets in maskChannel and enforces signed auth on attachment retrieval", async () => {
    const masked = maskChannel(
      makeChannel({
        type: "telegram",
        metadata: {
          botToken: "123:secret",
          webhookSecret: "wh-secret",
          chatId: "555",
        },
      }),
    );
    expect((masked.metadata as Record<string, unknown>).botToken).toBe("••••••••");
    expect((masked.metadata as Record<string, unknown>).webhookSecret).toBe(
      "••••••••",
    );
    expect((masked.metadata as Record<string, unknown>).chatId).toBe("555");

    const path = "/messages/unknown-msg/attachments/unknown-att";
    expect((await SELF.fetch(`https://relay.test${path}`)).status).toBe(401);

    const legacy = await registerLegacySession();
    const legacyResp = await SELF.fetch(`https://relay.test${path}`, {
      headers: { Authorization: `Bearer ${legacy.apiKey}` },
    });
    expect(legacyResp.status).toBe(401);

    const creds = await registerSignedSession();
    const signedResp = await signedFetch(path, { method: "GET" }, creds);
    expect(signedResp.status).toBe(404);
  });
});
