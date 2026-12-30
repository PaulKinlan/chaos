---
name: connect
description: Connect a Telegram bot, Discord bot, email address, or inbound webhook (including Fabric Reply-To challenge handshakes) via CHAOS Relay. Auto-provisions an ECDSA P-256 identity on first run.
---

# Connect a Channel (`/chaos:connect`)

Use `relay_connect` for zero-config, one-shot setup and channel linking.

## Workflow

1. Take the single value the user provided — a Telegram bot token, Discord bot token, email address, `webhook`, or `webhook <name>`.
2. Call `relay_connect({ input })`. It automatically:
   - Generates an ECDSA P-256 identity and registers a session on `https://chaos-relay.com` if none exists yet (`~/.config/chaos-relay/agy.json`, mode `0600`).
   - Detects the channel type (explicit prefixes `telegram <token>`, `discord <token>`, `email <addr>`, `webhook <name>` always win if ambiguous).
   - Registers the channel and returns `nextStep`.
3. Present the exact finishing step clearly:
   - **Telegram**: send the returned `pairingCode` to the bot in Telegram.
   - **Discord**: send the `pairingCode` to the bot AND point the bot's interaction endpoint (or gateway relay) at `/discord/<channelId>`.
   - **Email**: click the verification link emailed to the user; mail to `inboundAddress` then arrives here.
   - **Webhook**: share `webhookUrl` (inbound-only; Fabric `{"type":"challenge","challenge":"..."}` handshakes are answered automatically by `chaos-relay.com`).

## Safety

- Never print, echo, or commit the private key or bearer API key.
- Only use `https://` relay URLs (or loopback `http://`).
