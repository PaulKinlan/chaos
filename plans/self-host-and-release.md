# Plan: Self-hosting, Cloudflare Workers, Docker, and public release

## Status
Completed — migrated the relay server to Cloudflare Workers (`ChaosRelayDO` + SQLite + WebSocket Hibernation + R2 + Email Routing) and updated container/CLI distribution to Wrangler.

## Motivation
Serverless isolate recycles previously dropped long-lived WebSockets. Migrating to Cloudflare Durable Objects with WebSocket Hibernation keeps client WebSockets open indefinitely at the global edge with zero idle compute billing, while still supporting self-hosting on your own Cloudflare account or in a Docker container via Wrangler (`workerd`).

## What exists
- `packages/server/wrangler.jsonc` — primary Cloudflare Workers deployment (`ChaosRelayDO`, R2 `chaos-attachments`, Cloudflare Email Routing & Email Sending on `chaos-relay.email`).
- `packages/server/Dockerfile` + `packages/server/docker-compose.yml` — optional container deployment running `wrangler dev --persist-to /data` on a mounted volume.
- `packages/relay-cli/` (`chaos-relay-server`) — thin `npx` launcher invoking Wrangler (`dev` / `deploy`).
- `docs/relay-self-hosting.md` — full Cloudflare Workers, local Wrangler, Docker, and reverse-proxy self-hosting guide.
- `packages/server/CHANGELOG.md` and `RELEASING.md` — deliberate semver release checklist and changelog discipline.
- `scripts/bump-version.mjs` — bumps versions across all workspace `package.json` files and `packages/extension/manifest.json`.

## Release discipline
1. Update `packages/server/CHANGELOG.md` (and client changelog where applicable).
2. Run `node scripts/bump-version.mjs <patch|minor|X.Y.Z>`.
3. Validate with `npm run typecheck`, `npm test` (unit + workerd), and `RELAY_URL=... npm run test:conformance`.
4. Deploy Worker via `cd packages/server && npm run deploy` and verify `/health` reports the new version.
5. Optionally publish `packages/relay-cli` to npm and push the Docker image.
