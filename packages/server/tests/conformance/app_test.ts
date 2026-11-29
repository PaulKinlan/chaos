// End-to-end: the per-user admin app flow — mint a device link (signed), redeem
// it for a browser session, add a channel, see it listed with secrets masked,
// and confirm the link is single-use. Run against a live server:
//   RELAY_URL=https://chaos-relay.com npm run test:conformance
import { expect, test } from "vitest";
import { authedFetch, getBaseUrl, register } from "./helpers.ts";

test("admin app: device-link -> session -> add webhook -> list", async () => {
  const base = getBaseUrl();
  const creds = await register();

  // 1. Mint a device link with a signed request.
  const mint = await authedFetch(
    `${base}/app/device-link`,
    { method: "POST", body: "{}" },
    creds,
  );
  expect(mint.status).toBe(200);
  const link = (await mint.json()) as { token: string; url: string };
  expect(typeof link.token === "string" && link.token.length > 0).toBe(true);
  expect(String(link.url)).toContain("/app?token=");

  // 2. Redeem it (no signing — just the one-time token) for an app session.
  const redeem = await fetch(`${base}/app/api/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: link.token }),
  });
  expect(redeem.status).toBe(200);
  const { sessionToken } = (await redeem.json()) as { sessionToken: string };

  const app = (path: string, opts: RequestInit = {}) =>
    fetch(`${base}/app/api${path}`, {
      ...opts,
      headers: {
        Authorization: `Bearer ${sessionToken}`,
        "Content-Type": "application/json",
        ...(opts.headers || {}),
      },
    });

  // 3. Add a webhook channel (needs no external service).
  const add = await app("/channels", {
    method: "POST",
    body: JSON.stringify({ type: "webhook", name: "test hook" }),
  });
  expect(add.status).toBe(201);
  const added = (await add.json()) as {
    channel: { type: string };
    webhookUrl: string;
  };
  expect(added.channel.type).toBe("webhook");
  expect(String(added.webhookUrl)).toContain("/webhook/");

  // 4. It lists, with the secret masked.
  const list = (await (await app("/channels")).json()) as Array<{
    id: string;
    type: string;
    name: string;
    metadata: { webhookSecret: string };
  }>;
  const hook = list.find(
    (c) => c.type === "webhook" && c.name === "test hook",
  );
  expect(hook).toBeDefined();
  expect(hook!.metadata.webhookSecret).toBe("••••••••");

  // 5. The device link is single-use: a second redeem fails.
  const reuse = await fetch(`${base}/app/api/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: link.token }),
  });
  expect(reuse.status).toBe(401);

  // 6. Delete it to leave state clean.
  expect((await app(`/channels/${hook!.id}`, { method: "DELETE" })).status)
    .toBe(200);
});
