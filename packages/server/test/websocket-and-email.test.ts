import {
  createExecutionContext,
  env,
  runInDurableObject,
  SELF,
  waitOnExecutionContext,
} from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../src/worker.ts";
import { registerSignedSession, signedFetch } from "./helpers.ts";

async function openWs(apiKey: string): Promise<WebSocket> {
  const resp = await SELF.fetch(
    `https://relay.test/ws?token=${encodeURIComponent(apiKey)}`,
    { headers: { Upgrade: "websocket" } },
  );
  expect(resp.status).toBe(101);
  const ws = resp.webSocket;
  expect(ws).toBeTruthy();
  ws!.accept();
  return ws!;
}

function nextWsFrame(
  ws: WebSocket,
  predicate: (data: Record<string, unknown>) => boolean,
  timeoutMs = 3000,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("Timed out waiting for WebSocket frame")),
      timeoutMs,
    );
    const onMsg = (ev: MessageEvent) => {
      try {
        const parsed = JSON.parse(String(ev.data)) as Record<string, unknown>;
        if (predicate(parsed)) {
          clearTimeout(timer);
          ws.removeEventListener("message", onMsg);
          resolve(parsed);
        }
      } catch {
        // keep waiting
      }
    };
    ws.addEventListener("message", onMsg);
  });
}

describe("WebSocket Hibernation & Cross-Channel Delivery", () => {
  it("rejects missing or invalid tokens with 401", async () => {
    const missing = await SELF.fetch("https://relay.test/ws", {
      headers: { Upgrade: "websocket" },
    });
    expect(missing.status).toBe(401);

    const invalid = await SELF.fetch("https://relay.test/ws?token=nonexistent", {
      headers: { Upgrade: "websocket" },
    });
    expect(invalid.status).toBe(401);
  });

  it("handles ping/pong, real-time webhook push, and reply_ack validation", async () => {
    const creds = await registerSignedSession();
    const createResp = await signedFetch(
      "/channels",
      {
        method: "POST",
        body: JSON.stringify({ type: "webhook", name: "ws-hook" }),
      },
      creds,
    );
    const { channel, webhookUrl } = await createResp.json() as {
      channel: { id: string };
      webhookUrl: string;
    };

    const ws = await openWs(creds.apiKey);
    try {
      // Ping -> Pong (auto-response or webSocketMessage)
      const pongPromise = nextWsFrame(ws, (d) => d.type === "pong");
      ws.send(JSON.stringify({ type: "ping" }));
      const pong = await pongPromise;
      expect(pong.type).toBe("pong");

      // Webhook triggers instant WS push
      const msgPromise = nextWsFrame(ws, (d) => d.type === "message");
      const whResp = await SELF.fetch(webhookUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Webhook-Source": "ws-e2e",
        },
        body: JSON.stringify({ text: "hello hibernating ws" }),
      });
      expect(whResp.status).toBe(200);
      const frame = await msgPromise;
      const msg = frame.message as { content: string; from: string };
      expect(msg.from).toBe("ws-e2e");
      expect(msg.content).toContain("hello hibernating ws");

      // WS reply to unknown channel is refused with ok: false
      const bogusId = crypto.randomUUID();
      const badAckPromise = nextWsFrame(
        ws,
        (d) => d.type === "reply_ack" || d.type === "error",
      );
      ws.send(
        JSON.stringify({
          type: "reply",
          channelType: "webhook",
          channelId: bogusId,
          content: "should be refused",
        }),
      );
      const badAck = await badAckPromise;
      expect(badAck.ok ?? false).toBe(false);
      expect(String(badAck.error)).toContain(bogusId);

      // WS reply to valid channel succeeds with resolved channel
      const goodAckPromise = nextWsFrame(ws, (d) => d.type === "reply_ack");
      ws.send(
        JSON.stringify({
          type: "reply",
          channelType: "webhook",
          channelId: channel.id,
          content: "reply from ws",
        }),
      );
      const goodAck = await goodAckPromise;
      expect(goodAck.ok).toBe(true);
      expect((goodAck.channel as { id: string }).id).toBe(channel.id);
    } finally {
      ws.close();
      await new Promise((r) => setTimeout(r, 20));
    }
  });

  it("delivers each inbound message to at most one socket sharing a userId", async () => {
    const creds = await registerSignedSession();
    const createResp = await signedFetch(
      "/channels",
      { method: "POST", body: JSON.stringify({ type: "webhook" }) },
      creds,
    );
    const { webhookUrl } = await createResp.json() as { webhookUrl: string };

    const ws1 = await openWs(creds.apiKey);
    const ws2 = await openWs(creds.apiKey);
    const received: string[] = [];
    ws1.addEventListener("message", (ev) => {
      const d = JSON.parse(String(ev.data)) as { type: string };
      if (d.type === "message") received.push("ws1");
    });
    ws2.addEventListener("message", (ev) => {
      const d = JSON.parse(String(ev.data)) as { type: string };
      if (d.type === "message") received.push("ws2");
    });

    try {
      const whResp = await SELF.fetch(webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "single delivery check" }),
      });
      expect(whResp.status).toBe(200);
      await new Promise((r) => setTimeout(r, 150));
      expect(received).toHaveLength(1);
    } finally {
      ws1.close();
      ws2.close();
      await new Promise((r) => setTimeout(r, 20));
    }
  });

  it("enforces per-user connection cap by closing the oldest socket", async () => {
    const creds = await registerSignedSession();
    const first = await openWs(creds.apiKey);
    let closedCode = 0;
    first.addEventListener("close", (ev) => {
      closedCode = ev.code;
    });

    const rest: WebSocket[] = [];
    try {
      for (let i = 0; i < 5; i++) {
        rest.push(await openWs(creds.apiKey));
      }
      await new Promise((r) => setTimeout(r, 100));
      expect(closedCode).toBe(4001);
    } finally {
      try {
        first.close();
      } catch { /* already closed */ }
      for (const s of rest) {
        try {
          s.close();
        } catch { /* ignore */ }
      }
      await new Promise((r) => setTimeout(r, 20));
    }
  });
});

describe("Cloudflare Email Routing & R2 Attachment Storage", () => {
  it("parses raw MIME emails via email() handler, enforces allowlist, stores R2 attachments, and pushes via WS", async () => {
    const creds = await registerSignedSession();
    const channelId = crypto.randomUUID();
    const inboundAddress = `agent-cf@relay.chaos.test`;

    // Register a verified email channel with sender allowlist
    const createResp = await signedFetch(
      "/channels",
      {
        method: "POST",
        body: JSON.stringify({
          id: channelId,
          type: "email",
          direction: "bidirectional",
          metadata: {
            userEmail: "alice@example.com",
            inboundAddress,
            verified: true,
            allowedSenders: ["alice@example.com"],
          },
        }),
      },
      creds,
    );
    expect(createResp.status).toBe(201);

    // Seed email_addresses mapping in DO SQLite (normally done by registerEmailChannel)
    const stub = env.CHAOS_RELAY.get(env.CHAOS_RELAY.idFromName("primary"));
    await runInDurableObject(stub, async (_instance, state) => {
      const { SqliteKvAdapter } = await import("../src/kv-sqlite.ts");
      const kv = new SqliteKvAdapter(state.storage.sql, state.storage);
      await kv.set(["email_addresses", inboundAddress], channelId);
    });

    const ws = await openWs(creds.apiKey);
    try {
      // 1. Disallowed sender should be silently dropped
      const blockedMime = [
        "From: mallory@evil.test",
        `To: ${inboundAddress}`,
        "Subject: Blocked",
        "Message-ID: <blocked-1@evil.test>",
        "Content-Type: text/plain; charset=utf-8",
        "",
        "Ignore me",
      ].join("\r\n");

      const ctx1 = createExecutionContext();
      await worker.email(
        {
          from: "mallory@evil.test",
          to: inboundAddress,
          headers: new Headers({
            Subject: "Blocked",
            "Message-ID": "<blocked-1@evil.test>",
          }),
          raw: new ReadableStream({
            start(c) {
              c.enqueue(new TextEncoder().encode(blockedMime));
              c.close();
            },
          }),
          rawSize: blockedMime.length,
          setReject: () => {},
          forward: async () => ({ messageId: "test-fwd-1" }),
          reply: async () => ({ messageId: "test-reply-1" }),
        },
        env,
        ctx1,
      );
      await waitOnExecutionContext(ctx1);

      const pollEmpty = await signedFetch("/messages", { method: "GET" }, creds);
      expect(((await pollEmpty.json()) as { messages: unknown[] }).messages).toHaveLength(0);

      // 2. Allowed sender with multipart MIME + attachment pushes via WS and stores R2 attachment
      const boundary = "----chaos-boundary-123";
      const allowedMime = [
        "From: Alice <alice@example.com>",
        `To: ${inboundAddress}`,
        "Subject: Hello Worker Email",
        "Message-ID: <msg-1@example.com>",
        "In-Reply-To: <root-0@example.com>",
        "References: <root-0@example.com>",
        "MIME-Version: 1.0",
        `Content-Type: multipart/mixed; boundary="${boundary}"`,
        "",
        `--${boundary}`,
        "Content-Type: text/plain; charset=utf-8",
        "",
        "Please inspect the attached report.",
        `--${boundary}`,
        'Content-Type: text/plain; name="report.txt"',
        'Content-Disposition: attachment; filename="report.txt"',
        "Content-Transfer-Encoding: base64",
        "",
        btoa("report-bytes-ok"),
        `--${boundary}--`,
      ].join("\r\n");

      const wsMsgPromise = nextWsFrame(ws, (d) => d.type === "message");
      const ctx2 = createExecutionContext();
      await worker.email(
        {
          from: "alice@example.com",
          to: inboundAddress,
          headers: new Headers({
            Subject: "Hello Worker Email",
            "Message-ID": "<msg-1@example.com>",
            "In-Reply-To": "<root-0@example.com>",
            References: "<root-0@example.com>",
          }),
          raw: new ReadableStream({
            start(c) {
              c.enqueue(new TextEncoder().encode(allowedMime));
              c.close();
            },
          }),
          rawSize: allowedMime.length,
          setReject: () => {},
          forward: async () => ({ messageId: "test-fwd-1" }),
          reply: async () => ({ messageId: "test-reply-1" }),
        },
        env,
        ctx2,
      );
      await waitOnExecutionContext(ctx2);

      const pushed = await wsMsgPromise;
      const msg = pushed.message as {
        id: string;
        channelType: string;
        from: string;
        content: string;
        attachments?: Array<{ id: string; filename: string; mimeType: string; size: number }>;
        metadata?: { threadId?: string; isReply?: boolean };
      };
      expect(msg.channelType).toBe("email");
      expect(msg.from).toBe("alice@example.com");
      expect(msg.content).toContain("Subject: Hello Worker Email");
      expect(msg.content).toContain("Please inspect the attached report.");
      expect(msg.metadata?.threadId).toBe("<root-0@example.com>");
      expect(msg.metadata?.isReply).toBe(true);
      expect(msg.attachments).toHaveLength(1);
      expect(msg.attachments![0].filename).toBe("report.txt");

      // Download the R2-backed inbound attachment with signed auth
      const attId = msg.attachments![0].id;
      const dlResp = await signedFetch(
        `/messages/${msg.id}/attachments/${attId}`,
        { method: "GET" },
        creds,
      );
      expect(dlResp.status).toBe(200);
      expect(dlResp.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(await dlResp.text()).toBe("report-bytes-ok");
    } finally {
      ws.close();
      await new Promise((r) => setTimeout(r, 20));
    }
  });

  it("maintains HTTP POST /email/inbound parity", async () => {
    const creds = await registerSignedSession();
    const channelId = crypto.randomUUID();
    const inboundAddress = "http-parity@relay.chaos.test";

    await signedFetch(
      "/channels",
      {
        method: "POST",
        body: JSON.stringify({
          id: channelId,
          type: "email",
          metadata: {
            userEmail: "bob@example.com",
            inboundAddress,
            verified: true,
            allowedSenders: ["bob@example.com"],
          },
        }),
      },
      creds,
    );

    const resp = await SELF.fetch("https://relay.test/email/inbound", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        from: "Bob <bob@example.com>",
        to: inboundAddress,
        subject: "HTTP Webhook Parity",
        text: "Works over HTTP too",
      }),
    });
    expect(resp.status).toBe(200);
    const data = await resp.json() as { ok: boolean; messageId?: string };
    expect(data.ok).toBe(true);
    expect(data.messageId).toBeTruthy();
  });

  it("sends HTML verification emails and threaded attachment replies via Cloudflare EMAIL binding", async () => {
    const stub = env.CHAOS_RELAY.get(env.CHAOS_RELAY.idFromName("primary"));
    await runInDurableObject(stub, (instance) => {
      const doEnv = (instance as unknown as {
        env: { EMAIL?: { send: (msg: unknown) => Promise<unknown> } };
        __origEmail?: { send: (msg: unknown) => Promise<unknown> };
        __sentEmails?: Array<Record<string, unknown>>;
      });
      doEnv.__origEmail = doEnv.env.EMAIL;
      doEnv.__sentEmails = [];
      doEnv.env.EMAIL = {
        async send(msg: unknown) {
          doEnv.__sentEmails!.push(msg as Record<string, unknown>);
          return { messageId: "test-msg-id" };
        },
      };
    });

    try {
      const creds = await registerSignedSession();
      const regResp = await signedFetch(
        "/channels/email/register",
        {
          method: "POST",
          body: JSON.stringify({
            userEmail: "paul@example.com",
            channelName: "Cloudflare Inbox",
          }),
        },
        creds,
      );
      expect(regResp.status).toBe(201);
      const regData = await regResp.json() as {
        channelId: string;
        inboundAddress: string;
      };
      expect(regData.inboundAddress).toMatch(/@relay\.chaos\.test$/);

      const firstBatch = await runInDurableObject(stub, (instance) => {
        return (instance as unknown as { __sentEmails: Array<Record<string, unknown>> }).__sentEmails;
      });
      expect(firstBatch).toHaveLength(1);
      expect(firstBatch[0].from).toBe("noreply@relay.chaos.test");
      expect(firstBatch[0].to).toBe("paul@example.com");
      expect(String(firstBatch[0].html)).toContain("Verify Email");

      // Extract verification link and click it
      const match = String(firstBatch[0].text).match(
        /https:\/\/relay\.test\/email\/verify\?[^\s]+/,
      );
      expect(match).toBeTruthy();
      const verifyResp = await SELF.fetch(match![0]);
      expect(verifyResp.status).toBe(200);

      // Inbound email from verified user sets reply target
      const inboundMime = [
        "From: Paul <paul@example.com>",
        `To: ${regData.inboundAddress}`,
        "Subject: Ping CF",
        "Message-ID: <in-123@example.com>",
        "Content-Type: text/plain; charset=utf-8",
        "",
        "Hello agent",
      ].join("\r\n");

      const ctx = createExecutionContext();
      await worker.email(
        {
          from: "paul@example.com",
          to: regData.inboundAddress,
          headers: new Headers({
            Subject: "Ping CF",
            "Message-ID": "<in-123@example.com>",
          }),
          raw: new ReadableStream({
            start(c) {
              c.enqueue(new TextEncoder().encode(inboundMime));
              c.close();
            },
          }),
          rawSize: inboundMime.length,
          setReject: () => {},
          forward: async () => ({ messageId: "test-fwd-1" }),
          reply: async () => ({ messageId: "test-reply-1" }),
        },
        env,
        ctx,
      );
      await waitOnExecutionContext(ctx);

      // Agent sends threaded reply with attachment via POST /reply
      const replyResp = await signedFetch(
        "/reply",
        {
          method: "POST",
          body: JSON.stringify({
            channelType: "email",
            channelId: regData.channelId,
            content: "Reply via Cloudflare Email Sending",
            attachments: [
              {
                filename: "note.txt",
                mimeType: "text/plain",
                dataBase64: btoa("hello-attachment"),
              },
            ],
            metadata: {
              subject: "Ping CF",
              emailMessageId: "<in-123@example.com>",
              references: "<root-0@example.com>",
            },
          }),
        },
        creds,
      );
      expect(replyResp.status).toBe(200);
      await new Promise((r) => setTimeout(r, 80));

      const allSent = await runInDurableObject(stub, (instance) => {
        return (instance as unknown as { __sentEmails: Array<Record<string, unknown>> }).__sentEmails;
      });
      expect(allSent).toHaveLength(2);
      const replyPayload = allSent[1];
      expect(replyPayload.from).toBe(regData.inboundAddress);
      expect(replyPayload.to).toBe("paul@example.com");
      expect(replyPayload.subject).toBe("Re: Ping CF");
      expect(replyPayload.headers).toEqual({
        "In-Reply-To": "<in-123@example.com>",
        "References": "<root-0@example.com> <in-123@example.com>",
      });
      expect(replyPayload.attachments).toEqual([
        {
          content: btoa("hello-attachment"),
          filename: "note.txt",
          type: "text/plain",
          disposition: "attachment",
        },
      ]);
    } finally {
      await runInDurableObject(stub, (instance) => {
        const doEnv = instance as unknown as {
          env: { EMAIL?: { send: (msg: unknown) => Promise<unknown> } };
          __origEmail?: { send: (msg: unknown) => Promise<unknown> };
          __sentEmails?: Array<Record<string, unknown>>;
        };
        if (doEnv.__origEmail !== undefined) {
          doEnv.env.EMAIL = doEnv.__origEmail;
        }
        delete doEnv.__origEmail;
        delete doEnv.__sentEmails;
      });
    }
  });
});
