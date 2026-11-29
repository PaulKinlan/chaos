# Releasing CHAOS

CHAOS is a public project, so releases should be intentional and legible,
not silent patch churn. This applies to the relay server (`packages/server`) and
the published client packages on npm.

## The problem this fixes
The server version was historically auto-incremented on every commit (`chore: bump version to
0.1.x [skip ci]`), so the number moved constantly without meaning and without a
changelog. Prefer deliberate semver releases with notes.

## Release checklist (every publish)
1. **Decide the bump.** `patch` = fixes only, `minor` = new backwards-compatible
   features, `major` = breaking changes. (Client and server version
   independently.)
2. **Update the changelog.** Move `[Unreleased]` items into a new
   `## [X.Y.Z] - YYYY-MM-DD` section in the relevant `CHANGELOG.md`
   (`packages/server/CHANGELOG.md` for the server).
   No changelog entry → not ready to release.
3. **Bump the version:** `node scripts/bump-version.mjs <patch|minor|X.Y.Z>`.
4. **Validate**:
   - Server: `cd packages/server && npm run typecheck && npm test`
   - Workspace: `npm run typecheck && npm test && npm run build`
5. **Commit** the version bump + changelog together, tagged `vX.Y.Z`.
6. **Deploy / Publish**:
   - **Cloudflare Workers relay:** `cd packages/server && npm run deploy` (deploys `chaos-relay` to `https://chaos-relay.com` and `*.chaos-relay.com`).
   - **Docker image (optional self-host):** build from the repo root and push (`docker build -f packages/server/Dockerfile -t <registry>/chaos-relay .`).
   - **npx wrapper:** `cd packages/relay-cli && npm publish` (package `chaos-relay-server`).
7. **Verify** the deployed `/health` reports the new version and run conformance tests:
   `cd packages/server && RELAY_URL=https://chaos-relay.com npm run test:conformance`.

## Guardrail
CI (or a pre-push hook) should refuse a publish where `CHANGELOG.md` was not
touched in the same change as a version bump, so a release always carries notes.
If we keep any auto-bump, restrict it to `patch` on `main` and still require a
changelog line, or drop it in favour of the deliberate flow above.

## Publishing the distributions (server)
`scripts/bump-version.mjs` keeps every workspace `package.json` (and `packages/extension/manifest.json`) in lockstep.

1. **Cloudflare Workers (primary):** `cd packages/server && npm run deploy` via Wrangler (`wrangler.jsonc`).
2. **Docker image (optional container):** `docker build -f packages/server/Dockerfile -t <registry>/chaos-relay .`.
3. **npx launcher:** `cd packages/relay-cli && npm publish` (`chaos-relay-server`).
