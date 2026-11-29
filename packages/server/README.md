# CHAOS Relay Server (`@chaos/server`)

Cloudflare Workers relay server bridging external communication channels (**Telegram**, **Discord**, **Email**, **Webhooks**, and **MCP**) to CHAOS clients (Chrome extension, TUI, SDK).

- **Production:** `https://chaos-relay.com` (and wildcard `*.chaos-relay.com`)
- **Email domain:** `chaos-relay.email` (Cloudflare Email Routing + Cloudflare Email Sending)
- **Runtime:** Cloudflare Workers (`workerd`) + SQLite-backed Durable Object (`ChaosRelayDO`) + Cloudflare R2 (`chaos-attachments`)

---

## Architecture

```text
                       ┌──────────────────────────────────────────┐
  HTTP / WebSocket ───▶│  Edge Worker (src/worker.ts)             │
                       │  • Fast-path CORS OPTIONS & /favicon.ico │
  Inbound SMTP/MIME ──▶│  • email() handler via postal-mime       │
  (chaos-relay.email)  │    (extracts headers + bounded files)    │
                       └────────────────────┬─────────────────────┘
                                            │ Stub fetch / RPC
                                            ▼
                       ┌──────────────────────────────────────────┐
                       │  ChaosRelayDO (src/do.ts)                │
                       │  • SQLite KV (SqliteKvAdapter, 64 KiB)   │
                       │  • WebSocket Hibernation API             │
                       │    - Edge auto ping/pong (zero wake)     │
                       │    - Atomic per-message delivery claim   │
                       │    - 5-min reconnect replay & conn cap   │
                       │  • DO Alarm TTL expiration sweeper       │
                       │  • Router (src/router.ts) + Channels     │
                       └──────────┬──────────────────┬────────────┘
                                  │                  │
                                  ▼                  ▼
                       ┌──────────────────┐  ┌────────────────────┐
                       │  Cloudflare R2   │  │  Cloudflare EMAIL  │
                       │ chaos-attachments│  │  (send_email)      │
                       │ (<=3 x 5 MiB)    │  │  verification +    │
                       │                  │  │  threaded replies  │
                       └──────────────────┘  └────────────────────┘
```

### Core Guarantees
- **Single-writer durability:** `SqliteKvAdapter` (`src/kv-sqlite.ts`) implements tuple-keyed `get`, `set`, `delete`, ordered prefix/range `list`, TTL expiration, and `transactionSync` atomic check-and-set directly on Durable Object SQLite.
- **Exactly-once WebSocket delivery:** When multiple clients share the same identity, `claimDelivery` / `claimDeliverySync` atomically claims `(userId, messageId)` so only one connected client executes a message.
- **Fail-closed replies (`journal-xk4` guard):** `POST /reply` and WebSocket `reply` frames refuse unknown `channelId`s or `channelType` mismatches by name before storing or dispatching anything, and return the resolved `channel: { id, type, label }` on success.
- **Bounded attachments:** Inbound email attachments received via Cloudflare Email Routing are stored in R2 (`chaos-attachments`, capped at 3 attachments × 5 MiB each) and served only via ECDSA-signed, user- and message-scoped downloads (`GET /messages/:messageId/attachments/:attachmentId`). Outbound reply attachments are pass-through only and never persisted.

---

## Bindings, Environment Variables & Secrets

Infrastructure bindings are declared in [`wrangler.jsonc`](wrangler.jsonc). Secrets are stored in Cloudflare Secrets (`npx wrangler secret put ...`) or locally in gitignored `.dev.vars`.

### Cloudflare Bindings (`wrangler.jsonc`)

| Binding | Resource | Purpose |
|---------|----------|---------|
| `CHAOS_RELAY` | Durable Object (`ChaosRelayDO`, SQLite migration `v1`) | Primary state store, WebSocket Hibernation, alarm TTL cleanup |
| `CHAOS_ATTACHMENTS` | R2 Bucket (`chaos-attachments`) | Bounded storage for inbound Cloudflare Email Routing attachments |
| `EMAIL` | Cloudflare `send_email` binding | Outbound email verification links and threaded agent replies |

### Secrets & Environment Variables

| Variable | Type | Required | Default | Description |
|----------|------|----------|---------|-------------|
| `CHAOS_ENCRYPTION_KEY` | Secret | **Yes (prod)** | random dev key | PBKDF2 seed deriving an AES-256-GCM key to encrypt Telegram/Discord bot tokens at rest in SQLite. Generate with `openssl rand -hex 32`. |
| `CHAOS_ADMIN_KEY` | Secret | **Yes (prod)** | — | Admin dashboard password (`/admin`). If unset, `/admin/*` returns `503`. |
| `CHAOS_EMAIL_DOMAIN` | Var | For email | `chaos-relay.email` | Domain for generated inbound email addresses (`<name>-<suffix>@<domain>`). |
| `CHAOS_PUBLIC_URL` | Var | No | request origin | Optional public base URL override for webhook/verify links. |
| `RESEND_API_KEY` | Secret | Optional fallback | — | Resend API key used only when the Cloudflare `EMAIL` binding is unavailable, or for Resend webhook attachment lookup. |
| `RESEND_WEBHOOK_SECRET` | Secret | Optional fallback | — | Svix signing secret (`whsec_...`) verifying `POST /email/inbound` Resend webhooks. |
| `WS_MAX_CONN_PER_USER` | Var | No | `5` | Maximum concurrent WebSockets per user (oldest evicted with close code `4001`). |
| `KV_TIMEOUT_MS` | Var | No | `5000` | Hard timeout per instrumented KV operation. |
| `KV_SLOW_MS` | Var | No | `1000` | Threshold (ms) for slow-KV warning logs. |
| `LOG_LEVEL` | Var | No | `info` | `debug`, `info`, `warn`, or `error`. |
| `LOG_FORMAT` | Var | No | `json` | `json` (structured, ideal for Workers Logs) or `pretty`. |

---

## Local Development

Prerequisites: **Node.js 22+** and dependencies installed from the repo root (`npm ci`).

```bash
cd packages/server

# Create local dev secrets (gitignored — never commit .dev.vars)
cat > .dev.vars <<'EOF'
CHAOS_ADMIN_KEY=local-admin-secret
CHAOS_ENCRYPTION_KEY=local-dev-encryption-key
EOF

# Start local Cloudflare Workers runtime (workerd) on http://localhost:8787
npm run dev
```

Quick checks:

```bash
curl http://localhost:8787/health          # Fast health status
curl "http://localhost:8787/health?deep=1" # Live Durable Object SQLite round-trip
```

- Landing page + browser E2E self-test console: `http://localhost:8787/`
- Operator admin dashboard + SQLite KV browser: `http://localhost:8787/admin`

---

## Security & Authentication

### Client Request Signing (ECDSA P-256)
1. Client generates an ECDSA P-256 keypair and calls `POST /auth/register` with `{ publicKey: <JWK> }`.
2. Server responds with `{ userId, apiKey, serverPublicKey }`. Re-registering with the same public key reclaims the existing session deterministically via SHA-256 key fingerprint.
3. Every authenticated request sends:
   - `Authorization: Bearer <apiKey>`
   - `X-Timestamp: <ISO-8601 UTC>` (must be within ±5 minutes)
   - `X-Nonce: <unique UUID>` (single-use; replays rejected with `401`)
   - `X-Signature: <base64 ECDSA-SHA256 signature over "timestamp|nonce|pathname|sha256Hex(body)">`
4. Legacy sessions registered without a public key authenticate with Bearer token only, except sensitive endpoints (such as inbound attachment downloads) which strictly require signed sessions.

### Channel & Admin Protection
- **Bot token encryption:** Telegram and Discord bot tokens are encrypted via AES-256-GCM before persisting to Durable Object SQLite.
- **Fail-closed pairing:** New Telegram and Discord channels reject all inbound senders until paired using a generated pairing code or explicit `allowedUsers` allowlist.
- **Email verification:** New email channels ignore inbound mail until the owner clicks the verification link (`GET /email/verify`), which marks `verified: true` and allowlists the owner's email address.
- **Admin sessions:** `POST /admin/login` validates `CHAOS_ADMIN_KEY` in constant time (SHA-256 digest comparison) and sets an `HttpOnly; SameSite=Strict` cookie (`chaos_admin`) backed by SQLite with 24-hour TTL.
- **Rate limiting:** Sliding-window per-IP / per-user / per-channel limits (`register`: 100/hr, `messages`: 120/min, `reply`: 30/min, `webhook`: 60/min, `channels`: 100/hr).

---

## API Reference

See [`docs/relay-openapi.yaml`](../../docs/relay-openapi.yaml) and [`docs/relay-api-spec.md`](../../docs/relay-api-spec.md) for complete schemas.

### Public & Webhook Endpoints

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/` | Landing page with live health status, light/dark toggle, and interactive E2E self-test console. |
| `GET` | `/health` | Server health (`?deep=1` performs a live SQLite write/read check). |
| `POST` | `/auth/register` | Register or reclaim a session with an optional ECDSA P-256 `publicKey` JWK. |
| `GET` | `/ws?token=<apiKey>` | Upgrade to a hibernatable WebSocket connection. |
| `POST` | `/webhook/:channelId?token=<secret>` | Generic inbound webhook ingestion. |
| `GET` | `/responses/:channelId?since=<iso>` | Poll agent replies for a webhook channel. |
| `POST` | `/telegram/:channelId?secret=<secret>` | Telegram Bot API webhook receiver. |
| `POST` | `/discord/:channelId?secret=<secret>` | Discord webhook receiver. |
| `GET` | `/email/verify?token=<t>&channelId=<id>` | Email channel verification handler. |
| `POST` | `/email/inbound` | Optional Resend/Svix inbound email webhook (Cloudflare Email Routing uses the native Worker `email()` handler instead). |

### Authenticated Client Endpoints (Bearer + ECDSA P-256 Signature)

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/messages?since=<iso>` | Poll queued inbound messages (24h retention, capped at 100/user). |
| `GET` | `/messages/:messageId/attachments/:attachmentId` | Signed-only download of a bounded inbound attachment (R2, Telegram, or Resend). |
| `POST` | `/reply` | Send a reply (`{ channelId, channelType?, content, replyTo?, attachments?, metadata? }`). |
| `POST` | `/typing` | Forward typing indicator to Telegram / Discord. |
| `POST` | `/channels` | Register a generic channel (`webhook`, `telegram`, `discord`, `email`, `slack`). |
| `GET` | `/channels` | List all channels for the authenticated session. |
| `PATCH` | `/channels/:channelId` | Update channel name, enabled flag, prompt, or allowlists. |
| `DELETE` | `/channels/:channelId` | Delete a channel and its lookup indexes. |
| `POST` | `/channels/telegram/register` | Validate Telegram bot token (`getMe`), configure webhook (`setWebhook`), and create channel. |
| `POST` | `/channels/discord/register` | Validate Discord bot token and create channel. |
| `POST` | `/channels/email/register` | Generate unique `@CHAOS_EMAIL_DOMAIN` address and send verification email. |
| `POST` | `/app/device-link` | Mint a single-use, 5-minute link to the `/app` per-user channel UI. |
| `GET` | `/mcp/agents` | List agents exposed over MCP for this session. |
| `POST` / `GET` / `DELETE` | `/mcp/:agentId` | Streamable HTTP MCP JSON-RPC bridge (`initialize`, `tools/list`, `tools/call`, `resources/list`, `prompts/list`, `ping`). |

### Per-User Channel App (`/app`)

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/app` | Self-contained HTML channel manager UI (passwordless device-link auth). |
| `POST` | `/app/api/session` | Atomically redeem a one-time device-link token for a 24h bearer session. |
| `GET` / `POST` | `/app/api/channels` | List channels (secrets masked as `••••••••`) or add a new channel. |
| `PATCH` / `DELETE` | `/app/api/channels/:channelId` | Enable/disable, update, or remove a channel scoped strictly to the session user. |

### Operator Admin Endpoints (Cookie Auth via `CHAOS_ADMIN_KEY`)

| Method | Path | Description |
|--------|------|-------------|
| `GET` / `POST` | `/admin/login` | Admin login UI and session cookie issuance. |
| `POST` | `/admin/logout` | Revoke admin session cookie. |
| `GET` | `/admin` | Admin dashboard UI (sessions, channels, recent messages, KV browser). |
| `GET` | `/admin/status` | JSON overview (DO SQLite health, WebSocket count, sessions, recent messages). |
| `GET` | `/admin/sessions/:userId/messages` | Inspect messages for a session. |
| `DELETE` | `/admin/sessions/:userId` | Delete a session and its channels. |
| `GET` | `/admin/kv/prefixes` & `/admin/kv` | Browse Durable Object SQLite KV prefixes and entries. |

---

## WebSocket Protocol

Connect via `wss://chaos-relay.com/ws?token=<apiKey>`:

- **Edge Keepalive:** Send exact text `{"type":"ping"}` → Cloudflare replies `{"type":"pong"}` without waking the hibernated Durable Object.
- **Inbound push (Server → Client):** `{ "type": "message", "message": StoredMessage }` (also replays unclaimed messages from the last 5 minutes on reconnect).
- **Reply (Client → Server):** `{ "type": "reply", "channelType": "...", "channelId": "...", "content": "...", "replyTo?": "...", "attachments?": [...], "metadata?": {...} }`
  - **Ack (Server → Client):** `{ "type": "reply_ack", "ok": true, "responseId": "...", "channel": { "id", "type", "label" } }` or `{ "type": "reply_ack", "ok": false, "error": "..." }`
- **MCP correlation (Client → Server):** `{ "type": "mcp-response", "correlationId": "...", "jsonrpc": {...} }`

---

## Testing

All tests run with **Vitest** on Node.js 22+ and `@cloudflare/vitest-pool-workers` (no external runtime required):

```bash
cd packages/server

# TypeScript strict check across src/, test/, and tests/
npm run typecheck

# Run both unit tests and Cloudflare Workers (workerd) integration tests
npm test

# Or run each suite individually:
npm run test:unit        # Fast Node Vitest unit + router tests (src/__tests__/*.test.ts)
npm run test:workers     # Real workerd + DO SQLite + WS Hibernation + R2 + Email tests (test/*.test.ts)

# Run the live protocol conformance suite against a local or deployed relay:
RELAY_URL=http://localhost:8787 npm run test:conformance
RELAY_URL=https://chaos-relay.com npm run test:conformance

# Regenerate Cloudflare Workers Env types after editing wrangler.jsonc:
npm run cf-typegen
```

---

## Deployment

### Cloudflare Workers (Primary)

```bash
cd packages/server

# 1. Authenticate Wrangler
npx wrangler login

# 2. Ensure the R2 bucket exists (one-time)
npx wrangler r2 bucket create chaos-attachments

# 3. Set production secrets (one-time or when rotating)
npx wrangler secret put CHAOS_ENCRYPTION_KEY
npx wrangler secret put CHAOS_ADMIN_KEY

# 4. Deploy Worker, Durable Object SQLite migration, and routes
npm run deploy
```

### Cloudflare Email Routing & Email Sending (`chaos-relay.email`)
1. In the Cloudflare Dashboard for `chaos-relay.email`, enable **Email Routing** and configure a catch-all rule sending incoming mail to the `chaos-relay` Worker (invokes `email()` in `src/worker.ts`).
2. Enable **Email Sending** for `chaos-relay.email` so the `EMAIL` `send_email` binding in `wrangler.jsonc` can deliver verification emails and threaded replies.

### Post-Deploy Verification

```bash
curl -fsS https://chaos-relay.com/health
curl -fsS "https://chaos-relay.com/health?deep=1"
curl -fsS -o /dev/null -w "%{http_code}\n" https://chaos-relay.com/admin/login
curl -fsS https://test.chaos-relay.com/health
RELAY_URL=https://chaos-relay.com npm run test:conformance
```

### Optional Docker Container

For local or self-hosted container deployments using Wrangler (`workerd`) with persistent `/data` storage:

```bash
# Build from repository root
docker build -f packages/server/Dockerfile -t chaos-relay .
docker compose -f packages/server/docker-compose.yml up -d
```

---

## Source Layout

| File | Responsibility |
|------|----------------|
| `src/worker.ts` | Cloudflare Workers entrypoint (`fetch` + `email` MIME handler via `postal-mime`), exports `ChaosRelayDO`. |
| `src/do.ts` | `ChaosRelayDO` Durable Object: SQLite KV initialization, WebSocket Hibernation, atomic delivery claims, alarm TTL sweep, Cloudflare Email Sending & inbound RPC. |
| `src/router.ts` | Full HTTP router (public, webhook, signed client, `/app`, `/mcp`, `/admin`). |
| `src/runtime.ts` | `AsyncLocalStorage`-backed `RelayContext` isolating state and bindings per DO instance / test. |
| `src/kv-adapter.ts` / `src/kv-sqlite.ts` / `src/kv.ts` | Tuple-keyed `KvAdapter`, DO SQLite implementation, and instrumented KV helpers + `/health` stats. |
| `src/store.ts` | Message, response, reply-target, attachment-ref persistence, 64 KiB truncation guard, and `claimDelivery`. |
| `src/auth.ts` | Session CRUD, ECDSA P-256 request verification, public-key reclaim, channel indexes. |
| `src/crypto.ts` | Server ECDSA keypair management, signature verification, `NonceTracker`, PBKDF2 + AES-256-GCM encryption. |
| `src/rate-limit.ts` / `src/sanitize.ts` / `src/logger.ts` | Sliding-window rate limiter, content/HTML sanitizer, structured JSON logger. |
| `src/inbound-attachments.ts` | Filename/MIME sanitization, bounded byte streaming, R2 / Telegram / Resend attachment retrieval. |
| `src/registration.ts` | Shared per-type channel registration logic used by signed API and `/app`. |
| `src/app.ts` / `src/admin-ui.ts` / `src/landing.ts` | Per-user `/app` UI, operator `/admin` dashboard, and `/` landing + E2E self-test console. |
| `src/ws.ts` | WebSocket transport facade delegating to `RelayContext`. |
| `src/channels/` | Channel handlers: `webhook.ts`, `telegram.ts`, `discord.ts`, `email.ts`, `mcp.ts`, `responder.ts`. |

---

## License

Apache 2.0 — see [LICENSE](../../LICENSE).
