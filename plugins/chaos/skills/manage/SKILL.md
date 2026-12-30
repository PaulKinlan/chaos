---
name: manage
description: Open the interactive CHAOS Relay dashboard, inspect relay status and channels, switch or create named profiles, or mint a one-time browser management link.
---

# Manage CHAOS Relay (`/chaos:manage`)

Manage channels, profiles, and browser access for CHAOS Relay.

## Actions

- **Dashboard UI (Antigravity App)** / **Summary (CLI)**: call `relay_dashboard` to open or refresh the interactive panel (or receive a concise status summary in non-UI clients).
- **Status & channels**: call `relay_status` or `relay_list_channels`.
- **Profiles** (separate ECDSA identities & channel queues):
  - List all profiles: `relay_list_profiles`
  - Switch or create a named profile: `relay_switch_profile({ name })` (max 100 profiles; `"default"` maps to `~/.config/chaos-relay/agy.json`).
- **One-time browser link**: call `relay_device_link` to mint a short-lived web manager URL tied to the active ECDSA identity.
