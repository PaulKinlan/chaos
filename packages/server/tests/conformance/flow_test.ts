// Conformance tests: End-to-end flow
// Full lifecycle: register, create channel, send webhook, poll, reply, check responses.

import { expect, test } from "vitest";
import { authedFetch, getBaseUrl, register } from "./helpers.ts";

const base = getBaseUrl();

test("Full end-to-end: register -> create channel -> webhook -> poll -> reply -> responses", async () => {
  const creds = await register();
  expect(creds.userId).toBeDefined();
  expect(creds.apiKey).toBeDefined();

  const createResp = await authedFetch(
    `${base}/channels`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "webhook", direction: "bidirectional" }),
    },
    creds,
  );
  expect(createResp.status).toBe(201);
  const { channel, webhookUrl } = (await createResp.json()) as {
    channel: { id: string };
    webhookUrl: string;
  };
  expect(channel.id).toBeDefined();
  expect(webhookUrl).toBeDefined();

  const sinceBeforeWebhook = new Date(Date.now() - 1000).toISOString();

  const webhookResp = await fetch(webhookUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Webhook-Source": "conformance-test",
    },
    body: JSON.stringify({ text: "hello from e2e test" }),
  });
  expect(webhookResp.status).toBe(200);
  const { messageId } = (await webhookResp.json()) as { messageId: string };
  expect(messageId).toBeDefined();

  const pollResp = await authedFetch(
    `${base}/messages?since=${sinceBeforeWebhook}`,
    { method: "GET" },
    creds,
  );
  expect(pollResp.status).toBe(200);
  const pollData = (await pollResp.json()) as {
    messages: Array<{
      id: string;
      from: string;
      channelType: string;
      channelId: string;
    }>;
  };
  expect(pollData.messages.length).toBeGreaterThanOrEqual(1);

  const incomingMsg = pollData.messages.find((m) => m.id === messageId);
  expect(incomingMsg).toBeDefined();
  expect(incomingMsg!.from).toBe("conformance-test");
  expect(incomingMsg!.channelType).toBe("webhook");
  expect(incomingMsg!.channelId).toBe(channel.id);

  const replyResp = await authedFetch(
    `${base}/reply`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        channelType: "webhook",
        channelId: channel.id,
        replyTo: messageId,
        content: "reply from agent",
      }),
    },
    creds,
  );
  expect(replyResp.status).toBe(200);
  const replyData = (await replyResp.json()) as {
    ok: boolean;
    responseId: string;
  };
  expect(replyData.ok).toBe(true);
  expect(replyData.responseId).toBeDefined();

  const responsesResp = await fetch(`${base}/responses/${channel.id}`);
  expect(responsesResp.status).toBe(200);
  const responsesData = (await responsesResp.json()) as {
    responses: Array<{
      id: string;
      content: string;
      from: string;
      channelId: string;
    }>;
  };
  expect(responsesData.responses).toBeDefined();
  expect(responsesData.responses.length).toBeGreaterThanOrEqual(1);

  const agentReply = responsesData.responses.find(
    (r) => r.id === replyData.responseId,
  );
  expect(agentReply).toBeDefined();
  expect(agentReply!.content).toBe("reply from agent");
  expect(agentReply!.from).toBe("agent");
  expect(agentReply!.channelId).toBe(channel.id);
});

test("Multiple webhooks are returned in order", async () => {
  const creds = await register();
  const sinceStart = new Date(Date.now() - 1000).toISOString();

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

  for (let i = 0; i < 3; i++) {
    const resp = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: `message ${i}` }),
    });
    expect(resp.status).toBe(200);
    await resp.body?.cancel();
  }

  const pollResp = await authedFetch(
    `${base}/messages?since=${sinceStart}`,
    { method: "GET" },
    creds,
  );
  const pollData = (await pollResp.json()) as {
    messages: Array<{ timestamp: string }>;
  };
  expect(pollData.messages.length).toBeGreaterThanOrEqual(3);

  for (let i = 1; i < pollData.messages.length; i++) {
    const prev = new Date(pollData.messages[i - 1].timestamp).getTime();
    const curr = new Date(pollData.messages[i].timestamp).getTime();
    expect(prev).toBeLessThanOrEqual(curr);
  }
});

test("Responses endpoint with since filter", async () => {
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

  const reply1Resp = await authedFetch(
    `${base}/reply`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        channelType: "webhook",
        channelId: channel.id,
        content: "first reply",
      }),
    },
    creds,
  );
  await reply1Resp.body?.cancel();

  const resp1 = await fetch(`${base}/responses/${channel.id}`);
  const data1 = (await resp1.json()) as { since: string };
  const since = data1.since;
  expect(since).toBeDefined();

  await new Promise((r) => setTimeout(r, 10));

  const reply2Resp = await authedFetch(
    `${base}/reply`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        channelType: "webhook",
        channelId: channel.id,
        content: "second reply",
      }),
    },
    creds,
  );
  await reply2Resp.body?.cancel();

  const resp2 = await fetch(`${base}/responses/${channel.id}?since=${since}`);
  const data2 = (await resp2.json()) as {
    responses: Array<{ content: string }>;
  };
  expect(data2.responses.length).toBeGreaterThanOrEqual(1);

  const hasSecond = data2.responses.some((r) => r.content === "second reply");
  expect(hasSecond).toBe(true);
});

test("Reply with missing fields returns 400", async () => {
  const creds = await register();

  const resp1 = await authedFetch(
    `${base}/reply`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "test" }),
    },
    creds,
  );
  expect(resp1.status).toBe(400);
  await resp1.body?.cancel();

  const resp2 = await authedFetch(
    `${base}/reply`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ channelId: "abc" }),
    },
    creds,
  );
  expect(resp2.status).toBe(400);
  await resp2.body?.cancel();
});

test("Unknown route returns 404", async () => {
  const creds = await register();
  const resp = await authedFetch(
    `${base}/nonexistent-route`,
    { method: "GET" },
    creds,
  );
  expect(resp.status).toBe(404);
  await resp.body?.cancel();
});
