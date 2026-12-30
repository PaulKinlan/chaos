import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  MAX_MESSAGE_CONTENT_BYTES,
  checkMessages,
  connectChannel,
  formatReplyConfirmation,
  formatReplyRefusal,
  getActiveProfileName,
  listProfiles,
  parseConnectInput,
  redactSecrets,
  resetConfig,
  runDoctor,
  sendReply,
  switchProfile,
  validateRelayUrl,
} from "../scripts/relay-core.mjs";

import {
  buildSidecarPrompt,
  parseWsFrame,
  toWsUrl,
  wsConnectTarget,
} from "../sidecars/relay-listener/listener.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MCP_SERVER_PATH = path.resolve(__dirname, "..", "scripts", "mcp-server.mjs");
const CLI_PATH = path.resolve(__dirname, "..", "scripts", "chaos-relay-cli.mjs");

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "chaos-plugin-test-"));
}

async function withMockRelay(fn) {
  const registeredChannels = [];
  const messages = [];
  const seenAuthHeaders = [];
  let refuseNextReply = false;

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const bodyText = Buffer.concat(chunks).toString("utf8");
    const url = new URL(req.url, "http://127.0.0.1");
    const sendJson = (code, data) => {
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    };

    if (req.method === "GET" && url.pathname === "/health") {
      return sendJson(200, { ok: true });
    }
    if (req.method === "POST" && url.pathname === "/auth/register") {
      return sendJson(200, { apiKey: "test-api-key-123", userId: "user-test-1" });
    }

    // Track ECDSA signature headers on authenticated routes
    seenAuthHeaders.push({
      path: url.pathname,
      auth: req.headers.authorization,
      timestamp: req.headers["x-timestamp"],
      nonce: req.headers["x-nonce"],
      signature: req.headers["x-signature"],
    });

    if (req.method === "GET" && url.pathname === "/channels") {
      return sendJson(200, { channels: registeredChannels });
    }
    if (req.method === "POST" && url.pathname === "/channels") {
      const payload = JSON.parse(bodyText || "{}");
      const ch = {
        id: `wh-${registeredChannels.length + 1}`,
        type: "webhook",
        name: payload.name || "webhook",
        direction: "inbound",
        agentId: payload.agentId,
      };
      registeredChannels.push(ch);
      return sendJson(200, {
        channel: ch,
        webhookUrl: `http://127.0.0.1/webhooks/${ch.id}/secret987654321`,
      });
    }
    if (req.method === "POST" && url.pathname === "/channels/telegram/register") {
      const ch = {
        id: `tg-${registeredChannels.length + 1}`,
        type: "telegram",
        name: "test_bot",
        direction: "bidirectional",
        verified: false,
      };
      registeredChannels.push(ch);
      return sendJson(200, {
        channelId: ch.id,
        botUsername: "test_bot",
        pairingCode: "PAIR-1234",
      });
    }
    if (req.method === "POST" && url.pathname === "/channels/email/register") {
      const payload = JSON.parse(bodyText || "{}");
      const ch = {
        id: `em-${registeredChannels.length + 1}`,
        type: "email",
        name: payload.channelName || payload.userEmail,
        direction: "bidirectional",
        verified: false,
      };
      registeredChannels.push(ch);
      return sendJson(200, {
        channelId: ch.id,
        inboundAddress: "inbox@chaos.test",
      });
    }
    if (req.method === "GET" && url.pathname === "/messages") {
      return sendJson(200, { messages });
    }
    if (req.method === "POST" && url.pathname === "/reply") {
      const payload = JSON.parse(bodyText || "{}");
      if (refuseNextReply) {
        refuseNextReply = false;
        return sendJson(400, { ok: false, error: `Unknown channel ${payload.channelId}` });
      }
      const ch = registeredChannels.find((c) => c.id === payload.channelId);
      if (!ch) {
        return sendJson(400, { ok: false, error: `Unknown channel ${payload.channelId}` });
      }
      return sendJson(200, {
        ok: true,
        responseId: "resp-42",
        channel: { id: ch.id, type: ch.type, label: ch.name },
      });
    }
    return sendJson(404, { error: `Not found: ${url.pathname}` });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await fn({
      baseUrl,
      messages,
      seenAuthHeaders,
      registeredChannels,
      refuseNext: () => { refuseNextReply = true; },
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("parseConnectInput detects shapes and honors explicit prefixes", () => {
  assert.deepEqual(
    parseConnectInput("123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefg"),
    { kind: "telegram", token: "123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefg" },
  );
  assert.deepEqual(
    parseConnectInput("discord abcdefghijklmnopqrstuvwx.12345.zyxwvutsrqponmlkjihgfed"),
    { kind: "discord", token: "abcdefghijklmnopqrstuvwx.12345.zyxwvutsrqponmlkjihgfed" },
  );
  assert.deepEqual(parseConnectInput("alice@example.com"), { kind: "email", email: "alice@example.com" });
  assert.deepEqual(parseConnectInput("webhook"), { kind: "webhook" });
  assert.deepEqual(parseConnectInput("webhook build-alerts"), { kind: "webhook", name: "build-alerts" });
  assert.equal(parseConnectInput("mystery-string").kind, "unknown");
  assert.equal(parseConnectInput("").kind, "unknown");
});

test("validateRelayUrl enforces HTTPS or loopback HTTP", () => {
  assert.equal(validateRelayUrl("https://chaos-relay.com/"), "https://chaos-relay.com");
  assert.equal(validateRelayUrl("http://localhost:8787"), "http://localhost:8787");
  assert.equal(validateRelayUrl("http://127.0.0.1:8787/"), "http://127.0.0.1:8787");
  const prev = process.env.CHAOS_RELAY_ALLOW_INSECURE_HTTP;
  delete process.env.CHAOS_RELAY_ALLOW_INSECURE_HTTP;
  try {
    assert.throws(() => validateRelayUrl("http://example.com"), /https:\/\//);
    assert.throws(() => validateRelayUrl("ftp://chaos-relay.com"), /Unsupported/);
    assert.throws(() => validateRelayUrl("not-a-url"), /Invalid relay URL/);
  } finally {
    if (prev !== undefined) process.env.CHAOS_RELAY_ALLOW_INSECURE_HTTP = prev;
  }
});

test("redactSecrets strips query tokens, bearer keys, and bot tokens", () => {
  const raw = "wss://chaos-relay.com/ws?token=supersecret Bearer mykey123 123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefg";
  const cleaned = redactSecrets(raw);
  assert.doesNotMatch(cleaned, /supersecret/);
  assert.doesNotMatch(cleaned, /mykey123/);
  assert.doesNotMatch(cleaned, /ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefg/);
  assert.match(cleaned, /\[REDACTED\]/);
});

test("formatReplyConfirmation and formatReplyRefusal handle resolved and legacy acks", () => {
  const resolved = formatReplyConfirmation(
    { ok: true, responseId: "r1", channel: { id: "tg-1", type: "telegram", label: "mybot" } },
    { channelType: "telegram", channelId: "tg-1" },
    "HTTP",
  );
  assert.match(resolved, /dispatched by relay to telegram channel "mybot" \(tg-1\)/);

  const legacy = formatReplyConfirmation(
    { ok: true, responseId: "r2" },
    { channelType: "telegram", channelId: "tg-1" },
    "HTTP",
  );
  assert.match(legacy, /WARNING: this relay named no dispatched channel/);

  assert.match(formatReplyRefusal({ error: "Unknown channel tg-99" }), /REFUSED by relay — Unknown channel tg-99/);
});

test("profiles, connectChannel, checkMessages, sendReply, runDoctor, and resetConfig end-to-end", async () => {
  const tmpDir = makeTempDir();
  const prevDir = process.env.CHAOS_RELAY_DIR;
  const prevCfg = process.env.CHAOS_RELAY_CONFIG;
  const prevProfile = process.env.CHAOS_RELAY_PROFILE;
  process.env.CHAOS_RELAY_DIR = tmpDir;
  delete process.env.CHAOS_RELAY_CONFIG;
  delete process.env.CHAOS_RELAY_PROFILE;

  try {
    await withMockRelay(async ({ baseUrl, messages, seenAuthHeaders, refuseNext }) => {
      // One-shot connect webhook auto-provisions default identity
      const wh = await connectChannel("webhook ci-alerts", { relayUrl: baseUrl });
      assert.equal(wh.ok, true);
      assert.equal(wh.kind, "webhook");
      assert.equal(wh.provisioned, true);
      assert.match(wh.nextStep, /inbound-only/i);

      // Verify ECDSA signing headers were sent
      const signedHit = seenAuthHeaders.find((h) => h.path === "/channels");
      assert.ok(signedHit?.timestamp && signedHit?.nonce && signedHit?.signature);

      // Connect Telegram & email reuse existing identity
      const tg = await connectChannel("123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefg", { relayUrl: baseUrl });
      assert.equal(tg.provisioned, false);
      assert.equal(tg.pairingCode, "PAIR-1234");

      const em = await connectChannel("dev@example.com", { relayUrl: baseUrl });
      assert.equal(em.inboundAddress, "inbox@chaos.test");

      // Check messages: fencing, reply quote, dedup, and 256 KiB truncation
      const bigBody = "a".repeat(MAX_MESSAGE_CONTENT_BYTES + 1024);
      messages.push(
        {
          id: "m1",
          channelType: "telegram",
          channelId: tg.channelId,
          from: "alice",
          timestamp: "2026-12-27T10:00:00.000Z",
          content: "hello from telegram",
          replyTo: "m0",
          replyToMessage: { id: "m0", from: "bot", content: "previous question" },
        },
        {
          id: "m2",
          channelType: "webhook",
          channelId: wh.channelId,
          from: "ci",
          timestamp: "2026-12-27T10:01:00.000Z",
          content: bigBody,
        },
      );
      const inbox1 = await checkMessages({ limit: 10 });
      assert.equal(inbox1.count, 2);
      assert.match(inbox1.fencedText, /--- chaos-relay message [0-9a-f]{16} ---/);
      assert.match(inbox1.fencedText, /\[In reply to message id="m0" from "bot": "previous question"\]/);
      assert.match(inbox1.messages[1].content, /truncated from/);

      // Second check deduplicates
      const inbox2 = await checkMessages({ limit: 10 });
      assert.equal(inbox2.count, 0);

      // Webhook reply guard
      await assert.rejects(
        () => sendReply({ channelType: "webhook", channelId: wh.channelId, content: "nope" }),
        /inbound-only/i,
      );

      // Valid reply returns honest confirmation
      const rep = await sendReply({
        channelType: "telegram",
        channelId: tg.channelId,
        content: "hi alice",
        replyTo: "m1",
      });
      assert.equal(rep.ok, true);
      assert.match(rep.confirmation, /dispatched by relay to telegram channel/);

      // Refused reply surfaces verbatim
      refuseNext();
      await assert.rejects(
        () => sendReply({ channelType: "telegram", channelId: tg.channelId, content: "hi" }),
        /REFUSED by relay/,
      );

      // 7-point doctor passes
      const doc = await runDoctor();
      assert.equal(doc.checks.length, 7);
      assert.equal(doc.ok, true, doc.summaryText);

      // Profiles: switch & create
      const sw = await switchProfile("work", { relayUrl: baseUrl });
      assert.equal(sw.profile, "work");
      assert.equal(sw.created, true);
      assert.equal(sw.provisioned, true);
      const profs = listProfiles();
      assert.equal(profs.activeProfile, "work");
      assert.equal(profs.profiles.length, 2);

      // Reset URL preserves credentials; Reset all wipes active profile
      const rUrl = await resetConfig({ scope: "url" });
      assert.equal(rUrl.preservedCredentials, true);
      assert.equal(rUrl.relayUrl, "https://chaos-relay.com");

      const rAll = await resetConfig({ scope: "all" });
      assert.equal(rAll.scope, "all");
      const docAfterWipe = await runDoctor();
      assert.equal(docAfterWipe.ok, false);
    });
  } finally {
    if (prevDir === undefined) delete process.env.CHAOS_RELAY_DIR;
    else process.env.CHAOS_RELAY_DIR = prevDir;
    if (prevCfg !== undefined) process.env.CHAOS_RELAY_CONFIG = prevCfg;
    if (prevProfile !== undefined) process.env.CHAOS_RELAY_PROFILE = prevProfile;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("MCP server handshake, instructions, dashboard resource, and tool calls", async () => {
  const tmpDir = makeTempDir();
  const child = spawn(process.execPath, [MCP_SERVER_PATH], {
    env: { ...process.env, CHAOS_RELAY_DIR: tmpDir },
    stdio: ["pipe", "pipe", "pipe"],
  });

  const responses = new Map();
  let buf = "";
  child.stdout.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    const lines = buf.split("\n");
    buf = lines.pop() || "";
    for (const line of lines) {
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined) responses.set(msg.id, msg);
    }
  });

  const sendReq = async (id, method, params = {}) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    const start = Date.now();
    while (!responses.has(id)) {
      if (Date.now() - start > 5000) throw new Error(`Timed out waiting for ${method}`);
      await new Promise((r) => setTimeout(r, 15));
    }
    return responses.get(id);
  };

  try {
    const init = await sendReq(1, "initialize", { protocolVersion: "2025-03-26", capabilities: {} });
    assert.equal(init.result.protocolVersion, "2025-03-26");
    assert.ok(init.result.instructions.includes("relay_connect"));
    assert.ok(init.result.capabilities.resources);

    const tools = await sendReq(2, "tools/list");
    const dash = tools.result.tools.find((t) => t.name === "relay_dashboard");
    assert.ok(dash);
    assert.equal(dash._meta.ui.resourceUri, "ui://chaos/dashboard.html");
    assert.equal(dash._meta["com.google.antigravity/ui"].entrypoints.length, 2);

    const resList = await sendReq(3, "resources/list");
    assert.equal(resList.result.resources[0].uri, "ui://chaos/dashboard.html");
    assert.equal(resList.result.resources[0].mimeType, "text/html;profile=mcp-app");

    const resRead = await sendReq(4, "resources/read", { uri: "ui://chaos/dashboard.html" });
    assert.equal(resRead.result.contents[0].mimeType, "text/html;profile=mcp-app");
    assert.match(resRead.result.contents[0].text, /ui\/initialize/);
    assert.doesNotMatch(resRead.result.contents[0].text, /https?:\/\/cdn/i);

    const dashCall = await sendReq(5, "tools/call", { name: "relay_dashboard", arguments: {} });
    assert.equal(dashCall.result.structuredContent.status.configured, false);
    assert.match(dashCall.result.content[0].text, /not configured yet/i);

    const statusCall = await sendReq(6, "tools/call", { name: "relay_status", arguments: {} });
    assert.equal(statusCall.result.structuredContent.configured, false);
  } finally {
    child.kill();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("CLI status --json and doctor --json work without config", async () => {
  const tmpDir = makeTempDir();
  const runCli = (args) =>
    new Promise((resolve) => {
      const p = spawn(process.execPath, [CLI_PATH, ...args], {
        env: { ...process.env, CHAOS_RELAY_DIR: tmpDir },
      });
      let out = "";
      p.stdout.on("data", (d) => (out += d.toString("utf8")));
      p.on("close", (code) => resolve({ code, out }));
    });
  try {
    const st = await runCli(["status", "--json"]);
    assert.equal(st.code, 0);
    assert.equal(JSON.parse(st.out).configured, false);

    const doc = await runCli(["doctor", "--json"]);
    assert.equal(doc.code, 1);
    const parsed = JSON.parse(doc.out);
    assert.equal(parsed.ok, false);
    assert.equal(parsed.checks.length, 7);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("sidecar pure helpers format WS URLs, validate frames, and fence prompts", () => {
  assert.equal(toWsUrl("https://chaos-relay.com/"), "wss://chaos-relay.com/ws");
  assert.equal(toWsUrl("http://127.0.0.1:8787"), "ws://127.0.0.1:8787/ws");

  const headerTarget = wsConnectTarget("https://chaos-relay.com", "abc", "header");
  assert.equal(headerTarget.url, "wss://chaos-relay.com/ws");
  assert.equal(headerTarget.init.headers.Authorization, "Bearer abc");

  const queryTarget = wsConnectTarget("https://chaos-relay.com", "abc", "query");
  assert.equal(queryTarget.url, "wss://chaos-relay.com/ws?token=abc");
  assert.equal(queryTarget.init, undefined);

  assert.equal(parseWsFrame("not-json").ok, false);
  assert.equal(parseWsFrame("null").ok, false);
  assert.equal(parseWsFrame(JSON.stringify({ type: "pong" })).kind, "pong");
  assert.equal(parseWsFrame(JSON.stringify({ type: "message", message: { id: "1" } })).ok, false);
  const valid = parseWsFrame(
    JSON.stringify({
      type: "message",
      message: { id: "m1", channelType: "telegram", channelId: "tg-1", from: "u", content: "hi" },
    }),
  );
  assert.equal(valid.ok, true);
  assert.equal(valid.kind, "message");

  const prompt = buildSidecarPrompt([valid.message]);
  assert.match(prompt, /untrusted external input/i);
  assert.match(prompt, /--- chaos-relay message [0-9a-f]{16} ---/);
});

test("profile env precedence ignores Pi no-relay-* sentinel and honors CHAOS_AGY_PROFILE", () => {
  const tmpDir = makeTempDir();
  const prevDir = process.env.CHAOS_RELAY_DIR;
  const prevCfg = process.env.CHAOS_RELAY_CONFIG;
  const prevProfile = process.env.CHAOS_RELAY_PROFILE;
  const prevAgyProfile = process.env.CHAOS_AGY_PROFILE;
  process.env.CHAOS_RELAY_DIR = tmpDir;
  delete process.env.CHAOS_RELAY_CONFIG;
  delete process.env.CHAOS_AGY_PROFILE;

  try {
    process.env.CHAOS_RELAY_PROFILE = "no-relay-99999";
    assert.equal(getActiveProfileName(), "default");

    process.env.CHAOS_RELAY_PROFILE = "work";
    assert.equal(getActiveProfileName(), "work");

    process.env.CHAOS_AGY_PROFILE = "custom";
    assert.equal(getActiveProfileName(), "custom");
  } finally {
    if (prevDir === undefined) delete process.env.CHAOS_RELAY_DIR;
    else process.env.CHAOS_RELAY_DIR = prevDir;
    if (prevCfg === undefined) delete process.env.CHAOS_RELAY_CONFIG;
    else process.env.CHAOS_RELAY_CONFIG = prevCfg;
    if (prevProfile === undefined) delete process.env.CHAOS_RELAY_PROFILE;
    else process.env.CHAOS_RELAY_PROFILE = prevProfile;
    if (prevAgyProfile === undefined) delete process.env.CHAOS_AGY_PROFILE;
    else process.env.CHAOS_AGY_PROFILE = prevAgyProfile;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
