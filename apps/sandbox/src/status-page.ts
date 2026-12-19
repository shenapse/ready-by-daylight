import { resolveLocalizedText } from '@rbd/catalog';
import { html, raw } from 'hono/html';
import { diagnosticsSummary, isUsingLastGood } from './queries.js';
import type { WorkspaceSnapshot } from './workspace.js';

const STYLE = `
:root { color-scheme: dark; --bg: #0f1115; --panel: #171a21; --line: #2a2f3a; --text: #e6e8ee; --muted: #9aa3b5; --ok: #4ade80; --warning: #facc15; --error: #f87171; --link: #93c5fd; }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: 16px/1.5 system-ui, sans-serif; }
main { max-width: 56rem; margin: 0 auto; padding: 2rem 1rem 4rem; }
h1 { margin: 0; font-size: 1.6rem; }
h2 { margin: 2.5rem 0 .75rem; font-size: 1.1rem; }
p { margin: .25rem 0; }
code, pre { font-family: ui-monospace, monospace; font-size: .875rem; overflow-wrap: anywhere; }
pre { margin: .5rem 0 1rem; padding: .75rem 1rem; background: var(--panel); border: 1px solid var(--line); border-radius: 6px; white-space: pre-wrap; }
a { color: var(--link); }
ul { margin: 0; padding: 0; list-style: none; }
li { padding: .6rem 0; border-top: 1px solid var(--line); }
li:first-child { border-top: 0; }
.muted { color: var(--muted); }
.ok { color: var(--ok); } .warning { color: var(--warning); } .error { color: var(--error); }
`;

const LIVE_RELOAD = `
const connect = () => {
  const socket = new WebSocket(location.origin.replace(/^http/, 'ws') + '/ws');
  socket.onmessage = ({ data }) => {
    if (JSON.parse(data).revision !== Number(document.body.dataset.revision)) location.reload();
  };
  socket.onclose = () => setTimeout(connect, 2000);
};
connect();
`;

/** Shown at `/` while the web app has not been built. */
export function renderStatusPage(snapshot: WorkspaceSnapshot, origin: string) {
  const { dirPath, files, revision, updatedAt, compileResult, lastGoodRuleset } = snapshot;
  const { ok, errorCount, warningCount, diagnostics } = diagnosticsSummary(compileResult);
  const ruleset = compileResult.ruleset ?? lastGoodRuleset;
  const name = resolveLocalizedText(ruleset?.name) || 'Ready by Daylight Sandbox';
  const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${name} - Sandbox</title>
<style>${raw(STYLE)}</style>
</head>
<body data-revision="${revision}">
<main>
<h1>${name}</h1>
<p class="muted"><code>${dirPath}</code></p>
<p class="${ok ? 'ok' : 'error'}">${
    ok ? 'The ruleset is valid' : `The ruleset has ${count(errorCount, 'error')}`
  }${warningCount > 0 ? ` (${count(warningCount, 'warning')})` : ''}</p>
${isUsingLastGood(snapshot) ? html`<p class="muted">Build checks use the last valid version until the errors are fixed.</p>` : ''}
<p class="muted">Updated ${updatedAt}. This page reloads when a file changes.</p>

<h2>Diagnostics</h2>
${
  diagnostics.length === 0
    ? html`<p class="muted">No errors or warnings.</p>`
    : html`<ul>${diagnostics.map(
        ({ severity, file, line, column, message }) => html`<li>
<span class="${severity}">${severity}</span> <code>${[file, line, column].filter((part) => part !== undefined).join(':')}</code>
<p>${message}</p></li>`,
      )}</ul>`
}

<h2>Downloads</h2>
<ul>
<li><a href="/api/sandbox/export/zip">Source bundle (.zip)</a> <span class="muted">for uploading to Production</span></li>
<li><a href="/api/sandbox/export/markdown">Rulebook in English (Markdown)</a></li>
<li><a href="/api/sandbox/export/markdown?locale=ja">Rulebook in Japanese (Markdown)</a></li>
<li><a href="/api/sandbox/export/json">Compiled ruleset (.json)</a></li>
</ul>

<h2>Connect an AI agent (MCP)</h2>
<p>Over HTTP, while this server is running:</p>
<pre>claude mcp add --transport http rbd ${origin}/mcp</pre>
<p>Over stdio, with the <code>rbd</code> command installed:</p>
<pre>claude mcp add rbd -- rbd mcp /path/to/your/ruleset</pre>

<h2>${count(Object.keys(files).length, 'file')}</h2>
<ul>${Object.keys(files).map(
    (path) => html`<li><code>${path}</code></li>`,
  )}</ul>

<p class="muted">The full Studio appears here once the web app is built: <code>pnpm --filter @rbd/web build</code></p>
</main>
<script>${raw(LIVE_RELOAD)}</script>
</body>
</html>`;
}
