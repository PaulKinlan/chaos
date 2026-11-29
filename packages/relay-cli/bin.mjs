#!/usr/bin/env node
// Thin launcher for running the CHAOS Cloudflare Workers relay locally via
// Wrangler (`npx chaos-relay-server`). Forwards all extra arguments to
// `wrangler dev` (or runs `wrangler deploy` when invoked with `deploy`).
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const serverDir = resolve(here, "../server");
const wranglerConfig = resolve(serverDir, "wrangler.jsonc");

const rawArgs = process.argv.slice(2);
const subcommand = rawArgs[0] === "deploy" ? "deploy" : "dev";
const passthrough = rawArgs[0] === "deploy" || rawArgs[0] === "dev"
  ? rawArgs.slice(1)
  : rawArgs;

const wranglerArgs = ["wrangler", subcommand];
if (existsSync(wranglerConfig)) {
  wranglerArgs.push("--config", wranglerConfig);
}
wranglerArgs.push(...passthrough);

const res = spawnSync("npx", wranglerArgs, {
  stdio: "inherit",
  cwd: existsSync(serverDir) ? serverDir : process.cwd(),
});

if (res.error) {
  console.error(
    `Failed to launch CHAOS relay via Wrangler: ${res.error.message}\n` +
      "Ensure Node.js 22+ and Wrangler are installed: npm install -D wrangler",
  );
  process.exit(1);
}

process.exit(res.status ?? 0);
