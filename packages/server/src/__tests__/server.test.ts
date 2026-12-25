// Server router integration tests (in-process with in-memory KvAdapter)
// Run with: npm run test:unit

import { describe, expect, test } from "vitest";
import { createTestRelay } from "./test-helpers.ts";

describe("server integration tests", () => {
  const relay = createTestRelay();
  let apiKey = "";
  let userId = "";
  let channelId = "";
  let webhookUrl = "";

  test("GET /health returns ok", async () => {
    const resp = await relay.request("/health");
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as { status: string; version: string };
    expect(body.status).toBe("ok");
    expect(body.version).toBeTruthy();
  });

  test("POST /auth/register creates session", async () => {
    const resp = await relay.request("/auth/register", { method: "POST" });
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as { userId: string; apiKey: string };
    expect(body.userId).toBeTruthy();
    expect(body.apiKey).toBeTruthy();
    apiKey = body.apiKey;
    userId = body.userId;
    expect(userId.length).toBeGreaterThan(0);
  });

  test("GET /messages without auth returns 401", async () => {
    const resp = await relay.request("/messages");
    expect(resp.status).toBe(401);
  });

  test("GET /messages with auth returns empty", async () => {
    const resp = await relay.authRequest(apiKey, "/messages");
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as { messages: unknown[]; since: string };
    expect(body.messages).toHaveLength(0);
    expect(body.since).toBeTruthy();
  });

  test("POST /channels registers a webhook channel", async () => {
    const resp = await relay.authRequest(apiKey, "/channels", {
      method: "POST",
      body: JSON.stringify({ type: "webhook", agentId: "test-agent" }),
    });
    expect(resp.status).toBe(201);
    const body = (await resp.json()) as {
      channel: { id: string; type: string };
      webhookUrl: string;
    };
    expect(body.channel.id).toBeTruthy();
    expect(body.channel.type).toBe("webhook");
    expect(body.webhookUrl).toBeTruthy();
    channelId = body.channel.id;
    webhookUrl = body.webhookUrl;
  });

  test("GET /channels lists channels", async () => {
    const resp = await relay.authRequest(apiKey, "/channels");
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as { channels: Array<{ id: string }> };
    expect(body.channels).toHaveLength(1);
    expect(body.channels[0].id).toBe(channelId);
  });

  test("POST /webhook/:channelId ingests a message", async () => {
    const resp = await relay.request(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Hello from webhook!", sender: "test" }),
    });
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as { ok: boolean; messageId: string };
    expect(body.ok).toBe(true);
    expect(body.messageId).toBeTruthy();
  });

  test("GET /messages returns the webhook message", async () => {
    const resp = await relay.authRequest(apiKey, "/messages");
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as {
      messages: Array<{ channelType: string; channelId: string }>;
    };
    expect(body.messages).toHaveLength(1);
    expect(body.messages[0].channelType).toBe("webhook");
    expect(body.messages[0].channelId).toBe(channelId);
  });

  test("GET /messages with since filters old messages", async () => {
    const future = new Date(Date.now() + 60_000).toISOString();
    const resp = await relay.authRequest(
      apiKey,
      `/messages?since=${encodeURIComponent(future)}`,
    );
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as { messages: unknown[] };
    expect(body.messages).toHaveLength(0);
  });

  test("POST /reply stores a response", async () => {
    const resp = await relay.authRequest(apiKey, "/reply", {
      method: "POST",
      body: JSON.stringify({
        channelType: "webhook",
        channelId,
        content: "Agent response here",
      }),
    });
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as { ok: boolean; responseId: string };
    expect(body.ok).toBe(true);
    expect(body.responseId).toBeTruthy();
  });

  test("GET /responses/:channelId returns stored responses", async () => {
    const resp = await relay.request(`/responses/${channelId}`);
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as {
      responses: Array<{ content: string }>;
    };
    expect(body.responses).toHaveLength(1);
    expect(body.responses[0].content).toBe("Agent response here");
  });

  test("POST /webhook/:channelId with challenge echoes challenge without storing a message", async () => {
    const resp = await relay.request(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "challenge",
        from: "https://stevekrouse.com/_fabric",
        challenge: "tok-123",
      }),
    });
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as { ok: boolean; challenge: string };
    expect(body).toEqual({ ok: true, challenge: "tok-123" });

    const msgsResp = await relay.authRequest(apiKey, "/messages");
    const msgsBody = (await msgsResp.json()) as { messages: unknown[] };
    expect(msgsBody.messages).toHaveLength(1);
  });

  test("POST /webhook/:channelId with challenge and bad token returns 401", async () => {
    const resp = await relay.request(`/webhook/${channelId}?token=wrong-token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "challenge",
        from: "https://stevekrouse.com/_fabric",
        challenge: "tok-123",
      }),
    });
    expect(resp.status).toBe(401);
  });

  test("POST /webhook/:channelId with bad token returns 401", async () => {
    const resp = await relay.request(`/webhook/${channelId}?token=wrong-token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Should fail" }),
    });
    expect(resp.status).toBe(401);
  });

  test("DELETE /channels/:id removes a channel", async () => {
    const resp = await relay.authRequest(apiKey, `/channels/${channelId}`, {
      method: "DELETE",
    });
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as { ok: boolean };
    expect(body.ok).toBe(true);

    const listResp = await relay.authRequest(apiKey, "/channels");
    const listBody = (await listResp.json()) as { channels: unknown[] };
    expect(listBody.channels).toHaveLength(0);
  });

  test("DELETE /channels/:id for nonexistent returns 404", async () => {
    const resp = await relay.authRequest(apiKey, "/channels/nonexistent", {
      method: "DELETE",
    });
    expect(resp.status).toBe(404);
  });
});
