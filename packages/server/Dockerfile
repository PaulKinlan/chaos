# CHAOS relay server — optional container image running the Cloudflare Workers
# bundle locally under workerd (via Wrangler) with persistent SQLite + R2 state.
#
# For production, deploy directly to Cloudflare Workers (`npm run deploy` in
# packages/server) for global edge WebSocket Hibernation, Durable Object SQLite,
# R2 attachments, and Cloudflare Email Routing / Sending.
#
# Build from the REPO ROOT:
#   docker build -f packages/server/Dockerfile -t chaos-relay .
# Run with a persistent volume so Durable Object SQLite + R2 state survive restarts:
#   docker run -p 8787:8787 -v chaos-state:/data chaos-relay
FROM node:22-slim

WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/shared/package.json ./packages/shared/
COPY packages/server/package.json ./packages/server/

RUN npm ci --workspace=@chaos/shared --workspace=@chaos/server --include-workspace-root=false

COPY packages/shared ./packages/shared
COPY packages/server ./packages/server

WORKDIR /app/packages/server

RUN mkdir -p /data
VOLUME ["/data"]

EXPOSE 8787

CMD ["npx", "wrangler", "dev", "--ip", "0.0.0.0", "--port", "8787", "--compatibility-date", "2026-11-11", "--persist-to", "/data"]
