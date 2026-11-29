// Telegram channel integration tests (in-process with mocked outbound Telegram API)
// Run with: npm run test:unit

import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createTestRelay } from "./test-helpers.ts";

describe("telegram channel tests", () => {
  const relay = createTestRelay();
  let apiKey = "";
  let channelId = "";
  const webhookSecret = "test-secret-123";
  let restoreFetch: (() => void) | undefined;

  beforeAll(async () => {
    // Intercept outbound Telegram Bot API calls (sendMessage, etc.)
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("api.telegram.org")) {
        return Response.json({ ok: true, result: { message_id: 42 } });
      }
      return Response.json({ ok: false }, { status: 404 });
    });
    restoreFetch = () => spy.mockRestore();

    const regResp = await relay.request("/auth/register", { method: "POST" });
    const data = (await regResp.json()) as { apiKey: string };
    apiKey = data.apiKey;
  });

  afterAll(async () => {
    await relay.flushBackground();
    restoreFetch?.();
  });

  test("POST /channels/telegram/register without botToken returns 400", async () => {
    const resp = await relay.authRequest(apiKey, "/channels/telegram/register", {
      method: "POST",
      body: JSON.stringify({}),
    });
    expect(resp.status).toBe(400);
    const body = (await resp.json()) as { error?: string };
    expect(body.error).toBeTruthy();
  });

  test("POST /channels/telegram/register without auth returns 401", async () => {
    const resp = await relay.request("/channels/telegram/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ botToken: "fake:token" }),
    });
    expect(resp.status).toBe(401);
  });

  test("POST /telegram/:channelId for unknown channel returns 404", async () => {
    const resp = await relay.request("/telegram/nonexistent-channel?secret=foo", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        update_id: 1,
        message: {
          message_id: 1,
          from: {
            id: 100,
            is_bot: false,
            first_name: "Alice",
            username: "alice",
          },
          chat: { id: 200, type: "private" },
          date: Math.floor(Date.now() / 1000),
          text: "Hello bot",
        },
      }),
    });
    expect(resp.status).toBe(404);
  });

  test("register a telegram channel via generic endpoint (for testing)", async () => {
    const resp = await relay.authRequest(apiKey, "/channels", {
      method: "POST",
      body: JSON.stringify({
        type: "telegram",
        agentId: "test-agent",
        enabled: true,
        metadata: {
          botToken: "fake:token",
          botUsername: "test_bot",
          webhookSecret,
          allowedUsers: ["100"],
        },
      }),
    });
    expect(resp.status).toBe(201);
    const body = (await resp.json()) as {
      channel: { id: string; type: string };
    };
    channelId = body.channel.id;
    expect(channelId).toBeTruthy();
    expect(body.channel.type).toBe("telegram");
  });

  test("POST /telegram/:channelId with wrong secret returns 401", async () => {
    const resp = await relay.request(
      `/telegram/${channelId}?secret=wrong-secret`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          update_id: 2,
          message: {
            message_id: 2,
            from: {
              id: 100,
              is_bot: false,
              first_name: "Alice",
              username: "alice",
            },
            chat: { id: 200, type: "private" },
            date: Math.floor(Date.now() / 1000),
            text: "Should be rejected",
          },
        }),
      },
    );
    expect(resp.status).toBe(401);
  });

  test("POST /telegram/:channelId with valid secret ingests message", async () => {
    const resp = await relay.request(
      `/telegram/${channelId}?secret=${webhookSecret}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          update_id: 3,
          message: {
            message_id: 3,
            from: {
              id: 100,
              is_bot: false,
              first_name: "Alice",
              username: "alice",
            },
            chat: { id: 200, type: "private" },
            date: Math.floor(Date.now() / 1000),
            text: "Hello from Telegram!",
          },
        }),
      },
    );
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as { ok: boolean; messageId?: string };
    expect(body.ok).toBe(true);
    expect(body.messageId).toBeTruthy();
  });

  test("GET /messages returns the Telegram message", async () => {
    const resp = await relay.authRequest(apiKey, "/messages");
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as {
      messages: Array<{
        channelType: string;
        content: string;
        from: string;
        metadata: { chatId: number };
      }>;
    };
    const telegramMsgs = body.messages.filter(
      (m) => m.channelType === "telegram",
    );
    expect(telegramMsgs).toHaveLength(1);
    expect(telegramMsgs[0].content).toBe("Hello from Telegram!");
    expect(telegramMsgs[0].from).toBe("alice");
    expect(telegramMsgs[0].metadata.chatId).toBe(200);
  });

  test("POST /telegram/:channelId handles edited messages", async () => {
    const resp = await relay.request(
      `/telegram/${channelId}?secret=${webhookSecret}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          update_id: 4,
          edited_message: {
            message_id: 3,
            from: {
              id: 100,
              is_bot: false,
              first_name: "Alice",
              username: "alice",
            },
            chat: { id: 200, type: "private" },
            date: Math.floor(Date.now() / 1000),
            edit_date: Math.floor(Date.now() / 1000),
            text: "Hello from Telegram! (edited)",
          },
        }),
      },
    );
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as { ok: boolean };
    expect(body.ok).toBe(true);
  });

  test("POST /telegram/:channelId handles callback queries", async () => {
    const resp = await relay.request(
      `/telegram/${channelId}?secret=${webhookSecret}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          update_id: 5,
          callback_query: {
            id: "cb-1",
            from: {
              id: 100,
              is_bot: false,
              first_name: "Alice",
              username: "alice",
            },
            message: {
              message_id: 10,
              chat: { id: 200, type: "private" },
              date: Math.floor(Date.now() / 1000),
            },
            data: "button_clicked",
          },
        }),
      },
    );
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as { ok: boolean };
    expect(body.ok).toBe(true);
  });

  test("POST /telegram/:channelId ignores updates without text", async () => {
    const resp = await relay.request(
      `/telegram/${channelId}?secret=${webhookSecret}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          update_id: 6,
          message: {
            message_id: 20,
            from: { id: 100, is_bot: false, first_name: "Alice" },
            chat: { id: 200, type: "private" },
            date: Math.floor(Date.now() / 1000),
          },
        }),
      },
    );
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as { ok: boolean; messageId?: string };
    expect(body.ok).toBe(true);
    expect(body.messageId).toBeUndefined();
  });

  test("POST /telegram/:channelId rejects invalid JSON", async () => {
    const resp = await relay.request(
      `/telegram/${channelId}?secret=${webhookSecret}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "not valid json",
      },
    );
    expect(resp.status).toBe(400);
  });

  test("POST /reply for telegram channel stores response", async () => {
    const resp = await relay.authRequest(apiKey, "/reply", {
      method: "POST",
      body: JSON.stringify({
        channelType: "telegram",
        channelId,
        content: "Agent reply via Telegram",
        metadata: { chatId: 200 },
      }),
    });
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as { ok: boolean; responseId?: string };
    expect(body.ok).toBe(true);
    expect(body.responseId).toBeTruthy();
    await relay.flushBackground();
  });

  test("GET /responses/:channelId returns telegram responses", async () => {
    const resp = await relay.request(`/responses/${channelId}`);
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as {
      responses: Array<{ channelType: string; content: string }>;
    };
    const telegramResps = body.responses.filter(
      (r) => r.channelType === "telegram",
    );
    expect(telegramResps).toHaveLength(1);
    expect(telegramResps[0].content).toBe("Agent reply via Telegram");
  });

  test("unpaired channel rejects messages until the pairing code is sent", async () => {
    const reg = await relay.authRequest(apiKey, "/channels", {
      method: "POST",
      body: JSON.stringify({
        type: "telegram",
        agentId: "test-agent",
        enabled: true,
        metadata: {
          botToken: "fake:token",
          botUsername: "locked_bot",
          webhookSecret,
          pairingCode: "PAIR1234",
        },
      }),
    });
    expect(reg.status).toBe(201);
    const lockedId = ((await reg.json()) as { channel: { id: string } }).channel
      .id;

    const post = (text: string, updateId: number) =>
      relay.request(`/telegram/${lockedId}?secret=${webhookSecret}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          update_id: updateId,
          message: {
            message_id: updateId,
            from: { id: 777, is_bot: false, first_name: "Mallory" },
            chat: { id: 888, type: "private" },
            date: Math.floor(Date.now() / 1000),
            text,
          },
        }),
      });

    // 1. Stranger message before pairing — accepted (200) but NOT ingested.
    const before = await post("let me in", 901);
    expect(before.status).toBe(200);
    expect(((await before.json()) as { messageId?: string }).messageId)
      .toBeUndefined();

    // 2. Send the pairing code — links the sender.
    const pair = await post("PAIR1234", 902);
    expect(pair.status).toBe(200);

    // 3. Same sender, now paired — message is ingested.
    const after = await post("now I'm in", 903);
    expect(after.status).toBe(200);
    expect(((await after.json()) as { messageId?: string }).messageId)
      .toBeTruthy();

    // Pre-pairing message was never stored.
    const msgs = await relay.authRequest(apiKey, "/messages");
    const contents = (
      (await msgs.json()) as {
        messages: Array<{ channelId: string; content: string }>;
      }
    ).messages
      .filter((m) => m.channelId === lockedId)
      .map((m) => m.content);
    expect(contents).not.toContain("let me in");
    expect(contents).toContain("now I'm in");
  });
});
