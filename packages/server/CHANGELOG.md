# Changelog — CHAOS relay server

All notable changes to the relay server are documented here. The format is based
on [Keep a Changelog](https://keepachangelog.com/), and the project aims to follow
[Semantic Versioning](https://semver.org/).

> Note: historically the version was auto-incremented on every commit (patch bump
> via `scripts/bump-version.mjs`, `[skip ci]`), so version numbers churned without
> meaning. Going forward, cut intentional releases and record them here. See
> `RELEASING.md`.

## [Unreleased]

### Changed
- **Migrated relay runtime to Cloudflare Workers (`ChaosRelayDO` + SQLite + WebSocket Hibernation):**
  - Replaced legacy edge runtime with Cloudflare Workers, SQLite-backed Durable Objects (`ChaosRelayDO`), Cloudflare R2 (`chaos-attachments`), and Cloudflare Email Routing + Email Sending (`chaos-relay.email`).
  - Added automated Vitest unit (`src/__tests__/`), workerd (`test/`), and live conformance (`tests/conformance/`) suites.
  - Updated `Dockerfile`, `docker-compose.yml`, and `packages/relay-cli` (`chaos-relay-server`) to run via Wrangler / workerd.

### Added
- **Per-user admin app at `/app`** (device-link auth, no accounts): open a
  one-time link from the CLI (`chaos-relay configure`) to view every channel on
  your key, enable/disable, and delete them, scoped strictly to your key. Secrets
  are masked. Add channels of any type (multiple Telegram/Discord bots, emails,
  webhooks), enable/disable, and delete — all from the UI, via the same per-type
  registration the signed endpoints use (`registration.ts`).
- Outbound **attachments** on replies (Telegram `sendPhoto`/`sendDocument`,
  email via Cloudflare Email Sending or Resend fallback), pass-through only,
  never stored in KV.
- Inbound Telegram and email attachments: messages carry bounded descriptors
  (stored in R2 for Cloudflare Email Routing, or proxied on demand for Telegram/Resend),
  while an ECDSA-signed, user/message-scoped endpoint serves up to three files
  of 5 MiB each. Provider credentials, signed URLs, and bytes never enter
  message KV records.
- `/health` reports the real running version, deployment id, runtime, and KV health stats (`?deep=1`).
- Modernized landing page at `/` with live health indicator, interactive E2E self-test console, and accessible light/dark theme support.

### Fixed
- **`POST /reply` (and the WebSocket `reply` frame) now refuse unknown
  channels by name.** A `channelId` that matches no channel registered to
  the session was stored under an orphan key and answered `ok: true` — a
  mistyped id was indistinguishable from delivery and the reply went
  nowhere silently. Such replies now fail closed with `400` /
  `reply_ack ok:false` naming the channel, and so does a `channelType` that
  contradicts the registered type. A successful reply now carries
  `channel: {id, type, label}` — the channel the relay actually resolved —
  so a client's confirmation is an observation, not a request echo. The
  `name` field of `POST /channels` is honored (it was documented but
  dropped), so labels are meaningful. Covered by
  `tests/conformance/reply-channel-validation_test.ts`.
- **Duplicate agent execution across shared-identity clients.** When several
  clients connect with the same key, delivery is claimed atomically per
  `(user, message)` inside Durable Object SQLite, so exactly one connection
  handles each message.
- WebSocket no longer re-pushes the last message on every reconnect.
- Message content is capped to fit the 64 KiB KV value limit (`fitMessageForKv`).
- `kv.ts` timer typed as `ReturnType<typeof setTimeout>` (was `number`), fixing
  strict TypeScript checks.

### Notes
- Durable Object SQLite (`ChaosRelayDO`) stores all sessions, channels, messages,
  responses, admin sessions, and delivery claims; R2 (`chaos-attachments`)
  stores bounded inbound email attachments.

<!-- Template for the next release:
## [X.Y.Z] - YYYY-MM-DD
### Added / Changed / Fixed / Removed / Security
-->
