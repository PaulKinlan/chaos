// Conformance tests: Authentication and registration
// Verifies registration, session reclaim, and auth rejection behaviour.

import { expect, test } from "vitest";
import {
  generateKeyPair,
  getBaseUrl,
  hashBody,
  register,
  registerLegacy,
  signRequest,
} from "./helpers.ts";

const base = getBaseUrl();

test("Registration with public key returns userId, apiKey, and serverPublicKey", async () => {
  const keyPair = await generateKeyPair();
  const resp = await fetch(`${base}/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ publicKey: keyPair.publicKeyJwk }),
  });

  expect(resp.status).toBe(200);
  const data = (await resp.json()) as {
    userId: string;
    apiKey: string;
    serverPublicKey: JsonWebKey;
  };
  expect(data.userId).toBeDefined();
  expect(data.apiKey).toBeDefined();
  expect(data.serverPublicKey).toBeDefined();
  expect(typeof data.userId).toBe("string");
  expect(typeof data.apiKey).toBe("string");
});

test("Registration without public key works (legacy)", async () => {
  const resp = await fetch(`${base}/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });

  expect(resp.status).toBe(200);
  const data = (await resp.json()) as { userId: string; apiKey: string };
  expect(data.userId).toBeDefined();
  expect(data.apiKey).toBeDefined();
});

test("Same public key reclaims existing session", async () => {
  const keyPair = await generateKeyPair();

  const resp1 = await fetch(`${base}/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ publicKey: keyPair.publicKeyJwk }),
  });
  expect(resp1.status).toBe(200);
  const data1 = (await resp1.json()) as { userId: string; apiKey: string };

  const resp2 = await fetch(`${base}/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ publicKey: keyPair.publicKeyJwk }),
  });
  expect(resp2.status).toBe(200);
  const data2 = (await resp2.json()) as { userId: string; apiKey: string };

  expect(data2.userId).toBe(data1.userId);
  expect(data2.apiKey).toBe(data1.apiKey);
});

test("Invalid Bearer token returns 401 on authenticated endpoint", async () => {
  const resp = await fetch(`${base}/channels`, {
    headers: { Authorization: "Bearer invalid-token-that-does-not-exist" },
  });
  expect(resp.status).toBe(401);
  const data = (await resp.json()) as { error?: string };
  expect(data.error).toBeDefined();
});

test("Missing Authorization header returns 401 on authenticated endpoint", async () => {
  const resp = await fetch(`${base}/channels`);
  expect(resp.status).toBe(401);
  const data = (await resp.json()) as { error?: string };
  expect(data.error).toBeDefined();
});

test("Signed session requires signature headers — missing headers rejected", async () => {
  const keyPair = await generateKeyPair();
  const regResp = await fetch(`${base}/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ publicKey: keyPair.publicKeyJwk }),
  });
  const { apiKey } = (await regResp.json()) as { apiKey: string };

  const resp = await fetch(`${base}/channels`, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  expect(resp.status).toBe(401);
  await resp.body?.cancel();
});

test("Stale timestamp rejected", async () => {
  const creds = await register();
  const path = "/channels";
  const staleTimestamp = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const nonce = crypto.randomUUID();
  const bodyHashHex = await hashBody("");
  const signature = await signRequest(
    creds.privateKey,
    staleTimestamp,
    nonce,
    path,
    bodyHashHex,
  );

  const resp = await fetch(`${base}${path}`, {
    headers: {
      Authorization: `Bearer ${creds.apiKey}`,
      "X-Timestamp": staleTimestamp,
      "X-Nonce": nonce,
      "X-Signature": signature,
    },
  });

  expect(resp.status).toBe(401);
  await resp.body?.cancel();
});

test("Replayed nonce rejected", async () => {
  const creds = await register();
  const path = "/channels";
  const timestamp = new Date().toISOString();
  const nonce = crypto.randomUUID();
  const bodyHashHex = await hashBody("");
  const signature = await signRequest(
    creds.privateKey,
    timestamp,
    nonce,
    path,
    bodyHashHex,
  );

  const headers = {
    Authorization: `Bearer ${creds.apiKey}`,
    "X-Timestamp": timestamp,
    "X-Nonce": nonce,
    "X-Signature": signature,
  };

  const resp1 = await fetch(`${base}${path}`, { headers });
  expect(resp1.status).toBe(200);
  await resp1.body?.cancel();

  const timestamp2 = new Date().toISOString();
  const signature2 = await signRequest(
    creds.privateKey,
    timestamp2,
    nonce,
    path,
    bodyHashHex,
  );

  const resp2 = await fetch(`${base}${path}`, {
    headers: {
      Authorization: `Bearer ${creds.apiKey}`,
      "X-Timestamp": timestamp2,
      "X-Nonce": nonce,
      "X-Signature": signature2,
    },
  });
  expect(resp2.status).toBe(401);
  await resp2.body?.cancel();
});

test("Legacy session (no public key) can access endpoints without signatures", async () => {
  const { apiKey } = await registerLegacy();
  const resp = await fetch(`${base}/channels`, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  expect(resp.status).toBe(200);
  const data = (await resp.json()) as { channels: unknown[] };
  expect(data.channels).toBeDefined();
});

test("Different public keys produce different sessions", async () => {
  const kp1 = await generateKeyPair();
  const kp2 = await generateKeyPair();

  const resp1 = await fetch(`${base}/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ publicKey: kp1.publicKeyJwk }),
  });
  const data1 = (await resp1.json()) as { userId: string; apiKey: string };

  const resp2 = await fetch(`${base}/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ publicKey: kp2.publicKeyJwk }),
  });
  const data2 = (await resp2.json()) as { userId: string; apiKey: string };

  expect(data1.userId).not.toBe(data2.userId);
  expect(data1.apiKey).not.toBe(data2.apiKey);
});
