import { SELF } from "cloudflare:test";

export interface TestCredentials {
  userId: string;
  apiKey: string;
  privateKey: CryptoKey;
  publicKey: CryptoKey;
  publicKeyJwk: JsonWebKey;
}

const ALGORITHM = { name: "ECDSA", namedCurve: "P-256" } as const;
const SIGN_ALGORITHM = { name: "ECDSA", hash: "SHA-256" } as const;

export async function generateTestKeyPair() {
  const kp = (await crypto.subtle.generateKey(ALGORITHM, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const publicKeyJwk = (await crypto.subtle.exportKey(
    "jwk",
    kp.publicKey,
  )) as JsonWebKey;
  return {
    privateKey: kp.privateKey,
    publicKey: kp.publicKey,
    publicKeyJwk,
  };
}

export async function hashBodyHex(body: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(body),
  );
  return Array.from(
    new Uint8Array(digest),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
}

export async function signRelayRequest(
  privateKey: CryptoKey,
  timestamp: string,
  nonce: string,
  path: string,
  bodyHash: string,
): Promise<string> {
  const payload = `${timestamp}|${nonce}|${path}|${bodyHash}`;
  const sig = await crypto.subtle.sign(
    SIGN_ALGORITHM,
    privateKey,
    new TextEncoder().encode(payload),
  );
  return btoa(String.fromCharCode(...new Uint8Array(sig)));
}

export async function registerSignedSession(): Promise<TestCredentials> {
  const kp = await generateTestKeyPair();
  const resp = await SELF.fetch("https://relay.test/auth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ publicKey: kp.publicKeyJwk }),
  });
  if (!resp.ok) {
    throw new Error(`Register failed: ${resp.status} ${await resp.text()}`);
  }
  const data = await resp.json() as { userId: string; apiKey: string };
  return {
    userId: data.userId,
    apiKey: data.apiKey,
    ...kp,
  };
}

export async function registerLegacySession(): Promise<{
  userId: string;
  apiKey: string;
}> {
  const resp = await SELF.fetch("https://relay.test/auth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  if (!resp.ok) {
    throw new Error(`Legacy register failed: ${resp.status}`);
  }
  return resp.json() as Promise<{ userId: string; apiKey: string }>;
}

export async function signedFetch(
  pathOrUrl: string,
  options: RequestInit & { body?: string | null },
  creds: TestCredentials,
): Promise<Response> {
  const url = pathOrUrl.startsWith("http")
    ? pathOrUrl
    : `https://relay.test${pathOrUrl}`;
  const parsed = new URL(url);
  const timestamp = new Date().toISOString();
  const nonce = crypto.randomUUID();
  const bodyText = options.body ?? "";
  const bodyHash = await hashBodyHex(bodyText);
  const signature = await signRelayRequest(
    creds.privateKey,
    timestamp,
    nonce,
    parsed.pathname,
    bodyHash,
  );

  const headers = new Headers(options.headers);
  headers.set("Authorization", `Bearer ${creds.apiKey}`);
  headers.set("X-Timestamp", timestamp);
  headers.set("X-Nonce", nonce);
  headers.set("X-Signature", signature);
  if (options.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  return SELF.fetch(url, { ...options, headers });
}
