import { type BalancingFileMap, createStarterWorkspace } from '@rbd/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { DraftWorkspace, purgeExpiredDrafts } from '../src/drafts.js';
import { drainPendingDeletions } from '../src/storage-gc.js';
import type { Env, OrgRow, ServiceContext } from '../src/types.js';
import { createD1, createR2 } from './mocks.js';

// Remote MCP: draft-only bearer tokens and the `/api/mcp` endpoint on the Worker.

let clock: number;
let app: ReturnType<typeof createApp>;
let env: Env;
let objects: ReturnType<typeof createR2>['objects'];
let sqlite: ReturnType<typeof createD1>['sqlite'];
/** What the app's outgoing fetch does (client metadata documents); nothing by default. */
let fetchImpl: (url: string, init?: RequestInit) => Promise<Response>;

beforeEach(() => {
  clock = Date.UTC(2026, 0, 1);
  const d1 = createD1();
  const r2 = createR2();
  objects = r2.objects;
  sqlite = d1.sqlite;
  fetchImpl = () => Promise.reject(new Error('Unexpected network access'));
  env = {
    DB: d1.DB,
    STORAGE: r2.STORAGE,
    APP_ENV: 'development',
    DEV_AUTH_BYPASS: 'true',
    SESSION_SECRET: 'test-session-secret',
    TURNSTILE_SITE_KEY: 'site-key',
  };
  app = createApp({
    now: () => clock,
    fetch: (url, init) => fetchImpl(url, init),
  });
});

type Json = any;

async function send(path: string, init: RequestInit = {}): Promise<Response> {
  return app.fetch(new Request(`http://localhost${path}`, init), env);
}

class Client {
  readonly cookies = new Map<string, string>();
  userId = '';

  async call(method: string, path: string, body?: unknown, status = 200): Promise<Json> {
    const response = await send(path, {
      method,
      headers: {
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
        ...(this.cookies.size > 0 && {
          Cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; '),
        }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    for (const cookie of response.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(cookie)!;
      this.cookies.set(name!, value!);
    }
    const text = await response.text();
    expect(response.status, `${method} ${path}: ${text.slice(0, 500)}`).toBe(status);
    return JSON.parse(text) as Json;
  }

  get = (path: string, status?: number) => this.call('GET', path, undefined, status);
  post = (path: string, body?: unknown, status?: number) => this.call('POST', path, body, status);
  delete = (path: string, status?: number) => this.call('DELETE', path, undefined, status);
}

async function login(persona: string, username?: string): Promise<Client> {
  const client = new Client();
  const { user } = await client.post('/api/auth/dev-login', { persona, username });
  client.userId = user.id;
  return client;
}

async function createOrg(): Promise<Client> {
  const owner = await login('applicant');
  const { verification } = await owner.post(
    '/api/auth/dev-guild-verify',
    { guildId: '123456789012345678', guildName: 'Night League' },
    201,
  );
  const { request } = await owner.post(
    '/api/org-requests',
    {
      proposedSlug: 'night-league',
      proposedName: 'Night League',
      contactUrl: 'https://discord.gg/night',
      activityEvidence: 'Weekly scrims since 2024: https://example.com/brackets',
      representative: { method: 'discord_guild', verificationId: verification.id },
    },
    201,
  );
  const reviewer = await login('reviewer');
  await reviewer.post(`/api/admin/org-requests/${request.id}/review`, { decision: 'approve' });
  return owner;
}

function bundle(): BalancingFileMap {
  const { 'changelog/v0.1.0.md': _draft, ...files } = createStarterWorkspace({ slug: 'main', name: 'Main Rules' });
  return { ...files, 'changelog/v1.0.0.md': '---\nversion: "v1.0.0"\n---\n\n- First release.\n' };
}

const ORG = '/api/orgs/night-league';
const MAIN = `${ORG}/rulesets/main`;

async function createToken(client: Client, access: 'read' | 'edit', rulesetSlug = 'main') {
  return client.post(`${ORG}/mcp-tokens`, { rulesetSlug, access, name: `${access} token` }, 201);
}

/** An MCP client speaking Streamable HTTP with a bearer token. */
function agent(token: string, headers: Record<string, string> = {}) {
  let id = 0;
  const post = (message: unknown) =>
    send('/api/mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${token}`,
        ...headers,
      },
      body: JSON.stringify(message),
    });
  const rpc = async (method: string, params: unknown = {}) => {
    const response = await post({ jsonrpc: '2.0', id: ++id, method, params });
    expect(response.status).toBe(200);
    return (await response.json()) as Json;
  };
  const tool = async (name: string, args: Record<string, unknown> = {}) => {
    const { result, error } = await rpc('tools/call', { name, arguments: args });
    if (error) return { error };
    return { isError: result.isError === true, value: JSON.parse(result.content[0].text) as Json };
  };
  return { post, rpc, tool };
}

const banDeadHard = {
  scope: { kind: 'general' },
  category: 'survivor_perks',
  action: 'ban',
  slugs: ['dead_hard'],
};

describe('Remote MCP endpoint', () => {
  it('requires a valid bearer token and only answers POST', async () => {
    const anonymous = await send('/api/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get('WWW-Authenticate')).toMatch(/^Bearer realm="rbd-mcp"/);

    for (const token of ['rbd_mcp_unknown', 'not-ours']) {
      const response = await agent(token).post({ jsonrpc: '2.0', id: 1, method: 'ping' });
      expect(response.status).toBe(401);
      expect(response.headers.get('WWW-Authenticate')).toContain('invalid_token');
    }
    expect((await send('/api/mcp')).status).toBe(405);
    expect((await send('/api/mcp', { method: 'DELETE' })).status).toBe(405);
  });

  it('edits a persistent server-side draft without publishing anything', async () => {
    const owner = await createOrg();
    await owner.post(`${MAIN}/publish`, { files: bundle() });
    const { token, endpoint, mcpToken } = await createToken(owner, 'edit');
    expect(token).toMatch(/^rbd_mcp_/);
    expect(endpoint).toBe('http://localhost/api/mcp');
    expect(mcpToken).toMatchObject({ rulesetSlug: 'main', access: 'edit' });
    expect(token.startsWith(mcpToken.tokenPrefix)).toBe(true);
    expect(JSON.stringify(mcpToken)).not.toContain(token);

    const mcp = agent(token);
    const init = await mcp.rpc('initialize', { protocolVersion: '2025-06-18' });
    expect(init.result).toMatchObject({
      protocolVersion: '2025-06-18',
      serverInfo: { name: 'rbd-remote' },
    });
    expect(init.result.instructions).toMatch(/draft of ruleset "main" of organization "night-league"/);
    expect(init.result.instructions).toMatch(/Publishing is intentionally not exposed/);
    // Notifications get 202 Accepted and no body.
    expect((await mcp.post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBe(202);

    const { result } = await mcp.rpc('tools/list');
    const names: string[] = result.tools.map((t: { name: string }) => t.name);
    expect(names).toContain('mutate_entity_rule');
    expect(names).toContain('diff_workspace');
    expect(names.filter((name) => /publish/i.test(name))).toEqual([]);
    const diffTool = result.tools.find((t: { name: string }) => t.name === 'diff_workspace');
    expect(diffTool.description).toMatch(/live on the site/);

    // Before the first edit, the tools see the live version and no draft exists.
    const before = await mcp.tool('workspace_status');
    expect(before.value).toMatchObject({ revision: 0, dirPath: 'rbd://drafts/night-league/main' });
    expect((await owner.get(`${MAIN}/draft`)).draft).toBeNull();

    const edit = await mcp.tool('mutate_entity_rule', banDeadHard);
    expect(edit.isError).toBe(false);
    expect(edit.value).toMatchObject({ ok: true, changedFiles: ['general.yaml'], revision: 2 });

    // The draft persists between requests and connections.
    const file = await agent(token).tool('read_workspace_file', { path: 'general.yaml' });
    expect(file.value.organizerText).toContain('dead_hard');
    const diff = await mcp.tool('diff_workspace');
    expect(diff.value.hasChanges).toBe(true);

    const { draft } = await owner.get(`${MAIN}/draft`);
    expect(draft).toMatchObject({
      revision: 2,
      updatedVia: 'mcp',
      baseVersionTag: 'v1.0.0',
      liveVersionTag: 'v1.0.0',
      behindLive: false,
      hasChanges: true,
      ok: true,
    });

    // Nothing was published: the live version and its source are unchanged.
    const { versions } = await owner.get(`${MAIN}/versions`);
    expect(versions).toHaveLength(1);

    // An organizer publishes the draft through the usual web flow.
    const { files } = await owner.get(`${MAIN}/draft/files`);
    expect(files['general.yaml']).toContain('dead_hard');
    const published = await owner.post(`${MAIN}/publish`, { files, versionTag: 'v1.1.0' });
    expect(published.version.versionTag).toBe('v1.1.0');
    expect((await owner.get(`${MAIN}/draft`)).draft).toBeNull();
    await drainPendingDeletions(env, Date.now() + 11 * 60_000);
    expect([...objects.keys()].filter((key) => key.includes('/drafts/'))).toHaveLength(0);
  });

  it('keeps a newer draft when older files are published', async () => {
    const owner = await createOrg();
    await owner.post(`${MAIN}/publish`, { files: bundle() });
    await owner.post(`${MAIN}/draft/reset`);
    const { files } = await owner.get(`${MAIN}/draft/files`);
    const { token } = await createToken(owner, 'edit');
    await agent(token).tool('mutate_entity_rule', banDeadHard);
    await owner.post(`${MAIN}/publish`, { files, versionTag: 'v1.1.0' });
    expect((await owner.get(`${MAIN}/draft/files`)).files['general.yaml']).toContain('dead_hard');
  });

  it('extends the seven-day deadline on edits only and purges expired ZIPs', async () => {
    const owner = await createOrg();
    const week = 7 * 24 * 60 * 60_000;
    await owner.post(`${MAIN}/publish`, { files: bundle() });
    const { draft } = await owner.post(`${MAIN}/draft/reset`);
    expect(draft.expiresAt).toBe(clock + week);
    clock += 60_000;
    const { token } = await createToken(owner, 'edit');
    await agent(token).tool('mutate_entity_rule', banDeadHard);
    const deadline = clock + week;
    clock += 60_000;
    const { files } = await owner.get(`${MAIN}/draft/files`);
    await owner.post(`${MAIN}/preview`, { files });
    expect((await owner.get(`${MAIN}/draft`)).draft.expiresAt).toBe(deadline);
    await purgeExpiredDrafts(env.DB, deadline - 1);
    expect(sqlite.prepare('SELECT id FROM ruleset_drafts').all()).toHaveLength(1);
    clock = deadline;
    const signedIn = await login('applicant');
    await signedIn.get(`${MAIN}/draft/files`, 404);
    await purgeExpiredDrafts(env.DB, clock);
    expect(sqlite.prepare('SELECT id FROM ruleset_drafts').all()).toHaveLength(0);
    await drainPendingDeletions(env, Date.now() + 11 * 60_000);
    expect([...objects.keys()].filter((key) => key.includes('/drafts/'))).toHaveLength(0);
  });

  it('limits draft creation to ten per organization and reuses expired slots', async () => {
    const owner = await createOrg();
    const reset = (i: number) => `${ORG}/rulesets/season-${i}/draft/reset`;
    for (let i = 0; i < 9; i++) await owner.post(reset(i));
    const agents = await Promise.all(['alpha', 'beta'].map(async (slug) =>
      agent((await createToken(owner, 'edit', slug)).token),
    ));
    const results = await Promise.all(agents.map((client) => client.tool('mutate_entity_rule', banDeadHard)));
    expect(results.filter((result) => !result.isError)).toHaveLength(1);
    expect(results.find((result) => result.isError)?.value.error).toBe('draft_limit_reached');
    expect(await owner.post(reset(10), undefined, 409)).toMatchObject({ error: 'draft_limit_reached' });
    await owner.post(reset(0));
    sqlite.prepare('UPDATE ruleset_drafts SET updated_at = 0 WHERE ruleset_slug = ?').run('season-1');
    await owner.post(reset(10));
    expect(sqlite.prepare('SELECT id FROM ruleset_drafts').all()).toHaveLength(10);
  });

  it('keeps read tokens read-only and refuses cross-site browsers', async () => {
    const owner = await createOrg();
    await owner.post(`${MAIN}/publish`, { files: bundle() });
    const { token } = await createToken(owner, 'read');
    const mcp = agent(token);

    const init = await mcp.rpc('initialize', { protocolVersion: '2025-03-26' });
    expect(init.result.instructions).toMatch(/read-only/);
    const { result } = await mcp.rpc('tools/list');
    expect(result.tools.some((t: { name: string }) => t.name.startsWith('mutate_'))).toBe(false);
    const refused = await mcp.tool('mutate_entity_rule', banDeadHard);
    expect(refused.error.message).toMatch(/read-only/);
    expect((await owner.get(`${MAIN}/draft`)).draft).toBeNull();

    const status = await mcp.tool('workspace_status');
    expect(status.isError).toBe(false);

    const crossSite = await agent(token, { Origin: 'https://evil.example' }).post({ jsonrpc: '2.0', id: 1, method: 'ping' });
    expect(crossSite.status).toBe(403);
    const sameSite = await agent(token, { Origin: 'http://localhost' }).post({ jsonrpc: '2.0', id: 1, method: 'ping' });
    expect(sameSite.status).toBe(200);
  });

  it('drafts a ruleset that has not been published yet', async () => {
    const owner = await createOrg();
    const { token } = await createToken(owner, 'edit', 'season-2');
    const mcp = agent(token);
    const status = await mcp.tool('workspace_status');
    expect(status.value).toMatchObject({ revision: 0 });
    expect((await mcp.tool('mutate_entity_rule', banDeadHard)).value).toMatchObject({ revision: 2 });
    const { draft } = await owner.get(`${ORG}/rulesets/season-2/draft`);
    expect(draft).toMatchObject({ baseVersionTag: null, liveVersionTag: null, behindLive: false, hasChanges: true });
  });

  it('keeps concurrent edits of one draft', async () => {
    const owner = await createOrg();
    await owner.post(`${MAIN}/publish`, { files: bundle() });
    const { token } = await createToken(owner, 'edit');
    const mcp = agent(token);
    await mcp.tool('mutate_entity_rule', banDeadHard);
    const results = await Promise.all(
      ['sprint_burst', 'lithe', 'balanced_landing'].map((slug) =>
        mcp.tool('mutate_entity_rule', { ...banDeadHard, slugs: [slug] }),
      ),
    );
    expect(results.every((result) => result.isError === false)).toBe(true);
    const file = await mcp.tool('read_workspace_file', { path: 'general.yaml' });
    for (const slug of ['dead_hard', 'sprint_burst', 'lithe', 'balanced_landing']) {
      expect(file.value.organizerText).toContain(slug);
    }
    expect((await owner.get(`${MAIN}/draft`)).draft.revision).toBe(5);
    // Superseded revisions stay readable for a few minutes, then the cron removes them.
    const draftObjects = () => [...objects.keys()].filter((key) => key.includes('/drafts/'));
    expect(draftObjects()).toHaveLength(5);
    expect(await drainPendingDeletions(env, Date.now())).toMatchObject({ deleted: 0 });
    expect(await drainPendingDeletions(env, Date.now() + 11 * 60_000)).toMatchObject({ deleted: 4, failed: 0 });
    expect(draftObjects()).toHaveLength(1);
    expect((await mcp.tool('read_workspace_file', { path: 'general.yaml' })).isError).toBe(false);
  });

  it('cuts tokens off when revoked or when the owner leaves the organization', async () => {
    const owner = await createOrg();
    await owner.post(`${MAIN}/publish`, { files: bundle() });
    const { inviteToken } = await owner.post(`${ORG}/invites`, { role: 'editor' }, 201);
    const editor = await login('collaborator', 'editor-one');
    await editor.post(`/api/invites/${inviteToken}/accept`);

    const own = await createToken(owner, 'edit');
    const editors = await createToken(editor, 'edit');
    const second = await createToken(editor, 'read');

    // Members see their own tokens; owners and managers see everyone's.
    expect((await editor.get(`${ORG}/mcp-tokens`)).tokens).toHaveLength(2);
    const listed = await owner.get(`${ORG}/mcp-tokens`);
    expect(listed.tokens).toHaveLength(3);
    expect(JSON.stringify(listed)).not.toContain(own.token);
    await editor.delete(`${ORG}/mcp-tokens/${own.mcpToken.id}`, 403);

    await owner.delete(`${ORG}/mcp-tokens/${editors.mcpToken.id}`);
    expect((await agent(editors.token).post({ jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(401);
    expect((await agent(second.token).post({ jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(200);

    await owner.delete(`${ORG}/members/${editor.userId}`);
    expect((await agent(second.token).post({ jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(401);
    expect((await agent(own.token).post({ jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(200);

    // Tokens expire.
    clock += 31 * 24 * 60 * 60_000;
    expect((await agent(own.token).post({ jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(401);
  });

  it('resets and discards drafts, and validates token requests', async () => {
    const owner = await createOrg();
    await owner.post(`${MAIN}/publish`, { files: bundle() });
    const { token } = await createToken(owner, 'edit');
    await agent(token).tool('mutate_entity_rule', banDeadHard);

    const { draft } = await owner.post(`${MAIN}/draft/reset`);
    expect(draft).toMatchObject({ updatedVia: 'reset', hasChanges: false, revision: 3 });
    await owner.delete(`${MAIN}/draft`);
    expect((await owner.get(`${MAIN}/draft`)).draft).toBeNull();
    await owner.get(`${MAIN}/draft/files`, 404);

    await owner.post(`${ORG}/mcp-tokens`, { rulesetSlug: 'Bad Slug', access: 'edit', name: 'x' }, 400);
    await owner.post(`${ORG}/mcp-tokens`, { rulesetSlug: 'main', access: 'publish', name: 'x' }, 400);
    await owner.post(`${ORG}/mcp-tokens`, { rulesetSlug: 'main', access: 'read', name: 'x', expiresInDays: 365 }, 400);
    const stranger = await login('collaborator', 'stranger');
    await stranger.post(`${ORG}/mcp-tokens`, { rulesetSlug: 'main', access: 'read', name: 'x' }, 403);
  });
});

// ---------------------------------------------------------------------------
// Storage cleanup
// ---------------------------------------------------------------------------

describe('Draft storage cleanup', () => {
  const draftObjects = () => [...objects.keys()].filter((key) => key.includes('/drafts/'));
  const pending = () => sqlite.prepare('SELECT * FROM r2_pending_deletions').all() as Array<Record<string, unknown>>;
  const orgRow = () => sqlite.prepare("SELECT * FROM organizations WHERE slug = 'night-league'").get() as unknown as OrgRow;
  const later = () => Date.now() + 2 * 60 * 60_000;

  it("deletes a deleted organization's draft zips, retrying when R2 fails", async () => {
    const owner = await createOrg();
    await owner.post(`${MAIN}/publish`, { files: bundle() });
    const { token } = await createToken(owner, 'edit');
    await agent(token).tool('mutate_entity_rule', banDeadHard);
    const second = await createToken(owner, 'edit', 'season-2');
    await agent(second.token).tool('mutate_entity_rule', banDeadHard);
    // The first edit creates a draft and then changes it: drop the two superseded revisions first.
    await drainPendingDeletions(env, Date.now() + 11 * 60_000);
    expect(draftObjects()).toHaveLength(2);
    expect(pending()).toHaveLength(0);

    // Organizations are deleted outside the app (an operator's D1 statement); the cascade lists the zips.
    sqlite.prepare('DELETE FROM organizations WHERE id = ?').run(orgRow().id);
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM ruleset_drafts').get()).toMatchObject({ n: 0 });
    expect(pending().map((row) => row.reason)).toEqual(['draft_deleted', 'draft_deleted']);

    // An R2 failure keeps the entries, with the error, for the next run.
    const storage = env.STORAGE;
    env.STORAGE = { ...storage, delete: () => Promise.reject(new Error('R2 is down')) } as unknown as Env['STORAGE'];
    expect(await drainPendingDeletions(env, Date.now())).toMatchObject({ deleted: 0, failed: 2 });
    expect(pending()).toEqual([
      expect.objectContaining({ attempts: 1, last_error: 'R2 is down' }),
      expect.objectContaining({ attempts: 1, last_error: 'R2 is down' }),
    ]);
    env.STORAGE = storage;
    expect(await drainPendingDeletions(env, Date.now())).toMatchObject({ deleted: 2, failed: 0 });
    expect(draftObjects()).toHaveLength(0);
    expect(pending()).toHaveLength(0);
  });

  it('cleans up an upload whose draft can no longer be saved', async () => {
    await createOrg();
    const org = orgRow();
    const ctx: ServiceContext = { env, var: { deps: { now: () => clock, fetch: fetchImpl, turnstileVerifier: async () => true } } };
    const workspace = new DraftWorkspace(ctx, org, 'main', org.owner_user_id);
    // The organization goes away while an edit is in flight: the insert fails on its foreign key.
    sqlite.prepare('DELETE FROM organizations WHERE id = ?').run(org.id);
    await expect(workspace.applyMutation((files) => ({ ...files, 'notes.md': 'x' }))).rejects.toThrow();
    expect(draftObjects()).toHaveLength(0);
    expect(pending()).toHaveLength(0);
  });

  it('removes an upload left behind by a crashed write after the grace period, never a used one', async () => {
    const owner = await createOrg();
    const { token } = await createToken(owner, 'edit');
    await agent(token).tool('mutate_entity_rule', banDeadHard);
    await drainPendingDeletions(env, Date.now() + 11 * 60_000);
    const [used] = draftObjects();
    // A write that uploaded and then died before committing, and a stale entry for the live zip.
    objects.set('orgs/x/drafts/y/orphan.zip', new Uint8Array([1]));
    const now = Date.now();
    sqlite
      .prepare("INSERT INTO r2_pending_deletions (r2_key, reason, not_before, created_at) VALUES (?, 'draft_write', ?, ?), (?, 'draft_write', ?, ?)")
      .run('orgs/x/drafts/y/orphan.zip', now + 60 * 60_000, now, used!, 0, now);
    expect(await drainPendingDeletions(env, now)).toMatchObject({ deleted: 0, kept: 1 });
    expect(await drainPendingDeletions(env, later())).toMatchObject({ deleted: 1 });
    expect(draftObjects()).toEqual([used]);
  });

  it('deletes a discarded draft at once', async () => {
    const owner = await createOrg();
    const { token } = await createToken(owner, 'edit');
    await agent(token).tool('mutate_entity_rule', banDeadHard);
    const current = (sqlite.prepare('SELECT files_r2_key FROM ruleset_drafts').get() as { files_r2_key: string }).files_r2_key;
    await owner.delete(`${MAIN}/draft`);
    expect(objects.has(current)).toBe(false);
    // Only the superseded first revision waits for the cron.
    expect(pending().map((row) => row.reason)).toEqual(['draft_superseded']);
  });
});

// ---------------------------------------------------------------------------
// OAuth
// ---------------------------------------------------------------------------

const REDIRECT = 'http://127.0.0.1:33418/callback';
const VERIFIER = 'verifier-0123456789-abcdefghijklmnopqrstuvwxyz-ABCDEFG';

async function challengeFor(verifier: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  return Buffer.from(digest).toString('base64url');
}

async function register(metadata: Record<string, unknown> = {}) {
  const response = await send('/api/oauth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ redirect_uris: [REDIRECT], client_name: 'Claude Code', ...metadata }),
  });
  return { status: response.status, body: (await response.json()) as Json };
}

async function authorize(params: Record<string, string>) {
  const query = new URLSearchParams({
    response_type: 'code',
    redirect_uri: REDIRECT,
    code_challenge: await challengeFor(VERIFIER),
    code_challenge_method: 'S256',
    state: 'state-123',
    scope: 'mcp:read mcp:edit',
    resource: 'http://localhost/api/mcp',
    ...params,
  });
  const response = await send(`/api/oauth/authorize?${query}`);
  expect(response.status).toBe(302);
  return new URL(response.headers.get('Location')!, 'http://localhost');
}

async function token(form: Record<string, string>) {
  const response = await send('/api/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form).toString(),
  });
  return { status: response.status, body: (await response.json()) as Json };
}

/** Registration, consent by `client` and the code exchange, as an MCP client does it. */
async function connect(client: Client, access: 'read' | 'edit' = 'edit', rulesetSlug = 'main') {
  const { body: registration } = await register();
  const consent = await authorize({ client_id: registration.client_id });
  const request = consent.searchParams.get('request')!;
  const { redirectTo } = await client.post('/api/oauth/requests/approve', { request, orgSlug: 'night-league', rulesetSlug, access });
  const code = new URL(redirectTo).searchParams.get('code')!;
  const exchanged = await token({
    grant_type: 'authorization_code',
    code,
    client_id: registration.client_id,
    redirect_uri: REDIRECT,
    code_verifier: VERIFIER,
    resource: 'http://localhost/api/mcp',
  });
  expect(exchanged.status).toBe(200);
  return { clientId: registration.client_id as string, code, tokens: exchanged.body };
}

const ping = async (bearer: string) => (await agent(bearer).post({ jsonrpc: '2.0', id: 1, method: 'ping' })).status;

describe('Remote MCP OAuth', () => {
  it('publishes discovery metadata and points unauthenticated clients to it', async () => {
    const resource = await send('/.well-known/oauth-protected-resource/api/mcp');
    expect(resource.status).toBe(200);
    expect(resource.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(await resource.json()).toMatchObject({
      resource: 'http://localhost/api/mcp',
      authorization_servers: ['http://localhost'],
      scopes_supported: ['mcp:read', 'mcp:edit'],
    });
    expect((await send('/.well-known/oauth-protected-resource')).status).toBe(200);
    const server = (await (await send('/.well-known/oauth-authorization-server')).json()) as Json;
    expect(server).toMatchObject({
      issuer: 'http://localhost',
      authorization_endpoint: 'http://localhost/api/oauth/authorize',
      token_endpoint: 'http://localhost/api/oauth/token',
      registration_endpoint: 'http://localhost/api/oauth/register',
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    });
    expect((await send('/.well-known/openid-configuration')).status).toBe(404);

    const anonymous = await send('/api/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get('WWW-Authenticate')).toBe(
      'Bearer realm="rbd-mcp", resource_metadata="http://localhost/.well-known/oauth-protected-resource/api/mcp", scope="mcp:read mcp:edit"',
    );
  });

  it('registers public clients with safe redirect URIs only', async () => {
    const ok = await register({ redirect_uris: [REDIRECT, 'https://claude.ai/api/mcp/auth_callback', 'cursor://anysphere.cursor-mcp/oauth/callback'] });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ client_id: expect.stringMatching(/^rbd_client_/), token_endpoint_auth_method: 'none' });
    for (const redirect_uris of [['http://evil.example/cb'], ['javascript:alert(1)'], ['https://a.example/cb#frag'], []]) {
      expect((await register({ redirect_uris })).status).toBe(400);
    }
    expect((await register({ token_endpoint_auth_method: 'client_secret_basic' })).body.error).toBe('invalid_client_metadata');
  });

  it('connects with consent, PKCE and a resource-bound token, then edits the draft', async () => {
    const owner = await createOrg();
    await owner.post(`${MAIN}/publish`, { files: bundle() });
    const { body: registration } = await register();
    const clientId = registration.client_id;

    // Problems with the client or redirect URI are shown on the site, never sent to the redirect URI.
    expect((await authorize({ client_id: 'rbd_client_unknown' })).href).toBe('http://localhost/oauth/consent?error=invalid_client');
    expect((await authorize({ client_id: clientId, redirect_uri: 'http://127.0.0.1:1/other' })).search).toBe('?error=invalid_redirect_uri');
    // Anything else goes back to the client, with state and iss.
    const noPkce = await authorize({ client_id: clientId, code_challenge: '' });
    expect(`${noPkce.origin}${noPkce.pathname}`).toBe(REDIRECT);
    expect(Object.fromEntries(noPkce.searchParams)).toMatchObject({ error: 'invalid_request', state: 'state-123', iss: 'http://localhost' });
    expect((await authorize({ client_id: clientId, resource: 'https://other.example/mcp' })).searchParams.get('error')).toBe('invalid_target');
    expect((await authorize({ client_id: clientId, scope: 'openid' })).searchParams.get('error')).toBe('invalid_scope');

    // A loopback redirect may use another port.
    const consent = await authorize({ client_id: clientId, redirect_uri: 'http://127.0.0.1:50000/callback' });
    expect(consent.pathname).toBe('/oauth/consent');
    const request = consent.searchParams.get('request')!;

    // The consent page needs a login and shows the client, the redirect and the person's organizations.
    await new Client().get(`/api/oauth/requests?request=${encodeURIComponent(request)}`, 401);
    const details = await owner.get(`/api/oauth/requests?request=${encodeURIComponent(request)}`);
    expect(details).toMatchObject({
      client: { id: clientId, name: 'Claude Code', verifiedDomain: null },
      redirect: { uri: 'http://127.0.0.1:50000/callback', host: '127.0.0.1:50000', loopback: true },
      scopes: ['read', 'edit'],
      organizations: [{ slug: 'night-league', role: 'owner', rulesetSlugs: ['main'] }],
    });
    // Only members approve, and a tampered request is refused.
    const stranger = await login('collaborator', 'stranger');
    await stranger.post('/api/oauth/requests/approve', { request, orgSlug: 'night-league', rulesetSlug: 'main', access: 'read' }, 403);
    await owner.post('/api/oauth/requests/approve', { request: `${request}x`, orgSlug: 'night-league', rulesetSlug: 'main', access: 'read' }, 400);

    const { redirectTo } = await owner.post('/api/oauth/requests/approve', { request, orgSlug: 'night-league', rulesetSlug: 'main', access: 'edit' });
    const back = new URL(redirectTo);
    expect(`${back.origin}${back.pathname}`).toBe('http://127.0.0.1:50000/callback');
    expect(back.searchParams.get('state')).toBe('state-123');
    expect(back.searchParams.get('iss')).toBe('http://localhost');
    const code = back.searchParams.get('code')!;

    const exchange = (form: Record<string, string>) =>
      token({ grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: 'http://127.0.0.1:50000/callback', code_verifier: VERIFIER, ...form });
    expect((await token({ grant_type: 'authorization_code', code: 'nope', client_id: clientId, code_verifier: VERIFIER })).body.error).toBe('invalid_grant');
    const exchanged = await exchange({ resource: 'http://localhost/api/mcp' });
    expect(exchanged.status).toBe(200);
    expect(exchanged.body).toMatchObject({
      access_token: expect.stringMatching(/^rbd_oat_/),
      refresh_token: expect.stringMatching(/^rbd_ort_/),
      token_type: 'Bearer',
      expires_in: 3600,
      scope: 'mcp:read mcp:edit',
    });

    const mcp = agent(exchanged.body.access_token);
    const { result } = await mcp.rpc('tools/list');
    expect(result.tools.map((tool: { name: string }) => tool.name)).toContain('mutate_entity_rule');
    expect((await mcp.tool('mutate_entity_rule', banDeadHard)).isError).toBe(false);
    expect((await owner.get(`${MAIN}/draft`)).draft).toMatchObject({ revision: 2, updatedBy: 'applicant' });
    // Still nothing is published.
    expect((await owner.get(`${MAIN}/versions`)).versions).toHaveLength(1);

    // The grant is listed with the tokens and counts as an MCP connection.
    const { tokens } = await owner.get(`${ORG}/mcp-tokens`);
    expect(tokens).toEqual([expect.objectContaining({ kind: 'oauth', name: 'Claude Code', tokenPrefix: null, access: 'edit' })]);

    // A code works once; presenting it again revokes what it was exchanged for.
    expect((await exchange({})).body.error).toBe('invalid_grant');
    expect(await ping(exchanged.body.access_token)).toBe(401);
    expect((await owner.get(`${ORG}/mcp-tokens`)).tokens).toHaveLength(0);
  });

  it('rejects a wrong verifier, client or expired code', async () => {
    const owner = await createOrg();
    const { body: registration } = await register();
    const other = (await register()).body.client_id;
    const approve = async () => {
      const request = (await authorize({ client_id: registration.client_id })).searchParams.get('request')!;
      const { redirectTo } = await owner.post('/api/oauth/requests/approve', { request, orgSlug: 'night-league', rulesetSlug: 'main', access: 'read' });
      return new URL(redirectTo).searchParams.get('code')!;
    };
    const base = { grant_type: 'authorization_code', client_id: registration.client_id, code_verifier: VERIFIER };
    expect((await token({ ...base, code: await approve(), code_verifier: `${VERIFIER}x` })).body.error).toBe('invalid_grant');
    expect((await token({ ...base, code: await approve(), client_id: other })).body.error).toBe('invalid_grant');
    expect((await token({ ...base, code: await approve(), resource: 'https://other.example/mcp' })).body.error).toBe('invalid_target');
    const late = await approve();
    clock += 6 * 60_000;
    expect((await token({ ...base, code: late })).body.error).toBe('invalid_grant');
    const json = await send('/api/oauth/token', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    expect(json.status).toBe(400);
    expect((await token({ grant_type: 'password' })).body.error).toBe('unsupported_grant_type');
  });

  it('grants read-only access and never more than the client asked for', async () => {
    const owner = await createOrg();
    const { body: registration } = await register();
    const request = (await authorize({ client_id: registration.client_id, scope: 'mcp:read' })).searchParams.get('request')!;
    expect((await owner.get(`/api/oauth/requests?request=${encodeURIComponent(request)}`)).scopes).toEqual(['read']);
    await owner.post('/api/oauth/requests/approve', { request, orgSlug: 'night-league', rulesetSlug: 'main', access: 'edit' }, 400);

    const { clientId, tokens } = await connect(owner, 'read');
    expect(tokens.scope).toBe('mcp:read');
    const mcp = agent(tokens.access_token);
    const { result } = await mcp.rpc('tools/list');
    expect(result.tools.map((tool: { name: string }) => tool.name)).not.toContain('mutate_entity_rule');
    expect((await mcp.tool('mutate_entity_rule', banDeadHard)).error.message).toMatch(/read-only/);
    // A refresh cannot widen the grant.
    const widen = await token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: clientId, scope: 'mcp:edit' });
    expect(widen.body.error).toBe('invalid_scope');
    const narrow = await token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: clientId, scope: 'mcp:read' });
    expect(narrow.body.scope).toBe('mcp:read');
  });

  it('rotates refresh tokens and revokes the connection when one is replayed', async () => {
    const owner = await createOrg();
    const { clientId, tokens } = await connect(owner);
    clock += 61 * 60_000;
    expect(await ping(tokens.access_token)).toBe(401);

    const refreshed = await token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: clientId });
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.refresh_token).not.toBe(tokens.refresh_token);
    expect(await ping(refreshed.body.access_token)).toBe(200);
    expect((await token({ grant_type: 'refresh_token', refresh_token: refreshed.body.refresh_token, client_id: 'rbd_client_other' })).body.error).toBe('invalid_grant');

    // Replaying the old refresh token ends the whole connection.
    expect((await token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: clientId })).body.error).toBe('invalid_grant');
    expect(await ping(refreshed.body.access_token)).toBe(401);
    expect((await token({ grant_type: 'refresh_token', refresh_token: refreshed.body.refresh_token, client_id: clientId })).body.error).toBe('invalid_grant');
  });

  it('is cut off by revocation, membership and the grant lifetime', async () => {
    const owner = await createOrg();
    const { inviteToken } = await owner.post(`${ORG}/invites`, { role: 'editor' }, 201);
    const editor = await login('collaborator', 'editor-one');
    await editor.post(`/api/invites/${inviteToken}/accept`);

    // Revoked on the Organizer page by a manager.
    const first = await connect(editor);
    const [grant] = (await owner.get(`${ORG}/mcp-tokens`)).tokens;
    await owner.delete(`${ORG}/mcp-tokens/${grant.id}`);
    expect(await ping(first.tokens.access_token)).toBe(401);
    expect((await token({ grant_type: 'refresh_token', refresh_token: first.tokens.refresh_token, client_id: first.clientId })).body.error).toBe('invalid_grant');

    // Revoked by the client (RFC 7009).
    const second = await connect(editor);
    const revoke = await send('/api/oauth/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: second.tokens.refresh_token, client_id: second.clientId }).toString(),
    });
    expect(revoke.status).toBe(200);
    expect(await ping(second.tokens.access_token)).toBe(401);

    // Removing the member cuts the connection off, refreshes included.
    const third = await connect(editor);
    await owner.delete(`${ORG}/members/${editor.userId}`);
    expect(await ping(third.tokens.access_token)).toBe(401);
    expect((await token({ grant_type: 'refresh_token', refresh_token: third.tokens.refresh_token, client_id: third.clientId })).body.error).toBe('invalid_grant');

    // The grant ends when its lifetime (30 days by default) does.
    const fourth = await connect(owner);
    clock += 31 * 24 * 60 * 60_000;
    expect((await token({ grant_type: 'refresh_token', refresh_token: fourth.tokens.refresh_token, client_id: fourth.clientId })).body.error).toBe('invalid_grant');
  });

  it('replaces a client’s previous grant for the same draft and denies on request', async () => {
    const owner = await createOrg();
    const { body: registration } = await register();
    const approve = async () => {
      const request = (await authorize({ client_id: registration.client_id })).searchParams.get('request')!;
      const { redirectTo } = await owner.post('/api/oauth/requests/approve', { request, orgSlug: 'night-league', rulesetSlug: 'main', access: 'edit' });
      return (await token({ grant_type: 'authorization_code', code: new URL(redirectTo).searchParams.get('code')!, client_id: registration.client_id, code_verifier: VERIFIER })).body;
    };
    const first = await approve();
    const second = await approve();
    expect(await ping(first.access_token)).toBe(401);
    expect(await ping(second.access_token)).toBe(200);
    expect((await owner.get(`${ORG}/mcp-tokens`)).tokens).toHaveLength(1);

    const request = (await authorize({ client_id: registration.client_id })).searchParams.get('request')!;
    const { redirectTo } = await owner.post('/api/oauth/requests/deny', { request });
    expect(Object.fromEntries(new URL(redirectTo).searchParams)).toMatchObject({ error: 'access_denied', state: 'state-123', iss: 'http://localhost' });
  });

  it('accepts Client ID Metadata Documents and checks them', async () => {
    const owner = await createOrg();
    const clientId = 'https://client.example/oauth/client.json';
    let document: Record<string, unknown> = { client_id: clientId, client_name: 'Example Agent', redirect_uris: [REDIRECT] };
    const fetched: string[] = [];
    fetchImpl = async (url, init) => {
      fetched.push(url);
      expect(init?.redirect).toBe('manual');
      return new Response(JSON.stringify(document), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=600' } });
    };
    const consent = await authorize({ client_id: clientId });
    const request = consent.searchParams.get('request')!;
    expect(fetched).toEqual([clientId]);
    expect((await owner.get(`/api/oauth/requests?request=${encodeURIComponent(request)}`)).client).toMatchObject({
      name: 'Example Agent',
      verifiedDomain: 'client.example',
    });
    // Cached for the document's max-age.
    await authorize({ client_id: clientId });
    expect(fetched).toHaveLength(1);

    // A document must name itself and use safe redirect URIs; addresses are never fetched.
    clock += 11 * 60_000;
    document = { ...document, client_id: 'https://other.example/oauth/client.json' };
    expect((await authorize({ client_id: clientId })).search).toBe('?error=invalid_client');
    document = { client_id: clientId, client_name: 'X', redirect_uris: ['http://evil.example/cb'] };
    expect((await authorize({ client_id: clientId })).search).toBe('?error=invalid_client');
    for (const bad of ['https://127.0.0.1/client.json', 'https://localhost/client.json', 'https://client.example/', 'http://client.example/c.json']) {
      expect((await authorize({ client_id: bad })).search).toBe('?error=invalid_client');
    }
    expect(fetched).toHaveLength(3);
  });

  it('returns to the consent page after a Discord login', async () => {
    env.DISCORD_CLIENT_ID = 'discord-client';
    env.DISCORD_CLIENT_SECRET = 'discord-secret';
    const start = await send(`/api/auth/discord?returnTo=${encodeURIComponent('/oauth/consent?request=abc.def-ghi')}`);
    expect(start.status).toBe(302);
    expect((await send(`/api/auth/discord?returnTo=${encodeURIComponent('https://evil.example/')}`)).status).toBe(400);
    expect((await send(`/api/auth/discord?returnTo=${encodeURIComponent('//evil.example/')}`)).status).toBe(400);
  });
});
