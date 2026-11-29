# chaos-relay-server

A thin `npx` launcher for the [CHAOS](https://github.com/PaulKinlan/chaos) relay
server on Cloudflare Workers (via Wrangler).

```bash
# Run locally on http://localhost:8787
npx chaos-relay-server

# Pass flags through to wrangler dev (e.g. custom port or persistence path)
npx chaos-relay-server --port 8787 --persist-to ./.wrangler/state

# Deploy to your Cloudflare account
npx chaos-relay-server deploy
```

Requires **Node.js 22+** and [Wrangler](https://developers.cloudflare.com/workers/wrangler/).
See the [server README](../server/README.md) and
[self-hosting guide](../../docs/relay-self-hosting.md) for configuring secrets
(`CHAOS_ENCRYPTION_KEY`, `CHAOS_ADMIN_KEY`), R2 attachments, and Cloudflare
Email Routing.
