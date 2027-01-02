import type { Queue } from '@cloudflare/workers-types';
import { type BalancingFileMap, createStarterWorkspace } from '@rbd/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { decryptText, encryptText, hmacSha256Hex } from '../src/crypto.js';
import { purgeExpiredEphemeralRulesets } from '../src/ephemeral.js';
import { serviceContext } from '../src/github/sync.js';
import worker from '../src/index.js';
import type { AppDeps, Env, QueueMessage } from '../src/types.js';
import { evaluateWatchlist, handleWatchBatch, isWatchMessage, sweepWatchlists } from '../src/watch.js';
import { discordPayload, maskWebhookUrl, parseWebhookUrl, type WatchNotification } from '../src/watch-webhooks.js';
import { asFreshPage, beforeStorageReads, createD1, createR2 } from './mocks.js';

type Json = any;
const SECRET = 'test-session-secret-of-32-characters-or-more';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const DISCORD_URL = `https://discord.com/api/webhooks/123456789012345678/${'a'.repeat(68)}`;
const DISCORD_URL_2 = `https://discord.com/api/webhooks/223456789012345678/${'b'.repeat(68)}`;
const GENERIC_URL = 'https://hooks.example.com/rbd?key=hidden';

interface Sent {
  url: string;
  init: RequestInit;
  headers: Record<string, string>;
  text: string;
  body: Json;
}

let clock: number;
let env: Env;
let deps: AppDeps;
let app: ReturnType<typeof createApp>;
let sqlite: ReturnType<typeof createD1>['sqlite'];
let sent: Sent[];
let respond: (url: string) => Response | Promise<Response>;

beforeEach(() => {
  clock = Date.UTC(2026, 0, 1);
  const d1 = createD1();
  sqlite = d1.sqlite;
  sent = [];
  respond = () => new Response(null, { status: 204 });
  env = {
    DB: d1.DB,
    STORAGE: createR2().STORAGE,
    APP_ENV: 'development',
    DEV_AUTH_BYPASS: 'true',
    SESSION_SECRET: SECRET,
    TURNSTILE_SITE_KEY: 'site-key',
  };
  deps = {
    now: () => clock,
    turnstileVerifier: async () => true,
    fetch: async (url, init = {}) => {
      const text = String(init.body);
      sent.push({ url, init, headers: init.headers as Record<string, string>, text, body: JSON.parse(text) });
      return respond(url);
    },
  };
  app = createApp(deps);
});

const row = (sql: string, ...params: string[]) => sqlite.prepare(sql).get(...params) as Json;
const count = (table: string) => row(`SELECT COUNT(*) AS n FROM ${table}`).n as number;

class Client {
  readonly cookies = new Map<string, string>();
  userId = '';
  constructor(readonly bearer?: string) {}

  async call(method: string, path: string, body?: unknown, status = 200): Promise<Json> {
    const response = await app.fetch(
      new Request(`http://localhost${path}`, {
        method,
        headers: {
          ...(body !== undefined && { 'Content-Type': 'application/json' }),
          ...(this.bearer && { Authorization: `Bearer ${this.bearer}` }),
          Cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; '),
        },
        ...(body !== undefined && { body: JSON.stringify(asFreshPage(sqlite, method, path, body)) }),
      }),
      env,
    );
    for (const cookie of response.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(cookie)!;
      this.cookies.set(name!, value!);
    }
    const text = await response.text();
    expect(response.status, `${method} ${path}: ${text.slice(0, 500)}`).toBe(status);
    return JSON.parse(text) as Json;
  }

  get = (path: string, status?: number) => this.call('GET', path, undefined, status);
  post = (path: string, body: unknown = {}, status?: number) => this.call('POST', path, body, status);
  put = (path: string, body: unknown, status?: number) => this.call('PUT', path, body, status);
  patch = (path: string, body: unknown, status?: number) => this.call('PATCH', path, body, status);
  delete = (path: string, status?: number) => this.call('DELETE', path, undefined, status);
}

async function login(username: string, facts: Record<string, unknown> = {}, persona = 'applicant') {
  const client = new Client();
  client.userId = (await client.post('/api/auth/dev-login', { persona, username, ...facts })).user.id;
  return client;
}

const LIMITS = 'team_constraints:\n  max_perk_repetition: 1\n  item_type_caps: { med_kit: 2, toolbox: 1 }\n';
const general = (banned: string[]) => `${LIMITS}survivor:\n  perks:\n    blacklist: [${banned.join(', ')}]\n`;

function bundle(banned: string[] = [], extra: BalancingFileMap = {}): BalancingFileMap {
  const { 'changelog/v0.1.0.md': _draft, ...files } = createStarterWorkspace({ slug: 'main', name: 'Main Rules' });
  return { ...files, 'general.yaml': general(banned), ...extra };
}

const survivor = (...perks: string[]) => ({
  mode: 'solo_survivor',
  survivor: { perks: [...perks, null, null, null, null].slice(0, 4), addons: [null, null] },
});

/** Both sides in one build, which nothing accepts. */
const bothSides = {
  mode: 'full_squad',
  killer: { killerSlug: 'the_nurse', perks: [null, null, null, null], addons: [null, null] },
  survivors: [survivor('lithe').survivor],
};

const MAIN = '/api/orgs/night-league/rulesets/main';
const LISTS = '/api/watch/lists';
const RULESET = { type: 'ruleset', orgSlug: 'night-league', rulesetSlug: 'main' };

let organizer: Client;

async function publish(versionTag: string, banned: string[], extra?: BalancingFileMap) {
  const body = { files: bundle(banned, extra), versionTag };
  const { review, diagnostics } = await organizer.post(`${MAIN}/preview`, body);
  expect(review, JSON.stringify(diagnostics)).not.toBeNull();
  return organizer.post(`${MAIN}/publish`, { ...body, acknowledgeNewlyAllowed: review.acknowledgement.token ?? undefined });
}

async function createRuleset(extra?: BalancingFileMap) {
  organizer = await login('organizer');
  const { verification } = await organizer.post(
    '/api/auth/dev-guild-verify',
    { guildId: '123456789012345678', guildName: 'Night League' },
    201,
  );
  const { request } = await organizer.post(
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
  await (await login('rev', {}, 'reviewer')).post(`/api/admin/org-requests/${request.id}/review`, { decision: 'approve' });
  await publish('v1', [], extra);
}

async function createList(client: Client, options: Record<string, unknown> = {}): Promise<string> {
  return (await client.post(LISTS, { name: 'Our builds', target: RULESET, ...options }, 201)).watchlist.id;
}

const addBuild = async (client: Client, list: string, title: string, ...perks: string[]): Promise<Json> =>
  (await client.post(`${LISTS}/${list}/builds`, { title, build: survivor(...perks) }, 201)).builds[0];

const addWebhook = async (client: Client, list: string, url = DISCORD_URL, kind = 'discord'): Promise<Json> =>
  client.post(`${LISTS}/${list}/webhooks`, { kind, url }, 201);

async function join(owner: Client, list: string, member: Client) {
  const { inviteToken } = await owner.post(`${LISTS}/${list}/invites`, {}, 201);
  await member.post(`/api/watch/invites/${inviteToken}/accept`);
}

/** A bound queue whose messages wait until `run`. */
function bindQueue() {
  const messages: QueueMessage[] = [];
  env.GITHUB_SYNC_QUEUE = {
    send: async (body: QueueMessage) => void messages.push(body),
    sendBatch: async (batch: Array<{ body: QueueMessage }>) => void messages.push(...batch.map(({ body }) => body)),
  } as unknown as Queue<QueueMessage>;
  const run = async () => {
    while (messages.length > 0) {
      const batch = messages.splice(0).filter(isWatchMessage);
      await handleWatchBatch(
        serviceContext(env, deps),
        batch.map((body) => ({ body, ack: () => undefined, retry: () => expect.unreachable('retry') })),
      );
    }
  };
  return { messages, run };
}

describe('watchlists', () => {
  beforeEach(() => createRuleset());

  it('creates, lists, changes and deletes a personal watchlist', async () => {
    const owner = await login('player', { accountAgeDays: 30, mfaEnabled: false });
    const details = await owner.post(LISTS, { name: ' Our builds ', target: RULESET }, 201);
    expect(details).toMatchObject({
      watchlist: {
        name: 'Our builds', kind: 'personal', role: 'owner', canManage: true, org: null, notifyMode: 'regression',
        notifyOnTeamFix: false, status: 'active', totalBuilds: 0,
      },
      target: { available: true, name: 'Main Rules', path: '/rules/night-league/main', versionLabel: 'v1', checkedVersionLabel: 'v1' },
      members: [{ id: owner.userId, role: 'owner' }],
      builds: [], webhooks: [], tokens: [], invites: [], deliveries: [],
    });
    const { id } = details.watchlist;
    await addBuild(owner, id, 'Runner', 'dead_hard');
    const patched = await owner.patch(`${LISTS}/${id}`, { name: 'Finals', notifyMode: 'all_changes', notifyOnTeamFix: true });
    expect(patched.watchlist).toMatchObject({ name: 'Finals', notifyMode: 'all_changes', notifyOnTeamFix: true });
    const { watchlists } = await owner.get(LISTS);
    expect(watchlists).toMatchObject([
      { id, name: 'Finals', role: 'owner', totalBuilds: 1, invalidBuilds: 0, target: { name: 'Main Rules', checkedVersionLabel: 'v1' } },
    ]);

    const stranger = await login('stranger');
    expect((await stranger.get(LISTS)).watchlists).toEqual([]);
    await stranger.get(`${LISTS}/${id}`, 404);
    await stranger.delete(`${LISTS}/${id}`, 404);
    await new Client().get(LISTS, 401);

    await owner.delete(`${LISTS}/${id}`);
    await owner.get(`${LISTS}/${id}`, 404);
    for (const table of ['watchlist_builds', 'watchlist_build_history']) expect(count(table)).toBe(0);
  });

  it('needs an account of 30 days to own a watchlist and 7 days to join one', async () => {
    const young = await login('young', { accountAgeDays: 29 });
    const refused = await young.post(LISTS, { name: 'x', target: RULESET }, 403);
    expect(refused).toMatchObject({ error: 'eligibility_unmet', eligibility: { capability: 'personal_watchlist', requiredAccountAgeDays: 30 } });
    expect((await young.get('/api/auth/eligibility')).eligibility).toMatchObject({
      personalWatchlist: { eligible: false },
      watchlistMember: { eligible: true },
    });

    const owner = await login('owner', { accountAgeDays: 30 });
    const list = await createList(owner);
    const { inviteToken } = await owner.post(`${LISTS}/${list}/invites`, { maxUses: 2 }, 201);
    const tooYoung = await login('tooyoung', { accountAgeDays: 6 });
    expect((await tooYoung.post(`/api/watch/invites/${inviteToken}/accept`, {}, 403)).eligibility.capability).toBe('watchlist_member');
    const member = await login('member', { accountAgeDays: 7 });
    await member.post(`/api/watch/invites/${inviteToken}/accept`);
    await addBuild(member, list, 'Mine', 'lithe');
    // An editor's membership does not allow managing.
    await member.patch(`${LISTS}/${list}`, { name: 'x' }, 403);
    await member.post(`${LISTS}/${list}/webhooks`, { kind: 'discord', url: DISCORD_URL }, 403);
    await member.post(`${LISTS}/${list}/tokens`, { name: 'x', access: 'read' }, 403);
    await member.post(`${LISTS}/${list}/invites`, {}, 403);
    await member.delete(`${LISTS}/${list}`, 403);
  });

  it('tells an invitee what the invite is to', async () => {
    const owner = await login('owner');
    const list = await createList(owner);
    const { inviteToken } = await owner.post(`${LISTS}/${list}/invites`, {}, 201);
    const preview = `/api/watch/invites/${inviteToken}`;
    const shown = { watchlist: { name: 'Our builds' }, invitedBy: { username: 'owner' } };
    // Before logging in too, and no more than that.
    const anonymous = await new Client().get(preview);
    expect(anonymous).toMatchObject(shown);
    expect(Object.keys(anonymous).sort()).toEqual(['expiresAt', 'invitedBy', 'watchlist']);
    expect(Object.keys(anonymous.watchlist)).toEqual(['name']);
    const invitee = await login('invitee');
    expect(await invitee.get(preview)).toMatchObject(shown);
    await invitee.get('/api/watch/invites/nope', 404);
    expect(await owner.get(preview, 409)).toMatchObject({ error: 'already_member', watchlistId: list });

    await invitee.post(`${preview}/accept`);
    expect((await (await login('late')).get(preview, 410)).error).toBe('invite_unavailable');
  });

  it('uses the roles of an organization for its watchlists', async () => {
    const list = await createList(organizer, { orgSlug: 'night-league' });
    const { inviteToken } = await organizer.post('/api/orgs/night-league/invites', { role: 'editor' }, 201);
    const editor = await login('editor', { accountAgeDays: 7, mfaEnabled: false });
    await editor.get(`${LISTS}/${list}`, 404);
    await editor.post(`/api/invites/${inviteToken}/accept`);

    const details = await editor.get(`${LISTS}/${list}`);
    expect(details.watchlist).toMatchObject({ kind: 'org', role: 'editor', canManage: false, org: { slug: 'night-league' } });
    expect(details.members.map(({ role }: Json) => role)).toEqual(['manager', 'editor']);
    expect((await organizer.get(LISTS)).watchlists[0]).toMatchObject({ id: list, role: 'manager' });
    await addBuild(editor, list, 'Recommended', 'dead_hard');
    await editor.patch(`${LISTS}/${list}`, { name: 'x' }, 403);
    await editor.post(LISTS, { name: 'x', orgSlug: 'night-league', target: RULESET }, 403);
    await (await login('outsider')).post(LISTS, { name: 'x', orgSlug: 'night-league', target: RULESET }, 404);
    // Its members come from the organization, and are managed there.
    await editor.post(`${LISTS}/${list}/invites`, {}, 403);
    expect((await organizer.delete(`${LISTS}/${list}/members/${editor.userId}`, 409)).error).toBe('org_watchlist');
    expect((await editor.delete(`${LISTS}/${list}/members/${editor.userId}`, 409)).error).toBe('org_watchlist');
  });

  it('enforces the limits, also when a batch would exceed them', async () => {
    const owner = await login('owner');
    const lists: string[] = [];
    for (let i = 0; i < 10; i += 1) lists.push(await createList(owner, { name: `List ${i}` }));
    expect((await owner.post(LISTS, { name: 'x', target: RULESET }, 409)).error).toBe('watchlist_limit_exceeded');

    const batch = (n: number) => ({ builds: Array.from({ length: n }, (_, i) => ({ title: `B${i}`, build: survivor('dead_hard') })) });
    const added = await owner.post(`${LISTS}/${lists[0]}/builds`, batch(49), 201);
    expect(added.builds.map(({ title }: Json) => title)).toEqual(batch(49).builds.map(({ title }) => title));
    expect((await owner.post(`${LISTS}/${lists[0]}/builds`, batch(2), 409)).error).toBe('build_limit_exceeded');
    expect(count('watchlist_builds')).toBe(49);
    expect(count('watchlist_build_history')).toBe(49);
    for (const list of lists.slice(1, 4)) await owner.post(`${LISTS}/${list}/builds`, batch(50), 201);
    await owner.post(`${LISTS}/${lists[4]}/builds`, batch(1), 201);
    expect((await owner.post(`${LISTS}/${lists[4]}/builds`, batch(1), 409)).error).toBe('build_limit_exceeded');
    expect(count('watchlist_builds')).toBe(200);

    const list = lists[0]!;
    await addWebhook(owner, list);
    await addWebhook(owner, list, DISCORD_URL_2);
    expect((await owner.post(`${LISTS}/${list}/webhooks`, { kind: 'discord', url: DISCORD_URL }, 409)).error).toBe('webhook_limit_exceeded');
    for (let i = 0; i < 5; i += 1) await owner.post(`${LISTS}/${list}/tokens`, { name: `T${i}`, access: 'read' }, 201);
    expect((await owner.post(`${LISTS}/${list}/tokens`, { name: 'x', access: 'read' }, 409)).error).toBe('too_many_tokens');
    await owner.post(`${LISTS}/${list}/tokens`, { name: 'x', access: 'read', expiresInDays: 91 }, 400);
  });

  it('admits at most 12 members, and counts an invite only when it was used', async () => {
    const owner = await login('owner');
    const list = await createList(owner);
    const { inviteToken, invite } = await owner.post(`${LISTS}/${list}/invites`, { maxUses: 11 }, 201);
    for (let i = 0; i < 10; i += 1) await (await login(`m${i}`)).post(`/api/watch/invites/${inviteToken}/accept`);
    expect((await (await login('m0')).post(`/api/watch/invites/${inviteToken}/accept`, {}, 409)).error).toBe('already_member');
    expect((await owner.post(`/api/watch/invites/${inviteToken}/accept`, {}, 409)).error).toBe('already_member');
    const other = (await owner.post(`${LISTS}/${list}/invites`, {}, 201)).inviteToken;
    await (await login('m10')).post(`/api/watch/invites/${other}/accept`);
    expect((await (await login('m11')).post(`/api/watch/invites/${inviteToken}/accept`, {}, 409)).error).toBe('member_limit_exceeded');
    expect(row('SELECT use_count FROM watchlist_invites WHERE id = ?', invite.id).use_count).toBe(10);

    // Leaving and removing free a place; used-up, revoked and expired invites admit nobody.
    const leaver = await login('m1');
    await leaver.delete(`${LISTS}/${list}/members/dev-applicant-m2`, 403);
    await leaver.delete(`${LISTS}/${list}/members/${leaver.userId}`);
    await leaver.get(`${LISTS}/${list}`, 404);
    await owner.delete(`${LISTS}/${list}/members/dev-applicant-m2`);
    await owner.delete(`${LISTS}/${list}/members/${owner.userId}`, 403);
    expect((await leaver.post(`/api/watch/invites/${other}/accept`, {}, 410)).error).toBe('invite_unavailable');
    await owner.delete(`${LISTS}/${list}/invites/${invite.id}`);
    await leaver.post(`/api/watch/invites/${inviteToken}/accept`, {}, 410);
    const late = (await owner.post(`${LISTS}/${list}/invites`, { expiresInHours: 1 }, 201)).inviteToken;
    clock += HOUR;
    await leaver.post(`/api/watch/invites/${late}/accept`, {}, 410);
  });

  it('refuses targets that are missing, hidden or over', async () => {
    const owner = await login('owner');
    await owner.post(LISTS, { name: 'x', target: { type: 'ruleset', id: 'nope' } }, 404);
    await owner.post(LISTS, { name: 'x', target: { ...RULESET, rulesetSlug: 'nope' } }, 404);
    await organizer.patch(`${MAIN}/settings`, { archived: true });
    expect(await owner.post(LISTS, { name: 'x', target: RULESET }, 409)).toMatchObject({ error: 'target_unavailable', reason: 'target_archived' });
  });
});

describe('editors invited to a single watchlist of an organization', () => {
  let list: string;
  let other: string;
  const ORG = '/api/orgs/night-league';
  const invite = async (body: Record<string, unknown> = {}, by = organizer): Promise<string> =>
    (await by.post(`${LISTS}/${list}/invites`, body, 201)).inviteToken;
  const accept = (client: Client, token: string, status?: number) => client.post(`/api/watch/invites/${token}/accept`, {}, status);
  async function joinOrg(client: Client, role: 'admin' | 'editor') {
    const { inviteToken } = await organizer.post(`${ORG}/invites`, { role }, 201);
    await client.post(`/api/invites/${inviteToken}/accept`);
  }

  beforeEach(async () => {
    await createRuleset();
    list = await createList(organizer, { orgSlug: 'night-league' });
    other = await createList(organizer, { orgSlug: 'night-league', name: 'Internal' });
  });

  it('can see the list, change its builds and check them, and nothing else', async () => {
    await addWebhook(organizer, list);
    await organizer.post(`${LISTS}/${list}/webhooks/${(await organizer.get(`${LISTS}/${list}`)).webhooks[0].id}/test`);
    const token = await invite();
    expect(await new Client().get(`/api/watch/invites/${token}`)).toMatchObject({
      watchlist: { name: 'Our builds' }, org: { name: 'Night League' }, invitedBy: { username: 'organizer' },
    });
    const guest = await login('guest', { accountAgeDays: 7, mfaEnabled: false });
    expect((await accept(guest, token)).watchlist).toMatchObject({ id: list, role: 'editor', isGuest: true, canManage: false });

    const { watchlists } = await guest.get(LISTS);
    expect(watchlists).toMatchObject([{ id: list, role: 'editor', isGuest: true, canManage: false, org: { name: 'Night League' } }]);
    expect(watchlists).toHaveLength(1);
    const details = await guest.get(`${LISTS}/${list}`);
    expect(details.members).toMatchObject([{ id: guest.userId, role: 'editor', isGuest: true }]);
    expect(details).toMatchObject({ webhooks: [], deliveries: [], tokens: [], invites: [] });

    const build = await addBuild(guest, list, 'Runner', 'dead_hard');
    await guest.patch(`${LISTS}/${list}/builds/${build.id}`, { expectedRevision: 1, title: 'Fast' });
    await guest.get(`${LISTS}/${list}/builds/${build.id}/history`);
    expect(await guest.post(`${LISTS}/${list}/evaluate`)).toMatchObject({ webhooks: [], deliveries: [], members: [{ id: guest.userId }] });
    const settings = {
      teamName: null, logo: null, introduction: null, websiteUrl: null, discordUrl: null,
      showPlayerNames: false, showDates: false, violationDisplay: 'warn', defaultGroup: 'killer',
    };
    const content = { settings, sheets: [{ buildId: build.id, revision: 2 }] };
    await organizer.put(`${LISTS}/${list}/gallery`, { ...content, expectedRevision: 0 });

    // No management of the list or its gallery.
    await guest.patch(`${LISTS}/${list}`, { name: 'x' }, 403);
    await guest.delete(`${LISTS}/${list}`, 403);
    await guest.post(`${LISTS}/${list}/gallery/preview`, content, 403);
    await guest.put(`${LISTS}/${list}/gallery`, { ...content, expectedRevision: 1 }, 403);
    await guest.delete(`${LISTS}/${list}/gallery`, 403);
    await guest.post(`${LISTS}/${list}/invites`, {}, 403);
    await guest.post(`${LISTS}/${list}/webhooks`, { kind: 'discord', url: DISCORD_URL_2 }, 403);
    await guest.post(`${LISTS}/${list}/tokens`, { name: 'x', access: 'read' }, 403);
    await guest.delete(`${LISTS}/${list}/members/${organizer.userId}`, 403);
    // No access to the organization, its rules or its other lists.
    await guest.get(`${LISTS}/${other}`, 404);
    await guest.post(`${LISTS}/${other}/builds`, { title: 'x', build: survivor() }, 404);
    await guest.post(LISTS, { name: 'x', orgSlug: 'night-league', target: RULESET }, 404);
    expect((await guest.get('/api/auth/me')).memberships).toEqual([]);
    await guest.get(ORG, 403);
    await guest.post(`${ORG}/invites`, { role: 'editor' }, 403);
    await guest.post(`${MAIN}/hotfix`, { hotfix: { bannedSurvivorPerks: ['lithe'] } }, 403);
    await guest.delete(`${LISTS}/${list}/builds/${build.id}?expectedRevision=2`);

    // Members see both, and who is who.
    const members = (await organizer.get(`${LISTS}/${list}`)).members;
    expect(members.map(({ role, isGuest }: Json) => [role, isGuest])).toEqual([['manager', false], ['editor', true]]);
  });

  it('are invited and removed by owners and admins only, and cannot return with an old link', async () => {
    const [admin, member, guest] = [await login('admin1'), await login('member'), await login('guest')];
    await joinOrg(admin, 'admin');
    await joinOrg(member, 'editor');
    await member.post(`${LISTS}/${list}/invites`, {}, 403);
    const token = await invite({ maxUses: 5 }, admin);
    expect((await accept(member, token, 409)).error).toBe('already_member');
    await accept(guest, token);
    await member.delete(`${LISTS}/${list}/members/${guest.userId}`, 403);
    await organizer.delete(`${LISTS}/${list}/members/${guest.userId}`);
    await guest.get(`${LISTS}/${list}`, 404);
    await guest.post(`${LISTS}/${list}/builds`, { title: 'x', build: survivor() }, 404);
    expect((await guest.get(LISTS)).watchlists).toEqual([]);
    expect((await accept(guest, token, 410)).error).toBe('invite_unavailable');
    await organizer.delete(`${LISTS}/${list}/members/${guest.userId}`, 404);

    // Leaving on one's own ends no links.
    const again = await invite({ maxUses: 2 });
    await accept(guest, again);
    await guest.delete(`${LISTS}/${list}/members/${guest.userId}`);
    await guest.get(`${LISTS}/${list}`, 404);
    await accept(guest, again);
  });

  it('cannot join by a link whose creator no longer manages the organization', async () => {
    const [admin, guest] = [await login('admin1'), await login('guest')];
    await joinOrg(admin, 'admin');
    const token = await invite({}, admin);
    await organizer.patch(`${ORG}/members/${admin.userId}/role`, { role: 'editor' });
    await guest.get(`/api/watch/invites/${token}`, 410);
    expect((await accept(guest, token, 410)).error).toBe('invite_unavailable');
    await organizer.delete(`${ORG}/members/${admin.userId}`);
    await joinOrg(admin, 'admin');
    await accept(guest, token, 410);
    expect(count('watchlist_members')).toBe(0);
  });

  it('lose the seat with their membership when they had joined the organization meanwhile', async () => {
    const guest = await login('guest');
    await accept(guest, await invite());
    await joinOrg(guest, 'editor');
    const details = await guest.get(`${LISTS}/${list}`);
    expect(details.watchlist).toMatchObject({ role: 'editor', isGuest: false });
    expect(details.members.map(({ id, isGuest }: Json) => [id, isGuest])).toEqual([[organizer.userId, false], [guest.userId, false]]);
    await guest.get(`${LISTS}/${other}`);
    await organizer.delete(`${ORG}/members/${guest.userId}`);
    await guest.get(`${LISTS}/${list}`, 404);
    expect(count('watchlist_members')).toBe(0);
  });

  it('meet the requirements of invited editors, within their own limit and while nothing is suspended', async () => {
    const token = await invite({ maxUses: 20 });
    await organizer.post(`${LISTS}/${list}/invites`, { maxUses: 21 }, 400);
    expect((await accept(await login('tooyoung', { accountAgeDays: 6 }), token, 403)).eligibility.capability).toBe('watchlist_member');
    for (let i = 0; i < 19; i += 1) await accept(await login(`g${i}`), token);
    const second = await invite({ maxUses: 2 });
    const guest = await login('guest');
    await accept(guest, second);
    expect(await accept(await login('late'), token, 409)).toMatchObject({ error: 'member_limit_exceeded', max: 20 });

    sqlite.prepare('UPDATE organizations SET suspended_at = ?').run(clock);
    expect((await guest.get(`${LISTS}/${list}`)).watchlist.org.isSuspended).toBe(true);
    await guest.post(`${LISTS}/${list}/builds`, { title: 'x', build: survivor() }, 403);
    await accept(await login('late'), second, 403);
    await organizer.post(`${LISTS}/${list}/invites`, {}, 403);
    // Taking access away stays possible.
    await organizer.delete(`${LISTS}/${list}/members/${guest.userId}`);
  });
});

describe('builds and the team', () => {
  beforeEach(() => createRuleset());

  it('checks builds at once and rejects malformed ones', async () => {
    const owner = await login('owner');
    const list = await createList(owner);
    await organizer.post(`${MAIN}/hotfix`, { hotfix: { bannedSurvivorPerks: ['dead_hard'] } });
    const build = await addBuild(owner, list, 'Runner', 'dead_hard', 'lithe');
    expect(build).toMatchObject({
      revision: 1, status: 'invalid', violationCount: 1,
      violations: [{ code: 'perk_banned', entitySlugs: ['dead_hard'] }],
      updatedBy: { kind: 'user', user: { id: owner.userId } },
    });
    const post = (body: unknown) => owner.post(`${LISTS}/${list}/builds`, body, 400);
    await post({ title: null, build: survivor() });
    await post({ title: 'x'.repeat(121), build: survivor() });
    await post({ title: 'x', build: { mode: 'other' } });
    await post({ title: 'x', build: bothSides });
    await owner.patch(`${LISTS}/${list}/builds/${build.id}`, { expectedRevision: 1, build: bothSides }, 400);
    await post({ title: 'x', build: { ...survivor(), survivor: { perks: Array(5).fill('lithe'), addons: [] } } });
    await post({ title: 'x', build: survivor('Bad Slug!') });
    await post({ title: 'x', build: survivor(), externalUrl: 'http://example.com' });
    await post({ title: 'x', build: survivor(), externalUrl: 'javascript:alert(1)' });
  });

  it('records who changed what and never overwrites a concurrent edit', async () => {
    const owner = await login('owner');
    const member = await login('member');
    const list = await createList(owner);
    await join(owner, list, member);
    const { id } = await addBuild(owner, list, 'Runner', 'dead_hard');
    const path = `${LISTS}/${list}/builds/${id}`;

    const { build } = await member.patch(path, { expectedRevision: 1, build: survivor('lithe') });
    expect(build).toMatchObject({ revision: 2, title: 'Runner', updatedBy: { user: { username: 'member' } } });
    const conflict = await owner.patch(path, { expectedRevision: 1, title: 'Mine' }, 409);
    expect(conflict).toMatchObject({ error: 'build_changed', build: { revision: 2, updatedBy: { user: { username: 'member' } } } });
    await owner.delete(`${path}?expectedRevision=1`, 409);

    // Two edits of the same revision at the same time: one wins, and only that one leaves history.
    const results = await Promise.allSettled([
      owner.patch(path, { expectedRevision: 2, title: 'A' }),
      member.patch(path, { expectedRevision: 2, title: 'B' }),
    ]);
    expect(results.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);

    await owner.delete(`${path}?expectedRevision=3`);
    const { history } = await member.get(`${path}/history`);
    expect(history.map(({ revision, action }: Json) => [revision, action])).toEqual([
      [4, 'deleted'], [3, 'updated'], [2, 'updated'], [1, 'created'],
    ]);
    expect(history[2]).toMatchObject({ actor: { kind: 'user', user: { username: 'member' } }, build: survivor('lithe') });
    expect((await owner.get(`${LISTS}/${list}`)).builds).toEqual([]);
  });

  it('changes names without a new check, and lets both the title and a nickname be removed', async () => {
    const list = await createList(organizer);
    const { id, build } = await addBuild(organizer, list, 'Runner', 'dead_hard');
    await publish('v2', ['dead_hard']);
    const path = `${LISTS}/${list}/builds/${id}`;
    const checked = (await organizer.get(`${LISTS}/${list}`)).builds[0];
    const rename = async (expectedRevision: number, playerLabel?: string, title?: string) =>
      (await organizer.patch(path, { expectedRevision, title, build: { ...build, survivor: { ...build.survivor, playerLabel } } })).build;

    const named = await rename(1, 'Ada');
    expect(named.build.survivor.playerLabel).toBe('Ada');
    const cleared = await rename(2, undefined, ' ');
    expect(cleared).toMatchObject({ revision: 3, title: '' });
    expect(cleared.build).toEqual(build);
    // Saving a name must not swallow the news about a version that no check has compared yet.
    for (const saved of [named, cleared]) {
      expect(saved).toMatchObject({ status: checked.status, checkedVersionKey: checked.checkedVersionKey, checkedAt: checked.checkedAt });
    }
    const { history } = await organizer.get(`${path}/history`);
    expect(history.map(({ title }: Json) => title)).toEqual(['', 'Runner', 'Runner']);
    // A new one needs no title either.
    const { builds } = await organizer.post(`${LISTS}/${list}/builds`, { title: '  ', build }, 201);
    expect(builds[0].title).toBe('');
  });

  it('keeps the latest 20 revisions of a build', async () => {
    const owner = await login('owner');
    const list = await createList(owner);
    const { id } = await addBuild(owner, list, 'Runner', 'dead_hard');
    const other = await addBuild(owner, list, 'Other', 'lithe');
    for (let revision = 1; revision <= 24; revision += 1) {
      await owner.patch(`${LISTS}/${list}/builds/${id}`, { expectedRevision: revision, note: `n${revision}` });
    }
    const { history } = await owner.get(`${LISTS}/${list}/builds/${id}/history`);
    expect(history).toHaveLength(20);
    expect(history[0].revision).toBe(25);
    expect((await owner.get(`${LISTS}/${list}/builds/${other.id}/history`)).history).toHaveLength(1);
  });

  it('removes what belongs to a deleted account and the name from everything else', async () => {
    const owner = await login('owner');
    const leaver = await login('leaver');
    const list = await createList(owner);
    await join(owner, list, leaver);
    const { id } = await addBuild(leaver, list, 'Runner', 'dead_hard');
    const own = await createList(leaver);
    await addBuild(leaver, own, 'Private', 'lithe');
    await addWebhook(leaver, own);
    await leaver.post(`${LISTS}/${own}/tokens`, { name: 'CI', access: 'sync' }, 201);
    await leaver.post(`${LISTS}/${own}/invites`, {}, 201);

    await leaver.call('DELETE', '/api/auth/me', { username: 'leaver' });
    expect(sqlite.prepare('SELECT id FROM watchlists').all()).toHaveLength(1);
    for (const table of ['watchlist_members', 'watchlist_webhooks', 'watchlist_tokens']) expect(count(table)).toBe(0);
    const details = await owner.get(`${LISTS}/${list}`);
    expect(details.builds).toMatchObject([{ id, title: 'Runner', updatedBy: null }]);
    expect(details.members).toHaveLength(1);
    expect((await owner.get(`${LISTS}/${list}/builds/${id}/history`)).history[0].actor).toBeNull();
    expect(row('SELECT created_by_user_id AS c, updated_by_user_id AS u FROM watchlist_builds')).toMatchObject({ c: null, u: null });
  });
});

describe('webhook URLs and secrets', () => {
  it('encrypts text so that it opens only with the same secret and context', async () => {
    const stored = await encryptText(DISCORD_URL, SECRET, 'a:url');
    expect(stored).toMatch(/^v1\.[A-Za-z0-9_-]+$/);
    expect(await encryptText(DISCORD_URL, SECRET, 'a:url')).not.toBe(stored);
    expect(await decryptText(stored, SECRET, 'a:url')).toBe(DISCORD_URL);
    expect(await decryptText(stored, SECRET, 'b:url')).toBeNull();
    expect(await decryptText(stored, `${SECRET}x`, 'a:url')).toBeNull();
    const flipped = stored.slice(0, 20) + (stored[20] === 'A' ? 'B' : 'A') + stored.slice(21);
    expect(await decryptText(flipped, SECRET, 'a:url')).toBeNull();
    for (const text of ['', 'v1.', 'v2.AAAA', 'v1.%%%', 'plain']) expect(await decryptText(text, SECRET, 'a:url')).toBeNull();
  });

  it('accepts only Discord webhook URLs for Discord', () => {
    for (const host of ['discord.com', 'canary.discord.com', 'ptb.discord.com']) {
      const url = DISCORD_URL.replace('discord.com', host);
      expect(parseWebhookUrl('discord', url)).toBe(url);
    }
    for (const url of [
      DISCORD_URL.replace('https', 'http'),
      DISCORD_URL.replace('discord.com', 'discord.com.evil.example'),
      DISCORD_URL.replace('discord.com', 'evil.discord.com'),
      DISCORD_URL.replace('discord.com', 'discord.com@evil.example'),
      DISCORD_URL.replace('discord.com', 'discord.com:8443'),
      `${DISCORD_URL}/../../users/@me`,
      `${DISCORD_URL}?wait=true`,
      'https://discord.com/api/users/@me',
      GENERIC_URL,
    ]) {
      expect(() => parseWebhookUrl('discord', url), url).toThrow();
    }
    expect(maskWebhookUrl('discord', DISCORD_URL)).toBe('https://discord.com/api/webhooks/…5678/…');
  });

  it('refuses generic URLs that do not name a public https host', () => {
    expect(parseWebhookUrl('generic', 'https://hooks.example.com:8443/a?b=c#d')).toBe('https://hooks.example.com:8443/a?b=c');
    expect(maskWebhookUrl('generic', GENERIC_URL)).toBe('https://hooks.example.com/…');
    for (const url of [
      'http://example.com', 'ftp://example.com', 'nonsense', '//example.com',
      'https://localhost/', 'https://LOCALHOST./', 'https://a.localhost/', 'https://printer.local/', 'https://db.internal/',
      'https://metadata.google.internal./', 'https://router/', 'https://127.0.0.1/', 'https://127.1/', 'https://2130706433/',
      'https://0x7f.0.0.1/', 'https://0177.0.0.1/', 'https://10.0.0.1/', 'https://169.254.169.254/latest', 'https://8.8.8.8/',
      'https://8.8.8.8./', 'https://[::1]/', 'https://[fd00::1]/', 'https://[::ffff:127.0.0.1]/', 'https://user:pass@example.com/',
      'https://user@example.com/', 'https://１２７.0.0.1/',
    ]) {
      expect(() => parseWebhookUrl('generic', url), url).toThrow();
    }
  });

  it('stores URLs and secrets encrypted and never returns them again', async () => {
    await createRuleset();
    const owner = await login('owner');
    const list = await createList(owner);
    await owner.post(`${LISTS}/${list}/webhooks`, { kind: 'generic', url: 'https://10.0.0.1/' }, 400);
    await addWebhook(owner, list);
    const { webhook, signingSecret } = await addWebhook(owner, list, GENERIC_URL, 'generic');
    expect(webhook).toMatchObject({ kind: 'generic', label: 'hooks.example.com', maskedUrl: 'https://hooks.example.com/…', enabled: true });
    expect(signingSecret).toMatch(/^rbd_whsec_/);
    const stored = JSON.stringify(sqlite.prepare('SELECT * FROM watchlist_webhooks').all());
    const details = JSON.stringify(await owner.get(`${LISTS}/${list}`));
    for (const text of [stored, details]) {
      for (const secret of ['a'.repeat(20), 'key=hidden', signingSecret]) expect(text).not.toContain(secret);
    }
  });

  it('signs generic requests and follows no redirect', async () => {
    await createRuleset();
    const owner = await login('owner');
    const list = await createList(owner);
    const { webhook, signingSecret } = await addWebhook(owner, list, GENERIC_URL, 'generic');
    const test = `${LISTS}/${list}/webhooks/${webhook.id}/test`;
    expect(await owner.post(test)).toMatchObject({ ok: true, httpStatus: 204, webhook: { lastStatusCode: 204 } });
    const [request] = sent;
    expect(request!.url).toBe(GENERIC_URL);
    expect(request!.init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal) });
    const { headers, text, body } = request!;
    expect(headers['X-RBD-Event']).toBe('test');
    expect(headers['X-RBD-Timestamp']).toBe(String(clock / 1000));
    expect(headers['X-RBD-Signature-256']).toBe(`sha256=${await hmacSha256Hex(signingSecret, `${headers['X-RBD-Timestamp']}.${text}`)}`);
    expect(body).toMatchObject({ event: 'test', watchlist: { id: list }, target: { url: 'http://localhost/rules/night-league/main' } });

    respond = () => new Response(null, { status: 302, headers: { Location: 'https://127.0.0.1/' } });
    expect(await owner.post(test)).toMatchObject({ ok: false, httpStatus: 302, error: 'http_302' });
    respond = () => Promise.reject(new TypeError(`fetch failed for ${GENERIC_URL}`));
    expect(await owner.post(test)).toMatchObject({ ok: false, httpStatus: null, error: 'network_error' });
    expect(sent).toHaveLength(3);
    const { deliveries } = await owner.get(`${LISTS}/${list}`);
    expect(deliveries.map(({ status, eventType }: Json) => [status, eventType])).toEqual([['failed', 'test'], ['failed', 'test'], ['sent', 'test']]);
  });

  it('pauses a webhook whose stored secret can no longer be read', async () => {
    await createRuleset();
    const owner = await login('owner');
    const list = await createList(owner);
    const { webhook } = await addWebhook(owner, list);
    sqlite.prepare("UPDATE watchlist_webhooks SET url_encrypted = 'v1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'").run();
    expect((await owner.post(`${LISTS}/${list}/webhooks/${webhook.id}/test`)).webhook).toMatchObject({
      pausedReason: 'secret_unreadable', lastError: 'secret_unreadable',
    });
    expect(sent).toHaveLength(0);
  });

  it('keeps Discord messages within the limits, without mentions or Markdown from titles', () => {
    const build = (i: number) => ({
      id: `b${i}`, title: `@everyone [x](https://evil.example) **${'t'.repeat(200)}`, externalId: null, externalUrl: 'https://example.com/a(b)',
      status: 'invalid' as const, violationCount: 9,
      violations: Array.from({ length: 9 }, () => ({ code: 'perk_banned' as const, slotRef: { role: 'survivor' as const, slotType: 'perk' as const }, entitySlugs: [], i18nKey: '', i18nParams: {}, message: 'm'.repeat(500) })),
    });
    const event: WatchNotification = {
      type: 'build_regression',
      watchlist: { id: 'w', name: 'n'.repeat(80) },
      target: { type: 'ruleset', id: 'r', name: '😀'.repeat(300), path: '/r', versionKey: 'k', versionLabel: 'v2', previousVersionLabel: 'v1' },
      regressions: Array.from({ length: 300 }, (_, i) => build(i)),
      resolved: [],
      totals: { builds: 300, invalid: 300 },
    };
    const payload = discordPayload(event, clock, 'https://rbd.example');
    const [embed] = payload.embeds;
    expect(payload.allowed_mentions).toEqual({ parse: [] });
    expect(embed!.description.length).toBeLessThanOrEqual(4096);
    expect(embed!.title.length + embed!.description.length + embed!.footer.text.length).toBeLessThanOrEqual(6000);
    expect(embed!.description).toContain('v1 → v2');
    expect(embed!.description).toContain('[Fix](https://rbd.example/?watch=w&build=b0)');
    expect(embed!.description).toContain('(https://example.com/a%28b%29)');
    expect(embed!.description).toMatch(/and \d+ more in the watchlist$/);
    expect(embed!.description).not.toContain('](https://evil.example)');
    expect(embed!.description).not.toMatch(/(?<!\\)@everyone/);
  });
});

describe('automatic checks', () => {
  let owner: Client;
  beforeEach(async () => {
    await createRuleset();
    owner = await login('owner');
  });

  it('notifies of a publication or hotfix only when it breaks a build', async () => {
    const list = await createList(owner);
    await addWebhook(owner, list);
    const broken = await addBuild(owner, list, 'Runner', 'dead_hard');
    await addBuild(owner, list, 'Safe', 'lithe');

    await publish('v2', ['bond']);
    expect(sent).toHaveLength(0);
    expect((await owner.get(`${LISTS}/${list}`)).target).toMatchObject({ checkedVersionLabel: 'v2' });

    await organizer.post(`${MAIN}/hotfix`, { hotfix: { bannedSurvivorPerks: ['dead_hard'], reason: 'Bug' } });
    expect(sent).toHaveLength(1);
    const [embed] = sent[0]!.body.embeds;
    expect(sent[0]!.url).toBe(DISCORD_URL);
    expect(embed.title).toBe('1 build needs a fix');
    expect(embed.description).toContain('Main Rules');
    expect(embed.description).toContain('v2 → v2\\-hotfix.1');
    expect(embed.description).toContain('Dead Hard is banned.');
    expect(embed.description).toContain(`http://localhost/?watch=${list}&build=${broken.id}`);
    expect(embed.description).not.toContain('Safe');

    // Still broken in the same way: nothing new to say.
    await publish('v3', ['bond', 'dead_hard']);
    await organizer.post(`${MAIN}/hotfix`, { hotfix: null });
    expect(sent).toHaveLength(1);
    // Valid again is not a regression either.
    await publish('v4', ['bond']);
    expect(sent).toHaveLength(1);
    const { builds, deliveries } = await owner.get(`${LISTS}/${list}`);
    expect(builds.map(({ status }: Json) => status)).toEqual(['valid', 'valid']);
    expect(deliveries).toMatchObject([{ eventType: 'build_regression', status: 'sent' }]);
  });

  it('notifies again when an invalid build gets other violations', async () => {
    const list = await createList(owner);
    await addWebhook(owner, list);
    await addBuild(owner, list, 'Runner', 'dead_hard', 'lithe');
    await publish('v2', ['dead_hard']);
    await publish('v3', ['dead_hard', 'lithe']);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.text).toContain('Lithe is banned.');
  });

  it('also notifies of builds that are valid again with all_changes', async () => {
    const list = await createList(owner, { notifyMode: 'all_changes' });
    await addWebhook(owner, list, GENERIC_URL, 'generic');
    await owner.post(`${LISTS}/${list}/builds`, { title: 'Runner', build: survivor('dead_hard'), externalId: 'ext-1' }, 201);
    await publish('v2', ['dead_hard']);
    await publish('v3', []);
    await publish('v4', ['bond']);
    expect(sent.map(({ body }) => body.event)).toEqual(['build_regression', 'build_resolved']);
    expect(sent[0]!.body).toMatchObject({
      target: { versionLabel: 'v2', previousVersionLabel: 'v1' },
      totals: { builds: 1, invalid: 1 },
      regressions: [{ externalId: 'ext-1', status: 'invalid', violationCount: 1 }],
    });
    expect(sent[1]!.body).toMatchObject({ regressions: [], resolved: [{ externalId: 'ext-1', status: 'valid' }] });
  });

  it('notifies of every version with ruleset_updates, even without builds', async () => {
    const list = await createList(owner, { notifyMode: 'ruleset_updates' });
    await addWebhook(owner, list, GENERIC_URL, 'generic');
    await publish('v2', ['bond']);
    await organizer.post(`${MAIN}/hotfix`, { hotfix: { disabledKillers: ['the_oni'] } });
    expect(sent.map(({ body }) => [body.event, body.target.versionLabel])).toEqual([
      ['ruleset_updated', 'v2'], ['ruleset_updated', 'v2-hotfix.1'],
    ]);
    // A check without a new version is not an update.
    await owner.post(`${LISTS}/${list}/evaluate`);
    expect(sent).toHaveLength(2);
  });

  it('follows updates and hotfixes of a temporary event until it is over', async () => {
    const host = await login('host');
    const { event } = await host.post('/api/events', { files: bundle() }, 201);
    const target = { type: 'ephemeral_ruleset', id: event.id };
    const list = await createList(owner, { target, notifyMode: 'all_changes' });
    await addWebhook(owner, list, GENERIC_URL, 'generic');
    await addBuild(owner, list, 'Runner', 'dead_hard');

    clock += 10 * MINUTE;
    await host.put(`/api/events/${event.id}`, { files: bundle(['dead_hard']) });
    await host.post(`/api/events/${event.id}/hotfix`, { hotfix: { bannedSurvivorPerks: ['lithe'] } });
    expect(sent.map(({ body }) => [body.event, body.target.versionLabel])).toEqual([['build_regression', 'rev-2']]);
    expect(sent[0]!.body.target.url).toBe(`http://localhost/e/${event.id}`);
    expect((await owner.get(`${LISTS}/${list}`)).target.checkedVersionLabel).toBe('rev-3');

    await host.patch(`/api/events/${event.id}/settings`, { archived: true });
    expect((await owner.get(`${LISTS}/${list}`)).watchlist).toMatchObject({ status: 'target_unavailable', statusReason: 'target_archived' });
    await host.patch(`/api/events/${event.id}/settings`, { archived: false });
    expect((await owner.get(`${LISTS}/${list}`)).watchlist.status).toBe('active');

    // It ends without any request: the cron notices.
    clock = event.endsAt;
    const ctx = serviceContext(env, deps);
    expect(await sweepWatchlists(ctx)).toBe(1);
    expect(await sweepWatchlists(ctx)).toBe(0);
    // Sessions last a week.
    owner = await login('owner');
    expect((await owner.get(LISTS)).watchlists[0]).toMatchObject({ status: 'target_unavailable', statusReason: 'target_ended' });
    clock = event.purgeAt;
    await purgeExpiredEphemeralRulesets(env, clock);
    const { watchlist, target: gone, builds } = await (await login('owner')).get(`${LISTS}/${list}`);
    expect(watchlist).toMatchObject({ status: 'target_unavailable', statusReason: 'target_deleted' });
    expect(gone).toMatchObject({ id: null, available: false, reason: 'target_deleted', name: 'Main Rules' });
    expect(builds).toHaveLength(1);
    expect(sent).toHaveLength(1);
  });

  it('marks watchlists of hidden rulesets and suspended organizations, and recovers with them', async () => {
    const list = await createList(owner);
    const admin = await login('boss', {}, 'admin');
    const { target } = await owner.get(`${LISTS}/${list}`);
    const state = async () => (await owner.get(LISTS)).watchlists[0];

    await admin.patch(`/api/admin/rulesets/${target.id}/moderation`, { status: 'hidden', reason: 'Bad name' });
    expect(await state()).toMatchObject({ status: 'target_unavailable', statusReason: 'target_hidden', target: { name: null, path: null } });
    await admin.patch(`/api/admin/rulesets/${target.id}/moderation`, { status: 'active' });
    expect(await state()).toMatchObject({ status: 'active', statusReason: null });

    const { id: orgId } = row('SELECT id FROM organizations');
    await admin.post(`/api/admin/organizations/${orgId}/suspend`, { reason: 'x' });
    expect(await state()).toMatchObject({ status: 'target_unavailable', statusReason: 'org_suspended' });
    await admin.post(`/api/admin/organizations/${orgId}/restore`);
    expect(await state()).toMatchObject({ status: 'active' });

    // Hiding the live version makes the previous one count.
    await addBuild(owner, list, 'Runner', 'dead_hard');
    await publish('v2', ['dead_hard']);
    expect((await state()).invalidBuilds).toBe(1);
    await admin.patch(`/api/admin/rulesets/${target.id}/versions/${target.versionKey}/moderation`, { hidden: false });
    const live = (await owner.get(`${LISTS}/${list}`)).target.versionKey;
    await admin.patch(`/api/admin/rulesets/${target.id}/versions/${live}/moderation`, { hidden: true, reason: 'x' });
    expect(await state()).toMatchObject({ invalidBuilds: 0, target: { checkedVersionLabel: 'v1' } });
  });

  it('never reveals private groups', async () => {
    const list = await createList(owner);
    await addWebhook(owner, list, GENERIC_URL, 'generic');
    await addWebhook(owner, list);
    const against = { ...survivor('lithe'), againstKillerSlug: 'the_nurse' };
    await owner.post(`${LISTS}/${list}/builds`, { title: 'Versus', build: against }, 201);
    await publish('v2', [], {
      'groups/assignment.yaml': 'groups:\n  - slug: s-tier\n    name: Titan Bracket\nassignments:\n  s-tier: [the_nurse]\n',
      'groups/s-tier.yaml': 'survivor:\n  perks:\n    blacklist:\n      - lithe # Titan secret\n',
      'changelog/v2.md': '---\nversion: "v2"\n---\n\n- The Nurse joins the Titan Bracket.\n',
    });
    // The organizer's own data has the group, so the ban does come from it.
    expect(JSON.stringify(await organizer.get(`${MAIN}/versions`))).toContain('Titan');
    expect(sent).toHaveLength(2);
    const { token } = await owner.post(`${LISTS}/${list}/tokens`, { name: 'CI', access: 'read' }, 201);
    const details = await owner.get(`${LISTS}/${list}`);
    expect(details.builds[0]).toMatchObject({ status: 'invalid', violations: [{ code: 'perk_banned' }] });
    const everything = JSON.stringify([
      sent.map(({ text }) => text),
      details,
      await new Client(token).get(`/api/watch/v1/lists/${list}`),
      sqlite.prepare('SELECT * FROM watchlist_builds').all(),
    ]);
    expect(everything).not.toMatch(/titan|s-tier|provenance/i);
  });

  it('pauses a webhook after five failures in a row, and at once when Discord says it is gone', async () => {
    const list = await createList(owner, { notifyMode: 'ruleset_updates' });
    const { webhook } = await addWebhook(owner, list, GENERIC_URL, 'generic');
    const discord = (await addWebhook(owner, list)).webhook;
    const state = async (id: string) => (await owner.get(`${LISTS}/${list}`)).webhooks.find((w: Json) => w.id === id);

    respond = (url) => new Response(null, { status: url === DISCORD_URL ? 404 : 500 });
    await publish('v2', []);
    expect(await state(discord.id)).toMatchObject({ pausedReason: 'webhook_gone', lastStatusCode: 404, consecutiveFailures: 1 });
    expect(await state(webhook.id)).toMatchObject({ pausedAt: null, consecutiveFailures: 1, lastError: 'http_500' });
    // A success starts the count again.
    respond = () => new Response(null, { status: 200 });
    await publish('v3', []);
    expect(await state(webhook.id)).toMatchObject({ consecutiveFailures: 0, lastError: null });
    respond = () => new Response(null, { status: 500 });
    for (let i = 4; i <= 9; i += 1) await publish(`v${i}`, []);
    expect(await state(webhook.id)).toMatchObject({ pausedReason: 'repeated_failures', consecutiveFailures: 5 });
    expect(sent).toHaveLength(2 + 1 + 5);

    respond = () => new Response(null, { status: 200 });
    const resumed = await owner.patch(`${LISTS}/${list}/webhooks/${webhook.id}`, { resume: true, label: 'Pipeline' });
    expect(resumed.webhook).toMatchObject({ pausedAt: null, pausedReason: null, consecutiveFailures: 0, label: 'Pipeline' });
    await publish('v10', []);
    expect(sent).toHaveLength(9);
    await owner.patch(`${LISTS}/${list}/webhooks/${webhook.id}`, { enabled: false });
    await publish('v11', []);
    expect(sent).toHaveLength(9);
  });

  it('does not pause a Discord webhook that is rate limited, but still pauses for other failures', async () => {
    const list = await createList(owner, { notifyMode: 'ruleset_updates' });
    const { webhook } = await addWebhook(owner, list, GENERIC_URL, 'generic');
    const discord = (await addWebhook(owner, list)).webhook;
    const state = async (id: string) => (await owner.get(`${LISTS}/${list}`)).webhooks.find((w: Json) => w.id === id);

    respond = () => new Response(null, { status: 500 });
    await publish('v2', []);
    // Neither a failure of the webhook nor a success: the count stays, and the outcome is kept.
    respond = () => new Response(null, { status: 429 });
    for (let i = 3; i <= 8; i += 1) await publish(`v${i}`, []);
    expect(await state(discord.id)).toMatchObject({
      pausedAt: null, pausedReason: null, consecutiveFailures: 1, lastStatusCode: 429, lastError: 'http_429', lastDeliveredAt: null,
    });
    const { deliveries } = await owner.get(`${LISTS}/${list}`);
    expect(deliveries.filter((d: Json) => d.webhookId === discord.id && d.httpStatus === 429)).toHaveLength(6);
    expect(deliveries.every((d: Json) => d.status === 'failed')).toBe(true);
    // Another service that answers 429 counts as failing, as before.
    expect(await state(webhook.id)).toMatchObject({ pausedReason: 'repeated_failures', consecutiveFailures: 5 });

    respond = () => new Response(null, { status: 500 });
    for (let i = 9; i <= 12; i += 1) await publish(`v${i}`, []);
    expect(await state(discord.id)).toMatchObject({ pausedReason: 'repeated_failures', consecutiveFailures: 5 });
  });

  it('tells Discord when a teammate fixes a build, if wanted', async () => {
    const member = await login('member');
    const list = await createList(owner);
    await join(owner, list, member);
    await addWebhook(owner, list);
    await addWebhook(owner, list, GENERIC_URL, 'generic');
    await publish('v2', ['dead_hard']);
    const fix = async (title: string) => {
      const { id } = await addBuild(owner, list, title, 'dead_hard');
      await member.patch(`${LISTS}/${list}/builds/${id}`, { expectedRevision: 1, title: `${title}!` });
      await member.patch(`${LISTS}/${list}/builds/${id}`, { expectedRevision: 2, build: survivor('lithe') });
    };
    await fix('Quiet');
    expect(sent).toHaveLength(0);
    await owner.patch(`${LISTS}/${list}`, { notifyOnTeamFix: true });
    await fix('Loud');
    expect(sent.map(({ url }) => url)).toEqual([DISCORD_URL]);
    expect(sent[0]!.body.embeds[0]).toMatchObject({ title: 'Build fixed by member', description: expect.stringContaining('Loud') });
  });

  it('does nothing for a suspended owner until the account is restored', async () => {
    const list = await createList(owner);
    await addWebhook(owner, list);
    await addBuild(owner, list, 'Runner', 'dead_hard');
    const admin = await login('boss', {}, 'admin');
    await admin.post(`/api/admin/users/${owner.userId}/suspend`, { reason: 'x' });
    await publish('v2', ['dead_hard']);
    const ctx = serviceContext(env, deps);
    expect(await sweepWatchlists(ctx)).toBe(0);
    expect(sent).toHaveLength(0);
    await admin.post(`/api/admin/users/${owner.userId}/restore`, {});
    expect(await sweepWatchlists(ctx)).toBe(1);
    expect(sent).toHaveLength(1);
  });

  it('publishes even when checking fails', async () => {
    await createList(owner);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    env.GITHUB_SYNC_QUEUE = { send: () => Promise.reject(new Error('down')) } as unknown as Queue<QueueMessage>;
    await publish('v2', []);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
    delete env.GITHUB_SYNC_QUEUE;
    expect(await sweepWatchlists(serviceContext(env, deps))).toBe(1);
    expect((await owner.get(LISTS)).watchlists[0].target.checkedVersionLabel).toBe('v2');
  });
});

describe('the queue', () => {
  let owner: Client;
  beforeEach(async () => {
    await createRuleset();
    owner = await login('owner');
  });

  it('sends nothing for unwatched rulesets, and one message per watchlist otherwise', async () => {
    const queue = bindQueue();
    await publish('v2', []);
    expect(queue.messages).toEqual([]);
    const list = await createList(owner);
    const second = await createList(owner);
    for (const [id, url] of [[list, DISCORD_URL], [second, DISCORD_URL_2]] as const) {
      await addWebhook(owner, id, url);
      await addBuild(owner, id, 'Runner', 'dead_hard');
    }
    await publish('v3', ['dead_hard']);
    expect(queue.messages).toEqual([
      { kind: 'watch_evaluate', targetType: 'ruleset', targetId: expect.any(String), origin: 'http://localhost' },
    ]);
    expect(sent).toHaveLength(0);
    // Delivered twice, as queues may do: notified once.
    queue.messages.push(...queue.messages);
    await queue.run();
    expect(sent.map(({ url }) => url).sort()).toEqual([DISCORD_URL, DISCORD_URL_2]);
    expect(sent[0]!.text).toContain('http://localhost/?watch=');
  });

  it('is shared with GitHub sync: the consumer tells the messages apart', async () => {
    const list = await createList(owner);
    await organizer.patch(`${MAIN}/settings`, { isListed: false });
    sqlite.prepare("UPDATE watchlists SET last_evaluated_version_key = 'old'").run();
    const outcomes: string[] = [];
    const message = (body: unknown, name: string) => ({
      body, ack: () => outcomes.push(`${name}:ack`), retry: () => outcomes.push(`${name}:retry`),
    });
    await worker.queue(
      { messages: [message({ runId: 'missing' }, 'sync'), message({ kind: 'watch_evaluate', watchlistId: list }, 'watch')] } as never,
      env,
    );
    expect(outcomes).toEqual(['watch:ack', 'sync:ack']);
    expect((await owner.get(LISTS)).watchlists[0].target.checkedVersionLabel).toBe('v1');
  });

  it('notifies once when two checks run at the same time', async () => {
    const queue = bindQueue();
    const list = await createList(owner);
    await addWebhook(owner, list);
    await addBuild(owner, list, 'Runner', 'dead_hard');
    await publish('v2', ['dead_hard']);
    const ctx = serviceContext(env, deps);
    await Promise.all([evaluateWatchlist(ctx, list), evaluateWatchlist(ctx, list), queue.run()]);
    expect(sent).toHaveLength(1);
  });

  it('checks again when a new version goes live during a check', async () => {
    const queue = bindQueue();
    const list = await createList(owner);
    await addWebhook(owner, list);
    await addBuild(owner, list, 'Runner', 'dead_hard');
    await publish('v2', ['bond']);
    // The next version goes live just after this check loaded the files of v2.
    const { STORAGE } = env;
    let raced = false;
    const ctx = serviceContext(
      {
        ...env,
        STORAGE: {
          get: async (key: string) => {
            const object = await STORAGE.get(key);
            if (!raced) {
              raced = true;
              await publish('v3', ['bond', 'dead_hard']);
            }
            return object;
          },
        } as unknown as Env['STORAGE'],
      },
      deps,
    );
    await evaluateWatchlist(ctx, list);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain('v1 → v3');
    await queue.run();
    expect(sent).toHaveLength(1);
  });

  it('finds builds that were saved against the previous version', async () => {
    const list = await createList(owner);
    await addWebhook(owner, list);
    await addBuild(owner, list, 'Runner', 'dead_hard');
    await publish('v2', ['dead_hard']);
    sent = [];
    sqlite.prepare("UPDATE watchlist_builds SET last_status = 'valid', last_violations_hash = NULL, last_checked_version_key = 'v1'").run();
    expect(await sweepWatchlists(serviceContext(env, deps))).toBe(1);
    expect(sent).toHaveLength(1);
  });

  describe('with an event that is replaced while it is read', () => {
    let host: Client;
    let list: string;
    let HOTFIX: string;
    let queue: ReturnType<typeof bindQueue>;
    const save = (...perks: string[]) => host.post(HOTFIX, { hotfix: { bannedSurvivorPerks: perks } });
    const stored = () => row('SELECT * FROM watchlists WHERE id = ?', list);

    beforeEach(async () => {
      host = await login('host');
      const { event } = await host.post('/api/events', { files: bundle() }, 201);
      HOTFIX = `/api/events/${event.id}/hotfix`;
      queue = bindQueue();
      list = await createList(owner, { target: { type: 'ephemeral_ruleset', id: event.id } });
      await addWebhook(owner, list, GENERIC_URL, 'generic');
      await addBuild(owner, list, 'Runner', 'dead_hard');
    });

    it('checks the newer revision and notifies once', async () => {
      await save('bond');
      const race = beforeStorageReads(env, () => save('dead_hard'));
      await queue.run();
      race.restore();
      expect(sent.map(({ body }) => [body.event, body.target.versionLabel])).toEqual([['build_regression', 'rev-3']]);
      expect(stored().last_evaluated_version_key).toMatch(/:rev-3$/);
      await queue.run();
      await evaluateWatchlist(serviceContext(env, deps), list);
      expect(sent).toHaveLength(1);
    });

    it('stores a new build with the check of the newer revision', async () => {
      const race = beforeStorageReads(env, () => save('lithe'));
      expect(await addBuild(owner, list, 'Second', 'lithe')).toMatchObject({ status: 'invalid' });
      race.restore();
      expect(row("SELECT last_checked_version_key AS key FROM watchlist_builds WHERE title = 'Second'").key).toMatch(/:rev-2$/);
      expect(count('watchlist_builds')).toBe(2);
    });

    it('notices that the event was hidden or deleted meanwhile', async () => {
      const ctx = serviceContext(env, deps);
      const check = async (change: () => Promise<unknown>) => {
        const race = beforeStorageReads(env, change);
        const outcome = await evaluateWatchlist(ctx, list);
        race.restore();
        return outcome;
      };
      expect(
        await check(async () => {
          await save('dead_hard');
          sqlite.prepare("UPDATE ephemeral_rulesets SET moderation_status = 'hidden'").run();
        }),
      ).toEqual({ status: 'target_unavailable', reason: 'target_hidden' });
      sqlite.prepare("UPDATE ephemeral_rulesets SET moderation_status = 'active'").run();
      expect(await check(() => host.delete(HOTFIX.replace('/hotfix', '')))).toEqual({ status: 'target_unavailable', reason: 'target_deleted' });
      expect(sent).toHaveLength(0);
    });

    it('reports lost data after one look and changes nothing', async () => {
      const before = stored();
      const storage = env.STORAGE;
      env.STORAGE = { ...storage, get: async () => null } as unknown as typeof storage;
      const lost = beforeStorageReads(env, async () => undefined);
      await expect(evaluateWatchlist(serviceContext(env, deps), list)).rejects.toMatchObject({ code: 'storage_error' });
      expect(lost.reads).toBe(1);
      expect(stored()).toEqual(before);
      expect(sent).toHaveLength(0);
    });
  });
});

describe('the sync API', () => {
  let list: string;
  let api: Client;
  let builds: string;
  const item = (externalId: string, ...perks: string[]) => ({ externalId, title: `Build ${externalId}`, build: survivor(...perks) });
  const token = async (access: 'read' | 'sync') =>
    (await organizer.post(`${LISTS}/${list}/tokens`, { name: 'Arena bot', access }, 201)) as Json;

  beforeEach(async () => {
    await createRuleset();
    list = await createList(organizer, { orgSlug: 'night-league' });
    api = new Client((await token('sync')).token);
    builds = `/api/watch/v1/lists/${list}/builds`;
  });

  it('replaces the managed builds, and leaves the others alone', async () => {
    await publish('v2', ['dead_hard']);
    await addBuild(organizer, list, 'By hand', 'lithe');
    const first = await api.put(builds, { builds: [item('a', 'dead_hard'), { ...item('b', 'lithe'), externalUrl: 'https://arena.example/b' }] });
    expect(first).toMatchObject({
      ok: true,
      changes: { created: 2, updated: 0, deleted: 0, unchanged: 0 },
      watchlist: { totalBuilds: 3, validBuilds: 2, invalidBuilds: 1 },
      target: { versionLabel: 'v2' },
    });
    expect(first.builds.map((b: Json) => [b.externalId, b.status])).toEqual([[null, 'valid'], ['a', 'invalid'], ['b', 'valid']]);

    const again = await api.put(builds, { builds: [item('a', 'dead_hard'), item('b', 'lithe')] });
    expect(again.changes).toEqual({ created: 0, updated: 0, deleted: 0, unchanged: 2, endedSheets: 0, gallery: { added: 0, updated: 0, skipped: 0 } });
    expect(again.builds[2]).toMatchObject({ revision: 1, externalUrl: 'https://arena.example/b' });

    const upsert = await api.put(builds, { mode: 'upsert', builds: [item('a', 'bond'), item('c', 'lithe')] });
    expect(upsert.changes).toEqual({ created: 1, updated: 1, deleted: 0, unchanged: 0, endedSheets: 0, gallery: { added: 0, updated: 0, skipped: 1, reason: 'off' } });
    const replaced = await api.put(builds, { builds: [item('c', 'lithe')] });
    expect(replaced.changes).toEqual({ created: 0, updated: 0, deleted: 2, unchanged: 1, endedSheets: 0, gallery: { added: 0, updated: 0, skipped: 0 } });
    expect(replaced.builds.map((b: Json) => b.externalId)).toEqual([null, 'c']);

    const { history } = await organizer.get(`${LISTS}/${list}/builds/${upsert.builds[1].id}/history`);
    expect(history.map(({ action, actor }: Json) => [action, actor])).toEqual([
      ['deleted', { kind: 'token', name: 'Arena bot' }],
      ['updated', { kind: 'token', name: 'Arena bot' }],
      ['created', { kind: 'token', name: 'Arena bot' }],
    ]);
    await api.put(builds, { builds: [item('a'), item('a')] }, 400);
    await api.put(builds, { builds: [{ ...item('a'), build: bothSides }] }, 400);
    const tooMany = Array.from({ length: 300 }, (_, i) => item(`x${i}`, 'lithe'));
    expect((await api.put(builds, { builds: tooMany }, 409)).error).toBe('build_limit_exceeded');
    // The deletions of the refused request were undone too.
    expect((await api.get(`/api/watch/v1/lists/${list}`)).watchlist.totalBuilds).toBe(2);
    await api.put(builds, { builds: tooMany.slice(1) });
  });

  it('writes and deletes a single build', async () => {
    const { externalId, ...body } = item('meta/1', 'lithe');
    const path = `${builds}/${encodeURIComponent(externalId)}`;
    expect((await api.put(path, body, 201)).build).toMatchObject({ externalId, revision: 1, status: 'valid' });
    expect((await api.put(path, { ...body, title: 'New' })).build).toMatchObject({ title: 'New', revision: 2 });
    await api.delete(path);
    await api.delete(path, 404);
  });

  it('does not hide a regression that the queue has not reached yet', async () => {
    const queue = bindQueue();
    await addWebhook(organizer, list, GENERIC_URL, 'generic');
    await api.put(builds, { builds: [item('a', 'dead_hard')] });
    await publish('v2', ['dead_hard']);
    const synced = await api.put(builds, { builds: [item('a', 'dead_hard')] });
    expect(synced.builds[0].status).toBe('invalid');
    expect(sent.map(({ body }) => body.event)).toEqual(['build_regression']);
    await queue.run();
    expect(sent).toHaveLength(1);
    // Pushing a build that is invalid already is not news to whoever pushes it.
    await api.put(builds, { builds: [item('a', 'dead_hard'), item('b', 'dead_hard')] });
    expect(sent).toHaveLength(1);
  });

  it('accepts only a live token of this watchlist with the right access', async () => {
    const path = `/api/watch/v1/lists/${list}`;
    const { token: readToken, apiToken, endpoint } = await token('read');
    expect(endpoint).toBe(`http://localhost${path}`);
    expect(readToken).toMatch(/^rbd_watch_/);
    expect(JSON.stringify(sqlite.prepare('SELECT * FROM watchlist_tokens').all())).not.toContain(readToken);
    const reader = new Client(readToken);
    expect(await reader.get(path)).toMatchObject({ watchlist: { id: list }, builds: [] });
    expect((await reader.put(builds, { builds: [] }, 403)).error).toBe('insufficient_scope');
    expect((await new Client().get(path, 401)).error).toBe('unauthenticated');
    expect((await new Client('rbd_watch_nope').get(path, 401)).error).toBe('invalid_token');
    // A session does not open the API, and a token does not open the session routes.
    await organizer.get(path, 401);
    await reader.get(`${LISTS}/${list}`, 401);
    const other = await createList(organizer);
    expect((await reader.get(`/api/watch/v1/lists/${other}`, 403)).error).toBe('wrong_watchlist');

    await organizer.delete(`${LISTS}/${list}/tokens/${apiToken.id}`);
    await reader.get(path, 401);
    clock += 90 * DAY;
    await api.get(path, 401);
  });

  it('ends with the access of the manager who created the token', async () => {
    const { inviteToken } = await organizer.post('/api/orgs/night-league/invites', { role: 'admin' }, 201);
    const manager = await login('manager');
    await manager.post(`/api/invites/${inviteToken}/accept`);
    const { token: secret } = await manager.post(`${LISTS}/${list}/tokens`, { name: 'x', access: 'read' }, 201);
    const client = new Client(secret);
    const path = `/api/watch/v1/lists/${list}`;
    await client.get(path);
    await organizer.patch(`/api/orgs/night-league/members/${manager.userId}/role`, { role: 'editor' });
    await client.get(path, 401);
    await organizer.delete(`/api/orgs/night-league/members/${manager.userId}`);
    // Rejoining as a manager does not revive it.
    const again = await organizer.post('/api/orgs/night-league/invites', { role: 'admin' }, 201);
    await manager.post(`/api/invites/${again.inviteToken}/accept`);
    await client.get(path, 401);
  });
});
