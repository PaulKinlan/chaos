// Conformance tests: reply channel validation (journal-xk4).
//
// THE GUARD: a reply whose channelId names no registered channel must be
// REFUSED BY NAME — an accepted send to a channel that does not exist is
// indistinguishable from delivery, which is how a mistyped id silently
// swallowed Paul's message on 2026-09-20. And a successful reply must name
// the channel the relay actually resolved, so the confirmation is an
// observation, not an echo of the request.

import { expect, test } from "vitest";
import { authedFetch, getBaseUrl, register } from "./helpers.ts";

const base = getBaseUrl();

function wsUrl(path: string): string {
  return base.replace(/^http/, "ws") + path;
}

function connectWs(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const ws = new WebSocket(url);
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        ws.close();
      } catch {
        // ignore
      }
      reject(new Error("WebSocket connection timed out"));
    }, 10_000);
    ws.addEventListener("open", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve(ws);
    });
    ws.addEventListener("error", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      reject(new Error("WebSocket connection error"));
    });
    ws.addEventListener("close", (ev) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      reject(new Error(`WebSocket closed before open (${ev.code})`));
    });
  });
}

function waitForMessage(
  ws: WebSocket,
  predicate: (data: Record<string, unknown>) => boolean,
  timeoutMs = 10_000,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      ws.removeEventListener("message", handler);
      reject(new Error("Timed out waiting for WebSocket message"));
    }, timeoutMs);
    const handler = (event: MessageEvent) => {
      try {
        const data = JSON.parse(String(event.data)) as Record<string, unknown>;
        if (predicate(data)) {
          clearTimeout(timeout);
          ws.removeEventListener("message", handler);
          resolve(data);
        }
      } catch {
        // ignore parse errors, keep waiting
      }
    };
    ws.addEventListener("message", handler);
  });
}

async function closeWs(ws: WebSocket): Promise<void> {
  if (ws.readyState === WebSocket.CLOSED) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 1000);
    ws.addEventListener("close", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
    try {
      ws.close();
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

/** Create a webhook channel on the session and return its id. */
async function createWebhookChannel(
  creds: Parameters<typeof authedFetch>[2],
): Promise<{ id: string; name?: string }> {
  const createResp = await authedFetch(
    `${base}/channels`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "webhook", name: "validation-hook" }),
    },
    creds,
  );
  expect(createResp.status).toBe(201);
  const { channel } = (await createResp.json()) as {
    channel: { id: string; name?: string };
  };
  expect(channel.id).toBeDefined();
  return channel;
}

test("POST /reply with an unknown channelId is refused by name", async () => {
  const creds = await register();
  const bogus = crypto.randomUUID();

  const resp = await authedFetch(
    `${base}/reply`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        channelType: "telegram",
        channelId: bogus,
        content: "reply to a channel that does not exist",
      }),
    },
    creds,
  );

  expect(resp.status >= 200 && resp.status < 300).toBe(false);
  const data = (await resp.json()) as { ok?: boolean; error?: string };
  expect(data.ok ?? false).toBe(false);
  expect(data.error).toBeDefined();
  expect(String(data.error)).toContain(bogus);
});

test("POST /reply with a channelType mismatch is refused naming both types", async () => {
  const creds = await register();
  const channel = await createWebhookChannel(creds);

  const resp = await authedFetch(
    `${base}/reply`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        channelType: "telegram",
        channelId: channel.id,
        content: "wrong type on purpose",
      }),
    },
    creds,
  );

  expect(resp.status >= 200 && resp.status < 300).toBe(false);
  const data = (await resp.json()) as { error?: string };
  expect(data.error).toBeDefined();
  const reason = String(data.error);
  expect(reason).toContain("telegram");
  expect(reason).toContain("webhook");
});

test("POST /reply to a known channel succeeds and names the resolved channel", async () => {
  const creds = await register();
  const channel = await createWebhookChannel(creds);

  const resp = await authedFetch(
    `${base}/reply`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        channelType: "webhook",
        channelId: channel.id,
        content: "reply to a known channel",
      }),
    },
    creds,
  );
  expect(resp.status).toBe(200);
  const data = (await resp.json()) as {
    ok: boolean;
    responseId: string;
    channel: { id: string; type: string; label: string };
  };
  expect(data.ok).toBe(true);
  expect(data.responseId).toBeDefined();
  expect(data.channel).toBeDefined();
  expect(data.channel.id).toBe(channel.id);
  expect(data.channel.type).toBe("webhook");
  expect(
    typeof data.channel.label === "string" && data.channel.label.length > 0,
  ).toBe(true);
});

test("WebSocket reply to an unknown channelId is refused by name in the ack", async () => {
  const creds = await register();
  const bogus = crypto.randomUUID();
  const ws = await connectWs(wsUrl(`/ws?token=${creds.apiKey}`));

  try {
    ws.send(
      JSON.stringify({
        type: "reply",
        channelType: "webhook",
        channelId: bogus,
        content: "ws reply to a channel that does not exist",
      }),
    );

    const ack = await waitForMessage(
      ws,
      (data) => data.type === "reply_ack" || data.type === "error",
      5000,
    );
    expect(ack.ok ?? false).toBe(false);
    expect(String(ack.error ?? "")).toContain(bogus);
  } finally {
    await closeWs(ws);
  }
});

test("WebSocket reply to a known channel names the resolved channel in the ack", async () => {
  const creds = await register();
  const channel = await createWebhookChannel(creds);
  const ws = await connectWs(wsUrl(`/ws?token=${creds.apiKey}`));

  try {
    ws.send(
      JSON.stringify({
        type: "reply",
        channelType: "webhook",
        channelId: channel.id,
        content: "ws reply to a known channel",
      }),
    );

    const ack = await waitForMessage(
      ws,
      (data) => data.type === "reply_ack",
      5000,
    );
    expect(ack.ok).toBe(true);
    expect(ack.responseId).toBeDefined();
    const resolved = ack.channel as Record<string, unknown> | undefined;
    expect(resolved).toBeDefined();
    expect(resolved!.id).toBe(channel.id);
    expect(resolved!.type).toBe("webhook");
    expect(
      typeof resolved!.label === "string" &&
        (resolved!.label as string).length > 0,
    ).toBe(true);
  } finally {
    await closeWs(ws);
  }
});
