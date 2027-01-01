import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import type { Server } from 'node:http';
import { isIP } from 'node:net';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type BalancingFileMap, compileRuleset, normalizeWorkspacePath, packBundleZip, runtimeEnvironment, unpackBundleZip, withoutProvenance } from '@rbd/core';
import { serve } from '@hono/node-server';
import { createNodeWebSocket } from '@hono/node-ws';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { getMimeType } from 'hono/utils/mime';
import type { WSContext } from 'hono/ws';
import { z } from 'zod/v4';
import {
  checkBuild,
  checkBuildSchema,
  diffFromBaseline,
  diffWorkspace,
  explainKiller,
  explainSchema,
  exportRulebook,
  handleMcpJsonRpc,
  isUsingLastGood,
  localeSchema,
  MCP_PROTOCOL_VERSIONS,
  MCP_SERVER_INFO,
  mcpParseError,
  parseInput,
  reportError,
  requireCompiled,
  reviewFromBaseline,
  SandboxError,
} from '@rbd/mcp';
import { readIcon } from './assets.js';
import { renderStatusPage } from './status-page.js';
import type { SandboxWorkspaceManager, WorkspaceSnapshot } from './workspace.js';

export const SANDBOX_DEFAULT_PORT = 4321;
const MAX_BODY_BYTES = 16 * 1024 * 1024;

export interface SandboxAppOptions {
  /** Built web app. Defaults to `RBD_WEB_DIST`, then the one in this package, then `apps/web/dist`. */
  webDistDir?: string;
  /**
   * The only folder game icons come from (see `resolveAssetSource`). Defaults to the web app's own,
   * which only a source checkout has.
   */
  assetsDir?: string;
  /** Host names or non-loopback IP addresses to accept besides local ones. Defaults to the comma-separated `RBD_ALLOWED_HOSTS`. */
  allowedHosts?: string[];
}

export interface SandboxApp {
  app: Hono;
  /** Adds `/ws` support to a running Node server. */
  injectWebSocket: (server: Server) => void;
  close: () => void;
}

/**
 * The npm package has the web app next to this bundle. In the repository, both `src/` and the bundled
 * `dist/` sit directly below `apps/sandbox`.
 */
function defaultWebDist(): string {
  if (process.env.RBD_WEB_DIST) return process.env.RBD_WEB_DIST;
  const packaged = fileURLToPath(new URL('./studio', import.meta.url));
  return existsSync(packaged) ? packaged : fileURLToPath(new URL('../../web/dist', import.meta.url));
}

const ICON_PREFIX = '/game-icons/';

export function createSandboxApp(
  manager: SandboxWorkspaceManager,
  {
    webDistDir = defaultWebDist(),
    assetsDir = join(webDistDir, ICON_PREFIX),
    allowedHosts = (process.env.RBD_ALLOWED_HOSTS ?? '').split(',').map((host) => host.trim()).filter(Boolean),
  }: SandboxAppOptions = {},
): SandboxApp {
  const app = new Hono();
  const allowedHostSet = normalizeAllowedHosts(allowedHosts);
  const { injectWebSocket, upgradeWebSocket, wss } = createNodeWebSocket({ app });

  app.onError((error, c) => {
    const { status, body } = reportError(error);
    if (status === 500) console.error('[rbd]', error);
    return c.json(body, status);
  });
  app.use(async (c, next) => {
    requireLocalCaller(c, allowedHostSet);
    await next();
  });
  app.use(
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: () => {
        throw new SandboxError(413, 'body_too_large', `Request body exceeds ${MAX_BODY_BYTES} bytes`);
      },
    }),
  );

  // --- API -----------------------------------------------------------------

  // The Studio only reviews: nothing here writes workspace files (`/snapshot` moves the in-memory
  // baseline). Edits go through `/mcp`, `rbd mcp` or an editor, and the watcher reports them.

  const api = new Hono()
    .get('/state', async (c) => c.json(sandboxState(await manager.refresh())))
    .get('/file', async (c) => {
      const { path } = parseInput(z.object({ path: z.string() }), c.req.query());
      const { files } = await manager.refresh();
      const normalized = normalizeWorkspacePath(path);
      if (!normalized || !Object.hasOwn(files, normalized)) {
        throw new SandboxError(404, 'file_not_found', `The workspace has no file ${JSON.stringify(path)}`);
      }
      return c.json({ path: normalized, content: files[normalized] });
    })
    .get('/explain/:killerSlug', async (c) => {
      const entitySlugs = c.req.queries('entity');
      const { category, locale } = c.req.query();
      const input = parseInput(explainSchema, {
        killerSlug: c.req.param('killerSlug'),
        category,
        entitySlugs,
        locale,
      });
      return c.json(explainKiller(await manager.refresh(), input, 'entities'));
    })
    .post('/check-build', async (c) => {
      const input = parseInput(checkBuildSchema, await readJson(c));
      return c.json(checkBuild(await manager.refresh(), input));
    })
    .post('/diff', async (c) => {
      const { locale, files, zipBase64 } = parseInput(diffRequestSchema, await readJson(c, {}));
      const uploaded = files ?? (zipBase64 === undefined ? undefined : unpackBase64Zip(zipBase64));
      return c.json({
        against: uploaded ? 'upload' : 'baseline',
        ...diffWorkspace(await manager.refresh(), locale, uploaded && compileUpload(uploaded)),
      });
    })
    .post('/snapshot', async (c) => {
      await manager.refresh();
      const { revision, updatedAt } = await manager.snapshotBaseline();
      return c.json({ ok: true, revision, updatedAt });
    })
    .get('/export/zip', async (c) => {
      const snapshot = await manager.refresh();
      const bytes = packBundleZip(snapshot.files);
      return c.body(bytes as Uint8Array<ArrayBuffer>, 200, {
        'Content-Type': 'application/zip',
        'Content-Disposition': attachment(snapshot, 'zip'),
      });
    })
    .get('/export/json', async (c) => {
      const snapshot = await manager.refresh();
      return c.body(JSON.stringify(requireCompiled(snapshot.compileResult), null, 2), 200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': attachment(snapshot, 'json'),
      });
    })
    .get('/export/markdown', async (c) => {
      const locale = parseInput(localeSchema, c.req.query('locale'));
      const snapshot = await manager.refresh();
      return c.body(exportRulebook(snapshot, { locale }), 200, {
        'Content-Type': 'text/markdown; charset=utf-8',
        'Content-Disposition': attachment(snapshot, 'md'),
      });
    });

  app.get('/api/health', (c) => c.json({ ok: true, mode: 'sandbox' }));
  app.get('/api/version', (c) => c.json(runtimeEnvironment()));
  app.route('/api/sandbox', api);
  app.all('/api/*', (c) => c.json({ error: 'not_found', message: 'No such endpoint' }, 404));

  // --- MCP -----------------------------------------------------------------

  app.get('/mcp', (c) => {
    // MCP clients probe for a server-to-client event stream, which this server does not offer.
    const accept = c.req.header('Accept') ?? '';
    if (accept.includes('text/event-stream') && !accept.includes('application/json')) {
      return c.body(null, 405, { Allow: 'GET, POST' });
    }
    return c.json({
      ...MCP_SERVER_INFO,
      transport: 'streamable-http',
      endpoint: '/mcp',
      protocolVersions: MCP_PROTOCOL_VERSIONS,
      capabilities: { tools: {}, resources: {} },
    });
  });
  app.post('/mcp', async (c) => {
    let request: unknown;
    try {
      request = await c.req.json();
    } catch (error) {
      if (error instanceof SandboxError) throw error;
      return c.json(mcpParseError(), 400);
    }
    const response = await handleMcpJsonRpc(request, manager);
    return response ? c.json(response) : c.body(null, 202);
  });
  app.all('/mcp', (c) => c.body(null, 405, { Allow: 'GET, POST' }));

  // --- WebSocket -----------------------------------------------------------

  const sockets = new Set<WSContext>();
  const updateMessage = ({ revision, updatedAt, compileResult }: WorkspaceSnapshot): string =>
    JSON.stringify({ type: 'sandbox:update', revision, updatedAt, ok: compileResult.ok });
  const stopUpdates = manager.onUpdate((snapshot) => {
    const message = updateMessage(snapshot);
    for (const socket of sockets) socket.send(message);
  });
  app.get(
    '/ws',
    upgradeWebSocket(() => ({
      onOpen: (_event, socket) => {
        sockets.add(socket);
        // Lets a client that reconnects notice what it missed.
        socket.send(updateMessage(manager.snapshot));
      },
      onClose: (_event, socket) => void sockets.delete(socket),
    })),
    (c) => c.json({ error: 'upgrade_required', message: 'Connect with a WebSocket client' }, 426),
  );

  // --- Web app -------------------------------------------------------------

  app.get('*', async (c) => {
    const path = decodePath(c.req.path);
    // Before the web app's files, so that a missing icon is never taken from a second place.
    if (path?.startsWith(ICON_PREFIX)) {
      const icon = await readIcon(assetsDir, path.slice(ICON_PREFIX.length));
      if (!icon) return c.notFound();
      return c.body(icon, 200, {
        'Content-Type': 'image/webp',
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
      });
    }
    const index = await readStatic(webDistDir, 'index.html');
    if (!index) {
      return c.req.path === '/'
        ? c.html(renderStatusPage(await manager.refresh(), new URL(c.req.url).origin))
        : c.notFound();
    }
    const asset = path === null || path === '/' ? null : await readStatic(webDistDir, `.${path}`);
    if (asset) {
      return c.body(asset, 200, {
        'Content-Type': getMimeType(path!) ?? 'application/octet-stream',
        // Vite puts a content hash in the names of files under assets/.
        'Cache-Control': path!.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      });
    }
    // Client-side routes have no extension; a missing script must not be answered with HTML.
    if (path === null || extname(path) !== '') return c.notFound();
    return c.body(index, 200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
  });

  return {
    app,
    injectWebSocket,
    close: () => {
      stopUpdates();
      for (const client of wss.clients) client.terminate();
      wss.close();
    },
  };
}

// ---------------------------------------------------------------------------
// Requests and responses
// ---------------------------------------------------------------------------

function parseHostHeader(host: string): URL | null {
  if (!host || /[\s/?#@]/.test(host)) return null;
  try {
    const url = new URL(`http://${host}`);
    if (url.username !== '' || url.password !== '' || url.pathname !== '/' || url.search !== '' || url.hash !== '') {
      return null;
    }
    return url;
  } catch {
    return null;
  }
}

function stripBrackets(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
}

function isLoopbackIp(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) return ip.startsWith('127.');
  if (version === 6) return ip === '::1';
  return false;
}

function normalizeAllowedHosts(hosts: readonly string[]): Set<string> {
  const normalized = new Set<string>();
  for (const raw of hosts) {
    const entry = raw.trim();
    if (!entry) continue;
    const candidate = isIP(entry) === 6 ? `[${entry}]` : entry;
    const parsed = parseHostHeader(candidate);
    if (parsed) normalized.add(parsed.hostname);
  }
  return normalized;
}

function isAllowedHost(hostname: string, allowed: ReadonlySet<string>): boolean {
  if (allowed.has(hostname)) return true;
  const bare = stripBrackets(hostname);
  if (isIP(bare) !== 0 || hostname.startsWith('[')) return isLoopbackIp(bare);
  return !hostname.includes('.') || /\.(?:localhost|local|internal)$/.test(hostname);
}

/**
 * The server can edit files (over `/mcp`) and has no login, so other web sites and unexpected network hosts must
 * not be able to reach it: neither cross-site (checked by `Origin`) nor by pointing another domain
 * or non-loopback IP at this machine (checked by `Host`). Only loopback IPs (`127.0.0.0/8`, `::1`),
 * dotless local names, and `.localhost`/`.local`/`.internal` names are allowed without configuration;
 * non-loopback IPs or external host names must be added to `RBD_ALLOWED_HOSTS`.
 */
function requireLocalCaller(c: Context, allowed: ReadonlySet<string>): void {
  const host = c.req.header('Host') ?? new URL(c.req.url).host;
  const hostUrl = parseHostHeader(host);
  if (!hostUrl || !isAllowedHost(hostUrl.hostname, allowed)) {
    const suggestion = hostUrl ? stripBrackets(hostUrl.hostname) : host;
    throw new SandboxError(403, 'forbidden_host', `Add ${suggestion} to RBD_ALLOWED_HOSTS to use this host`);
  }
  const origin = c.req.header('Origin');
  if (origin === undefined) return;
  let originUrl: URL;
  try {
    originUrl = new URL(origin);
  } catch {
    throw new SandboxError(403, 'forbidden_origin', `Requests from ${origin} are not allowed`);
  }
  if ((originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') || originUrl.origin !== origin) {
    throw new SandboxError(403, 'forbidden_origin', `Requests from ${origin} are not allowed`);
  }
  if (originUrl.host === hostUrl.host) return;
  // Development servers on other local ports, such as Vite, are fine.
  if (originUrl.hostname === 'localhost' || isLoopbackIp(stripBrackets(originUrl.hostname)) || allowed.has(originUrl.hostname)) {
    return;
  }
  throw new SandboxError(403, 'forbidden_origin', `Requests from ${origin} are not allowed`);
}

/** An empty body yields `fallback` when one is given. */
async function readJson(c: Context, fallback?: unknown): Promise<unknown> {
  const text = await c.req.text();
  if (text.trim() === '' && fallback !== undefined) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    throw new SandboxError(400, 'invalid_json', 'Request body must be valid JSON');
  }
}

const diffRequestSchema = z
  .strictObject({
    files: z.record(z.string(), z.string()).optional(),
    zipBase64: z.base64().optional(),
    locale: localeSchema,
  })
  .refine(({ files, zipBase64 }) => !files || zipBase64 === undefined, 'Pass either files or zipBase64');

const unpackBase64Zip = (zipBase64: string): BalancingFileMap =>
  unpackBundleZip(new Uint8Array(Buffer.from(zipBase64, 'base64')));

function compileUpload(files: BalancingFileMap) {
  const { ruleset, diagnostics } = compileRuleset(files);
  if (ruleset) return ruleset;
  throw new SandboxError(422, 'invalid_upload', 'The uploaded ruleset has errors', { diagnostics });
}

function sandboxState(snapshot: WorkspaceSnapshot) {
  const { revision, updatedAt, dirPath, files, compileResult, lastGoodRuleset, lastGoodDiagnostics, baselineRuleset, baselineAt, baselineChosen = false } = snapshot;
  return {
    mode: 'sandbox',
    revision,
    updatedAt,
    dirPath,
    files: Object.keys(files),
    rawFiles: files,
    ok: compileResult.ok,
    diagnostics: compileResult.diagnostics,
    ruleset: compileResult.ruleset ?? lastGoodRuleset,
    usingLastGood: isUsingLastGood(snapshot),
    /** Of `ruleset`, while `diagnostics` are about newer files with errors. */
    lastGoodDiagnostics,
    /** What `diff` and `review` compare with. The reasons behind its rulings would double the response. */
    baseline: baselineRuleset && withoutProvenance(baselineRuleset),
    baselineAt,
    baselineChosen,
    diff: diffFromBaseline(snapshot),
    review: reviewFromBaseline(snapshot),
  };
}

/** Ruleset slugs are restricted to characters that are safe in a file name. */
const attachment = ({ compileResult, lastGoodRuleset }: WorkspaceSnapshot, extension: string): string =>
  `attachment; filename="${(compileResult.ruleset ?? lastGoodRuleset)?.slug ?? 'workspace'}.${extension}"`;

function decodePath(path: string): string | null {
  try {
    return decodeURIComponent(path);
  } catch {
    return null;
  }
}

async function readStatic(root: string, path: string): Promise<Uint8Array<ArrayBuffer> | null> {
  const base = resolve(root);
  const target = resolve(base, path);
  if (!target.startsWith(base + sep) || target.includes('\0')) return null;
  try {
    return (await stat(target)).isFile() ? new Uint8Array(await readFile(target)) : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Node server
// ---------------------------------------------------------------------------

export interface RunningSandbox {
  url: string;
  port: number;
  close: () => Promise<void>;
}

/** Starts watching and serving. Closing also closes the manager. */
export async function startSandboxServer(
  manager: SandboxWorkspaceManager,
  {
    port = SANDBOX_DEFAULT_PORT,
    host = '127.0.0.1',
    ...options
  }: SandboxAppOptions & { port?: number; host?: string } = {},
): Promise<RunningSandbox> {
  const sandbox = createSandboxApp(manager, options);
  const server = await new Promise<Server>((started, failed) => {
    const starting = serve({ fetch: sandbox.app.fetch, port, hostname: host }, () => {
      starting.off('error', failed);
      started(starting);
    }) as Server;
    starting.once('error', failed);
  });
  sandbox.injectWebSocket(server);
  await manager.startWatching();

  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  const displayHost = host === '0.0.0.0' || host === '::' ? 'localhost' : host.includes(':') ? `[${host}]` : host;
  return {
    url: `http://${displayHost}:${actualPort}`,
    port: actualPort,
    close: async () => {
      sandbox.close();
      const closed = new Promise<void>((done) => server.close(() => done()));
      server.closeAllConnections();
      await closed;
      await manager.close();
    },
  };
}
