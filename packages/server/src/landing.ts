// Modern landing page, live diagnostics, quickstart snippets, and
// interactive API/WebSocket self-test console served at GET /.

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function renderLandingPage(origin: string, version: string): string {
  const safeOrigin = escapeAttr(
    origin || "https://chaos-relay.kinlan-test.workers.dev",
  );
  const safeVersion = escapeAttr(version || "0.1.0");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>CHAOS Relay — Edge Message Bridge &amp; Diagnostics</title>
<script>
{
  const saved = localStorage.getItem("chaos-color-scheme");
  if (saved === "light" || saved === "dark") {
    document.querySelector('meta[name="color-scheme"]').content = saved;
    document.documentElement.dataset.theme = saved;
  }
}
</script>
<style>
  :root {
    --bg-light: #f8fafc;
    --surface-light: #ffffff;
    --surface-alt-light: #f1f5f9;
    --fg-light: #0f172a;
    --muted-light: #475569;
    --border-light: #cbd5e1;
    --accent-light: #3730a3;
    --accent-fg-light: #ffffff;
    --accent-soft-light: #e0e7ff;
    --ok-light: #15803d;
    --ok-bg-light: #dcfce7;
    --warn-light: #a16207;
    --warn-bg-light: #fef9c3;
    --err-light: #b91c1c;
    --err-bg-light: #fee2e2;
    --code-bg-light: #0f172a;
    --code-fg-light: #e2e8f0;

    --bg-dark: #0b0f17;
    --surface-dark: #111827;
    --surface-alt-dark: #1a2232;
    --fg-dark: #f1f5f9;
    --muted-dark: #94a3b8;
    --border-dark: #334155;
    --accent-dark: #818cf8;
    --accent-fg-dark: #0b0f17;
    --accent-soft-dark: #1e1b4b;
    --ok-dark: #4ade80;
    --ok-bg-dark: #052e16;
    --warn-dark: #facc15;
    --warn-bg-dark: #422006;
    --err-dark: #f87171;
    --err-bg-dark: #450a0a;
    --code-bg-dark: #06090f;
    --code-fg-dark: #e2e8f0;

    --bg: var(--bg-light);
    --surface: var(--surface-light);
    --surface-alt: var(--surface-alt-light);
    --fg: var(--fg-light);
    --muted: var(--muted-light);
    --border: var(--border-light);
    --accent: var(--accent-light);
    --accent-fg: var(--accent-fg-light);
    --accent-soft: var(--accent-soft-light);
    --ok: var(--ok-light);
    --ok-bg: var(--ok-bg-light);
    --warn: var(--warn-light);
    --warn-bg: var(--warn-bg-light);
    --err: var(--err-light);
    --err-bg: var(--err-bg-light);
    --code-bg: var(--code-bg-light);
    --code-fg: var(--code-fg-light);

    color-scheme: light dark;
    accent-color: var(--accent);
  }

  @media (prefers-color-scheme: dark) {
    :root:not([data-theme="light"]) {
      --bg: var(--bg-dark);
      --surface: var(--surface-dark);
      --surface-alt: var(--surface-alt-dark);
      --fg: var(--fg-dark);
      --muted: var(--muted-dark);
      --border: var(--border-dark);
      --accent: var(--accent-dark);
      --accent-fg: var(--accent-fg-dark);
      --accent-soft: var(--accent-soft-dark);
      --ok: var(--ok-dark);
      --ok-bg: var(--ok-bg-dark);
      --warn: var(--warn-dark);
      --warn-bg: var(--warn-bg-dark);
      --err: var(--err-dark);
      --err-bg: var(--err-bg-dark);
      --code-bg: var(--code-bg-dark);
      --code-fg: var(--code-fg-dark);
    }
  }

  :root[data-theme="dark"] {
    color-scheme: dark;
    --bg: var(--bg-dark);
    --surface: var(--surface-dark);
    --surface-alt: var(--surface-alt-dark);
    --fg: var(--fg-dark);
    --muted: var(--muted-dark);
    --border: var(--border-dark);
    --accent: var(--accent-dark);
    --accent-fg: var(--accent-fg-dark);
    --accent-soft: var(--accent-soft-dark);
    --ok: var(--ok-dark);
    --ok-bg: var(--ok-bg-dark);
    --warn: var(--warn-dark);
    --warn-bg: var(--warn-bg-dark);
    --err: var(--err-dark);
    --err-bg: var(--err-bg-dark);
    --code-bg: var(--code-bg-dark);
    --code-fg: var(--code-fg-dark);
  }

  :root[data-theme="light"] {
    color-scheme: light;
  }

  *, *::before, *::after { box-sizing: border-box; }

  .visually-hidden:where(:not(:focus-within, :active)) {
    position: absolute !important;
    clip-path: inset(50%) !important;
    overflow: hidden !important;
    width: 1px !important;
    height: 1px !important;
    margin: -1px !important;
    padding: 0 !important;
    border: 0 !important;
    white-space: nowrap !important;
  }

  .skip-link:focus {
    position: fixed;
    top: 12px;
    left: 12px;
    z-index: 100;
    background: var(--accent);
    color: var(--accent-fg);
    padding: 10px 14px;
    border-radius: 8px;
    font-weight: 600;
    text-decoration: none;
  }

  :where(a:any-link, button, input, select, summary, [tabindex]):focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  body {
    margin: 0;
    font: 15px/1.6 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: var(--bg);
    color: var(--fg);
  }

  .container {
    max-width: 1080px;
    margin: 0 auto;
    padding: 0 20px;
  }

  header.site-header {
    border-bottom: 1px solid var(--border);
    background: var(--surface);
  }

  .header-inner {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 14px 0;
  }

  .brand {
    display: flex;
    align-items: center;
    gap: 10px;
    font-weight: 700;
    font-size: 16px;
    color: var(--fg);
    text-decoration: none;
  }

  .brand-badge {
    font-size: 11px;
    font-weight: 600;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--accent-soft);
    color: var(--accent);
    border: 1px solid var(--border);
  }

  nav.primary-nav {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }

  nav.primary-nav a {
    color: var(--muted);
    text-decoration: none;
    padding: 6px 10px;
    border-radius: 8px;
    font-size: 14px;
    font-weight: 500;
  }

  nav.primary-nav a:hover {
    color: var(--fg);
    background: var(--surface-alt);
  }

  button, .btn {
    font: inherit;
    font-size: 13px;
    font-weight: 600;
    border: 1px solid var(--border);
    background: var(--surface);
    color: var(--fg);
    border-radius: 8px;
    padding: 7px 12px;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    text-decoration: none;
  }

  button:hover, .btn:hover {
    border-color: var(--accent);
    background: var(--surface-alt);
  }

  button.primary, .btn.primary {
    background: var(--accent);
    color: var(--accent-fg);
    border-color: var(--accent);
  }

  button.primary:hover, .btn.primary:hover {
    opacity: 0.92;
  }

  button:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }

  main {
    padding: 28px 0 48px;
  }

  .hero {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 14px;
    padding: 28px;
    margin-bottom: 24px;
  }

  .hero h1 {
    margin: 0 0 8px;
    font-size: clamp(24px, 4vw, 32px);
    line-height: 1.2;
    letter-spacing: -0.02em;
  }

  .hero p {
    margin: 0 0 18px;
    color: var(--muted);
    max-width: 70ch;
  }

  .hero-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    align-items: center;
  }

  .pill-row {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 16px;
  }

  .pill {
    font-size: 12px;
    color: var(--muted);
    background: var(--surface-alt);
    border: 1px solid var(--border);
    border-radius: 999px;
    padding: 3px 10px;
  }

  section.panel {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 14px;
    padding: 22px;
    margin-bottom: 20px;
  }

  .panel-header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 14px;
  }

  .panel-header h2 {
    margin: 0;
    font-size: 18px;
    line-height: 1.3;
  }

  .panel-controls {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
  }

  .metrics-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(155px, 1fr));
    gap: 12px;
  }

  .metric {
    background: var(--surface-alt);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 12px 14px;
  }

  .metric-label {
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--muted);
  }

  .metric-value {
    font-size: 20px;
    font-weight: 700;
    margin-top: 2px;
    font-variant-numeric: tabular-nums;
  }

  .status-badge {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    font-weight: 700;
    padding: 3px 10px;
    border-radius: 999px;
  }

  .status-ok { background: var(--ok-bg); color: var(--ok); }
  .status-warn { background: var(--warn-bg); color: var(--warn); }
  .status-err { background: var(--err-bg); color: var(--err); }

  .tablist {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    border-bottom: 1px solid var(--border);
    padding-bottom: 10px;
    margin-bottom: 14px;
  }

  .tablist button[role="tab"] {
    background: transparent;
    border: 1px solid transparent;
    color: var(--muted);
  }

  .tablist button[role="tab"][aria-selected="true"] {
    background: var(--accent-soft);
    color: var(--accent);
    border-color: var(--border);
  }

  .code-wrap {
    position: relative;
  }

  pre.code-block {
    margin: 0;
    padding: 14px 16px;
    border-radius: 10px;
    background: var(--code-bg);
    color: var(--code-fg);
    font: 12.5px/1.55 ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    overflow-x: auto;
    color-scheme: dark;
  }

  .copy-bar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 8px;
    gap: 8px;
  }

  .live-note {
    font-size: 12px;
    color: var(--muted);
    min-height: 1.4em;
  }

  .console-log {
    margin-top: 12px;
    background: var(--code-bg);
    color: var(--code-fg);
    border-radius: 10px;
    padding: 12px 14px;
    font: 12px/1.55 ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    min-height: 150px;
    max-height: 320px;
    overflow-y: auto;
    color-scheme: dark;
  }

  .log-line {
    padding: 2px 0;
    border-bottom: 1px solid rgba(148, 163, 184, 0.14);
    word-break: break-word;
  }
  .log-line:last-child { border-bottom: none; }
  .log-pass { color: #4ade80; }
  .log-fail { color: #f87171; }
  .log-info { color: #93c5fd; }
  .log-ts { color: #94a3b8; margin-right: 8px; }

  .table-wrap {
    overflow-x: auto;
  }

  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 13px;
  }

  caption {
    text-align: left;
    color: var(--muted);
    font-size: 12px;
    margin-bottom: 8px;
  }

  th, td {
    text-align: left;
    padding: 9px 10px;
    border-bottom: 1px solid var(--border);
    vertical-align: top;
  }

  th {
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--muted);
  }

  code.inline {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12px;
    background: var(--surface-alt);
    border: 1px solid var(--border);
    border-radius: 5px;
    padding: 1px 5px;
  }

  input.filter-input {
    font: inherit;
    font-size: 13px;
    padding: 6px 10px;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--bg);
    color: var(--fg);
    min-width: 200px;
  }

  kbd {
    font-family: ui-monospace, monospace;
    font-size: 11px;
    padding: 2px 5px;
    border-radius: 4px;
    border: 1px solid var(--border);
    background: var(--surface-alt);
  }

  footer.site-footer {
    border-top: 1px solid var(--border);
    padding: 18px 0 32px;
    font-size: 13px;
    color: var(--muted);
  }

  .footer-inner {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: 12px;
    align-items: center;
  }

  dialog {
    background: var(--surface);
    color: var(--fg);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 20px;
    max-width: 440px;
    width: 92vw;
  }

  dialog::backdrop {
    background: rgba(0, 0, 0, 0.55);
  }

  .dialog-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 12px;
  }

  .dialog-head h2 {
    margin: 0;
    font-size: 16px;
  }

  .shortcut-list {
    list-style: none;
    padding: 0;
    margin: 0;
    display: grid;
    gap: 8px;
  }

  .shortcut-list li {
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 13px;
  }
</style>
</head>
<body>
<a href="#main-content" class="skip-link visually-hidden">Skip to main content</a>

<header class="site-header">
  <div class="container header-inner">
    <a class="brand" href="/">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
        <circle cx="12" cy="12" r="9"/>
        <path d="M12 3v4M12 17v4M3 12h4M17 12h4"/>
      </svg>
      <span>CHAOS Relay</span>
      <span class="brand-badge">v${safeVersion}</span>
    </a>

    <nav class="primary-nav" aria-label="Primary">
      <a href="#diagnostics">Diagnostics</a>
      <a href="#quickstart">Quickstart</a>
      <a href="#console">Self-Test</a>
      <a href="#endpoints">API</a>
      <a href="/app">My Channels</a>
      <a href="/admin">Admin</a>
      <button type="button" id="theme-toggle" aria-pressed="false" title="Toggle color theme (shortcut: t)">
        Theme: System
      </button>
      <button type="button" id="shortcuts-btn" aria-haspopup="dialog" title="Keyboard shortcuts (shortcut: ?)">
        <kbd>?</kbd> Shortcuts
      </button>
    </nav>
  </div>
</header>

<main id="main-content" tabindex="-1" class="container">
  <section class="hero">
    <h1>Edge Relay for Browser Agents</h1>
    <p>
      Real-time, strongly consistent message bridge between Telegram, Discord, Email Routing, Webhooks,
      and MCP clients — powered by Cloudflare Workers, Durable Objects SQLite, R2 attachments, and
      WebSocket Hibernation.
    </p>
    <div class="hero-actions">
      <button type="button" class="primary" id="hero-selftest-btn">Run Live E2E Self-Test</button>
      <a class="btn" href="/health" target="_blank" rel="noopener">JSON /health</a>
      <a class="btn" href="/app">Open /app Console</a>
    </div>
    <div class="pill-row">
      <span class="pill">Endpoint: <code class="inline" id="origin-label">${safeOrigin}</code></span>
      <span class="pill">DO SQLite + Atomic Claims</span>
      <span class="pill">Hibernating WebSockets</span>
      <span class="pill">ECDSA P-256 Request Signing</span>
    </div>
  </section>

  <section class="panel" id="diagnostics">
    <div class="panel-header">
      <h2>Live Status &amp; Diagnostics</h2>
      <div class="panel-controls">
        <span id="health-badge" class="status-badge status-warn" role="status" aria-live="polite">Checking...</span>
        <button type="button" id="refresh-health-btn">Refresh (<kbd>r</kbd>)</button>
        <button type="button" id="deep-health-btn">Deep Storage Probe</button>
      </div>
    </div>
    <div class="metrics-grid" id="metrics-grid">
      <div class="metric"><div class="metric-label">Version</div><div class="metric-value" id="m-version">${safeVersion}</div></div>
      <div class="metric"><div class="metric-label">Runtime</div><div class="metric-value" id="m-runtime">—</div></div>
      <div class="metric"><div class="metric-label">Storage (SQLite)</div><div class="metric-value" id="m-kv">—</div></div>
      <div class="metric"><div class="metric-label">WebSockets</div><div class="metric-value" id="m-ws">—</div></div>
      <div class="metric"><div class="metric-label">KV Ops / Errors</div><div class="metric-value" id="m-ops">—</div></div>
      <div class="metric"><div class="metric-label">Probe Latency</div><div class="metric-value" id="m-latency">—</div></div>
    </div>
    <p id="health-detail" class="live-note" role="status" aria-live="polite"></p>
  </section>

  <section class="panel" id="quickstart">
    <div class="panel-header">
      <h2>Quickstart &amp; Integration</h2>
      <span class="live-note" id="copy-status" role="status" aria-live="polite"></span>
    </div>

    <div class="tablist" role="tablist" aria-label="Integration examples">
      <button type="button" role="tab" id="tab-curl" aria-selected="true" aria-controls="panel-curl">cURL</button>
      <button type="button" role="tab" id="tab-sdk" aria-selected="false" aria-controls="panel-sdk" tabindex="-1">SDK / WebSocket</button>
      <button type="button" role="tab" id="tab-cli" aria-selected="false" aria-controls="panel-cli" tabindex="-1">CLI &amp; Admin</button>
    </div>

    <div id="panel-curl" role="tabpanel" aria-labelledby="tab-curl">
      <div class="copy-bar">
        <span class="live-note">Register, create a webhook channel, ingest an event, and poll messages:</span>
        <button type="button" class="copy-btn" data-copy-target="code-curl">Copy snippet</button>
      </div>
      <pre class="code-block" id="code-curl"></pre>
    </div>

    <div id="panel-sdk" role="tabpanel" aria-labelledby="tab-sdk" hidden>
      <div class="copy-bar">
        <span class="live-note">Connect via WebSocket with ping/pong auto-response and real-time message delivery:</span>
        <button type="button" class="copy-btn" data-copy-target="code-sdk">Copy snippet</button>
      </div>
      <pre class="code-block" id="code-sdk"></pre>
    </div>

    <div id="panel-cli" role="tabpanel" aria-labelledby="tab-cli" hidden>
      <div class="copy-bar">
        <span class="live-note">Point your CHAOS extension, TUI, or CLI at this relay origin:</span>
        <button type="button" class="copy-btn" data-copy-target="code-cli">Copy snippet</button>
      </div>
      <pre class="code-block" id="code-cli"></pre>
    </div>
  </section>

  <section class="panel" id="console">
    <div class="panel-header">
      <h2>Interactive API &amp; WebSocket Self-Test Console</h2>
      <div class="panel-controls">
        <button type="button" class="primary" id="run-e2e-btn">Run E2E Self-Test (<kbd>s</kbd>)</button>
        <button type="button" id="ws-connect-btn">Connect WS</button>
        <button type="button" id="ws-ping-btn" disabled>Send Ping</button>
        <button type="button" id="clear-log-btn">Clear Log</button>
      </div>
    </div>
    <p class="live-note" id="console-status" role="status" aria-live="polite">
      Runs an ephemeral ECDSA P-256 session in your browser: register &rarr; signed channel create &rarr; WebSocket connect &rarr; webhook push &rarr; reply &rarr; cleanup.
    </p>
    <div class="console-log" id="console-log" aria-label="Self-test output log"></div>
  </section>

  <section class="panel" id="endpoints">
    <div class="panel-header">
      <h2>API Endpoints</h2>
      <div class="panel-controls">
        <label for="endpoint-filter" class="visually-hidden">Filter endpoints</label>
        <input type="search" id="endpoint-filter" class="filter-input" placeholder="Filter endpoints (press /)..." autocomplete="off">
      </div>
    </div>
    <div class="table-wrap">
      <table>
        <caption>CHAOS Relay HTTP and WebSocket routes</caption>
        <thead>
          <tr>
            <th scope="col">Method</th>
            <th scope="col">Path</th>
            <th scope="col">Auth</th>
            <th scope="col">Purpose</th>
          </tr>
        </thead>
        <tbody id="endpoints-tbody"></tbody>
      </table>
    </div>
  </section>
</main>

<footer class="site-footer">
  <div class="container footer-inner">
    <span>CHAOS Relay &mdash; Cloudflare Workers + Durable Objects SQLite</span>
    <span>Press <kbd>?</kbd> for keyboard shortcuts</span>
  </div>
</footer>

<dialog id="shortcuts-dialog" closedby="any" aria-labelledby="shortcuts-title">
  <div class="dialog-head">
    <h2 id="shortcuts-title">Keyboard Shortcuts</h2>
    <button type="button" id="close-shortcuts-btn" aria-label="Close shortcuts dialog">&times;</button>
  </div>
  <ul class="shortcut-list">
    <li><span>Refresh live health status</span><kbd>r</kbd></li>
    <li><span>Toggle dark / light theme</span><kbd>t</kbd></li>
    <li><span>Run end-to-end relay self-test</span><kbd>s</kbd></li>
    <li><span>Filter API endpoints</span><kbd>/</kbd></li>
    <li><span>Show this shortcuts help</span><kbd>?</kbd></li>
  </ul>
</dialog>

<script>
(() => {
  const BASE = location.origin;
  const WS_BASE = BASE.replace(/^http/, "ws");
  document.getElementById("origin-label").textContent = BASE;

  // Populate dynamic quickstart snippets using textContent (zero XSS)
  document.getElementById("code-curl").textContent = [
    "# 1. Register an ephemeral session",
    "CREDS=$(curl -s -X POST " + BASE + "/auth/register)",
    "API_KEY=$(echo \\"$CREDS\\" | jq -r .apiKey)",
    "",
    "# 2. Create a webhook channel",
    "CH=$(curl -s -X POST " + BASE + "/channels \\\\",
    "  -H \\"Authorization: Bearer $API_KEY\\" \\\\",
    "  -H \\"Content-Type: application/json\\" \\\\",
    "  -d '{\\"type\\":\\"webhook\\",\\"direction\\":\\"bidirectional\\"}')",
    "WEBHOOK_URL=$(echo \\"$CH\\" | jq -r .webhookUrl)",
    "",
    "# 3. Send an inbound webhook and poll /messages",
    "curl -s -X POST \\"$WEBHOOK_URL\\" -H \\"Content-Type: application/json\\" -d '{\\"text\\":\\"hello\\"}'",
    "curl -s " + BASE + "/messages -H \\"Authorization: Bearer $API_KEY\\""
  ].join("\\n");

  document.getElementById("code-sdk").textContent = [
    "const res = await fetch(\\"" + BASE + "/auth/register\\", { method: \\"POST\\" });",
    "const { apiKey } = await res.json();",
    "",
    "const ws = new WebSocket(\\"" + WS_BASE + "/ws?token=\\" + encodeURIComponent(apiKey));",
    "ws.addEventListener(\\"open\\", () => ws.send(JSON.stringify({ type: \\"ping\\" })));",
    "ws.addEventListener(\\"message\\", (e) => {",
    "  const frame = JSON.parse(e.data);",
    "  if (frame.type === \\"message\\") console.log(\\"Inbound:\\", frame.message);",
    "});"
  ].join("\\n");

  document.getElementById("code-cli").textContent = [
    "# Configure CHAOS extension / TUI relay URL:",
    "RELAY_URL=" + BASE,
    "",
    "# Open per-user channel manager via device-link:",
    "#   chaos-relay configure",
    "# Or visit: " + BASE + "/app",
    "# Operator dashboard: " + BASE + "/admin"
  ].join("\\n");

  // Endpoints table data
  const ENDPOINTS = [
    ["GET", "/health", "Public", "Liveness probe, storage counters, WebSocket count (?deep=1 for live SQLite check)"],
    ["POST", "/auth/register", "Public", "Create or reclaim a session (optional ECDSA P-256 publicKey)"],
    ["GET", "/ws?token=<apiKey>", "API Key", "Hibernating WebSocket stream for real-time push, ping/pong, replies, MCP"],
    ["GET", "/messages?since=", "Bearer / Signed", "Poll inbound messages (24h retention, max 100 per user)"],
    ["GET", "/messages/:id/attachments/:attId", "Signed (ECDSA)", "Retrieve inbound attachment from R2 (Cloudflare Email Routing), Telegram, or Resend"],
    ["POST", "/reply", "Bearer / Signed", "Send validated reply to Telegram, Discord, Email, or Webhook response queue"],
    ["POST", "/typing", "Bearer / Signed", "Forward typing indicator to Telegram or Discord"],
    ["GET / POST", "/channels", "Bearer / Signed", "List or create channels (webhook, telegram, discord, email, slack)"],
    ["PATCH / DELETE", "/channels/:id", "Bearer / Signed", "Update channel name/prompt/allowlists or delete channel"],
    ["POST", "/channels/*/register", "Bearer / Signed", "Register telegram, discord, or email channel with provider setup"],
    ["POST", "/webhook/:id?token=", "URL Token", "Generic inbound webhook ingestion"],
    ["POST", "/telegram/:id?secret=", "URL Secret", "Telegram Bot API webhook with pairing flow and allowlist"],
    ["POST", "/discord/:id?secret=", "URL Secret", "Discord webhook/interaction endpoint with pairing flow"],
    ["POST / GET", "/email/inbound, /email/verify", "CF Email / Token", "Cloudflare Email Routing inbound & verification link (plus legacy webhook parity)"],
    ["GET", "/responses/:channelId", "Public", "Poll outbound agent replies for a webhook channel"],
    ["POST / GET / DEL", "/mcp/:agentId", "Bearer / Signed", "Streamable HTTP MCP server bridged to extension over WebSocket"],
    ["GET / POST", "/app, /app/device-link", "Device Link", "Per-user browser channel manager (single-use device-link redemption)"],
    ["GET / POST / DEL", "/admin, /admin/*", "Admin Cookie", "Operator dashboard, session inspector, and KV/SQLite browser"]
  ];

  const tbody = document.getElementById("endpoints-tbody");
  function renderEndpoints(filter = "") {
    const q = filter.trim().toLowerCase();
    tbody.replaceChildren();
    for (const [method, path, auth, desc] of ENDPOINTS) {
      if (q && !(method + " " + path + " " + auth + " " + desc).toLowerCase().includes(q)) {
        continue;
      }
      const tr = document.createElement("tr");
      const tdM = document.createElement("td");
      const codeM = document.createElement("code");
      codeM.className = "inline";
      codeM.textContent = method;
      tdM.appendChild(codeM);

      const tdP = document.createElement("td");
      const codeP = document.createElement("code");
      codeP.className = "inline";
      codeP.textContent = path;
      tdP.appendChild(codeP);

      const tdA = document.createElement("td");
      tdA.textContent = auth;

      const tdD = document.createElement("td");
      tdD.textContent = desc;

      tr.append(tdM, tdP, tdA, tdD);
      tbody.appendChild(tr);
    }
  }
  renderEndpoints();
  const filterInput = document.getElementById("endpoint-filter");
  filterInput.addEventListener("input", () => renderEndpoints(filterInput.value));

  // Theme toggle (two-state manual override over system default)
  const themeBtn = document.getElementById("theme-toggle");
  const metaColorScheme = document.querySelector('meta[name="color-scheme"]');
  function currentEffectiveDark() {
    const dt = document.documentElement.dataset.theme;
    if (dt === "dark") return true;
    if (dt === "light") return false;
    return matchMedia("(prefers-color-scheme: dark)").matches;
  }
  function updateThemeButton() {
    const saved = localStorage.getItem("chaos-color-scheme");
    const isDark = currentEffectiveDark();
    themeBtn.textContent = saved ? ("Theme: " + (saved === "dark" ? "Dark" : "Light")) : ("Theme: System (" + (isDark ? "Dark" : "Light") + ")");
    themeBtn.setAttribute("aria-pressed", String(Boolean(saved)));
  }
  function toggleTheme() {
    const next = currentEffectiveDark() ? "light" : "dark";
    localStorage.setItem("chaos-color-scheme", next);
    document.documentElement.dataset.theme = next;
    metaColorScheme.content = next;
    updateThemeButton();
  }
  themeBtn.addEventListener("click", toggleTheme);
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", updateThemeButton);
  updateThemeButton();

  // Accessible tabs with ArrowLeft/ArrowRight navigation
  const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
  function activateTab(tab) {
    for (const t of tabs) {
      const selected = t === tab;
      t.setAttribute("aria-selected", String(selected));
      t.tabIndex = selected ? 0 : -1;
      const panel = document.getElementById(t.getAttribute("aria-controls"));
      if (panel) panel.hidden = !selected;
    }
  }
  tabs.forEach((tab, idx) => {
    tab.addEventListener("click", () => activateTab(tab));
    tab.addEventListener("keydown", (e) => {
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        e.preventDefault();
        const dir = e.key === "ArrowRight" ? 1 : -1;
        const next = tabs[(idx + dir + tabs.length) % tabs.length];
        activateTab(next);
        next.focus();
      }
    });
  });

  // Copy buttons
  const copyStatus = document.getElementById("copy-status");
  document.querySelectorAll(".copy-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const target = document.getElementById(btn.dataset.copyTarget);
      if (!target) return;
      try {
        await navigator.clipboard.writeText(target.textContent || "");
        copyStatus.textContent = "Copied snippet to clipboard.";
      } catch {
        copyStatus.textContent = "Clipboard unavailable — select text to copy.";
      }
    });
  });

  // Health diagnostics
  async function loadHealth(deep = false) {
    const badge = document.getElementById("health-badge");
    const detail = document.getElementById("health-detail");
    const t0 = performance.now();
    try {
      const res = await fetch("/health" + (deep ? "?deep=1" : ""));
      const ms = Math.round(performance.now() - t0);
      const data = await res.json();
      const healthy = res.ok && data.status === "ok";
      badge.textContent = healthy ? "Healthy (OK)" : "Degraded";
      badge.className = "status-badge " + (healthy ? "status-ok" : "status-err");

      document.getElementById("m-version").textContent = String(data.version || "?");
      document.getElementById("m-runtime").textContent = String(data.runtime || "relay");
      document.getElementById("m-kv").textContent = data.kv ? "Connected" : "Unavailable";
      document.getElementById("m-ws").textContent = String(data.websockets ?? 0);
      const ops = data.kvStats ? (data.kvStats.ops + " / " + data.kvStats.errors) : "0 / 0";
      document.getElementById("m-ops").textContent = ops;
      document.getElementById("m-latency").textContent = ms + "ms";

      let msg = "Checked at " + new Date().toLocaleTimeString() + " (" + ms + "ms)";
      if (data.kvLive) {
        msg += " — Deep SQLite probe: " + (data.kvLive.ok ? "ok (" + data.kvLive.ms + "ms)" : data.kvLive.error);
      }
      detail.textContent = msg;
    } catch (err) {
      badge.textContent = "Offline";
      badge.className = "status-badge status-err";
      detail.textContent = "Failed to fetch /health: " + (err instanceof Error ? err.message : String(err));
    }
  }
  document.getElementById("refresh-health-btn").addEventListener("click", () => loadHealth(false));
  document.getElementById("deep-health-btn").addEventListener("click", () => loadHealth(true));
  loadHealth(false);

  // Self-test console
  const logBox = document.getElementById("console-log");
  const consoleStatus = document.getElementById("console-status");
  function appendLog(text, kind = "info") {
    const row = document.createElement("div");
    row.className = "log-line log-" + kind;
    const ts = document.createElement("span");
    ts.className = "log-ts";
    ts.textContent = new Date().toISOString().slice(11, 23);
    const body = document.createElement("span");
    body.textContent = text;
    row.append(ts, body);
    logBox.appendChild(row);
    logBox.scrollTop = logBox.scrollHeight;
  }

  document.getElementById("clear-log-btn").addEventListener("click", () => {
    logBox.replaceChildren();
    consoleStatus.textContent = "Log cleared.";
  });

  async function signedFetch(url, opts, creds) {
    const parsed = new URL(url, BASE);
    const ts = new Date().toISOString();
    const nonce = crypto.randomUUID();
    const bodyStr = opts.body ? String(opts.body) : "";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(bodyStr));
    const bodyHash = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
    const payload = ts + "|" + nonce + "|" + parsed.pathname + "|" + bodyHash;
    const sigBuf = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      creds.privateKey,
      new TextEncoder().encode(payload),
    );
    const sigB64 = btoa(String.fromCharCode(...new Uint8Array(sigBuf)));
    return fetch(parsed.toString(), {
      ...opts,
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + creds.apiKey,
        "X-Timestamp": ts,
        "X-Nonce": nonce,
        "X-Signature": sigB64,
        ...(opts.headers || {}),
      },
    });
  }

  let runningTest = false;
  async function runE2eSelfTest() {
    if (runningTest) return;
    runningTest = true;
    const btn = document.getElementById("run-e2e-btn");
    const heroBtn = document.getElementById("hero-selftest-btn");
    btn.disabled = true;
    heroBtn.disabled = true;
    consoleStatus.textContent = "Running end-to-end self-test...";
    appendLog("Starting end-to-end relay self-test...", "info");

    let creds = null;
    let channelId = null;
    let ws = null;
    try {
      const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
      const publicKey = await crypto.subtle.exportKey("jwk", kp.publicKey);
      const tReg = performance.now();
      const regRes = await fetch("/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ publicKey }),
      });
      if (!regRes.ok) throw new Error("Register failed: HTTP " + regRes.status);
      const regData = await regRes.json();
      creds = { userId: regData.userId, apiKey: regData.apiKey, privateKey: kp.privateKey };
      appendLog("PASS POST /auth/register (" + Math.round(performance.now() - tReg) + "ms) userId=" + creds.userId.slice(0, 8) + "...", "pass");

      const chRes = await signedFetch("/channels", {
        method: "POST",
        body: JSON.stringify({ type: "webhook", direction: "bidirectional", name: "self-test" }),
      }, creds);
      if (chRes.status !== 201) throw new Error("Create channel failed: HTTP " + chRes.status);
      const chData = await chRes.json();
      channelId = chData.channel.id;
      appendLog("PASS POST /channels (201) id=" + channelId.slice(0, 8) + "...", "pass");

      ws = new WebSocket(WS_BASE + "/ws?token=" + encodeURIComponent(creds.apiKey));
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("WebSocket connect timeout")), 5000);
        ws.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
        ws.addEventListener("error", () => { clearTimeout(timer); reject(new Error("WebSocket error")); }, { once: true });
      });
      appendLog("PASS WS /ws connected", "pass");

      const pongPromise = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Ping/pong timeout")), 5000);
        const onMsg = (ev) => {
          const d = JSON.parse(ev.data);
          if (d.type === "pong") { clearTimeout(timer); ws.removeEventListener("message", onMsg); resolve(d); }
        };
        ws.addEventListener("message", onMsg);
      });
      ws.send(JSON.stringify({ type: "ping" }));
      await pongPromise;
      appendLog("PASS WS ping -> pong", "pass");

      const wsMsgPromise = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("WS message delivery timeout")), 6000);
        const onMsg = (ev) => {
          const d = JSON.parse(ev.data);
          if (d.type === "message" && d.message?.channelId === channelId) {
            clearTimeout(timer);
            ws.removeEventListener("message", onMsg);
            resolve(d.message);
          }
        };
        ws.addEventListener("message", onMsg);
      });

      const whRes = await fetch(chData.webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Webhook-Source": "browser-selftest" },
        body: JSON.stringify({ text: "hello from self-test" }),
      });
      if (!whRes.ok) throw new Error("Webhook failed: HTTP " + whRes.status);
      const whData = await whRes.json();
      appendLog("PASS POST /webhook -> messageId=" + whData.messageId.slice(0, 8) + "...", "pass");

      const delivered = await wsMsgPromise;
      appendLog("PASS WS push received message (" + delivered.from + ")", "pass");

      const replyRes = await signedFetch("/reply", {
        method: "POST",
        body: JSON.stringify({ channelType: "webhook", channelId, replyTo: whData.messageId, content: "self-test reply ok" }),
      }, creds);
      if (!replyRes.ok) throw new Error("Reply failed: HTTP " + replyRes.status);
      appendLog("PASS POST /reply stored response", "pass");

      const respRes = await fetch("/responses/" + encodeURIComponent(channelId));
      const respData = await respRes.json();
      if (!respData.responses?.length) throw new Error("No responses returned");
      appendLog("PASS GET /responses/" + channelId.slice(0, 8) + "... (" + respData.responses.length + " item)", "pass");

      consoleStatus.textContent = "Self-test passed (all checks OK).";
      appendLog("ALL E2E CHECKS PASSED.", "pass");
      loadHealth(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      appendLog("FAIL: " + msg, "fail");
      consoleStatus.textContent = "Self-test failed: " + msg;
    } finally {
      if (ws && ws.readyState === WebSocket.OPEN) ws.close();
      if (creds && channelId) {
        await signedFetch("/channels/" + encodeURIComponent(channelId), { method: "DELETE" }, creds).catch(() => {});
        appendLog("Cleaned up temporary channel " + channelId.slice(0, 8) + "...", "info");
      }
      btn.disabled = false;
      heroBtn.disabled = false;
      runningTest = false;
    }
  }

  document.getElementById("run-e2e-btn").addEventListener("click", runE2eSelfTest);
  document.getElementById("hero-selftest-btn").addEventListener("click", () => {
    document.getElementById("console").scrollIntoView({ behavior: "smooth" });
    runE2eSelfTest();
  });

  // Manual WebSocket tester
  let manualWs = null;
  const wsBtn = document.getElementById("ws-connect-btn");
  const pingBtn = document.getElementById("ws-ping-btn");
  wsBtn.addEventListener("click", async () => {
    if (manualWs && manualWs.readyState === WebSocket.OPEN) {
      manualWs.close();
      return;
    }
    wsBtn.disabled = true;
    try {
      const r = await fetch("/auth/register", { method: "POST" });
      const { apiKey } = await r.json();
      manualWs = new WebSocket(WS_BASE + "/ws?token=" + encodeURIComponent(apiKey));
      manualWs.addEventListener("open", () => {
        appendLog("Manual WS connected.", "pass");
        wsBtn.textContent = "Disconnect WS";
        wsBtn.disabled = false;
        pingBtn.disabled = false;
        loadHealth(false);
      });
      manualWs.addEventListener("message", (ev) => {
        appendLog("WS <- " + ev.data, "info");
      });
      manualWs.addEventListener("close", () => {
        appendLog("Manual WS closed.", "info");
        wsBtn.textContent = "Connect WS";
        wsBtn.disabled = false;
        pingBtn.disabled = true;
        loadHealth(false);
      });
    } catch (err) {
      appendLog("Manual WS failed: " + String(err), "fail");
      wsBtn.disabled = false;
    }
  });
  pingBtn.addEventListener("click", () => {
    if (manualWs && manualWs.readyState === WebSocket.OPEN) {
      const frame = JSON.stringify({ type: "ping" });
      manualWs.send(frame);
      appendLog("WS -> " + frame, "info");
    }
  });

  // Shortcuts dialog & global keyboard shortcuts
  const dlg = document.getElementById("shortcuts-dialog");
  document.getElementById("shortcuts-btn").addEventListener("click", () => dlg.showModal());
  document.getElementById("close-shortcuts-btn").addEventListener("click", () => dlg.close());

  document.addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : "";
    if (tag === "input" || tag === "textarea" || tag === "select") {
      if (e.key === "Escape") e.target.blur();
      return;
    }
    if (dlg.open) return;
    if (e.key === "r") { e.preventDefault(); loadHealth(false); }
    else if (e.key === "t") { e.preventDefault(); toggleTheme(); }
    else if (e.key === "s") { e.preventDefault(); runE2eSelfTest(); }
    else if (e.key === "/") { e.preventDefault(); filterInput.focus(); }
    else if (e.key === "?") { e.preventDefault(); dlg.showModal(); }
  });
})();
</script>
</body>
</html>`;
}
