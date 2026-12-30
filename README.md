# CHAOS — Chrome Agent OS

Multiple personal AI agents that live in your browser, learn about you, and act on your behalf — connected to the outside world through a Cloudflare Workers relay server (`https://chaos-relay.com`).

Built on concepts from [emaila.gent](https://github.com/PaulKinlan/emaila.gent) (multi-agent learning system), [co-do](https://github.com/PaulKinlan/co-do) (sandboxed tool execution), [NotebookLM-Chrome](https://github.com/PaulKinlan/NotebookLM-Chrome) (content extraction and safe rendering), and [infinatron.com](https://infinatron.com).

---

## Architecture

```text
  External Channels & MCP Clients
  (Telegram · Discord · Email on chaos-relay.email · Webhooks · MCP)
                             │
                             ▼
  ┌──────────────────────────────────────────────────────────────────┐
  │  Cloudflare Workers Relay  (packages/server · chaos-relay.com)   │
  │                                                                  │
  │  • Edge Worker: HTTP router, CORS fast-path, Email Routing MIME  │
  │  • ChaosRelayDO: Durable Object SQLite KV + WS Hibernation       │
  │  • Cloudflare R2 (chaos-attachments): bounded email attachments  │
  │  • Cloudflare Email Sending (EMAIL): verification & replies      │
  │  • ECDSA P-256 request signing + AES-256-GCM token encryption    │
  └──────────────────────────┬───────────────────────────────────────┘
                             │  WebSocket (hibernatable) + HTTPS polling
                             ▼
  ┌──────────────────────────────────────────────────────────────────┐
  │  CHAOS Clients                                                   │
  │  • Chrome Extension (packages/extension) — Lit UI, 69+ tools     │
  │  • Terminal UI (packages/tui) — Ink + React CLI client           │
  │  • Agent SDK (packages/sdk) — embeddable multi-agent runtime     │
  └──────────────────────────────────────────────────────────────────┘
```

See [docs/architecture.md](docs/architecture.md) for the full technical architecture and [docs/prd.md](docs/prd.md) for product requirements.

---

## Monorepo Packages

This repository is an npm workspaces monorepo (`Node.js 22+`):

| Package | Path | Description |
|---------|------|-------------|
| `@chaos/extension` | [`packages/extension`](packages/extension) | Manifest V3 Chrome extension built with Vite, Lit Web Components, Preact Signals, OPFS memory, and 69+ tools. |
| `@chaos/server` | [`packages/server`](packages/server) | Cloudflare Workers relay server (`ChaosRelayDO` SQLite + WebSocket Hibernation, R2 attachments, Cloudflare Email Routing/Sending, MCP server, `/app` & `/admin` UIs). See [`packages/server/README.md`](packages/server/README.md). |
| `@chaos/shared` | [`packages/shared`](packages/shared) | Shared TypeScript protocol and domain types (`ChannelConfig`, `ChannelMessage`, `ChannelResponse`, skills, etc.) used across clients and server. |
| `@chaos/sdk` | [`packages/sdk`](packages/sdk) | Standalone runtime-agnostic CHAOS agent SDK (`agent-do` loop, stores, relay connections, services). |
| `chaos-relay-server` | [`packages/relay-cli`](packages/relay-cli) | Thin `npx` launcher for running or deploying the Cloudflare Workers relay via Wrangler. |
| `@chaos/tui` | [`packages/tui`](packages/tui) | Terminal UI client built with Ink and React (`npm run tui`), with relay channel management and local tools. |
| `@chaos/web` | [`packages/web`](packages/web) | Public web frontend package. |
| `@chaos/demo-cli` | [`packages/demo-cli`](packages/demo-cli) | Example CLI consumer of `@chaos/sdk`. |
| `@chaos/demo-web` | [`packages/demo-web`](packages/demo-web) | Example Vite web consumer of `@chaos/sdk`. |
| **Agent Plugin** | [`plugins/chaos`](plugins/chaos) | Multi-client plugin for **Antigravity**, **Claude Code**, and **Codex** (`/chaos:connect`, `/chaos:inbox`, `/chaos:manage`, `/chaos:doctor`). |

---

## Coding Agent Plugin (`plugins/chaos`)

Connect AI coding agents directly to `https://chaos-relay.com` (Telegram, Discord, email, and inbound webhooks) with zero dependencies:

- **Antigravity (`agy`):** `agy plugin install https://github.com/PaulKinlan/chaos/tree/main/plugins/chaos`
- **Claude Code:** `/plugin marketplace add PaulKinlan/chaos` then `/plugin install chaos@chaos`
- **Codex (Agent Plugins 1.0.0):** load `plugins/chaos` (`plugin.json` + `mcp.json`)
- **Pi:** `pi install pi-chaos-relay` (standalone native extension in [PaulKinlan/pi-chaos-relay](https://github.com/PaulKinlan/pi-chaos-relay))

Commands: `/chaos:connect`, `/chaos:inbox`, `/chaos:manage`, `/chaos:doctor`. See [`plugins/chaos/README.md`](plugins/chaos/README.md) for the MCP App dashboard, App WebSocket sidecar, and security model.

---

## Key Features

### Browser Agents (`packages/extension`)
- **Master & sub-agent model** — create, assign, discover, and manage specialized agents (master, researcher, coder, writer, planner, reviewer)
- **Self-evolving personality** — agents update their own `CLAUDE.md` memory files in OPFS as they learn about you
- **69+ built-in tools** — Chrome APIs (31), OPFS file operations (11), inter-agent & external communication (10), WASM (7), master orchestration (5), hooks (3), web extraction (2), plus provider search grounding
- **Multi-column TweetDeck chat** — side-by-side streaming conversations with collapsible tool progress, `@tab` / `@bookmark` / `@history` / `@agent` mentions, prompt refinement, and voice input (`Ctrl+Shift+U`)
- **Event hooks & schedules** — 14 Chrome trigger types (bookmarks, tabs, downloads, history, idle, omnibox, reading list, windows, context menus, startup) plus alarm-based scheduled tasks
- **Safe rendering** — untrusted HTML, markdown, and artifacts render inside a double-iframe sandbox (`createSecureViewer`)
- **Multi-provider LLM support** — Anthropic Claude, Google Gemini, OpenAI, and OpenRouter

### Cloudflare Workers Relay (`packages/server`)
- **Durable Object SQLite (`ChaosRelayDO`)** — strongly consistent KV persistence for sessions, channels, messages (24-hour TTL with alarm purging), responses, admin sessions, and atomic exactly-once delivery claims
- **WebSocket Hibernation** — global edge persistent WebSockets with zero-wake `{"type":"ping"}` → `{"type":"pong"}` auto-responses, 5-minute reconnect replay, and per-user connection caps
- **External Channels** — Generic Webhooks, Telegram bots (with fail-closed pairing codes), Discord bots, and bidirectional Email via **Cloudflare Email Routing** (`postal-mime`) and **Cloudflare Email Sending** on `chaos-relay.email`
- **Bounded Attachments via R2** — inbound email attachments stored in Cloudflare R2 (`chaos-attachments`, up to 3 files × 5 MiB) and retrieved only through ECDSA-signed, user/message-scoped endpoints
- **MCP Bridge** — Streamable HTTP JSON-RPC endpoint (`/mcp/:agentId`) letting external MCP clients invoke your browser agents
- **Web UIs built in** — Landing page & live E2E self-test console (`/`), passwordless device-link per-user channel manager (`/app`), and operator admin dashboard + SQLite KV browser (`/admin`)
- **Cryptographic Security** — ECDSA P-256 request signing (`X-Timestamp`, `X-Nonce`, `X-Signature`), replay protection, PBKDF2 + AES-256-GCM bot-token encryption at rest, and fail-closed reply channel validation

---

## Getting Started

### Prerequisites
- **Node.js 22+** and npm 10+
- **Google Chrome** (for the extension)
- A **Cloudflare account** (optional — only needed to deploy your own relay server)

### 1. Install Dependencies

```bash
git clone https://github.com/PaulKinlan/chaos.git
cd chaos
npm ci
```

### 2. Build and Load the Chrome Extension

```bash
npm run build
```

1. Open `chrome://extensions` in Chrome
2. Enable **Developer mode**
3. Click **Load unpacked** and select `packages/extension/dist/`
4. Open CHAOS via the extension icon or `Ctrl+Shift+C`

For hot-reload extension development:

```bash
npm run dev
```

### 3. Run the Terminal UI (Optional)

```bash
npm run tui
```

### 4. Run the Relay Server Locally (Cloudflare Workers via Wrangler)

Create `packages/server/.dev.vars` (gitignored):

```dotenv
CHAOS_ADMIN_KEY=local-admin-secret
CHAOS_ENCRYPTION_KEY=local-dev-encryption-key
```

Start the local `workerd` runtime on `http://localhost:8787`:

```bash
cd packages/server
npm run dev
```

Verify health:

```bash
curl http://localhost:8787/health
```

Open `http://localhost:8787/` for the interactive self-test console or `http://localhost:8787/admin` for the operator dashboard.

---

## Relay Secrets & Deployment

Production runs on Cloudflare Workers (`chaos-relay.com`, `*.chaos-relay.com`, and `chaos-relay.email`). To deploy your own instance:

```bash
cd packages/server

# 1. Authenticate Wrangler and create the R2 bucket for email attachments
npx wrangler login
npx wrangler r2 bucket create chaos-attachments

# 2. Configure required secrets (never commit secrets)
npx wrangler secret put CHAOS_ENCRYPTION_KEY   # e.g. output of: openssl rand -hex 32
npx wrangler secret put CHAOS_ADMIN_KEY        # strong admin dashboard password

# 3. Deploy Worker + ChaosRelayDO SQLite migration + routes
npm run deploy
```

See [`packages/server/README.md`](packages/server/README.md) and [`docs/relay-self-hosting.md`](docs/relay-self-hosting.md) for full instructions on custom domains, Cloudflare Email Routing & Email Sending setup, optional Resend fallback, and Docker self-hosting.

---

## Testing & Verification

### Full Workspace

```bash
npm run typecheck    # TypeScript strict check across all workspace packages
npm test             # Run all package test suites (extension, sdk, demo-cli, server unit + workerd)
npm run test:plugin  # Run zero-dependency unit & MCP integration tests for plugins/chaos
npm run build        # Build SDK, extension, demo-cli, demo-web, and tui
```

### Relay Server Test Suites (`packages/server`)

The relay server has three Vitest test layers:

```bash
cd packages/server

# 1. Fast unit & in-process router tests (Node + Vitest)
npm run test:unit

# 2. Cloudflare Workers / Durable Object SQLite / R2 / Email tests (@cloudflare/vitest-pool-workers)
npm run test:workers

# 3. Live protocol conformance suite (HTTP, ECDSA signing, WebSockets, /app, attachments)
RELAY_URL=http://localhost:8787 npm run test:conformance
# Or verify against production:
RELAY_URL=https://chaos-relay.com npm run test:conformance
```

### Extension E2E Tests

```bash
npm run build:extension
npm run test:e2e --workspace=packages/extension
```

---

## Documentation

- [Relay Server Guide](packages/server/README.md) — Cloudflare Workers architecture, secrets, bindings, API, and deployment
- [Architecture Overview](docs/architecture.md) — system design and data flow
- [Product Requirements](docs/prd.md) — features and product model
- [Channels Deep Dive](docs/channels.md) — webhooks, Telegram, Discord, email, and delivery paths
- [Relay API Reference](docs/api.md) & [Protocol Spec](docs/relay-api-spec.md) & [OpenAPI 3.1](docs/relay-openapi.yaml)
- [Self-Hosting Guide](docs/relay-self-hosting.md) — Cloudflare Workers, Docker, and reverse proxy setup
- [MCP Client Setup](docs/mcp-client-setup.md) — connecting Claude Desktop / MCP clients to CHAOS agents
- [Security Model](docs/security.md) — ECDSA signing, sandboxing, encryption, and fail-closed defaults
- [Contributing](CONTRIBUTING.md) · [Development Guidelines](CLAUDE.md) · [Releasing](RELEASING.md)

---

## License

Apache 2.0 — see [LICENSE](LICENSE).
