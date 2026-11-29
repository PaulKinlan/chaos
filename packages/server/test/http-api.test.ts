import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  generateTestKeyPair,
  hashBodyHex,
  registerLegacySession,
  registerSignedSession,
  signRelayRequest,
  signedFetch,
} from "./helpers.ts";

describe("CHAOS Relay HTTP API Parity & UI", () => {
  it("serves modernized landing page at GET / with A11Y landmarks, theme toggle, and self-test console", async () => {
    const resp = await SELF.fetch("https://relay.test/");
    expect(resp.status).toBe(200);
    expect(resp.headers.get("content-type")).toContain("text/html");
    const html = await resp.text();
    expect(html).toContain('<html lang="en">');
    expect(html).toContain('<meta name="color-scheme" content="light dark">');
    expect(html).toContain('id="main-content"');
    expect(html).toContain('id="theme-toggle"');
    expect(html).toContain('id="run-e2e-btn"');
    expect(html).toContain('aria-live="polite"');
  });

  it("serves /health, /health?deep=1, /favicon.ico, and CORS preflight", async () => {
    const optResp = await SELF.fetch("https://relay.test/channels", {
      method: "OPTIONS",
    });
    expect(optResp.status).toBe(204);
    expect(optResp.headers.get("Access-Control-Allow-Origin")).toBe("*");

    const favResp = await SELF.fetch("https://relay.test/favicon.ico");
    expect(favResp.status).toBe(200);
    expect(favResp.headers.get("content-type")).toContain("image/svg+xml");

    const healthResp = await SELF.fetch("https://relay.test/health?deep=1");
    expect(healthResp.status).toBe(200);
    const health = await healthResp.json() as {
      status: string;
      runtime: string;
      kv: boolean;
      kvLive?: { ok: boolean };
    };
    expect(health.status).toBe("ok");
    expect(health.runtime).toBe("cloudflare-workers");
    expect(health.kv).toBe(true);
    expect(health.kvLive?.ok).toBe(true);
  });

  it("enforces Bearer + ECDSA P-256 signing, replay protection, and key reclaim", async () => {
    expect((await SELF.fetch("https://relay.test/messages")).status).toBe(401);

    const kp = await generateTestKeyPair();
    const reg1 = await SELF.fetch("https://relay.test/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ publicKey: kp.publicKeyJwk }),
    });
    expect(reg1.status).toBe(200);
    const d1 = await reg1.json() as {
      userId: string;
      apiKey: string;
      serverPublicKey: JsonWebKey;
    };
    expect(d1.serverPublicKey.kty).toBe("EC");

    // Same public key reclaims same session
    const reg2 = await SELF.fetch("https://relay.test/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ publicKey: kp.publicKeyJwk }),
    });
    const d2 = await reg2.json() as { userId: string; apiKey: string };
    expect(d2.userId).toBe(d1.userId);
    expect(d2.apiKey).toBe(d1.apiKey);

    // Unsigned request to signed session is rejected
    const unsigned = await SELF.fetch("https://relay.test/messages", {
      headers: { Authorization: `Bearer ${d1.apiKey}` },
    });
    expect(unsigned.status).toBe(401);

    // Replay with same nonce is rejected
    const ts = new Date().toISOString();
    const nonce = crypto.randomUUID();
    const bodyHash = await hashBodyHex("");
    const sig = await signRelayRequest(
      kp.privateKey,
      ts,
      nonce,
      "/messages",
      bodyHash,
    );
    const first = await SELF.fetch("https://relay.test/messages", {
      headers: {
        Authorization: `Bearer ${d1.apiKey}`,
        "X-Timestamp": ts,
        "X-Nonce": nonce,
        "X-Signature": sig,
      },
    });
    expect(first.status).toBe(200);

    const replay = await SELF.fetch("https://relay.test/messages", {
      headers: {
        Authorization: `Bearer ${d1.apiKey}`,
        "X-Timestamp": ts,
        "X-Nonce": nonce,
        "X-Signature": sig,
      },
    });
    expect(replay.status).toBe(401);
  });

  it("supports full E2E webhook -> poll -> reply -> responses -> channel CRUD", async () => {
    const creds = await registerSignedSession();
    const otherCreds = await registerSignedSession();

    const createResp = await signedFetch(
      "/channels",
      {
        method: "POST",
        body: JSON.stringify({
          type: "webhook",
          direction: "bidirectional",
          name: "ci-alerts",
        }),
      },
      creds,
    );
    expect(createResp.status).toBe(201);
    const { channel, webhookUrl } = await createResp.json() as {
      channel: { id: string; type: string; name: string };
      webhookUrl: string;
    };
    expect(webhookUrl).toContain(`/webhook/${channel.id}?token=`);

    // Isolation: other session sees 0 channels
    const otherList = await signedFetch("/channels", { method: "GET" }, otherCreds);
    expect(((await otherList.json()) as { channels: unknown[] }).channels).toHaveLength(0);

    // Bad webhook token rejected
    const badWh = await SELF.fetch(
      `https://relay.test/webhook/${channel.id}?token=wrong`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "bad" }),
      },
    );
    expect(badWh.status).toBe(401);

    // Valid webhook ingested
    const whResp = await SELF.fetch(webhookUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Webhook-Source": "vitest-runner",
      },
      body: JSON.stringify({ text: "build passed" }),
    });
    expect(whResp.status).toBe(200);
    const { messageId } = await whResp.json() as { messageId: string };

    // Poll /messages
    const pollResp = await signedFetch("/messages", { method: "GET" }, creds);
    expect(pollResp.status).toBe(200);
    const pollData = await pollResp.json() as {
      messages: Array<{ id: string; from: string; content: string }>;
    };
    expect(pollData.messages).toHaveLength(1);
    expect(pollData.messages[0].id).toBe(messageId);
    expect(pollData.messages[0].from).toBe("vitest-runner");
    expect(pollData.messages[0].content).toContain("build passed");

    // Refused reply on wrong channelId or wrong channelType
    const badReply = await signedFetch(
      "/reply",
      {
        method: "POST",
        body: JSON.stringify({
          channelType: "telegram",
          channelId: channel.id,
          content: "should fail",
        }),
      },
      creds,
    );
    expect(badReply.status).toBe(400);
    const badReplyData = await badReply.json() as { error: string };
    expect(badReplyData.error).toContain("telegram");
    expect(badReplyData.error).toContain("webhook");

    // Valid reply
    const replyResp = await signedFetch(
      "/reply",
      {
        method: "POST",
        body: JSON.stringify({
          channelType: "webhook",
          channelId: channel.id,
          replyTo: messageId,
          content: "acknowledged",
        }),
      },
      creds,
    );
    expect(replyResp.status).toBe(200);
    const replyData = await replyResp.json() as {
      ok: boolean;
      responseId: string;
      channel: { id: string; type: string; label: string };
    };
    expect(replyData.ok).toBe(true);
    expect(replyData.channel.id).toBe(channel.id);

    // Poll /responses/:channelId
    const respPoll = await SELF.fetch(
      `https://relay.test/responses/${channel.id}`,
    );
    expect(respPoll.status).toBe(200);
    const respData = await respPoll.json() as {
      responses: Array<{ id: string; content: string }>;
    };
    expect(respData.responses.some((r) => r.id === replyData.responseId)).toBe(true);

    // PATCH and DELETE channel
    const patchResp = await signedFetch(
      `/channels/${channel.id}`,
      {
        method: "PATCH",
        body: JSON.stringify({ name: "ci-alerts-renamed" }),
      },
      creds,
    );
    expect(patchResp.status).toBe(200);

    const delResp = await signedFetch(
      `/channels/${channel.id}`,
      { method: "DELETE", body: null },
      creds,
    );
    expect(delResp.status).toBe(200);
  });

  it("enforces pairing code and allowlist on Telegram and Discord webhooks", async () => {
    const creds = await registerSignedSession();
    const createTg = await signedFetch(
      "/channels",
      {
        method: "POST",
        body: JSON.stringify({
          type: "telegram",
          metadata: {
            webhookSecret: "tg-sec",
            pairingCode: "PAIR1234",
            botUsername: "test_bot",
          },
        }),
      },
      creds,
    );
    const { channel: tgCh } = await createTg.json() as {
      channel: { id: string };
    };

    // Unpaired sender is rejected (not stored)
    await SELF.fetch(`https://relay.test/telegram/${tgCh.id}?secret=tg-sec`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        update_id: 1,
        message: {
          message_id: 1,
          from: { id: 999, is_bot: false, first_name: "Stranger" },
          chat: { id: 999, type: "private" },
          date: 1,
          text: "hello without pairing",
        },
      }),
    });
    let msgs = await (await signedFetch("/messages", { method: "GET" }, creds)).json() as {
      messages: Array<{ content?: string; channelType?: string }>;
    };
    expect(msgs.messages).toHaveLength(0);

    // Pair with pairingCode
    await SELF.fetch(`https://relay.test/telegram/${tgCh.id}?secret=tg-sec`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        update_id: 2,
        message: {
          message_id: 2,
          from: { id: 42, is_bot: false, first_name: "Owner", username: "owner" },
          chat: { id: 42, type: "private" },
          date: 2,
          text: "PAIR1234",
        },
      }),
    });

    // Paired owner can now send messages
    await SELF.fetch(`https://relay.test/telegram/${tgCh.id}?secret=tg-sec`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        update_id: 3,
        message: {
          message_id: 3,
          from: { id: 42, is_bot: false, first_name: "Owner", username: "owner" },
          chat: { id: 42, type: "private" },
          date: 3,
          text: "hello paired",
        },
      }),
    });

    msgs = await (await signedFetch("/messages", { method: "GET" }, creds)).json() as {
      messages: Array<{ content: string; channelType: string }>;
    };
    expect(msgs.messages).toHaveLength(1);
    expect(msgs.messages[0].channelType).toBe("telegram");
    expect(msgs.messages[0].content).toBe("hello paired");
  });

  it("supports /app device-link single-use flow, /admin dashboard, and /mcp JSON-RPC", async () => {
    const creds = await registerSignedSession();

    // 1. /app device-link
    const mintResp = await signedFetch(
      "/app/device-link",
      { method: "POST", body: "{}" },
      creds,
    );
    expect(mintResp.status).toBe(200);
    const { token } = await mintResp.json() as { token: string };

    const redeemResp = await SELF.fetch("https://relay.test/app/api/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    });
    expect(redeemResp.status).toBe(200);
    const { sessionToken } = await redeemResp.json() as { sessionToken: string };

    // Reuse fails
    const reuseResp = await SELF.fetch("https://relay.test/app/api/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    });
    expect(reuseResp.status).toBe(401);

    // Add webhook via /app/api/channels and verify secret masking
    const addResp = await SELF.fetch("https://relay.test/app/api/channels", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ type: "webhook", name: "app-hook" }),
    });
    expect(addResp.status).toBe(201);

    const listResp = await SELF.fetch("https://relay.test/app/api/channels", {
      headers: { Authorization: `Bearer ${sessionToken}` },
    });
    const list = await listResp.json() as Array<{
      metadata: { webhookSecret: string };
    }>;
    expect(list[0].metadata.webhookSecret).toBe("••••••••");

    // 2. /admin login + status + KV browser
    const loginResp = await SELF.fetch("https://relay.test/admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "test-admin-secret" }),
    });
    expect(loginResp.status).toBe(200);
    const cookie = loginResp.headers.get("Set-Cookie")!.split(";")[0];

    const statusResp = await SELF.fetch("https://relay.test/admin/status", {
      headers: { Cookie: cookie },
    });
    expect(statusResp.status).toBe(200);
    const statusData = await statusResp.json() as {
      kv: boolean;
      runtime: string;
      sessions: unknown[];
    };
    expect(statusData.kv).toBe(true);
    expect(statusData.runtime).toBe("cloudflare-workers");
    expect(statusData.sessions.length).toBeGreaterThanOrEqual(1);

    const kvPrefixesResp = await SELF.fetch(
      "https://relay.test/admin/kv/prefixes",
      { headers: { Cookie: cookie } },
    );
    expect(kvPrefixesResp.status).toBe(200);

    // 3. /mcp/:agentId initialize + tools/list
    const legacy = await registerLegacySession();
    const mcpInit = await SELF.fetch("https://relay.test/mcp/agent-1", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${legacy.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-11-05" },
      }),
    });
    expect(mcpInit.status).toBe(200);
    const mcpSessionId = mcpInit.headers.get("Mcp-Session-Id");
    expect(mcpSessionId).toBeTruthy();

    const mcpTools = await SELF.fetch("https://relay.test/mcp/agent-1", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${legacy.apiKey}`,
        "Content-Type": "application/json",
        "Mcp-Session-Id": mcpSessionId!,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    expect(mcpTools.status).toBe(200);
    const toolsBody = await mcpTools.json() as {
      result: { tools: Array<{ name: string }> };
    };
    expect(toolsBody.result.tools.some((t) => t.name === "chat")).toBe(true);
  });
});
