// Conformance tests: WebSocket connections
// Verifies WebSocket auth, message delivery, and rejection of invalid tokens.

import { expect, test } from "vitest";
import { authedFetch, getBaseUrl, register } from "./helpers.ts";

const base = getBaseUrl();

/** Convert HTTP base URL to WS URL. */
function wsUrl(path: string): string {
  return base.replace(/^http/, "ws") + path;
}

/** Open a WebSocket and wait for it to connect. Returns the socket. */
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

/** Wait for a WebSocket message matching a predicate, with timeout. */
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

function closeWs(ws: WebSocket): Promise<void> {
  if (ws.readyState === WebSocket.CLOSED) return Promise.resolve();
  return new Promise<void>((resolve) => {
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

test("WebSocket connects with valid token", async () => {
  const creds = await register();
  const ws = await connectWs(wsUrl(`/ws?token=${creds.apiKey}`));
  expect(ws.readyState).toBe(WebSocket.OPEN);
  await closeWs(ws);
});

test("WebSocket rejects invalid token", async () => {
  await expect(
    connectWs(wsUrl("/ws?token=invalid-token-that-does-not-exist")),
  ).rejects.toThrow();
});

test("WebSocket rejects missing token", async () => {
  await expect(connectWs(wsUrl("/ws"))).rejects.toThrow();
});

test("WebSocket receives messages after webhook", async () => {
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

  const ws = await connectWs(wsUrl(`/ws?token=${creds.apiKey}`));

  try {
    await new Promise((r) => setTimeout(r, 250));

    const msgPromise = waitForMessage(
      ws,
      (data) => data.type === "message",
      10_000,
    );

    const webhookResp = await fetch(webhookUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Webhook-Source": "ws-test",
      },
      body: JSON.stringify({ text: "hello via websocket" }),
    });
    expect(webhookResp.status).toBe(200);
    await webhookResp.body?.cancel();

    const msg = await msgPromise;

    expect(msg.type).toBe("message");
    expect(msg.message).toBeDefined();
    const message = msg.message as Record<string, unknown>;
    expect(message.channelType).toBe("webhook");
    expect(message.from).toBe("ws-test");
    expect(String(message.content)).toContain("hello via websocket");
  } finally {
    await closeWs(ws);
  }
});

test("WebSocket ping-pong", async () => {
  const creds = await register();
  const ws = await connectWs(wsUrl(`/ws?token=${creds.apiKey}`));

  try {
    ws.send(JSON.stringify({ type: "ping" }));

    const pong = await waitForMessage(
      ws,
      (data) => data.type === "pong",
      5000,
    );
    expect(pong.type).toBe("pong");
  } finally {
    await closeWs(ws);
  }
});

test("WebSocket reply via message gets ack", async () => {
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

  const ws = await connectWs(wsUrl(`/ws?token=${creds.apiKey}`));

  try {
    ws.send(
      JSON.stringify({
        type: "reply",
        channelType: "webhook",
        channelId: channel.id,
        content: "reply via ws",
      }),
    );

    const ack = await waitForMessage(
      ws,
      (data) => data.type === "reply_ack",
      5000,
    );
    expect(ack.type).toBe("reply_ack");
    expect(ack.ok).toBe(true);
    expect(ack.responseId).toBeDefined();
  } finally {
    await closeWs(ws);
  }
});

test("WebSocket reply with missing fields returns error", async () => {
  const creds = await register();
  const ws = await connectWs(wsUrl(`/ws?token=${creds.apiKey}`));

  try {
    ws.send(
      JSON.stringify({
        type: "reply",
        channelType: "webhook",
      }),
    );

    const errMsg = await waitForMessage(
      ws,
      (data) => data.type === "error",
      5000,
    );
    expect(errMsg.type).toBe("error");
    expect(errMsg.error).toBeDefined();
  } finally {
    await closeWs(ws);
  }
});

test("WebSocket enforces a per-user connection cap (closes oldest)", async () => {
  const cap = Number(process.env.WS_MAX_CONN_PER_USER || "5");
  const creds = await register();
  const url = wsUrl(`/ws?token=${creds.apiKey}`);

  const first = await connectWs(url);
  let closeEventFired = false;
  first.addEventListener(
    "close",
    () => {
      closeEventFired = true;
    },
    { once: true },
  );

  const rest: WebSocket[] = [];
  for (let i = 0; i < cap; i++) {
    rest.push(await connectWs(url)); // total = cap + 1
  }

  // Wait up to 5s for the server's Close frame (code 4001) on `first`.
  // Note: Node's built-in Undici WebSocket transitions readyState to CLOSING (2)
  // immediately upon receiving the server's Close frame and may wait for the
  // remote TCP FIN before emitting "close"; checking either the close event or
  // readyState !== OPEN verifies eviction promptly without false timeouts.
  const deadline = Date.now() + 5000;
  while (
    !closeEventFired &&
    first.readyState === WebSocket.OPEN &&
    Date.now() < deadline
  ) {
    await new Promise((r) => setTimeout(r, 50));
  }

  expect(closeEventFired || first.readyState !== WebSocket.OPEN).toBe(true);
  expect(rest.every((s) => s.readyState === WebSocket.OPEN)).toBe(true);

  await Promise.all(rest.map(closeWs));
});
