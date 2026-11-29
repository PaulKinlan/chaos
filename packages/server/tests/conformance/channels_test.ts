// Conformance tests: Channel CRUD and webhook ingestion
// Verifies channel creation, listing, update, deletion, webhook POST, and message polling.

import { expect, test } from "vitest";
import { authedFetch, getBaseUrl, register } from "./helpers.ts";

const base = getBaseUrl();

test("Create a webhook channel", async () => {
  const creds = await register();

  const resp = await authedFetch(
    `${base}/channels`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "webhook" }),
    },
    creds,
  );

  expect(resp.status).toBe(201);
  const data = (await resp.json()) as {
    channel: { id: string; type: string; enabled: boolean };
    webhookUrl: string;
  };
  expect(data.channel).toBeDefined();
  expect(data.channel.id).toBeDefined();
  expect(data.channel.type).toBe("webhook");
  expect(data.channel.enabled).toBe(true);
  expect(data.webhookUrl).toBeDefined();
  expect(data.webhookUrl).toContain(data.channel.id);
});

test("Create a webhook channel with custom metadata", async () => {
  const creds = await register();

  const resp = await authedFetch(
    `${base}/channels`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "webhook",
        metadata: { source: "github" },
      }),
    },
    creds,
  );

  expect(resp.status).toBe(201);
  const data = (await resp.json()) as {
    channel: { type: string; metadata: { webhookSecret?: string } };
  };
  expect(data.channel.type).toBe("webhook");
  expect(data.channel.metadata.webhookSecret).toBeDefined();
});

test("List channels returns empty array for new session", async () => {
  const creds = await register();

  const resp = await authedFetch(`${base}/channels`, { method: "GET" }, creds);

  expect(resp.status).toBe(200);
  const data = (await resp.json()) as { channels: unknown[] };
  expect(data.channels).toBeDefined();
  expect(Array.isArray(data.channels)).toBe(true);
  expect(data.channels).toHaveLength(0);
});

test("List channels returns created channels", async () => {
  const creds = await register();

  const c1 = await authedFetch(
    `${base}/channels`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "webhook" }),
    },
    creds,
  );
  await c1.body?.cancel();
  const c2 = await authedFetch(
    `${base}/channels`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "webhook" }),
    },
    creds,
  );
  await c2.body?.cancel();

  const resp = await authedFetch(`${base}/channels`, { method: "GET" }, creds);
  expect(resp.status).toBe(200);
  const data = (await resp.json()) as { channels: unknown[] };
  expect(data.channels).toHaveLength(2);
});

test("Update channel metadata via PATCH", async () => {
  const creds = await register();

  const createResp = await authedFetch(
    `${base}/channels`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "webhook" }),
    },
    creds,
  );
  const { channel } = (await createResp.json()) as { channel: { id: string } };

  const patchResp = await authedFetch(
    `${base}/channels/${channel.id}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "My Webhook",
        metadata: { allowedUsers: ["user1", "user2"] },
      }),
    },
    creds,
  );

  expect(patchResp.status).toBe(200);
  const patchData = (await patchResp.json()) as {
    ok: boolean;
    channel: { name: string; metadata: { allowedUsers: string[] } };
  };
  expect(patchData.ok).toBe(true);
  expect(patchData.channel.name).toBe("My Webhook");
  expect(patchData.channel.metadata.allowedUsers).toEqual(["user1", "user2"]);
});

test("PATCH non-existent channel returns 404", async () => {
  const creds = await register();

  const resp = await authedFetch(
    `${base}/channels/nonexistent-channel-id`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "test" }),
    },
    creds,
  );

  expect(resp.status).toBe(404);
  await resp.body?.cancel();
});

test("Delete a channel", async () => {
  const creds = await register();

  const createResp = await authedFetch(
    `${base}/channels`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "webhook" }),
    },
    creds,
  );
  const { channel } = (await createResp.json()) as { channel: { id: string } };

  const deleteResp = await authedFetch(
    `${base}/channels/${channel.id}`,
    { method: "DELETE", body: null },
    creds,
  );

  expect(deleteResp.status).toBe(200);
  const deleteData = (await deleteResp.json()) as { ok: boolean };
  expect(deleteData.ok).toBe(true);

  const listResp = await authedFetch(
    `${base}/channels`,
    { method: "GET" },
    creds,
  );
  const listData = (await listResp.json()) as { channels: unknown[] };
  expect(listData.channels).toHaveLength(0);
});

test("Delete non-existent channel returns 404", async () => {
  const creds = await register();

  const resp = await authedFetch(
    `${base}/channels/nonexistent-channel-id`,
    { method: "DELETE", body: null },
    creds,
  );

  expect(resp.status).toBe(404);
  await resp.body?.cancel();
});

test("Webhook ingestion stores a message", async () => {
  const creds = await register();

  const createResp = await authedFetch(
    `${base}/channels`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "webhook" }),
    },
    creds,
  );
  const { webhookUrl } = (await createResp.json()) as { webhookUrl: string };
  expect(webhookUrl).toBeDefined();

  const webhookResp = await fetch(webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: "hello from webhook" }),
  });

  expect(webhookResp.status).toBe(200);
  const webhookData = (await webhookResp.json()) as {
    ok: boolean;
    messageId: string;
  };
  expect(webhookData.ok).toBe(true);
  expect(webhookData.messageId).toBeDefined();
});

test("Webhook with invalid token is rejected", async () => {
  const creds = await register();

  const createResp = await authedFetch(
    `${base}/channels`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "webhook" }),
    },
    creds,
  );
  const { channel } = (await createResp.json()) as { channel: { id: string } };

  const resp = await fetch(`${base}/webhook/${channel.id}?token=wrong-token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: "should fail" }),
  });

  expect(resp.status).toBe(401);
  await resp.body?.cancel();
});

test("Webhook to unknown channel returns 404", async () => {
  const resp = await fetch(`${base}/webhook/nonexistent-channel-id?token=abc`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: "should fail" }),
  });

  expect(resp.status).toBe(404);
  await resp.body?.cancel();
});

test("Poll messages after webhook returns the message", async () => {
  const creds = await register();
  const sinceBeforeCreate = new Date(Date.now() - 1000).toISOString();

  const createResp = await authedFetch(
    `${base}/channels`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "webhook" }),
    },
    creds,
  );
  const { webhookUrl } = (await createResp.json()) as { webhookUrl: string };

  const whResp = await fetch(webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: "poll test message" }),
  });
  await whResp.body?.cancel();

  const pollResp = await authedFetch(
    `${base}/messages?since=${sinceBeforeCreate}`,
    { method: "GET" },
    creds,
  );

  expect(pollResp.status).toBe(200);
  const pollData = (await pollResp.json()) as {
    messages: Array<{ content: string; channelType: string; from: string }>;
    since: string;
  };
  expect(pollData.messages).toBeDefined();
  expect(Array.isArray(pollData.messages)).toBe(true);
  expect(pollData.messages.length).toBeGreaterThanOrEqual(1);
  expect(pollData.since).toBeDefined();

  const msg = pollData.messages.find((m) =>
    m.content.includes("poll test message")
  );
  expect(msg).toBeDefined();
  expect(msg!.channelType).toBe("webhook");
  expect(msg!.from).toBe("webhook");
});

test("Poll messages with no since returns all messages", async () => {
  const creds = await register();

  const createResp = await authedFetch(
    `${base}/channels`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "webhook" }),
    },
    creds,
  );
  const { webhookUrl } = (await createResp.json()) as { webhookUrl: string };

  const whResp2 = await fetch(webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: "no-since test" }),
  });
  await whResp2.body?.cancel();

  const pollResp = await authedFetch(
    `${base}/messages`,
    { method: "GET" },
    creds,
  );

  expect(pollResp.status).toBe(200);
  const pollData = (await pollResp.json()) as { messages: unknown[] };
  expect(pollData.messages.length).toBeGreaterThanOrEqual(1);
});

test("Channels are isolated between sessions", async () => {
  const creds1 = await register();
  const creds2 = await register();

  const createResp = await authedFetch(
    `${base}/channels`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "webhook" }),
    },
    creds1,
  );
  await createResp.body?.cancel();

  const resp = await authedFetch(`${base}/channels`, { method: "GET" }, creds2);
  const data = (await resp.json()) as { channels: unknown[] };
  expect(data.channels).toHaveLength(0);
});
