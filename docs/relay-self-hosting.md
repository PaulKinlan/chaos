# Self-Hosting the CHAOS Relay Server

The CHAOS relay server bridges external services (Telegram, Discord, Email, webhooks, MCP) to CHAOS clients (Chrome extension, TUI, SDK). You can deploy your own relay to Cloudflare Workers or run it in a container instead of using `https://chaos-relay.com`.

## Prerequisites

- **Node.js 22+** and npm
- A [Cloudflare account](https://dash.cloudflare.com/) (for Cloudflare Workers + Durable Objects + R2 + Email Routing) — recommended
- Optional: Docker for self-hosted container deployment using Wrangler (`workerd`)
- A domain name with TLS (required for Telegram/Discord webhooks and email channels)

## Configuration & Secrets

Bindings live in `packages/server/wrangler.jsonc`. Secrets should be set via `npx wrangler secret put <NAME>` (or `.dev.vars` locally — never commit `.dev.vars`).

| Variable / Binding | Type | Required | Description |
|--------------------|------|----------|-------------|
| `CHAOS_RELAY` | Durable Object (`ChaosRelayDO`) | Yes | SQLite-backed KV persistence + WebSocket Hibernation + alarm TTL cleanup |
| `CHAOS_ATTACHMENTS` | R2 Bucket (`chaos-attachments`) | For inbound email attachments | Bounded storage (up to 3 attachments, 5 MiB each) for Cloudflare Email Routing |
| `EMAIL` | Cloudflare `send_email` binding | For Cloudflare Email Sending | Outbound verification emails and threaded replies with attachments |
| `CHAOS_EMAIL_DOMAIN` | Var | For email | Inbound/outbound email domain (e.g. `chaos-relay.email` or your own domain) |
| `CHAOS_ADMIN_KEY` | Secret | Recommended | Password for the admin dashboard at `/admin`. If unset, `/admin/*` returns 503. |
| `CHAOS_ENCRYPTION_KEY` | Secret | Recommended | PBKDF2 seed for AES-256-GCM encryption of bot tokens at rest (`openssl rand -hex 32`). |
| `CHAOS_PUBLIC_URL` | Var | Optional | Explicit public origin override if behind a custom proxy |
| `RESEND_API_KEY` | Secret | Optional fallback | Resend API key used only if the Cloudflare `EMAIL` binding is not configured |
| `RESEND_WEBHOOK_SECRET` | Secret | Optional fallback | Svix webhook signing secret for `/email/inbound` Resend webhooks |
| `WS_MAX_CONN_PER_USER` | Var | Optional (`5`) | Per-user WebSocket connection cap (oldest closed first) |
| `LOG_LEVEL` | Var | Optional (`info`) | Logging verbosity: `debug`, `info`, `warn`, `error` |
| `LOG_FORMAT` | Var | Optional (`json`) | Log output format: `json` or `pretty` |

## Running Locally

Clone the repository, install dependencies, and start Wrangler's local runtime (`workerd`):

```bash
git clone https://github.com/PaulKinlan/chaos.git
cd chaos
npm ci

cd packages/server
# Create local secrets in packages/server/.dev.vars (gitignored):
cat > .dev.vars <<'EOF'
CHAOS_ADMIN_KEY=local-admin-secret
CHAOS_ENCRYPTION_KEY=local-dev-encryption-key
EOF

npm run dev
```

The server starts on `http://localhost:8787` by default. Verify it:

```bash
curl http://localhost:8787/health
```

Expected response:

```json
{
  "status": "ok",
  "version": "0.1.166",
  "deploymentId": "workers",
  "runtime": "cloudflare-workers",
  "kv": true,
  "websockets": 0,
  "uptime": 5
}
```

Visit `http://localhost:8787/admin` to sign into the admin dashboard with your `CHAOS_ADMIN_KEY`.

### Running Tests

```bash
cd packages/server
npm run typecheck                                        # Strict TypeScript check
npm run test:unit                                        # Unit tests (Vitest / Node)
npm run test:workers                                     # Workerd + DO SQLite + R2 + Email tests
RELAY_URL=http://localhost:8787 npm run test:conformance # Live conformance suite
```

## Deploying to Cloudflare Workers (Recommended)

The relay is built natively for Cloudflare Workers:

- **`ChaosRelayDO`** — SQLite-backed Durable Object storing sessions, channels, messages, responses, admin sessions, and atomic delivery claims, with alarm-driven TTL purging.
- **WebSocket Hibernation** — long-lived client connections stay open globally without paying idle compute, with edge `{"type":"ping"}` -> `{"type":"pong"}` auto-responses.
- **Cloudflare R2 (`chaos-attachments`)** — stores bounded inbound email attachments retrieved via ECDSA-signed endpoints.
- **Cloudflare Email Routing & Email Sending** — native Worker `email()` MIME handler (`postal-mime`) and `EMAIL` binding for verification and threaded replies.

### Deployment steps

1. Authenticate Wrangler:
   ```bash
   npx wrangler login
   ```
2. Edit `packages/server/wrangler.jsonc` to set your Worker `name`, custom domain `routes`, `CHAOS_EMAIL_DOMAIN`, and R2 bucket name.
3. Create the R2 bucket:
   ```bash
   npx wrangler r2 bucket create chaos-attachments
   ```
4. Set required secrets:
   ```bash
   cd packages/server
   npx wrangler secret put CHAOS_ADMIN_KEY
   npx wrangler secret put CHAOS_ENCRYPTION_KEY
   ```
5. Deploy:
   ```bash
   npm run deploy
   ```
6. (Optional, for email channels) In the Cloudflare Dashboard under **Email Routing** for your email domain, add a catch-all rule forwarding to your deployed `chaos-relay` Worker and enable **Email Sending** for the domain.
7. Verify your live deployment:
   ```bash
   curl https://your-relay.example.com/health
   RELAY_URL=https://your-relay.example.com npm run test:conformance
   ```

## Deploying with Docker (Optional Self-Hosting)

A [`Dockerfile`](../packages/server/Dockerfile) and [`docker-compose.yml`](../packages/server/docker-compose.yml) live in `packages/server/`. They run the Workers bundle inside `workerd` via `wrangler dev --persist-to /data` on a persistent Docker volume.

Build from the **repo root** and run:

```bash
docker build -f packages/server/Dockerfile -t chaos-relay .
docker run -d \
  -p 8787:8787 \
  -v chaos-state:/data \
  -v "$(pwd)/packages/server/.dev.vars:/app/packages/server/.dev.vars:ro" \
  chaos-relay
```

Or with Docker Compose:

```bash
docker compose -f packages/server/docker-compose.yml up -d
```

Put a TLS-terminating reverse proxy in front for public HTTPS URLs required by Telegram and Discord webhooks.

### Reverse Proxy (Caddy)

```
relay.example.com {
    reverse_proxy localhost:8787
}
```

### Reverse Proxy (nginx)

```nginx
server {
    listen 443 ssl;
    server_name relay.example.com;

    ssl_certificate /etc/letsencrypt/live/relay.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/relay.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }
}
```

The `Upgrade` and `Connection` headers are required for WebSocket support.

## Connecting the Extension or TUI

Once your relay is running:

1. Open CHAOS in Chrome (or launch the TUI via `npm run tui`)
2. Go to **Channels** settings
3. Enter your relay server URL (e.g., `https://chaos-relay.com` or `https://relay.example.com`)
4. Click **Connect**

The client registers an ECDSA P-256 session with your relay and connects over WebSocket.

## Admin Dashboard & Monitoring

- **Landing + self-test console**: Visit `/` to inspect health and run a browser-based E2E self-test.
- **Health check**: `GET /health` (fast) or `GET /health?deep=1` (live SQLite KV round-trip).
- **Admin dashboard**: Visit `/admin` and log in with `CHAOS_ADMIN_KEY` to inspect sessions, channels, recent messages, and the SQLite KV browser.
- **Per-user channel app**: Mint a one-time link via `POST /app/device-link` and open `/app?token=...` to manage channels without passwords.
- **Observability**: Workers Logs are enabled in `wrangler.jsonc` (`observability.logs.enabled: true`).

## Security Considerations

- Always use TLS in production — bot tokens and API keys transit through the relay
- Set `CHAOS_ENCRYPTION_KEY` explicitly so bot tokens are AES-256-GCM encrypted at rest in Durable Object SQLite
- Use a strong random `CHAOS_ADMIN_KEY` (`openssl rand -hex 24`) to protect `/admin`
- Authenticated client requests require ECDSA P-256 signatures (`X-Timestamp`, `X-Nonce`, `X-Signature`) with replay protection
- Rate limiting is enforced per endpoint — see [`relay-api-spec.md`](relay-api-spec.md)
- Admin session cookies are `HttpOnly`, `SameSite=Strict`, `Secure` (on HTTPS) with 24-hour TTL
