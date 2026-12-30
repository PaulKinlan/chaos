---
name: doctor
description: Diagnose and recover from CHAOS Relay problems (corrupt config, bad relay URL, TLS errors, missing ECDSA identity, auth failures, unreachable relay, or zero connected channels).
---

# CHAOS Relay Doctor (`/chaos:doctor`)

Always diagnose before resetting.

## Workflow

1. Run `relay_doctor` first. It executes the 7-point checklist:
   1. Config file parses (and `0600` permissions)
   2. Relay URL TLS policy (`https://` or loopback `http://`)
   3. ECDSA P-256 identity keypair
   4. Session API key
   5. Live relay reachability (`GET /health`)
   6. Signed authentication (`GET /channels`)
   7. Registered channels
2. Fix failures from top to bottom using each check's `fix` hint.
3. Prefer the least destructive reset:
   - `relay_reset({ scope: "url" })` — restores `https://chaos-relay.com` while keeping credentials and channels.
   - `relay_reset({ scope: "all" })` — only when the config JSON is corrupt or you want a completely fresh identity.
4. Re-run `relay_doctor` to confirm everything passes before declaring the issue fixed.
