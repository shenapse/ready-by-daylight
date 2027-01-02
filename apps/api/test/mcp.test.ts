import { type BalancingFileMap, createStarterWorkspace, RBD_VERSION } from '@rbd/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { findProject, projectAccess, ProjectWorkspace } from '../src/projects.js';
import { drainPendingDeletions } from '../src/storage-gc.js';
import type { Env, OrgRow, ServiceContext, UserRow } from '../src/types.js';
import { beforeStorageReads, createD1, createR2 } from './mocks.js';

// Remote MCP: project-only bearer tokens and the `/api/mcp` endpoint on the Worker.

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

async function login(persona: string, username?: string, facts: Record<string, unknown> = {}): Promise<Client> {
  const client = new Client();
  const { user } = await client.post('/api/auth/dev-login', { persona, username, ...facts });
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

/** The API path of the organization's project, created when missing. */
async function projectPath(client: Client, slug = 'main'): Promise<string> {
  const { organizations } = await client.get('/api/projects');
  const found = organizations[0].projects.find((project: Json) => project.slug === slug);
  if (found) return `/api/projects/${found.id}`;
  const { project } = await client.post('/api/projects', { orgSlug: 'night-league', slug, name: slug }, 201);
  return `/api/projects/${project.id}`;
}
const projectOf = async (client: Client, slug?: string) => (await client.get(await projectPath(client, slug))).project;

async function createToken(client: Client, access: 'read' | 'edit', slug = 'main') {
  return client.post(`${await projectPath(client, slug)}/mcp-tokens`, { access, name: `${access} token` }, 201);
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
    expect(mcpToken).toMatchObject({ projectId: (await projectOf(owner)).id, access: 'edit' });
    expect(token.startsWith(mcpToken.tokenPrefix)).toBe(true);
    expect(JSON.stringify(mcpToken)).not.toContain(token);

    const mcp = agent(token);
    const init = await mcp.rpc('initialize', { protocolVersion: '2025-06-18' });
    expect(init.result).toMatchObject({
      protocolVersion: '2025-06-18',
      serverInfo: { name: 'rbd-remote', version: RBD_VERSION },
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

    // The project was created by the publication, from the published files.
    const before = await mcp.tool('workspace_status');
    expect(before.value).toMatchObject({ revision: 1, dirPath: 'rbd://projects/night-league/main' });
    expect((await projectOf(owner)).published.hasUnpublishedChanges).toBe(false);

    const edit = await mcp.tool('mutate_entity_rule', banDeadHard);
    expect(edit.isError).toBe(false);
    expect(edit.value).toMatchObject({ ok: true, changedFiles: ['general.yaml'], revision: 2 });

    // The files persist between requests and connections.
    const file = await agent(token).tool('read_workspace_file', { path: 'general.yaml' });
    expect(file.value.organizerText).toContain('dead_hard');
    const diff = await mcp.tool('diff_workspace');
    expect(diff.value.hasChanges).toBe(true);

    const project = await projectOf(owner);
    expect(project).toMatchObject({
      revision: 2,
      source: { via: 'mcp', valid: true },
      published: { version: { versionTag: 'v1.0.0' }, behindLive: false, hasUnpublishedChanges: true },
    });

    // Nothing was published: the live version and its source are unchanged.
    const { versions } = await owner.get(`${MAIN}/versions`);
    expect(versions).toHaveLength(1);

    // An organizer publishes exactly what they reviewed.
    const path = `/api/projects/${project.id}`;
    const review = await owner.post(`${path}/review`, { target: { kind: 'ruleset' } });
    expect(review.diff).not.toBeNull();
    const published = await owner.post(`${path}/publish`, {
      snapshotId: review.snapshotId,
      target: { kind: 'ruleset', expectedVersionId: review.expectedVersionId, versionTag: 'v1.1.0' },
    });
    expect(published).toMatchObject({
      version: { versionTag: 'v1.1.0' },
      project: { published: { hasUnpublishedChanges: false, behindLive: false } },
    });
  });

  it('exports the rulebook under the settings of the published ruleset, not the manifest', async () => {
    const owner = await createOrg();
    const files = bundle();
    await owner.post(`${MAIN}/publish`, { files });
    const mcp = agent((await createToken(owner, 'edit')).token);
    await mcp.tool('mutate_group', { action: 'create', groupSlug: 'titan', name: 'Titan Bracket', addKillers: ['the_wraith'] });
    const book = async (args = {}) => (await mcp.tool('export_rulebook', args)).value;
    expect((await book()).organizerText).not.toContain('Titan');
    expect(await book({ audience: 'author' })).toMatchObject({ audience: 'author', organizerText: expect.stringContaining('Titan Bracket') });
    sqlite.exec(`UPDATE rulesets SET visibility_config_json = json_set(visibility_config_json, '$.showGroups', json('true'))`);
    expect((await book()).organizerText).toContain('Titan Bracket');
  });

  it('stores no version for a deletion that is not confirmed', async () => {
    const owner = await createOrg();
    await owner.post(`${MAIN}/publish`, { files: bundle() });
    const mcp = agent((await createToken(owner, 'edit')).token);
    await mcp.tool('mutate_group', { action: 'create', groupSlug: 'stealth', addKillers: ['the_wraith'] });
    expect((await mcp.tool('mutate_group_delete', { groupSlug: 'stealth' })).value).toMatchObject({ deleted: false, wouldDelete: { killers: ['the_wraith'] } });
    expect(await projectOf(owner)).toMatchObject({ revision: 2 });
    expect((await mcp.tool('mutate_group_delete', { groupSlug: 'stealth', confirm: true })).value).toMatchObject({ ok: true, revision: 3 });
  });

  it('stores one version for a batch, and none for one that fails', async () => {
    const owner = await createOrg();
    await owner.post(`${MAIN}/publish`, { files: bundle() });
    const mcp = agent((await createToken(owner, 'edit')).token);
    const ban = { type: 'entity_rule', input: banDeadHard };
    const failed = await mcp.tool('mutate_batch', { operations: [ban, { type: 'killer_settings', input: { killerSlug: 'nobody', disabled: true } }] });
    expect(failed).toMatchObject({ isError: true, value: { error: 'unknown_slug', operationIndex: 1 } });
    expect(await projectOf(owner)).toMatchObject({ revision: 1 });
    const applied = await mcp.tool('mutate_batch', { operations: [ban, { type: 'killer_settings', input: { killerSlug: 'the_wraith', disabled: true } }] });
    expect(applied.value).toMatchObject({ ok: true, appliedCount: 2, revision: 2, changedFiles: ['general.yaml', 'killers/the_wraith.yaml'] });
    expect(await projectOf(owner)).toMatchObject({ revision: 2 });
    const healthy = await mcp.tool('mutate_repair_file', { path: 'general.yaml', text: 'notes: x' });
    expect(healthy.isError).toBe(true);
    expect((await mcp.tool('mutate_repair_file', { path: 'manifest.yaml', text: 'slug: other' })).isError).toBe(true);
    expect(await projectOf(owner)).toMatchObject({ revision: 2 });
  });

  it('keeps unpublished work when other files are published directly', async () => {
    const owner = await createOrg();
    await owner.post(`${MAIN}/publish`, { files: bundle() });
    const { token } = await createToken(owner, 'edit');
    await agent(token).tool('mutate_entity_rule', banDeadHard);
    await owner.post(`${MAIN}/publish`, { files: bundle(), versionTag: 'v1.1.0' });
    const file = await agent(token).tool('read_workspace_file', { path: 'general.yaml' });
    expect(file.value.organizerText).toContain('dead_hard');
    expect((await projectOf(owner)).published).toMatchObject({ behindLive: true, hasUnpublishedChanges: true });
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
    for (const [name, args] of [
      ['mutate_batch', { operations: [{ type: 'entity_rule', input: banDeadHard }] }],
      ['mutate_repair_file', { path: 'general.yaml', text: 'notes: x' }],
    ] as const) {
      expect((await mcp.tool(name, args)).error.message).toMatch(/read-only/);
    }
    expect((await projectOf(owner)).revision).toBe(1);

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
    expect(status.value).toMatchObject({ revision: 1 });
    expect((await mcp.tool('mutate_entity_rule', banDeadHard)).value).toMatchObject({ revision: 2 });
    expect(await projectOf(owner, 'season-2')).toMatchObject({ published: null, sourceValid: true });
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
    expect((await projectOf(owner)).revision).toBe(5);
    // The history keeps all of them for now.
    const draftObjects = () => [...objects.keys()].filter((key) => key.startsWith('projects/'));
    expect(draftObjects()).toHaveLength(5);
    expect(await drainPendingDeletions(env, Date.now())).toMatchObject({ deleted: 0 });
    expect(await drainPendingDeletions(env, Date.now() + 11 * 60_000)).toMatchObject({ deleted: 0, failed: 0 });
    expect(draftObjects()).toHaveLength(5);
    expect((await mcp.tool('read_workspace_file', { path: 'general.yaml' })).isError).toBe(false);
  });

  it('keeps the last edit of each run once it is no longer recent', async () => {
    const owner = await createOrg();
    await owner.post(`${MAIN}/publish`, { files: bundle() });
    const { token } = await createToken(owner, 'edit');
    const mcp = agent(token);
    const ban = async (slug: string) => expect((await mcp.tool('mutate_entity_rule', { ...banDeadHard, slugs: [slug] })).isError).toBe(false);
    const { id } = await projectOf(owner);
    const revisions = async () => (await owner.get(`/api/projects/${id}/snapshots`)).snapshots.map(({ revision }: Json) => revision);
    // Revisions 2 to 4, and after a break 5 to 14.
    for (const slug of ['dead_hard', 'sprint_burst', 'lithe']) await ban(slug);
    clock += 30 * 60_000;
    for (const slug of ['balanced_landing', 'bond', 'kindred', 'adrenaline', 'overcome', 'resilience', 'windows_of_opportunity', 'iron_will', 'deja_vu']) {
      await ban(slug);
    }
    expect(await revisions()).toEqual([13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 1]);
    await ban('prove_thyself');
    // Revision 4 ended its run, so it stays.
    expect(await revisions()).toEqual([14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 1]);
    await ban('spine_chill');
    // Revision 5 was carried on.
    expect(await revisions()).toEqual([15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 4, 1]);
  });

  it('cuts tokens off when revoked or when the owner leaves the organization', async () => {
    const owner = await createOrg();
    await owner.post(`${MAIN}/publish`, { files: bundle() });
    const { inviteToken } = await owner.post(`${ORG}/invites`, { role: 'editor' }, 201);
    const editor = await login('collaborator', 'editor-one');
    await editor.post(`/api/invites/${inviteToken}/accept`);

    const own = await createToken(owner, 'edit');
    const path = await projectPath(owner);
    const editors = await createToken(editor, 'edit');
    const second = await createToken(editor, 'read');

    // Members see their own tokens; owners and managers see everyone's.
    expect((await editor.get(`${path}/mcp-tokens`)).tokens).toHaveLength(2);
    const listed = await owner.get(`${path}/mcp-tokens`);
    expect(listed.tokens).toHaveLength(3);
    expect(JSON.stringify(listed)).not.toContain(own.token);
    await editor.delete(`${path}/mcp-tokens/${own.mcpToken.id}`, 403);

    await owner.delete(`${path}/mcp-tokens/${editors.mcpToken.id}`);
    expect((await agent(editors.token).post({ jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(401);
    expect((await agent(second.token).post({ jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(200);

    await owner.delete(`${ORG}/members/${editor.userId}`);
    expect((await agent(second.token).post({ jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(401);
    expect((await agent(own.token).post({ jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(200);

    // Tokens expire.
    clock += 31 * 24 * 60 * 60_000;
    expect((await agent(own.token).post({ jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(401);
  });

  it('validates token requests', async () => {
    const owner = await createOrg();
    const path = `${await projectPath(owner)}/mcp-tokens`;
    await owner.post(path, { access: 'publish', name: 'x' }, 400);
    await owner.post(path, { access: 'read', name: 'x', expiresInDays: 365 }, 400);
    const stranger = await login('collaborator', 'stranger');
    await stranger.post(path, { access: 'read', name: 'x' }, 404);
  });

  it('checks personal eligibility on every request, reading included', async () => {
    const player = await login('organizer', 'solo', { mfaEnabled: false });
    const { project } = await player.post('/api/projects', { name: 'Friday cup' }, 201);
    const path = `/api/projects/${project.id}`;
    const tokens = await Promise.all(
      ['read', 'edit'].map(async (access) => (await player.post(`${path}/mcp-tokens`, { access, name: access }, 201)).token),
    );
    const [read, edit] = tokens.map((token) => agent(token));
    expect((await read!.tool('workspace_status')).isError).toBe(false);
    expect((await read!.tool('mutate_entity_rule', banDeadHard)).error.message).toMatch(/read-only/);
    expect((await edit!.tool('mutate_entity_rule', banDeadHard)).value).toMatchObject({ revision: 2 });
    const init = await edit!.rpc('initialize', { protocolVersion: '2025-06-18' });
    expect(init.result.instructions).toMatch(/personal project "Friday cup"/);

    // Seven days are enough to edit for an organization, never for a personal project.
    const young = await login('organizer', 'solo', { accountAgeDays: 179, mfaEnabled: false });
    for (const token of tokens) expect(await ping(token)).toBe(403);
    await young.post(`${path}/mcp-tokens`, { access: 'read', name: 'x' }, 403);
    await login('organizer', 'solo', { mfaEnabled: false });
    for (const token of tokens) expect(await ping(token)).toBe(200);
    // The Discord check lapses after half a year without a login.
    await login('organizer', 'solo', { verifiedDaysAgo: 200, mfaEnabled: false });
    for (const token of tokens) expect(await ping(token)).toBe(403);
    await login('organizer', 'solo', { emailVerified: false });
    for (const token of tokens) expect(await ping(token)).toBe(403);
    // Somebody else's project does not exist for them.
    const other = await login('organizer', 'other');
    await other.get(path, 404);
    await other.get(`${path}/mcp-tokens`, 404);
  });

  it('ends edit access when GitHub takes over, also for a request already running', async () => {
    const owner = await createOrg();
    await owner.post(`${MAIN}/publish`, { files: bundle() });
    const edit = await createToken(owner, 'edit');
    const read = await createToken(owner, 'read');
    const { id } = await projectOf(owner);
    const db = env.DB;
    const user = (await db.prepare('SELECT * FROM users WHERE id = ?').bind(owner.userId).first<UserRow>())!;
    const ctx: ServiceContext = { env, var: { deps: { now: () => clock, fetch: fetchImpl, turnstileVerifier: async () => true } } };
    const access = (await projectAccess(ctx, await findProject(db, id), user))!;
    const running = new ProjectWorkspace(ctx, access, edit.mcpToken.id);

    // The switch itself is tested with GitHub; this is its effect on the project.
    sqlite.prepare("UPDATE projects SET management = 'github', management_epoch = management_epoch + 1").run();
    await expect(running.applyMutation((files) => ({ ...files, 'general.yaml': '' }))).rejects.toMatchObject({
      code: 'project_github_managed',
    });
    expect((await agent(read.token).tool('workspace_status')).isError).toBe(false);
    expect((await agent(edit.token).tool('mutate_entity_rule', banDeadHard)).error.message).toMatch(/read-only/);
    await owner.post(`/api/projects/${id}/mcp-tokens`, { access: 'edit', name: 'x' }, 409);
    await owner.post(`/api/projects/${id}/mcp-tokens`, { access: 'read', name: 'x' }, 201);
  });

  it('compares with the current revision of an event that is replaced meanwhile, and edits only once', async () => {
    const host = await login('applicant', 'host');
    const { project } = await host.post('/api/projects', { name: 'Cup', files: bundle() }, 201);
    const path = `/api/projects/${project.id}`;
    const { event } = await host.post(`${path}/publish`, { snapshotId: project.source.id, target: { kind: 'new_event' } });
    const { token } = await host.post(`${path}/mcp-tokens`, { access: 'edit', name: 'Agent' }, 201);
    const mcp = agent(token);
    const save = (n: number) => host.post(`/api/events/${event.id}/hotfix`, { hotfix: { globalNotesOverride: `Note ${n}` } });
    const race = beforeStorageReads(env, save);
    expect(await mcp.tool('diff_workspace')).toMatchObject({ isError: false });
    race.restore();
    // The edit is stored before the comparison: a failure there would make the agent repeat it.
    const second = beforeStorageReads(env, (n) => save(n + 1));
    expect(await mcp.tool('mutate_entity_rule', banDeadHard)).toMatchObject({ isError: false });
    second.restore();
    expect((await host.get(path)).project).toMatchObject({ revision: 2, events: [{ revision: 3 }] });
  });
});

// ---------------------------------------------------------------------------
// Storage cleanup
// ---------------------------------------------------------------------------

describe('Project storage cleanup', () => {
  const draftObjects = () => [...objects.keys()].filter((key) => key.startsWith('projects/'));
  const pending = () => sqlite.prepare('SELECT * FROM r2_pending_deletions').all() as Array<Record<string, unknown>>;
  const orgRow = () => sqlite.prepare("SELECT * FROM organizations WHERE slug = 'night-league'").get() as unknown as OrgRow;
  const later = () => Date.now() + 2 * 60 * 60_000;

  it("deletes a deleted organization's project zips, retrying when R2 fails", async () => {
    const owner = await createOrg();
    await owner.post(`${MAIN}/publish`, { files: bundle() });
    const { token } = await createToken(owner, 'edit');
    await agent(token).tool('mutate_entity_rule', banDeadHard);
    const second = await createToken(owner, 'edit', 'season-2');
    await agent(second.token).tool('mutate_entity_rule', banDeadHard);
    // Each project keeps its newest version and the one before.
    expect(draftObjects()).toHaveLength(4);
    expect(pending()).toHaveLength(0);

    // Organizations are deleted outside the app (an operator's D1 statement); the cascade lists the zips.
    sqlite.prepare('DELETE FROM organizations WHERE id = ?').run(orgRow().id);
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM project_snapshots').get()).toMatchObject({ n: 0 });
    expect(pending()).toHaveLength(4);

    // An R2 failure keeps the entries, with the error, for the next run.
    const storage = env.STORAGE;
    env.STORAGE = { ...storage, delete: () => Promise.reject(new Error('R2 is down')) } as unknown as Env['STORAGE'];
    expect(await drainPendingDeletions(env, Date.now())).toMatchObject({ deleted: 0, failed: 4 });
    expect(pending()[0]).toMatchObject({ attempts: 1, last_error: 'R2 is down' });
    env.STORAGE = storage;
    expect(await drainPendingDeletions(env, Date.now())).toMatchObject({ deleted: 4, failed: 0 });
    expect(draftObjects()).toHaveLength(0);
    expect(pending()).toHaveLength(0);
  });

  it('cleans up an upload whose project was deleted meanwhile', async () => {
    const owner = await createOrg();
    const { mcpToken } = await createToken(owner, 'edit');
    const { id } = await projectOf(owner);
    const db = env.DB;
    const user = (await db.prepare('SELECT * FROM users WHERE id = ?').bind(owner.userId).first<UserRow>())!;
    const ctx: ServiceContext = { env, var: { deps: { now: () => clock, fetch: fetchImpl, turnstileVerifier: async () => true } } };
    const workspace = new ProjectWorkspace(ctx, (await projectAccess(ctx, await findProject(db, id), user))!, mcpToken.id);
    await expect(
      workspace.applyMutation((files) => {
        // The project goes away while the edit is in flight.
        sqlite.prepare('DELETE FROM projects WHERE id = ?').run(id);
        return { ...files, 'general.yaml': '' };
      }),
    ).rejects.toMatchObject({ code: 'not_found' });
    await drainPendingDeletions(env, later());
    expect(draftObjects()).toHaveLength(0);
    expect(pending()).toHaveLength(0);
  });

  it('removes an upload left behind by a crashed write after the grace period, never a used one', async () => {
    const owner = await createOrg();
    const { token } = await createToken(owner, 'edit');
    await agent(token).tool('mutate_entity_rule', banDeadHard);
    const used = draftObjects();
    // A write that uploaded and then died before committing, and a stale entry for the live zip.
    objects.set('projects/x/orphan.zip', new Uint8Array([1]));
    const now = Date.now();
    sqlite
      .prepare("INSERT INTO r2_pending_deletions (r2_key, reason, not_before, created_at) VALUES (?, 'project_write', ?, ?), (?, 'project_write', ?, ?)")
      .run('projects/x/orphan.zip', now + 60 * 60_000, now, used[0]!, 0, now);
    expect(await drainPendingDeletions(env, now)).toMatchObject({ deleted: 0, kept: 1 });
    expect(await drainPendingDeletions(env, later())).toMatchObject({ deleted: 1 });
    expect(draftObjects()).toEqual(used);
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
async function connect(client: Client, access: 'read' | 'edit' = 'edit') {
  const { body: registration } = await register();
  const consent = await authorize({ client_id: registration.client_id });
  const request = consent.searchParams.get('request')!;
  const { redirectTo } = await client.post('/api/oauth/requests/approve', { request, projectId: (await projectOf(client)).id, access });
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
    const path = await projectPath(owner);
    const projectId = path.split('/').at(-1)!;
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
      projects: [{ id: projectId, slug: 'main', owner: { kind: 'org', orgSlug: 'night-league', role: 'owner' } }],
    });
    // Only members approve, and a tampered request is refused.
    const stranger = await login('collaborator', 'stranger');
    await stranger.post('/api/oauth/requests/approve', { request, projectId, access: 'read' }, 404);
    await owner.post('/api/oauth/requests/approve', { request: `${request}x`, projectId, access: 'read' }, 400);

    const { redirectTo } = await owner.post('/api/oauth/requests/approve', { request, projectId, access: 'edit' });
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
    expect(await projectOf(owner)).toMatchObject({ revision: 2, source: { via: 'mcp' } });
    // Still nothing is published.
    expect((await owner.get(`${MAIN}/versions`)).versions).toHaveLength(1);

    // The grant is listed with the tokens and counts as an MCP connection.
    const { tokens } = await owner.get(`${path}/mcp-tokens`);
    expect(tokens).toEqual([expect.objectContaining({ kind: 'oauth', name: 'Claude Code', tokenPrefix: null, access: 'edit' })]);

    // A code works once; presenting it again revokes what it was exchanged for.
    expect((await exchange({})).body.error).toBe('invalid_grant');
    expect(await ping(exchanged.body.access_token)).toBe(401);
    expect((await owner.get(`${path}/mcp-tokens`)).tokens).toHaveLength(0);
  });

  it('rejects a wrong verifier, client or expired code', async () => {
    const owner = await createOrg();
    const path = await projectPath(owner);
    const projectId = path.split('/').at(-1)!;
    const { body: registration } = await register();
    const other = (await register()).body.client_id;
    const approve = async () => {
      const request = (await authorize({ client_id: registration.client_id })).searchParams.get('request')!;
      const { redirectTo } = await owner.post('/api/oauth/requests/approve', { request, projectId, access: 'read' });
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
    const path = await projectPath(owner);
    const projectId = path.split('/').at(-1)!;
    const { body: registration } = await register();
    const request = (await authorize({ client_id: registration.client_id, scope: 'mcp:read' })).searchParams.get('request')!;
    expect((await owner.get(`/api/oauth/requests?request=${encodeURIComponent(request)}`)).scopes).toEqual(['read']);
    await owner.post('/api/oauth/requests/approve', { request, projectId, access: 'edit' }, 400);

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

    // Revoked on the project page by a manager.
    const path = await projectPath(owner);
    const first = await connect(editor);
    const [grant] = (await owner.get(`${path}/mcp-tokens`)).tokens;
    await owner.delete(`${path}/mcp-tokens/${grant.id}`);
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

  it('stores nothing when the project changes hands during consent or the code exchange', async () => {
    const owner = await createOrg();
    const { id } = await projectOf(owner);
    const existing = await connect(owner);
    const db = env.DB as unknown as { batch: (statements: Array<{ sql: string }>) => Promise<unknown> };
    const { batch } = db;
    /** The effect of a changed source, right before the first batch that writes to `table`. */
    const changeBefore = (table: string) => {
      db.batch = async (statements) => {
        if (statements.some((s) => s.sql.includes(`INSERT INTO ${table}`))) {
          db.batch = batch;
          sqlite.prepare('UPDATE projects SET management_epoch = management_epoch + 1 WHERE id = ?').run(id);
          sqlite.prepare('DELETE FROM oauth_authorization_codes WHERE project_id = ?').run(id);
        }
        return batch.call(db, statements);
      };
    };
    const count = (table: string) => (sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as Json).n;
    const { body: registration } = await register();
    const request = async () => (await authorize({ client_id: registration.client_id })).searchParams.get('request')!;

    changeBefore('oauth_authorization_codes');
    const refused = await owner.post('/api/oauth/requests/approve', { request: await request(), projectId: id, access: 'read' }, 409);
    expect(refused.error).toBe('project_changed');
    expect(count('oauth_authorization_codes')).toBe(0);

    const { redirectTo } = await owner.post('/api/oauth/requests/approve', { request: await request(), projectId: id, access: 'read' });
    const before = [count('mcp_tokens'), count('mcp_oauth_tokens')];
    changeBefore('mcp_tokens');
    const exchanged = await token({
      grant_type: 'authorization_code',
      code: new URL(redirectTo).searchParams.get('code')!,
      client_id: registration.client_id,
      code_verifier: VERIFIER,
    });
    expect(exchanged).toMatchObject({ status: 400, body: { error: 'invalid_grant' } });
    expect([count('mcp_tokens'), count('mcp_oauth_tokens')]).toEqual(before);
    expect(await ping(existing.tokens.access_token)).toBe(200);
  });

  it('replaces a client’s previous grant for the same project and denies on request', async () => {
    const owner = await createOrg();
    const path = await projectPath(owner);
    const projectId = path.split('/').at(-1)!;
    const { body: registration } = await register();
    const approve = async () => {
      const request = (await authorize({ client_id: registration.client_id })).searchParams.get('request')!;
      const { redirectTo } = await owner.post('/api/oauth/requests/approve', { request, projectId, access: 'edit' });
      return (await token({ grant_type: 'authorization_code', code: new URL(redirectTo).searchParams.get('code')!, client_id: registration.client_id, code_verifier: VERIFIER })).body;
    };
    const first = await approve();
    const second = await approve();
    expect(await ping(first.access_token)).toBe(401);
    expect(await ping(second.access_token)).toBe(200);
    expect((await owner.get(`${path}/mcp-tokens`)).tokens).toHaveLength(1);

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
    expect((await send(`/api/auth/discord?returnTo=${encodeURIComponent('/workspace/0a1b-2c3d?tab=github')}`)).status).toBe(302);
    // `/try` is the former address of the Web Editor.
    for (const editor of ['/editor', '/try']) {
      expect((await send(`/api/auth/discord?returnTo=${encodeURIComponent(editor)}`)).status).toBe(302);
      expect((await send(`/api/auth/discord?returnTo=${encodeURIComponent(`${editor}?tab=equipment&save=1`)}`)).status).toBe(302);
      expect((await send(`/api/auth/discord?returnTo=${encodeURIComponent(`${editor}/evil`)}`)).status).toBe(400);
      expect((await send(`/api/auth/discord?returnTo=${encodeURIComponent(`${editor}evil`)}`)).status).toBe(400);
    }
    const statusFor = async (page: string) => (await send(`/api/auth/discord?returnTo=${encodeURIComponent(page)}`)).status;
    for (const page of ['/rules', '/rules/night-league/season-1?v=1.0.0', '/e/abc_DEF-1', '/e/abc/craft', '/terms', '/privacy', '/admin', '/sandbox', '/preview/abc_DEF-1', '/workspace/0a1b-2c3d/preview?edit=1']) {
      expect(await statusFor(page), page).toBe(302);
    }
    for (const page of ['/unknown', '/rules/night-league', '/rules//evil.example', '/rules/../api/x', '/terms/evil', '/admin@evil.example', '/api/auth/logout', '/\\evil.example', '/terms#x', '/terms\n']) {
      expect(await statusFor(page), page).toBe(400);
    }
    expect((await send(`/api/auth/discord?returnTo=${encodeURIComponent('/workspace//evil.example')}`)).status).toBe(400);
    expect((await send(`/api/auth/discord?returnTo=${encodeURIComponent('//evil.example/')}`)).status).toBe(400);
  });
});
