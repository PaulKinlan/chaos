#!/usr/bin/env node
import readline from "node:readline/promises";
import { stdin, stdout } from "node:process";
import {
  checkMessages,
  connectChannel,
  createDeviceLink,
  getStatus,
  listChannels,
  listProfiles,
  registerDiscord,
  registerEmail,
  registerTelegram,
  registerWebhook,
  resetConfig,
  runDoctor,
  sendReply,
  setupSession,
  switchProfile,
} from "./relay-core.mjs";

const rawArgs = process.argv.slice(2);
const jsonFlag = rawArgs.includes("--json");
const args = rawArgs.filter((a) => a !== "--json");
const cmd = args[0] || "";
const rest = args.slice(1);
const isTTY = Boolean(stdin.isTTY && stdout.isTTY);

function outJson(obj) {
  stdout.write(`${JSON.stringify(obj, null, 2)}\n`);
}

function getFlagValue(list, flag) {
  const idx = list.indexOf(flag);
  if (idx === -1 || idx + 1 >= list.length) return undefined;
  return list[idx + 1];
}

function printStatusHuman(st) {
  stdout.write(`CHAOS Relay (profile: ${st.profile})\n`);
  stdout.write(`  Config:   ${st.configPath}\n`);
  stdout.write(`  Relay:    ${st.relayOrigin || st.relayUrl}\n`);
  if (!st.configured) {
    stdout.write(`  State:    Not configured yet${st.error ? ` (${st.error})` : ""}\n`);
    stdout.write(`  Next:     Run "chaos-relay-cli.mjs connect <token|email|webhook>"\n`);
    return;
  }
  stdout.write(`  Identity: ${st.signed ? "ECDSA P-256 signed" : "Bearer-only"} (userId: ${st.userId || "unknown"})\n`);
  stdout.write(`  Agent ID: ${st.agentId}\n`);
  stdout.write(`  Cursor:   ${st.lastTimestamp || "none"} (${st.seenCount} seen)\n`);
  if (st.error) {
    stdout.write(`  Health:   ERROR — ${st.error}\n`);
  } else {
    stdout.write(`  Health:   OK\n`);
  }
  const chs = Array.isArray(st.channels) ? st.channels : [];
  stdout.write(`  Channels: ${chs.length}\n`);
  for (const c of chs) {
    stdout.write(`    - [${c.type}] ${c.name || "(unnamed)"} (${c.id}) · ${c.direction}\n`);
  }
}

function printChannelsHuman(res) {
  const chs = res.channels || [];
  if (chs.length === 0) {
    stdout.write("No channels registered yet. Run: chaos-relay-cli.mjs connect <token|email|webhook>\n");
    return;
  }
  for (const c of chs) {
    const v = c.verified === false ? " [unverified]" : "";
    stdout.write(`- [${c.type}] ${c.name || "(unnamed)"} (${c.id}) · ${c.direction}${v}\n`);
  }
}

function printConnectHuman(res) {
  stdout.write(`Connected ${res.kind}${res.provisioned ? " (auto-provisioned new ECDSA identity)" : ""} on profile "${res.profile}".\n`);
  if (res.channelId) stdout.write(`  Channel ID: ${res.channelId}\n`);
  if (res.botUsername) stdout.write(`  Bot:        @${String(res.botUsername).replace(/^@/, "")}\n`);
  if (res.pairingCode) stdout.write(`  Pairing:    ${res.pairingCode}\n`);
  if (res.inboundAddress) stdout.write(`  Inbound:    ${res.inboundAddress}\n`);
  if (res.webhookUrl) stdout.write(`  Webhook:    ${res.webhookUrl}\n`);
  if (res.nextStep) stdout.write(`  Next step:  ${res.nextStep}\n`);
}

function printProfilesHuman(res) {
  for (const p of res.profiles || []) {
    const mark = p.active ? "*" : " ";
    const state = p.configured ? (p.signed ? "signed" : "bearer") : "empty";
    stdout.write(`${mark} ${p.name} (${state}, ${p.relayOrigin})\n`);
  }
}

function printInboxHuman(res) {
  if (!res.count) {
    stdout.write("No new inbound messages.\n");
    return;
  }
  stdout.write(`${res.untrustedNotice}\n\n${res.fencedText}\n`);
}

function printUsage() {
  process.stderr.write(
    [
      "Usage: chaos-relay-cli.mjs [command] [options]",
      "",
      "Commands:",
      "  (none in TTY)                  Interactive setup & management wizard",
      "  connect [value] [--json]       One-shot setup + link Telegram/Discord token, email, or 'webhook [name]'",
      "  setup [--url URL] [--agent ID] [--force] [--json]",
      "  status [--json]                Show active profile, identity, health, and channels",
      "  channels [--json]              List connected channels",
      "  inbox [--all] [--limit N] [--json]   Pull inbound messages (alias: check-messages)",
      "  reply <type> <channelId> <text> [replyTo] [--json]",
      "  manage [--json]                Mint one-time browser management link (alias: device-link)",
      "  profile [name] [--json]        List profiles or switch/create a named profile",
      "  doctor [--json]                Run 7-point diagnostic checklist (exits 1 on failure)",
      "  reset [all] [--json]           Reset relay URL only, or 'reset all' for a full wipe",
      "  register-webhook [name] | register-telegram <token> | register-discord <token> | register-email <addr>",
      "",
    ].join("\n"),
  );
}

async function runInteractiveMenu() {
  const rl = readline.createInterface({ input: stdin, output: stdout });
  try {
    const st = await getStatus();
    printStatusHuman(st);
    stdout.write("\n");
    while (true) {
      stdout.write(
        [
          "Choose an action:",
          "  1) Connect channel (Telegram, Discord, email, or webhook)",
          "  2) Check inbox",
          "  3) Manage in browser (one-time link)",
          "  4) Run doctor",
          "  5) Switch or create profile",
          "  6) Quit",
        ].join("\n") + "\n",
      );
      const choice = (await rl.question("> ")).trim();
      if (choice === "1") {
        const value = (await rl.question("Paste token, email, or 'webhook [name]': ")).trim();
        if (value) printConnectHuman(await connectChannel(value));
      } else if (choice === "2") {
        printInboxHuman(await checkMessages({ limit: 20 }));
      } else if (choice === "3") {
        const link = await createDeviceLink();
        stdout.write(`Open in browser: ${link.url || link.link || JSON.stringify(link)}\n`);
      } else if (choice === "4") {
        const doc = await runDoctor();
        stdout.write(`${doc.summaryText}\n`);
      } else if (choice === "5") {
        printProfilesHuman(listProfiles());
        const name = (await rl.question("Profile name to switch to / create: ")).trim();
        if (name) {
          const sw = await switchProfile(name);
          stdout.write(`Active profile is now "${sw.profile}" (${sw.configPath}).\n`);
        }
      } else if (choice === "6" || choice.toLowerCase() === "q" || choice.toLowerCase() === "quit") {
        return;
      } else {
        stdout.write("Enter 1-6.\n");
      }
      stdout.write("\n");
    }
  } finally {
    rl.close();
  }
}

async function main() {
  if (!cmd) {
    if (isTTY && !jsonFlag) {
      await runInteractiveMenu();
      return;
    }
    const st = await getStatus();
    if (jsonFlag) outJson(st);
    else printStatusHuman(st);
    return;
  }

  switch (cmd) {
    case "connect": {
      let value = rest.join(" ").trim();
      if (!value) {
        if (!isTTY) {
          throw new Error("Usage: chaos-relay-cli.mjs connect <telegram|discord token | email | webhook [name]>");
        }
        const rl = readline.createInterface({ input: stdin, output: stdout });
        try {
          value = (await rl.question("Paste a Telegram/Discord token, email address, or 'webhook [name]': ")).trim();
        } finally {
          rl.close();
        }
      }
      const res = await connectChannel(value);
      if (jsonFlag) outJson(res);
      else printConnectHuman(res);
      return;
    }
    case "setup": {
      const force = rest.includes("--force");
      let relayUrl = getFlagValue(rest, "--url");
      let agentId = getFlagValue(rest, "--agent");
      if (isTTY && !jsonFlag && !relayUrl && !agentId && !force) {
        const rl = readline.createInterface({ input: stdin, output: stdout });
        try {
          const u = (await rl.question("Relay URL [https://chaos-relay.com]: ")).trim();
          const a = (await rl.question("Agent ID [agy]: ")).trim();
          if (u) relayUrl = u;
          if (a) agentId = a;
        } finally {
          rl.close();
        }
      }
      const res = await setupSession({ relayUrl, agentId, force });
      if (jsonFlag) outJson(res);
      else stdout.write(`Setup complete (${res.reused ? "reused" : "created"} identity on ${res.relayUrl}, profile "${res.profile}").\n`);
      return;
    }
    case "status": {
      const st = await getStatus();
      if (jsonFlag) outJson(st);
      else printStatusHuman(st);
      return;
    }
    case "channels": {
      const res = await listChannels();
      if (jsonFlag) outJson(res);
      else printChannelsHuman(res);
      return;
    }
    case "inbox":
    case "check-messages": {
      const includeSeen = rest.includes("--all");
      const limitStr = getFlagValue(rest, "--limit");
      const limit = limitStr ? Number(limitStr) : 20;
      const res = await checkMessages({ includeSeen, limit });
      if (jsonFlag) outJson(res);
      else printInboxHuman(res);
      return;
    }
    case "reply": {
      const [channelType, channelId, content, replyTo] = rest;
      const res = await sendReply({ channelType, channelId, content, replyTo });
      if (jsonFlag) outJson(res);
      else stdout.write(`${res.confirmation}\n`);
      return;
    }
    case "manage":
    case "device-link": {
      const res = await createDeviceLink();
      if (jsonFlag) outJson(res);
      else stdout.write(`${res.url || res.link || JSON.stringify(res, null, 2)}\n`);
      return;
    }
    case "profile": {
      if (!rest[0]) {
        const res = listProfiles();
        if (jsonFlag) outJson(res);
        else printProfilesHuman(res);
        return;
      }
      const res = await switchProfile(rest[0]);
      if (jsonFlag) outJson(res);
      else stdout.write(`Active profile: "${res.profile}" (${res.configPath})${res.provisioned ? " [provisioned]" : ""}\n`);
      return;
    }
    case "doctor": {
      const doc = await runDoctor();
      if (jsonFlag) outJson(doc);
      else stdout.write(`${doc.summaryText}\n`);
      if (!doc.ok) process.exitCode = 1;
      return;
    }
    case "reset": {
      const scope = rest[0] === "all" || rest.includes("--all") ? "all" : "url";
      const res = await resetConfig({ scope });
      if (jsonFlag) outJson(res);
      else stdout.write(`Reset complete (scope: ${res.scope}).${res.nextStep ? ` ${res.nextStep}` : ""}\n`);
      return;
    }
    case "register-webhook":
      outJson(await registerWebhook({ name: rest[0] || "agy-webhook" }));
      return;
    case "register-telegram":
      outJson(await registerTelegram({ botToken: rest[0], agentId: rest[1] }));
      return;
    case "register-discord":
      outJson(await registerDiscord({ botToken: rest[0], agentId: rest[1] }));
      return;
    case "register-email":
      outJson(await registerEmail({ userEmail: rest[0], agentId: rest[1], channelName: rest[2] }));
      return;
    case "help":
    case "--help":
    case "-h":
      printUsage();
      return;
    default:
      printUsage();
      process.exit(1);
  }
}

main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
