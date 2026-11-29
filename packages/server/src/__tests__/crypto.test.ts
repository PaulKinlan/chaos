// Crypto, rate limiter, nonce tracker, and message expiry tests
// Run with: npm run test:unit

import { expect, test } from "vitest";
import {
  ensureServerKeyPair,
  getServerPublicKey,
  hashBody,
  isTimestampFresh,
  NonceTracker,
  verifyRequestSignature,
} from "../crypto.ts";
import { RateLimiter } from "../rate-limit.ts";
import {
  isMetadataWithinLimits,
  sanitizeContent,
  sanitizeMessage,
  stripHtml,
} from "../sanitize.ts";
import {
  addMessage,
  cleanupExpiredMessages,
  clearMessages,
  getMessages,
  type StoredMessage,
} from "../store.ts";

const ALGORITHM = { name: "ECDSA", namedCurve: "P-256" } as const;
const SIGN_ALGORITHM = { name: "ECDSA", hash: "SHA-256" } as const;

// ── Helper: generate a test keypair ──

async function generateTestKeyPair() {
  const keyPair = (await crypto.subtle.generateKey(ALGORITHM, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const privateKeyJwk = (await crypto.subtle.exportKey(
    "jwk",
    keyPair.privateKey,
  )) as JsonWebKey;
  const publicKeyJwk = (await crypto.subtle.exportKey(
    "jwk",
    keyPair.publicKey,
  )) as JsonWebKey;
  return { privateKeyJwk, publicKeyJwk, privateKey: keyPair.privateKey };
}

function bufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function bufferToHex(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function signPayload(
  privateKey: CryptoKey,
  payload: string,
): Promise<string> {
  const payloadBytes = new TextEncoder().encode(payload);
  const signature = await crypto.subtle.sign(
    SIGN_ALGORITHM,
    privateKey,
    payloadBytes,
  );
  return bufferToBase64(signature);
}

async function computeBodyHash(body: string): Promise<string> {
  const bytes = new TextEncoder().encode(body);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return bufferToHex(hash);
}

// ── Tests ──

test("Server keypair generation", async () => {
  await ensureServerKeyPair();
  const publicKey = await getServerPublicKey();
  expect(publicKey).not.toBeNull();
  expect(publicKey!.kty).toBe("EC");
  expect(publicKey!.crv).toBe("P-256");
});

test("Signature creation and verification", async () => {
  const { publicKeyJwk, privateKey } = await generateTestKeyPair();

  const timestamp = new Date().toISOString();
  const nonce = "abc123";
  const path = "/messages";
  const bodyHash = await computeBodyHash("");

  const payload = `${timestamp}|${nonce}|${path}|${bodyHash}`;
  const signature = await signPayload(privateKey, payload);

  const valid = await verifyRequestSignature(
    publicKeyJwk,
    signature,
    timestamp,
    nonce,
    path,
    bodyHash,
  );
  expect(valid).toBe(true);
});

test("Signature verification fails with wrong key", async () => {
  const { privateKey } = await generateTestKeyPair();
  const { publicKeyJwk: wrongPublicKey } = await generateTestKeyPair();

  const timestamp = new Date().toISOString();
  const nonce = "abc123";
  const path = "/messages";
  const bodyHash = await computeBodyHash("");

  const payload = `${timestamp}|${nonce}|${path}|${bodyHash}`;
  const signature = await signPayload(privateKey, payload);

  const valid = await verifyRequestSignature(
    wrongPublicKey,
    signature,
    timestamp,
    nonce,
    path,
    bodyHash,
  );
  expect(valid).toBe(false);
});

test("Signature verification fails with tampered path", async () => {
  const { publicKeyJwk, privateKey } = await generateTestKeyPair();

  const timestamp = new Date().toISOString();
  const nonce = "abc123";
  const path = "/messages";
  const bodyHash = await computeBodyHash("");

  const payload = `${timestamp}|${nonce}|${path}|${bodyHash}`;
  const signature = await signPayload(privateKey, payload);

  // Verify with different path
  const valid = await verifyRequestSignature(
    publicKeyJwk,
    signature,
    timestamp,
    nonce,
    "/reply",
    bodyHash,
  );
  expect(valid).toBe(false);
});

test("Signature verification with body content", async () => {
  const { publicKeyJwk, privateKey } = await generateTestKeyPair();

  const timestamp = new Date().toISOString();
  const nonce = "abc123";
  const path = "/reply";
  const body = JSON.stringify({ channelId: "ch1", content: "hello" });
  const bodyHash = await computeBodyHash(body);

  const payload = `${timestamp}|${nonce}|${path}|${bodyHash}`;
  const signature = await signPayload(privateKey, payload);

  const valid = await verifyRequestSignature(
    publicKeyJwk,
    signature,
    timestamp,
    nonce,
    path,
    bodyHash,
  );
  expect(valid).toBe(true);
});

test("Timestamp freshness - recent timestamp is fresh", () => {
  const timestamp = new Date().toISOString();
  expect(isTimestampFresh(timestamp)).toBe(true);
});

test("Timestamp freshness - old timestamp is stale", () => {
  const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  expect(isTimestampFresh(tenMinutesAgo)).toBe(false);
});

test("Timestamp freshness - custom max age", () => {
  const twoMinutesAgo = new Date(Date.now() - 2 * 60 * 1000).toISOString();
  // Default 5 min window: should be fresh
  expect(isTimestampFresh(twoMinutesAgo)).toBe(true);
  // Custom 1 min window: should be stale
  expect(isTimestampFresh(twoMinutesAgo, 60_000)).toBe(false);
});

test("Timestamp freshness - invalid timestamp", () => {
  expect(isTimestampFresh("not-a-date")).toBe(false);
});

test("Nonce tracker - new nonce accepted", () => {
  const tracker = new NonceTracker();
  try {
    expect(tracker.check("nonce1")).toBe(true);
    expect(tracker.size).toBe(1);
  } finally {
    tracker.destroy();
  }
});

test("Nonce tracker - replay detected", () => {
  const tracker = new NonceTracker();
  try {
    expect(tracker.check("nonce1")).toBe(true);
    expect(tracker.check("nonce1")).toBe(false); // replay
    expect(tracker.check("nonce2")).toBe(true);
    expect(tracker.size).toBe(2);
  } finally {
    tracker.destroy();
  }
});

test("Nonce tracker - cleanup removes expired nonces", () => {
  const tracker = new NonceTracker(1); // 1ms TTL
  try {
    tracker.check("nonce1");
    tracker.cleanup(Date.now() + 10);
    expect(tracker.size).toBe(0);
  } finally {
    tracker.destroy();
  }
});

test("Body hash consistency", async () => {
  const hash1 = await hashBody("hello world");
  const hash2 = await hashBody("hello world");
  expect(hash1).toBe(hash2);

  const hash3 = await hashBody("different content");
  expect(hash1).not.toBe(hash3);
});

test("Body hash of empty string", async () => {
  const hash = await hashBody("");
  // SHA-256 of empty string is well-known
  expect(hash).toBe(
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  );
});

// ── Rate limiter tests ──

test("Rate limiter - allows requests within limit", () => {
  const limiter = new RateLimiter();
  try {
    expect(limiter.check("key1", 3, 60_000)).toBe(true);
    expect(limiter.check("key1", 3, 60_000)).toBe(true);
    expect(limiter.check("key1", 3, 60_000)).toBe(true);
  } finally {
    limiter.destroy();
  }
});

test("Rate limiter - blocks requests over limit", () => {
  const limiter = new RateLimiter();
  try {
    expect(limiter.check("key1", 2, 60_000)).toBe(true);
    expect(limiter.check("key1", 2, 60_000)).toBe(true);
    expect(limiter.check("key1", 2, 60_000)).toBe(false); // blocked
  } finally {
    limiter.destroy();
  }
});

test("Rate limiter - different keys are independent", () => {
  const limiter = new RateLimiter();
  try {
    expect(limiter.check("key1", 1, 60_000)).toBe(true);
    expect(limiter.check("key1", 1, 60_000)).toBe(false); // blocked
    expect(limiter.check("key2", 1, 60_000)).toBe(true); // different key, allowed
  } finally {
    limiter.destroy();
  }
});

test("Rate limiter - window reset allows new requests", async () => {
  const limiter = new RateLimiter();
  try {
    expect(limiter.check("key1", 1, 15)).toBe(true);
    expect(limiter.check("key1", 1, 15)).toBe(false);
    await new Promise((r) => setTimeout(r, 25));
    expect(limiter.check("key1", 1, 15)).toBe(true);
  } finally {
    limiter.destroy();
  }
});

test("Rate limiter - remaining count", () => {
  const limiter = new RateLimiter();
  try {
    expect(limiter.remaining("key1", 5)).toBe(5); // no window yet
    limiter.check("key1", 5, 60_000);
    expect(limiter.remaining("key1", 5)).toBe(4);
    limiter.check("key1", 5, 60_000);
    expect(limiter.remaining("key1", 5)).toBe(3);
  } finally {
    limiter.destroy();
  }
});

// ── Sanitization tests ──

test("stripHtml removes HTML tags", () => {
  expect(stripHtml("<b>bold</b>")).toBe("bold");
  expect(stripHtml('<script>alert("xss")</script>')).toBe('alert("xss")');
  expect(stripHtml("plain text")).toBe("plain text");
  expect(stripHtml("<p>paragraph</p><br>")).toBe("paragraph");
});

test("sanitizeContent enforces size limit", () => {
  const bigContent = "a".repeat(70_000);
  const result = sanitizeContent(bigContent);
  expect(result.content.length).toBe(64 * 1024);
  expect(result.truncated).toBe(true);
});

test("sanitizeContent passes normal content", () => {
  const result = sanitizeContent("Hello world");
  expect(result.content).toBe("Hello world");
  expect(result.truncated).toBe(false);
});

test("isMetadataWithinLimits", () => {
  expect(isMetadataWithinLimits(undefined)).toBe(true);
  expect(isMetadataWithinLimits({ key: "value" })).toBe(true);
  const big: Record<string, unknown> = {};
  for (let i = 0; i < 500; i++) {
    big[`key${i}`] = "a".repeat(20);
  }
  expect(isMetadataWithinLimits(big)).toBe(false);
});

test("sanitizeMessage validates content", () => {
  const result = sanitizeMessage("", undefined);
  expect(result.valid).toBe(false);

  const result2 = sanitizeMessage("Hello", undefined);
  expect(result2.valid).toBe(true);
  expect(result2.content).toBe("Hello");
});

// ── Message expiry tests ──

test("Message expiry cleanup removes old messages", async () => {
  const testUserId = "expiry-test-user";
  await clearMessages(testUserId);

  const oldMsg: StoredMessage = {
    id: "old1",
    userId: testUserId,
    channelType: "webhook",
    channelId: "ch1",
    from: "test",
    content: "old message",
    timestamp: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(),
  };
  await addMessage(testUserId, oldMsg);

  const newMsg: StoredMessage = {
    id: "new1",
    userId: testUserId,
    channelType: "webhook",
    channelId: "ch1",
    from: "test",
    content: "new message",
    timestamp: new Date().toISOString(),
  };
  await addMessage(testUserId, newMsg);

  expect((await getMessages(testUserId)).length).toBe(2);

  const removed = cleanupExpiredMessages();
  expect(removed).toBeGreaterThanOrEqual(1);

  const remaining = await getMessages(testUserId);
  expect(remaining.length).toBe(1);
  expect(remaining[0].id).toBe("new1");

  await clearMessages(testUserId);
});

test("Message expiry cleanup keeps recent messages", async () => {
  const testUserId = "expiry-test-user-2";
  await clearMessages(testUserId);

  const msg: StoredMessage = {
    id: "recent1",
    userId: testUserId,
    channelType: "webhook",
    channelId: "ch1",
    from: "test",
    content: "recent message",
    timestamp: new Date().toISOString(),
  };
  await addMessage(testUserId, msg);

  cleanupExpiredMessages();
  const remaining = await getMessages(testUserId);
  expect(remaining.length).toBe(1);

  await clearMessages(testUserId);
});
