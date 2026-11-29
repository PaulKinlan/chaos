# CHAOS Development Guidelines

## Monorepo Structure

This is an npm workspaces monorepo. The extension code lives in `packages/extension/`.

```
chaos/
  packages/
    extension/   — Chrome extension (src/, manifest.json, vite.config.ts)
    shared/      — Shared utilities
    server/      — Server components
    web/         — Web frontend
  docs/          — Documentation
  plans/         — Implementation plans
```

## Before EVERY commit (MANDATORY)

You MUST perform a security review and code review of your own changes before committing. Do not skip this. Review the diff you are about to commit and check:

### Security Review
- **Secrets**: No hardcoded API keys, tokens, passwords, or credentials in the diff
- **XSS**: No `innerHTML` with unsanitized input — must use `escapeHtml()` or DOMPurify
- **CSP**: No `eval()` or `new Function()` (blocked by MV3 extension CSP)
- **Service Worker**: No dynamic `import()`, no `chrome.runtime.sendMessage` to self, no `setTimeout` for deferred execution in background.ts
- **Input validation**: User/external input is validated before use
- **Credentials in logs**: No API keys, bot tokens, or passwords in log statements
- **File paths**: OPFS paths validated against directory traversal

### Code Review
- **UI**: No `alert()`/`confirm()`/`prompt()` — use `<dialog>` elements. Inline SVG icons, never emoji.
- **Content rendering**: Always use `createSecureViewer()` from `src/ui/secure-viewer.ts` to render any agent-generated or untrusted content (HTML, markdown, artifacts, previews). Never inject raw HTML into the DOM. The secure viewer uses a double iframe (sandbox) pattern for safety.
- **Types**: No untyped `any` unless justified. New AgentMeta fields must be optional.
- **Backwards compat**: Old data without new fields still loads correctly
- **Logging**: New features have console logging for debugging
- **Error handling**: Errors are caught and reported, not swallowed silently

### Build Verification
From root or `packages/extension/`:
1. Run `npx tsc --noEmit` - TypeScript must compile clean
2. Run `npx vite build` - build must succeed
3. Run `npx vitest run` - all tests must pass
4. Grep for patterns you just fixed across the entire codebase

If ANY security issue is found in your diff, fix it before committing. Do not commit with known security issues.

## After making changes (MANDATORY)

**You MUST update docs for every significant change.** This is not optional.

1. **`docs/prd.md`**: Update when adding features, changing user-facing behavior, or modifying the product model. Add new features to the feature list. Update UI descriptions. Document new tool categories.
2. **`docs/architecture.md`**: Update when changing technical architecture, adding new modules, changing data flow, adding new storage, or modifying the agent loop. Keep the architecture diagram current.
3. **`plans/`**: If the change relates to an active plan, update that plan to reflect what was implemented vs what's still pending.
4. **`README.md`**: Update the feature list when major features land.

If you're making 3+ related changes in a batch, update docs BEFORE committing the code changes.

## Relay server changes (MANDATORY)

When modifying `packages/server/`:

1. **Run `npm run typecheck` (in `packages/server/`)** — TypeScript strict check (`tsc --noEmit`) must pass across `src/`, `test/`, and `tests/`.
2. **Run unit & Cloudflare Workers tests** — `npm test` in `packages/server/` (runs both `vitest.unit.config.ts` and `@cloudflare/vitest-pool-workers` in `vitest.config.ts`).
3. **Run conformance tests** — start the server locally (`npm run dev` via Wrangler, which passes `--compatibility-date 2026-11-11`) or target a deployed Worker, then run:
   ```bash
   cd packages/server && RELAY_URL=http://localhost:8787 npm run test:conformance
   ```
   All conformance tests must pass. If your change breaks a test, fix the server OR update the test (and document why).
4. **Verify deployment packaging** — run `npx wrangler deploy --dry-run` in `packages/server/` and `npm ci --ignore-scripts --dry-run` at repo root.
5. **Cloudflare Workers provisioning checklist** (for production / new deployments in `packages/server/`):
   - Create R2 bucket: `npx wrangler r2 bucket create chaos-attachments`
   - Required secrets: `npx wrangler secret put CHAOS_ADMIN_KEY`, `npx wrangler secret put CHAOS_ENCRYPTION_KEY`
   - Optional email secrets/vars: `npx wrangler secret put RESEND_API_KEY`, `npx wrangler secret put RESEND_WEBHOOK_SECRET`, and `CHAOS_EMAIL_DOMAIN` in `wrangler.jsonc` (`vars`)
6. **Update `docs/relay-openapi.yaml`** if you:
   - Add, remove, or rename an endpoint
   - Change request/response schemas
   - Modify authentication requirements
   - Change rate limits
   - Add new channel types
7. **Update conformance tests** (`packages/server/tests/conformance/`) if you:
   - Add new endpoints (add test coverage)
   - Change existing endpoint behaviour (update assertions)
   - Modify auth flow
   - Change the WebSocket protocol
8. **Update `docs/api.md`** for any endpoint changes

The relay server is a public protocol. Third-party clients and servers depend on it being stable and well-documented. Every change must keep the spec, tests, and implementation in sync.

## Data store migrations (CRITICAL)

**NEVER change stored data formats without a migration path.** Users have agents, conversations, settings, and scheduled tasks that must survive extension updates.

Rules:
- **IndexedDB version bumps**: Always handle ALL previous versions in the upgrade function. Never delete or recreate stores that contain user data.
- **Chrome storage schema changes**: New optional fields are safe. Changing or removing existing fields requires reading old data, transforming it, and writing it back.
- **AgentMeta changes**: Only ADD optional fields. Never remove or rename existing fields. The getAgentList() function must handle agents with missing new fields gracefully.
- **ConversationMessage changes**: Only ADD optional fields. Old conversations must still render correctly.
- **Type changes**: If a type changes shape, the storage layer must handle both old and new shapes.
- **Test migrations**: Test that loading old data (without new fields) still works before pushing.

When in doubt:
- Make new fields optional (with `?`)
- Add defaults in the read function, not the write function
- Never overwrite user data on extension update
- Log warnings for migration issues, don't throw errors

## Code style

- TypeScript strict mode
- ESM modules (use `node:` prefix for Node built-ins)
- Use `import.meta.url` instead of `__dirname`
- Chrome permissions should be optional where possible
- All Chrome API tools should check permissions before use
- Use inline SVG icons, never emoji, for UI elements

## Lit Component Architecture

The extension UI is built with [Lit](https://lit.dev/) Web Components. See the full documentation in `packages/extension/src/components/README.md`.

### Directory Structure

```
packages/extension/src/
  components/
    design-system/     Primitives: badge, button, card, field, empty-state, icon, modal, search
    shared/            Reusable components: sidebar, filter-bar, chat-message, step-details, chat-input
    views/             Screen-level components: one per application view (11 views total)
  state/               Global state via Preact Signals (app-state.ts, signal-watcher.ts)
  services/            Messaging singleton for background communication (messaging.ts)
```

### Key Conventions

- **Light DOM only** — every component uses `createRenderRoot() { return this; }` so existing CSS applies
- **`chaos-` prefix** — all custom elements: `chaos-badge`, `chaos-dashboard-view`, etc.
- **Design system primitives** — use `<chaos-card>`, `<chaos-badge>`, `<chaos-button>`, `<chaos-field>`, `<chaos-empty-state>`, `<chaos-modal>`, `<chaos-search>`, `<chaos-icon>` instead of raw HTML
- **Signals for state** — global state in `state/app-state.ts` (activeView, agents, activeAgentId, etc.)
- **`sendMsg` / `sendPortMessage`** — singletons from `services/messaging.ts` for background communication
- **Events for communication** — components fire `CustomEvent` with kebab-case names, `bubbles: true`
- **No innerHTML** — all rendering via Lit `html` templates; use `createSecureViewer()` for untrusted content

### Documentation

- `components/README.md` — architecture overview, conventions, how to add views
- `components/design-system/README.md` — design system component catalog
- `components/shared/README.md` — shared component API reference
- `components/views/README.md` — view component documentation
- `components/MIGRATION.md` — guide for converting imperative code to Lit components
- `state/README.md` — signals, computed state, SignalWatcher mixin
- `services/README.md` — messaging singleton API

## Contributor setup

See [CONTRIBUTING.md](CONTRIBUTING.md) for prerequisites, setup steps, how to run tests, build, and submit PRs. Point new contributors there rather than duplicating instructions.
