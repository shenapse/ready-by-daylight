import { createStarterWorkspace } from '@rbd/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { Env } from '../src/types.js';
import { createD1, createR2 } from './mocks.js';

// Editors invited to one project, and invites that a login completes.

type Json = any;
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

let clock: number;
let env: Env;
let app: ReturnType<typeof createApp>;
let sqlite: ReturnType<typeof createD1>['sqlite'];
/** Who Discord says is logging in; `null` when Discord fails. */
let discord: Record<string, unknown> | null;

const snowflakeAt = (time: number) => ((BigInt(time) - 1_420_070_400_000n) << 22n).toString();

beforeEach(() => {
  clock = Date.UTC(2026, 0, 1);
  const d1 = createD1();
  sqlite = d1.sqlite;
  env = {
    DB: d1.DB,
    STORAGE: createR2().STORAGE,
    APP_ENV: 'development',
    DEV_AUTH_BYPASS: 'true',
    SESSION_SECRET: 'test-session-secret',
    TURNSTILE_SITE_KEY: 'site-key',
    DISCORD_CLIENT_ID: 'id',
    DISCORD_CLIENT_SECRET: 'secret',
  };
  discord = { id: snowflakeAt(clock - 100 * DAY), username: 'newcomer', verified: true, mfa_enabled: false };
  app = createApp({
    now: () => clock,
    turnstileVerifier: async () => true,
    fetch: async (url) => {
      if (!discord) return new Response('down', { status: 503 });
      return Response.json(String(url).endsWith('/oauth2/token') ? { access_token: 't' } : discord);
    },
  });
});

class Client {
  readonly cookies = new Map<string, string>();
  userId = '';

  async raw(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const response = await app.fetch(
      new Request(`http://localhost${path}`, {
        method,
        headers: {
          ...(body !== undefined && { 'Content-Type': 'application/json' }),
          Cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; '),
          ...headers,
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      }),
      env,
    );
    for (const cookie of response.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(cookie)!;
      if (value) this.cookies.set(name!, value);
      else this.cookies.delete(name!);
    }
    return response;
  }

  async call(method: string, path: string, body?: unknown, status = 200): Promise<Json> {
    const response = await this.raw(method, path, body);
    const text = await response.text();
    expect(response.status, `${method} ${path}: ${text.slice(0, 500)}`).toBe(status);
    return JSON.parse(text) as Json;
  }

  get = (path: string, status?: number) => this.call('GET', path, undefined, status);
  post = (path: string, body: unknown = {}, status?: number) => this.call('POST', path, body, status);
  delete = (path: string, status?: number) => this.call('DELETE', path, undefined, status);
}

async function login(persona: string, username?: string, facts: Record<string, unknown> = {}) {
  const client = new Client();
  client.userId = (await client.post('/api/auth/dev-login', { persona, username, ...facts })).user.id;
  return client;
}

/** An organization with an owner, and a second project that nobody is invited to. */
async function createOrg() {
  const owner = await login('applicant', 'owner');
  const { verification } = await owner.post('/api/auth/dev-guild-verify', { guildId: '123456789012345678', guildName: 'Night' }, 201);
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
  await (await login('reviewer')).post(`/api/admin/org-requests/${request.id}/review`, { decision: 'approve' });
  return owner;
}

const files = (banned = 'lithe') => ({
  ...createStarterWorkspace({ slug: 'main', name: 'Cup' }),
  'general.yaml': `survivor:\n  perks:\n    blacklist: [${banned}]\n`,
});

async function createProject(owner: Client, slug?: string) {
  const { project } = await owner.post('/api/projects', { name: slug ?? 'Cup', files: files(), ...(slug && { orgSlug: 'night-league', slug }) }, 201);
  return { id: project.id as string, path: `/api/projects/${project.id}` };
}

const invite = async (owner: Client, path: string, options: Json = {}): Promise<string> =>
  (await owner.post(`${path}/invites`, options, 201)).inviteToken;

async function join(owner: Client, path: string, username = 'guest') {
  const guest = await login('applicant', username, { accountAgeDays: 30, mfaEnabled: true });
  await guest.post(`/api/project-invites/${await invite(owner, path)}/accept`);
  return guest;
}

describe.each(['organization', 'personal'] as const)('an editor invited to one %s project', (kind) => {
  let owner: Client;
  let guest: Client;
  let project: { id: string; path: string };
  let other: { id: string; path: string };

  beforeEach(async () => {
    const isOrg = kind === 'organization';
    owner = isOrg ? await createOrg() : await login('applicant', 'owner');
    project = await createProject(owner, isOrg ? 'season-1' : undefined);
    other = await createProject(owner, isOrg ? 'season-2' : undefined);
    guest = await join(owner, project.path);
  });

  it('lists and opens that project alone', async () => {
    const list = await guest.get('/api/projects');
    expect(list.shared.map(({ id, isGuest }: Json) => ({ id, isGuest }))).toEqual([{ id: project.id, isGuest: true }]);
    expect([list.personal.projects, list.organizations]).toEqual([[], []]);
    expect((await guest.get('/api/auth/me')).memberships).toEqual([]);
    expect((await guest.get(project.path)).project).toMatchObject({ isGuest: true, events: [], liveEvents: [] });
    for (const path of ['', '/files', '/members', '/export']) await guest.get(`${other.path}${path}`, 404);
    if (kind === 'organization') await guest.get('/api/orgs/night-league', 403);
    expect((await owner.get(project.path)).project.isGuest).toBe(false);
  });

  it('edits the files, on the website and by MCP', async () => {
    const { revision } = await guest.get(`${project.path}/files`);
    const saved = await guest.call('PUT', `${project.path}/files`, { files: files('sprint-burst'), expectedRevision: revision });
    expect(saved.project.revision).toBe(revision + 1);
    await guest.post(`${project.path}/restore`, { from: 'previous_good', expectedRevision: revision + 1 });
    const { token } = await guest.post(`${project.path}/mcp-tokens`, { access: 'edit', name: 'agent' }, 201);
    const mcp = () =>
      new Client().raw('POST', '/api/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { Authorization: `Bearer ${token}` });
    expect((await mcp()).status).toBe(200);

    await owner.delete(`${project.path}/members/${guest.userId}`);
    expect((await mcp()).status).toBe(401);
    await guest.get(project.path, 404);
    await guest.call('PUT', `${project.path}/files`, { files: files(), expectedRevision: revision + 2 }, 404);
    // Nothing from before works again after rejoining.
    await guest.post(`/api/project-invites/${await invite(owner, project.path)}/accept`);
    expect((await mcp()).status).toBe(401);
  });

  it('uses the history, but deletes nothing from it', async () => {
    for (const [index, perk] of ['bond', 'kindred', 'sprint-burst'].entries()) {
      await owner.call('PUT', `${project.path}/files`, { files: files(perk), expectedRevision: index + 1 });
    }
    const { snapshots } = await guest.get(`${project.path}/snapshots`);
    expect(snapshots.map(({ revision }: Json) => revision)).toEqual([4, 3, 2, 1]);
    const { id } = snapshots[2];
    await guest.get(`${project.path}/preview?snapshot=${id}`);
    await guest.get(`${project.path}/compare?base=${id}`);
    expect((await guest.delete(`${project.path}/snapshots/${id}`, 403)).error).toBe('project_editor_only');
    await guest.post(`${project.path}/restore`, { from: 'snapshot', snapshotId: id, expectedRevision: 4 });
    await guest.get(`${other.path}/snapshots`, 404);
    if (kind === 'organization') {
      // A member who only edits does not manage the project either; a manager does.
      const member = await login('applicant', 'member');
      const role = sqlite.prepare("INSERT INTO org_members (org_id, user_id, role, joined_at) SELECT id, ?, 'editor', 0 FROM organizations");
      role.run(member.userId);
      expect((await member.delete(`${project.path}/snapshots/${id}`, 403)).error).toBe('forbidden');
      sqlite.prepare("UPDATE org_members SET role = 'admin' WHERE user_id = ?").run(member.userId);
      await member.delete(`${project.path}/snapshots/${id}`);
    } else {
      await owner.delete(`${project.path}/snapshots/${id}`);
    }
    expect((await guest.get(`${project.path}/snapshots`)).snapshots.map(({ revision }: Json) => revision)).toEqual([5, 4, 3, 1]);
  });

  it('is refused everything else', async () => {
    const attempts: Array<[string, string, Json?]> = [
      ['PATCH', '', { name: 'Mine' }],
      ['DELETE', ''],
      ['POST', '/reactivate', {}],
      ['POST', '/review', { target: { kind: 'ruleset' } }],
      ['POST', '/publish', { snapshotId: 'x', target: { kind: 'new_event' } }],
      ['POST', '/copy', { orgSlug: 'night-league', slug: 'copy' }],
      ['POST', '/management/rbd', { expectedEpoch: 1 }],
      ['POST', '/share', {}],
      ['DELETE', '/share'],
      ['POST', '/invites', {}],
      ['DELETE', '/invites/x'],
      ['DELETE', `/members/${owner.userId}`],
      ['GET', '/github'],
      ['PATCH', '/github', { enabled: false }],
      ['DELETE', '/github'],
      ['POST', '/github/sync', {}],
      ['GET', '/github/runs'],
    ];
    for (const [method, path, body] of attempts) await guest.call(method, `${project.path}${path}`, body, 403);
    expect((await owner.get(project.path)).project.name).toBe(kind === 'organization' ? 'season-1' : 'Cup');
  });

  it('can leave, and sees no invites', async () => {
    await invite(owner, project.path);
    expect(await guest.get(`${project.path}/members`)).toMatchObject({ canManage: false, invites: [], members: [{ id: guest.userId }] });
    expect((await owner.get(`${project.path}/members`)).invites).toHaveLength(1);
    await guest.delete(`${project.path}/members/${guest.userId}`);
    await guest.get(project.path, 404);
    // Leaving revokes nobody's link, removing somebody does.
    expect((await owner.get(`${project.path}/members`)).invites).toHaveLength(1);
  });
});

describe('the events of a personal project, for an invited editor', () => {
  it('are only those that players can open now, with no more than a link to them needs', async () => {
    const owner = await login('applicant', 'owner');
    const project = await createProject(owner);
    const guest = await join(owner, project.path);
    const publish = async (name: string): Promise<string> => {
      const review = await owner.post(`${project.path}/review`, { target: { kind: 'new_event' } });
      const { event } = await owner.post(`${project.path}/publish`, {
        snapshotId: review.snapshotId,
        acknowledgeNewlyAllowed: review.review.acknowledgement.token,
        target: { kind: 'new_event', name, durationDays: 14 },
      });
      return event.id;
    };
    const detail = async (client: Client) => (await client.get(project.path)).project;
    const names = async (client: Client) => (await detail(client)).liveEvents.map(({ name }: Json) => name).sort();

    const open = await publish('Open');
    const archived = await publish('Archived');
    const hidden = await publish('Hidden');
    expect(await names(guest)).toEqual(['Archived', 'Hidden', 'Open']);

    await owner.call('PATCH', `/api/events/${archived}/settings`, { archived: true });
    await (await login('admin')).call('PATCH', `/api/admin/events/${hidden}/moderation`, { status: 'hidden', reason: 'Secret reason' });
    clock += DAY;
    const seen = await detail(guest);
    expect(seen.events).toEqual([]);
    // Exactly these fields: no settings, hotfix, moderation or deletion date.
    expect(seen.liveEvents).toEqual([
      { id: open, name: 'Open', endsAt: clock + 13 * DAY, hasUnpublishedChanges: false, onlyFilesChanged: false },
    ]);
    expect(JSON.stringify(seen)).not.toMatch(/Secret reason|purgeAt|moderation|settingsVersion/);

    const { revision } = await guest.get(`${project.path}/files`);
    const { project: saved } = await guest.call('PUT', `${project.path}/files`, { files: files('sprint-burst'), expectedRevision: revision });
    expect(saved.liveEvents).toMatchObject([{ id: open, hasUnpublishedChanges: true, onlyFilesChanged: false }]);

    // The owner goes on managing all of them, and gets the same links.
    const own = await detail(owner);
    expect(own.events).toHaveLength(3);
    expect(own.events[0]).toHaveProperty('settingsVersion');
    expect(own.liveEvents).toEqual(saved.liveEvents);
    // Seeing a link gives no right to manage the event.
    await guest.call('PATCH', `/api/events/${open}/settings`, { archived: true }, 404);
    clock += 13 * DAY;
    // The session has ended by then as well.
    expect(await names(await login('applicant', 'guest', { accountAgeDays: 30, mfaEnabled: true }))).toEqual([]);
  });
});

describe('while the owner of a personal project is suspended', () => {
  it('invited editors only read, also by MCP, until the account is restored', async () => {
    const admin = await login('admin');
    const owner = await login('applicant', 'owner');
    const project = await createProject(owner);
    const [guest, leaving] = [await join(owner, project.path), await join(owner, project.path, 'leaving')];
    const open = await invite(owner, project.path);
    const late = await login('applicant', 'late');
    const { token } = await guest.post(`${project.path}/mcp-tokens`, { access: 'edit', name: 'agent' }, 201);
    const mcp = async (method: string, params: Json = {}, bearer = token) => {
      const response = await new Client().raw('POST', '/api/mcp', { jsonrpc: '2.0', id: 1, method, params }, { Authorization: `Bearer ${bearer}` });
      expect(response.status).toBe(200);
      return ((await response.json()) as Json).result;
    };
    const tools = async (bearer?: string): Promise<string[]> => (await mcp('tools/list', {}, bearer)).tools.map(({ name }: Json) => name);
    const editTools = await tools();
    const { revision } = await guest.get(`${project.path}/files`);
    const edit = (status: number) =>
      guest.call('PUT', `${project.path}/files`, { files: files('sprint-burst'), expectedRevision: revision }, status);

    await admin.post(`/api/admin/users/${owner.userId}/suspend`, { reason: 'Secret reason' });
    const refused = await edit(403);
    expect(refused.error).toBe('project_owner_suspended');
    await guest.post(`${project.path}/restore`, { from: 'good', expectedRevision: revision }, 403);
    const [{ id: version }] = (await guest.get(`${project.path}/snapshots`)).snapshots;
    await guest.get(`${project.path}/preview?snapshot=${version}`);
    await guest.post(`${project.path}/restore`, { from: 'snapshot', snapshotId: version, expectedRevision: revision }, 403);
    await guest.delete(`${project.path}/snapshots/${version}`, 403);
    await guest.call('PUT', `${project.path}/baseline`, { from: 'good' }, 403);
    await guest.delete(`${project.path}/baseline`, 403);
    await guest.post(`${project.path}/mcp-tokens`, { access: 'edit', name: 'agent' }, 403);

    const detail = await guest.get(project.path);
    const list = await guest.get('/api/projects');
    expect(detail.project.owner).toEqual({ kind: 'personal', suspended: true });
    expect(list.shared[0].owner).toEqual({ kind: 'personal', suspended: true });
    expect((await guest.get(`${project.path}/files`)).revision).toBe(revision);
    await guest.get(`${project.path}/preview`);
    expect((await guest.raw('GET', `${project.path}/export`)).status).toBe(200);
    const readTools = await tools();
    expect(readTools.length).toBeGreaterThan(0);
    expect(readTools.length).toBeLessThan(editTools.length);
    const editTool = editTools.find((name) => !readTools.includes(name))!;
    const call = JSON.stringify(await mcp('tools/call', { name: editTool, arguments: {} }) ?? null);
    expect((await guest.get(`${project.path}/files`)).revision).toBe(revision);
    const reader = await guest.post(`${project.path}/mcp-tokens`, { access: 'read', name: 'reader' }, 201);
    expect(await tools(reader.token)).toEqual(readTools);

    const unusable = await late.post(`/api/project-invites/${open}/accept`, {}, 410);
    const preview = await new Client().get(`/api/project-invites/${open}`, 410);
    expect(JSON.stringify([refused, detail, list, call, unusable, preview, await mcp('initialize')])).not.toContain('Secret reason');
    await leaving.delete(`${project.path}/members/${leaving.userId}`);
    await leaving.get(project.path, 404);

    await admin.post(`/api/admin/users/${owner.userId}/restore`, {});
    expect((await guest.get(project.path)).project.owner).toEqual({ kind: 'personal', suspended: false });
    expect(await tools()).toEqual(editTools);
    await edit(200);
    await late.post(`/api/project-invites/${open}/accept`);
    // The owner's own answers stay as they are.
    expect((await owner.get(project.path)).project.owner).toEqual({ kind: 'personal' });
  });

  it('does not touch projects of an organization', async () => {
    const owner = await createOrg();
    const project = await createProject(owner, 'season-1');
    const guest = await join(owner, project.path);
    await (await login('admin')).post(`/api/admin/users/${owner.userId}/suspend`, { reason: 'Secret reason' });
    const { revision } = await guest.get(`${project.path}/files`);
    await guest.call('PUT', `${project.path}/files`, { files: files('sprint-burst'), expectedRevision: revision });
  });
});

describe('project invites', () => {
  let owner: Client;
  let project: { id: string; path: string };
  beforeEach(async () => {
    owner = await createOrg();
    project = await createProject(owner, 'season-1');
  });
  const orgMember = async (username: string, role: 'admin' | 'editor') => {
    const { inviteToken } = await owner.post('/api/orgs/night-league/invites', { role }, 201);
    const member = await login('applicant', username);
    await member.post(`/api/invites/${inviteToken}/accept`);
    return member;
  };

  it('are made by managers only, and end with their rights', async () => {
    const editor = await orgMember('editor', 'editor');
    await editor.post(`${project.path}/invites`, {}, 403);
    expect((await editor.get(project.path)).project).toMatchObject({ isGuest: false, owner: { role: 'editor' } });
    const admin = await orgMember('admin', 'admin');
    const token = await invite(admin, project.path);
    await owner.call('PATCH', `/api/orgs/night-league/members/${admin.userId}/role`, { role: 'editor' });
    await (await login('applicant', 'late')).post(`/api/project-invites/${token}/accept`, {}, 410);
  });

  it('admit one person, once, until they expire or are revoked', async () => {
    const [first, second] = [await login('applicant', 'first'), await login('applicant', 'second')];
    const token = await invite(owner, project.path);
    const uses = () => (sqlite.prepare('SELECT SUM(use_count) AS n FROM project_invites').get() as Json).n;
    expect(await new Client().get(`/api/project-invites/${token}`)).toMatchObject({ project: { name: 'season-1' }, org: { name: 'Night League' } });
    await owner.post(`/api/project-invites/${token}/accept`, {}, 409);
    expect(uses()).toBe(0);
    await first.post(`/api/project-invites/${token}/accept`);
    expect(await first.post(`/api/project-invites/${token}/accept`, {}, 409)).toMatchObject({ error: 'already_member', projectId: project.id });
    await second.post(`/api/project-invites/${token}/accept`, {}, 410);
    expect(uses()).toBe(1);

    const expired = await invite(owner, project.path, { expiresInHours: 1 });
    clock += HOUR;
    await second.post(`/api/project-invites/${expired}/accept`, {}, 410);
    const { inviteToken, invite: open } = await owner.post(`${project.path}/invites`, {}, 201);
    await owner.delete(`${project.path}/invites/${open.id}`);
    await second.post(`/api/project-invites/${inviteToken}/accept`, {}, 410);
    await second.post('/api/project-invites/unknown/accept', {}, 404);
  });

  it('need an account of 7 days', async () => {
    const token = await invite(owner, project.path);
    const young = await login('applicant', 'young', { accountAgeDays: 6 });
    expect((await young.post(`/api/project-invites/${token}/accept`, {}, 403)).eligibility.capability).toBe('project_collaborator');
  });

  it('stop at the seats of a project', async () => {
    for (let index = 0; index < 10; index += 1) {
      sqlite.prepare('INSERT INTO users (id, discord_id, discord_username, created_at, updated_at) VALUES (?1, ?1, ?1, 0, 0)').run(`u${index}`);
      sqlite.prepare('INSERT INTO project_members VALUES (?, ?, 0)').run(project.id, `u${index}`);
    }
    const token = await invite(owner, project.path);
    const refused = await (await login('applicant', 'late')).post(`/api/project-invites/${token}/accept`, {}, 409);
    expect(refused.error).toBe('member_limit_exceeded');
    expect((await owner.get(`${project.path}/members`)).invites).toMatchObject([{ useCount: 0 }]);
  });

  it('give way to membership, and a removal from the organization ends both', async () => {
    const guest = await join(owner, project.path);
    const { inviteToken } = await owner.post('/api/orgs/night-league/invites', { role: 'editor' }, 201);
    await guest.post(`/api/invites/${inviteToken}/accept`);
    expect((await guest.get(project.path)).project.isGuest).toBe(false);
    expect((await guest.get('/api/projects')).shared).toEqual([]);
    expect((await owner.get(`${project.path}/members`)).members).toEqual([]);
    await owner.delete(`/api/orgs/night-league/members/${guest.userId}`);
    await guest.get(project.path, 404);
  });

  it('are revoked when the organization is suspended, which also stops editing', async () => {
    const guest = await join(owner, project.path);
    const token = await invite(owner, project.path);
    const orgId = (sqlite.prepare('SELECT id FROM organizations').get() as Json).id;
    await (await login('admin')).post(`/api/admin/organizations/${orgId}/suspend`, { reason: 'Broke the rules' });
    const { revision } = await guest.get(`${project.path}/files`);
    await guest.call('PUT', `${project.path}/files`, { files: files('sprint-burst'), expectedRevision: revision }, 403);
    await new Client().get(`/api/project-invites/${token}`, 410);
  });
});

describe('a login that completes an invite', () => {
  let owner: Client;
  let project: { id: string; path: string };
  beforeEach(async () => {
    owner = await createOrg();
    project = await createProject(owner, 'season-1');
  });
  const start = async (client: Client, page: string, site = 'same-origin') => {
    const response = await client.raw('GET', `/api/auth/discord?${new URLSearchParams({ returnTo: page, join: '1' })}`, undefined, {
      'Sec-Fetch-Site': site,
    });
    expect(response.status).toBe(302);
    const location = response.headers.get('Location')!;
    return { location, callback: `/api/auth/discord/callback?state=${new URL(location).searchParams.get('state')}` };
  };
  const arrive = async (client: Client, address: string) => (await client.raw('GET', address)).headers.get('Location');
  const loginBy = async (client: Client, page: string, site?: string) => arrive(client, `${(await start(client, page, site)).callback}&code=c`);

  it('joins a project, without sending the token to Discord', async () => {
    const token = await invite(owner, project.path);
    const page = `/workspace/invite/${token}`;
    const client = new Client();
    const { location, callback } = await start(client, page);
    expect(location).not.toContain(token);
    expect(await arrive(client, `${callback}&code=c`)).toBe(`/workspace/${project.id}?discord=joined`);
    await client.get(project.path);
    // The state works once, and the same link leads somebody who joined to the project.
    expect((await client.raw('GET', `${callback}&code=c`)).status).toBe(400);
    expect(await loginBy(client, page)).toBe(`/workspace/${project.id}?discord=already_joined`);
  });

  it('joins an organization and a watchlist', async () => {
    const { inviteToken } = await owner.post('/api/orgs/night-league/invites', { role: 'editor' }, 201);
    const client = new Client();
    expect(await loginBy(client, `/organizer?invite=${inviteToken}`)).toBe('/organizer?view=night-league&discord=joined');
    expect((await client.get('/api/auth/me')).memberships).toMatchObject([{ orgSlug: 'night-league', role: 'editor' }]);
    // The single use is spent, but the same link still leads its member to the organization.
    expect(await loginBy(client, `/organizer?invite=${inviteToken}`)).toBe('/organizer?view=night-league&discord=already_joined');

    sqlite
      .prepare(
        `INSERT INTO rulesets (id, org_id, slug, name_json, description_json, visibility_config_json, created_at, updated_at)
         SELECT 'r', id, 'watched', '{}', '{}', '{}', 0, 0 FROM organizations`,
      )
      .run();
    sqlite
      .prepare(
        `INSERT INTO watchlists (id, org_id, name, target_type, ruleset_id, created_at, updated_at) SELECT 'w', id, 'Team', 'ruleset', 'r', 0, 0 FROM organizations`,
      )
      .run();
    const watch = await owner.post('/api/watch/lists/w/invites', {}, 201);
    const player = new Client();
    discord = { ...discord, id: snowflakeAt(clock - 50 * DAY) };
    expect(await loginBy(player, `/watch/invite/${watch.inviteToken}`)).toBe('/watch/w?discord=joined');
    await player.get('/api/watch/lists/w');
  });

  describe.each(['organization', 'personal'] as const)('by an invite from the Team tab of one %s watchlist', (kind) => {
    const isOrg = kind === 'organization';
    const LIST = '/api/watch/lists/team';
    let page: string;
    beforeEach(async () => {
      sqlite
        .prepare(
          `INSERT INTO rulesets (id, org_id, slug, name_json, description_json, visibility_config_json, created_at, updated_at)
           SELECT 'r', id, 'watched', '{}', '{}', '{}', 0, 0 FROM organizations`,
        )
        .run();
      const { id: orgId } = sqlite.prepare('SELECT id FROM organizations').get() as Json;
      for (const id of ['team', 'other']) {
        sqlite
          .prepare(
            `INSERT INTO watchlists (id, org_id, owner_user_id, name, target_type, ruleset_id, created_at, updated_at) VALUES (?, ?, ?, ?, 'ruleset', 'r', 0, 0)`,
          )
          .run(id, isOrg ? orgId : null, isOrg ? null : owner.userId, id);
      }
      page = `/watch/invite/${(await owner.post(`${LIST}/invites`, { maxUses: 2 }, 201)).inviteToken}`;
    });
    const uses = () => (sqlite.prepare("SELECT use_count FROM watchlist_invites WHERE watchlist_id = 'team'").get() as Json).use_count;

    it('joins that team only, once, without another click', async () => {
      const player = new Client();
      const { location, callback } = await start(player, page);
      expect(location).not.toContain(page.split('/').at(-1));
      expect(await arrive(player, `${callback}&code=c`)).toBe('/watch/team?discord=joined');
      expect((await player.get(LIST)).watchlist).toMatchObject({ role: 'editor', isGuest: isOrg, canManage: false });
      expect((await player.get('/api/watch/lists')).watchlists).toMatchObject([{ id: 'team' }]);
      await player.get('/api/watch/lists/other', 404);
      expect((await player.get('/api/auth/me')).memberships).toEqual([]);

      expect(await loginBy(player, page)).toBe('/watch/team?discord=already_joined');
      expect(uses()).toBe(1);
    });

    it('adds to the teams and organizations that the person is in already', async () => {
      const other = (await owner.post('/api/watch/lists/other/invites', {}, 201)).inviteToken;
      const before = new Client();
      expect(await loginBy(before, `/watch/invite/${other}`)).toBe('/watch/other?discord=joined');
      const { user } = await before.get('/api/auth/me');
      sqlite
        .prepare(`INSERT INTO organizations (id, slug, name, owner_user_id, created_at, updated_at) VALUES ('home', 'home-league', 'Home', ?, 0, 0)`)
        .run(owner.userId);
      sqlite.prepare(`INSERT INTO org_members (org_id, user_id, role, joined_at) VALUES ('home', ?, 'editor', 0)`).run(user.id);

      const player = new Client();
      expect(await loginBy(player, page)).toBe('/watch/team?discord=joined');
      const { watchlists } = await player.get('/api/watch/lists');
      expect(watchlists.map(({ id }: Json) => id).sort()).toEqual(['other', 'team']);
      const { memberships } = await player.get('/api/auth/me');
      expect(memberships).toHaveLength(1);
      expect(memberships).toMatchObject([{ orgSlug: 'home-league', role: 'editor' }]);
    });

    it('leaves the joining to somebody already logged in', async () => {
      const player = await login('applicant', 'player');
      const preview = await player.get(`/api/watch/invites/${page.split('/').at(-1)}`);
      expect(preview).toMatchObject({ watchlist: { name: 'team' }, invitedBy: { username: 'owner' } });
      expect(preview.org).toEqual(isOrg ? { name: 'Night League' } : undefined);
      await player.get(LIST, 404);
      expect(uses()).toBe(0);
      await player.post(`/api/watch/invites/${page.split('/').at(-1)}/accept`);
      await player.get(LIST);
    });

    it('returns to the invite, logged in and not joined, when joining is not possible', async () => {
      discord = { ...discord, id: snowflakeAt(clock - 2 * DAY) };
      const young = new Client();
      expect(await loginBy(young, page)).toBe(`${page}?discord=join_ineligible`);
      expect((await young.get('/api/auth/me')).authenticated).toBe(true);
      await young.get(LIST, 404);

      clock += 4 * DAY;
      discord = { ...discord, id: snowflakeAt(clock - 50 * DAY) };
      expect(await loginBy(new Client(), page)).toBe(`${page}?discord=join_gone`);
      expect(uses()).toBe(0);
    });
  });

  it('only logs in when it was not started on this site', async () => {
    const page = `/workspace/invite/${await invite(owner, project.path)}`;
    for (const site of ['cross-site', 'none']) {
      const client = new Client();
      expect(await loginBy(client, page, site)).toBe(page);
      await client.get(project.path, 404);
    }
  });

  it('returns to the invite when joining is not possible, logged in', async () => {
    const token = await invite(owner, project.path);
    const page = `/workspace/invite/${token}`;
    discord = { ...discord, id: snowflakeAt(clock - 2 * DAY) };
    const young = new Client();
    expect(await loginBy(young, page)).toBe(`${page}?discord=join_ineligible`);
    expect((await young.get('/api/auth/me')).authenticated).toBe(true);
    expect((await owner.get(`${project.path}/members`)).invites).toHaveLength(1);

    clock += 4 * DAY;
    discord = { ...discord, id: snowflakeAt(clock - 50 * DAY) };
    expect(await loginBy(new Client(), page)).toBe(`${page}?discord=join_gone`);
    expect(await loginBy(new Client(), '/workspace/invite/unknown')).toBe('/workspace/invite/unknown?discord=join_gone');
  });

  it('returns to the invite when the login is cancelled or fails', async () => {
    const page = `/workspace/invite/${await invite(owner, project.path)}`;
    const client = new Client();
    expect(await arrive(client, `${(await start(client, page)).callback}&error=access_denied`)).toBe(`${page}?discord=cancelled`);
    discord = null;
    expect(await loginBy(client, page)).toBe(`${page}?discord=login_failed`);
    expect(client.cookies.has('rbd_session')).toBe(false);
  });
});
