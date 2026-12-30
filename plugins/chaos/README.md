# CHAOS Relay (`chaos`)

Zero-dependency multi-client plugin connecting AI agents to a [CHAOS](https://github.com/PaulKinlan/chaos) relay server (`https://chaos-relay.com`) for **Telegram**, **Discord**, **email**, and inbound **webhooks** — with ECDSA P-256 signing, profiles, diagnostics, an interactive CLI wizard, an Antigravity App **MCP App** dashboard, and an optional App **WebSocket push sidecar**.

## Slash Commands & Skills

| Command | Skill | Purpose |
| --- | --- | --- |
| `/chaos:connect` | `skills/connect/SKILL.md` | One-shot setup & channel linking (paste a Telegram/Discord token, email, or `webhook [name]`). |
| `/chaos:inbox` | `skills/inbox/SKILL.md` | Pull inbound messages (CSPRNG-fenced untrusted data) and reply safely. |
| `/chaos:manage` | `skills/manage/SKILL.md` | Open the interactive dashboard, inspect status/channels, switch profiles, or mint a browser management link. |
| `/chaos:doctor` | `skills/doctor/SKILL.md` | Run the 7-point diagnostic checklist and guided recovery (`reset url` / `reset all`). |

MCP server key: **`relay`** (namespaced as `chaos_relay` in Antigravity).

## Install

### Antigravity (`agy`)

```bash
agy plugin install https://github.com/PaulKinlan/chaos/tree/main/plugins/chaos
```

Uses `.antigravity-plugin/plugin.json` + `mcp_config.json` (`${PLUGIN_ROOT}`), plus `sidecars/relay-listener/` (App only) and the `ui://chaos/dashboard.html` MCP App panel (App only; CLI receives clean plain text).

### Codex (Agent Plugins 1.0.0)

Uses `plugins/chaos/plugin.json` + `plugins/chaos/mcp.json` (`https://agent-plugins.org/schemas/1.0.0/`).

### Claude Code

```text
/plugin marketplace add PaulKinlan/chaos
/plugin install chaos@chaos
```

Uses `.claude-plugin/plugin.json` + `.mcp.json` (`${CLAUDE_PLUGIN_ROOT}`).

### Standalone CLI Wizard

```bash
# Interactive wizard (TTY)
node plugins/chaos/scripts/chaos-relay-cli.mjs

# One-shot scripting (--json supported on status/doctor/connect/inbox/channels/profile/reset)
node plugins/chaos/scripts/chaos-relay-cli.mjs connect webhook build-alerts
node plugins/chaos/scripts/chaos-relay-cli.mjs inbox
node plugins/chaos/scripts/chaos-relay-cli.mjs doctor
```

## Components

- `scripts/relay-core.mjs` — Zero-dependency ECDSA P-256 (`ES256`) signing, profiles (`~/.config/chaos-relay/agy.json` + `agy.<profile>.json`), one-shot `connectChannel`, 7-point `runDoctor`, `resetConfig`, honest reply confirmations/refusals, CSPRNG message fencing, and 256 KiB truncation.
- `scripts/mcp-server.mjs` — Stdio MCP server (`2025-03-26` / `2024-11-05`) with `instructions`, `relay_dashboard` (MCP App), `relay_connect`, `relay_check_messages`, `relay_reply`, `relay_status`, `relay_doctor`, `relay_reset`, `relay_device_link`, `relay_list_profiles`, `relay_switch_profile`, plus explicit `relay_setup` / `relay_register_*` tools.
- `scripts/ui/dashboard.html` — Strictly offline single-file MCP App dashboard (`io.modelcontextprotocol/ui`, zero external CDNs, safe `textContent` rendering for untrusted messages).
- `scripts/chaos-relay-cli.mjs` — Interactive wizard and scriptable CLI (`--json`).
- `sidecars/relay-listener/` — Antigravity App WebSocket push listener (30s ping, exponential backoff, 120s safety poll, invokes `agentapi new-conversation -- <prompt>` via `execFile`, no pre-approved agent permissions).

## Security Model

- **HTTPS or loopback only** (`CHAOS_RELAY_ALLOW_INSECURE_HTTP=1` opt-in for plaintext LAN relays).
- **Owner-only credentials (`0600`)** stored under `~/.config/chaos-relay/` (override dir with `CHAOS_RELAY_DIR`, file with `CHAOS_RELAY_CONFIG`, or profile with `CHAOS_RELAY_PROFILE`).
- **Untrusted inbound fencing**: every batch uses a per-batch random token (`--- chaos-relay message <token> ---`); bodies over 256 KiB are truncated with a visible marker.
- **No secret leakage**: URL query tokens, Bearer tokens, and webhook secrets are redacted from logs and errors.
- **Zero pre-approved sidecar permissions**: inbound push messages cannot inherit pre-approved shell/write grants.
- **Webhooks are inbound-only**: `relay_reply` rejects `webhook` channels before hitting the network.
