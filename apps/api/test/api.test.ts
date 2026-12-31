import {
  type BalancingFileMap,
  type CompiledRuleset,
  createStarterWorkspace,
  packBundleZip,
  type PublicRulesetProjection,
  type RulesetDiff,
  unpackBundleZip,
  RBD_VERSION,
} from '@rbd/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { signJwt, verifyJwt } from '../src/crypto.js';
import {
  addCalendarMonths,
  elapsedDays,
  guildPermissionBasis,
  snowflakeTimestamp,
} from '../src/eligibility.js';
import { purgeExpiredEphemeralRulesets } from '../src/ephemeral.js';
import { mergeHotfixes } from '../src/hotfixes.js';
import { nextHotfixTag } from '../src/rulesets.js';
import { drainPendingDeletions } from '../src/storage-gc.js';
import type { AppDeps, Env } from '../src/types.js';
import { asFreshPage, createD1, createR2 } from './mocks.js';

const SECRET = 'test-session-secret-of-32-characters-or-more';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

let clock: number;
let app: ReturnType<typeof createApp>;
let env: Env;
let sqlite: ReturnType<typeof createD1>['sqlite'];
let objects: ReturnType<typeof createR2>['objects'];

const makeApp = (overrides: Partial<AppDeps> = {}) =>
  createApp({
    now: () => clock,
    fetch: () => Promise.reject(new Error('Unexpected network access')),
    ...overrides,
  });

beforeEach(() => {
  clock = Date.UTC(2026, 0, 1);
  const d1 = createD1();
  const r2 = createR2();
  sqlite = d1.sqlite;
  objects = r2.objects;
  env = {
    DB: d1.DB,
    STORAGE: r2.STORAGE,
    APP_ENV: 'development',
    DEV_AUTH_BYPASS: 'true',
    SESSION_SECRET: SECRET,
    TURNSTILE_SITE_KEY: 'site-key',
  };
  app = makeApp();
});

interface RequestOptions {
  body?: unknown;
  headers?: Record<string, string>;
}

// Response shapes are asserted field by field, so the tests read JSON loosely.
type Json = any;

/** A browser: remembers cookies between requests. */
class Client {
  readonly cookies = new Map<string, string>();
  userId = '';

  async raw(method: string, path: string, { body, headers }: RequestOptions = {}) {
    const isBinary = body instanceof Uint8Array || body instanceof FormData;
    const response = await app.fetch(
      new Request(`http://localhost${path}`, {
        method,
        headers: {
          ...(body !== undefined && !isBinary && { 'Content-Type': 'application/json' }),
          ...(this.cookies.size > 0 && {
            Cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; '),
          }),
          ...headers,
        },
        ...(body !== undefined && { body: isBinary ? (body as Uint8Array | FormData) : JSON.stringify(asFreshPage(sqlite, method, path, body)) }),
      }),
      env,
    );
    for (const cookie of response.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(cookie)!;
      if (/max-age=0/i.test(cookie)) this.cookies.delete(name!);
      else this.cookies.set(name!, value!);
    }
    return response;
  }

  async call(method: string, path: string, options: RequestOptions & { status?: number } = {}) {
    const { status = 200, ...request } = options;
    const response = await this.raw(method, path, request);
    const text = await response.text();
    expect(response.status, `${method} ${path}: ${text.slice(0, 500)}`).toBe(status);
    return JSON.parse(text) as Json;
  }

  get = (path: string, status?: number) => this.call('GET', path, { status });
  post = (path: string, body?: unknown, status?: number) =>
    this.call('POST', path, { body, status });
}

async function login(
  persona: string,
  username?: string,
  accountAgeDays?: number,
  facts: { mfaEnabled?: boolean; emailVerified?: boolean; verifiedDaysAgo?: number } = {},
): Promise<Client> {
  const client = new Client();
  const { user } = await client.post('/api/auth/dev-login', {
    persona,
    username,
    accountAgeDays,
    ...facts,
  });
  client.userId = user.id;
  return client;
}

async function visitor(): Promise<Client> {
  const client = new Client();
  await client.post('/api/public/human-verify', { token: 'XXXX.DUMMY.TOKEN.XXXX' });
  return client;
}

// The group has a distinctive name, so a leak shows up in a plain text search of the response.
const GROUP_LEAK = /titan|s-tier/i;

function bundle(overrides: BalancingFileMap = {}): BalancingFileMap {
  const { 'changelog/v0.1.0.md': _draft, ...files } = createStarterWorkspace({
    slug: 'main',
    name: 'Main Rules',
  });
  return {
    ...files,
    'groups/assignment.yaml': `groups:
  - slug: s-tier
    name: Titan Bracket
assignments:
  s-tier: [the_nurse]
`,
    'changelog/v1.0.0.md': '---\nversion: "v1.0.0"\n---\n\n- The Nurse joins the Titan Bracket.\n',
    ...overrides,
    // Keep the starter's team limits: dropping them loosens limits, which needs an acknowledgement.
    ...(overrides['general.yaml'] !== undefined &&
      !overrides['general.yaml'].includes('team_constraints') && {
        'general.yaml': `${STARTER_LIMITS}${overrides['general.yaml']}`,
      }),
  };
}

const STARTER_LIMITS = 'team_constraints:\n  max_perk_repetition: 1\n  item_type_caps: { med_kit: 2, toolbox: 1 }\n';

const MAIN = '/api/orgs/night-league/rulesets/main';
const PUBLIC_MAIN = '/api/public/rulesets/night-league/main';
/** The retired machine-key endpoint: it must stay gone. */
const KEY_PUBLISH = '/api/v1/orgs/night-league/rulesets/main/publish';

/** Runs the approval flow, so the returned owner has a real organization. */
const GUILD_ID = '123456789012345678';
const ACTIVITY = 'Weekly scrims since 2024: https://example.com/brackets';

/** A complete application, with a fresh (dev) Discord server check of `client`. */
async function application(client: Client, overrides: Record<string, unknown> = {}) {
  const { verification } = await client.post(
    '/api/auth/dev-guild-verify',
    { guildId: GUILD_ID, guildName: 'Night League' },
    201,
  );
  return {
    proposedSlug: 'night-league',
    proposedName: 'Night League',
    contactUrl: 'https://discord.gg/night',
    activityEvidence: ACTIVITY,
    representative: { method: 'discord_guild', verificationId: verification.id },
    ...overrides,
  };
}

async function createOrg(): Promise<Client> {
  const owner = await login('applicant');
  const { request } = await owner.post('/api/org-requests', await application(owner), 201);
  const reviewer = await login('reviewer');
  await reviewer.post(`/api/admin/org-requests/${request.id}/review`, { decision: 'approve' });
  return owner;
}

async function createPublishedRuleset(): Promise<Client> {
  const owner = await createOrg();
  await owner.post(`${MAIN}/publish`, { files: bundle() });
  return owner;
}

async function joinAs(
  owner: Client,
  role: 'admin' | 'editor',
  username: string,
  accountAgeDays?: number,
) {
  const { inviteToken } = await owner.post('/api/orgs/night-league/invites', { role }, 201);
  const member = await login('collaborator', username, accountAgeDays);
  await member.post(`/api/invites/${inviteToken}/accept`);
  return member;
}

describe('crawler exclusion', () => {
  it('serves robots.txt and marks every response', async () => {
    const client = new Client();
    const robots = await client.raw('GET', '/robots.txt');
    expect(await robots.text()).toBe('User-agent: *\nAllow: /docs/\nDisallow: /\n');

    const header = 'noindex, nofollow, noai, noimageai';
    expect(robots.headers.get('X-Robots-Tag')).toBe(header);
    expect(robots.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(robots.headers.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
    for (const [path, status] of [
      ['/api/health', 200],
      ['/api/public/rulesets', 200],
      ['/api/nope', 404],
      ['/page', 404],
    ] as const) {
      const response = await client.raw('GET', path);
      expect(response.status).toBe(status);
      expect(response.headers.get('X-Robots-Tag')).toBe(header);
      expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(response.headers.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
    }
  });

  it('says which version answers', async () => {
    const response = await new Client().raw('GET', '/api/version');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual({ version: RBD_VERSION, commit: null, catalogVersion: expect.any(String), rulesetSchemaVersion: 3 });
  });

  it('hands other paths to the static assets', async () => {
    env.ASSETS = { fetch: async () => new Response('<html>') };
    const response = await new Client().raw('GET', '/some/page');
    expect(await response.text()).toBe('<html>');
    expect(response.headers.get('X-Robots-Tag')).toContain('noindex');
  });
});

describe('human gate', () => {
  it('blocks reports until visitors pass Turnstile, for four hours, but no reads', async () => {
    const { event } = await (await login('applicant')).post('/api/events', { files: bundle() }, 201);
    const report = { targetType: 'ephemeral_ruleset', targetId: event.id, reasonCategory: 'spam' };
    const client = new Client();
    expect(await client.get('/api/public/human-status')).toEqual({
      verified: false,
      siteKey: 'site-key',
    });
    expect(await client.get('/api/public/rulesets')).toEqual({ rulesets: [], organizations: [] });
    for (const path of ['/a/b', '/a/b/versions/v1', '/a/b/versions/v1/export']) {
      await client.get(`/api/public/rulesets${path}`, 404);
    }
    const refused = await client.post('/api/public/reports', report, 403);
    expect(refused.error).toBe('human_verification_required');

    const verified = await client.raw('POST', '/api/public/human-verify', {
      body: { token: 'ok' },
    });
    expect(verified.status).toBe(200);
    const cookie = verified.headers.getSetCookie()[0]!;
    expect(cookie).toMatch(/^rbd_human=/);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(cookie).toMatch(/Max-Age=14400/);

    await client.post('/api/public/reports', report, 201);
    expect(await client.get('/api/public/human-status')).toMatchObject({
      verified: true,
      expiresAt: clock + 4 * HOUR,
    });
    clock += 4 * HOUR;
    await client.post('/api/public/reports', report, 403);
    await client.get('/api/public/rulesets');
  });

  it('uses the injected verifier and rejects failed challenges', async () => {
    app = makeApp({ turnstileVerifier: async (token) => token === 'good' });
    const client = new Client();
    await client.post('/api/public/human-verify', { token: 'bad' }, 403);
    await client.post('/api/public/human-verify', { token: '' }, 400);
    expect(client.cookies.size).toBe(0);
    await client.post('/api/public/human-verify', { token: 'good' });
  });

  it('accepts the official test key offline in development only, and fails closed without a real key', async () => {
    const client = new Client();
    env.TURNSTILE_SECRET_KEY = '1x0000000000000000000000000000000AA';
    await client.post('/api/public/human-verify', { token: 'x' });

    env.APP_ENV = 'production';
    const verify = () => new Client().post('/api/public/human-verify', { token: 'x' }, 500);
    expect(await verify()).toMatchObject({ error: 'misconfigured', message: expect.stringContaining('test key') });
    delete env.TURNSTILE_SECRET_KEY;
    expect(await verify()).toMatchObject({ error: 'misconfigured', message: expect.stringContaining('not set') });
  });

  it('refuses a missing, short or sample session secret outside development', async () => {
    app = makeApp({ turnstileVerifier: async () => true });
    const verify = (status?: number) =>
      new Client().post('/api/public/human-verify', { token: 'x' }, status);
    const weak = [undefined, '', 'x'.repeat(31), 'dev-only-replace-me-with-a-long-random-secret-key'];

    env.APP_ENV = 'production';
    for (const secret of weak) {
      env.SESSION_SECRET = secret;
      expect(await verify(500)).toMatchObject({ error: 'misconfigured' });
    }
    env.SESSION_SECRET = SECRET;
    await verify();

    env.APP_ENV = 'development';
    for (const secret of weak) {
      env.SESSION_SECRET = secret;
      await verify();
    }
  });

  it('lets logged-in users through without a challenge', async () => {
    const user = await login('organizer');
    user.cookies.delete('rbd_human');
    // Past the human check: only the target is missing.
    await user.post('/api/public/reports', { targetType: 'ruleset', targetId: 'none', reasonCategory: 'spam' }, 404);
  });

  it('never accepts a human token as a login, nor a forged or expired token', async () => {
    const client = await visitor();
    client.cookies.set('rbd_session', client.cookies.get('rbd_human')!);
    expect((await client.get('/api/auth/me')).authenticated).toBe(false);

    const claims = { typ: 'session', sub: 'u', iat: 0, exp: 100 } as const;
    const token = await signJwt(claims, SECRET);
    expect(await verifyJwt(token, SECRET, 'session', 99_000)).toEqual(claims);
    expect(await verifyJwt(token, SECRET, 'session', 100_000)).toBeNull();
    expect(await verifyJwt(token, SECRET, 'human', 0)).toBeNull();
    expect(await verifyJwt(token, 'other', 'session', 0)).toBeNull();
    expect(await verifyJwt('a.b.c', SECRET, 'session', 0)).toBeNull();
    expect(await verifyJwt(`${token.slice(0, -4)}%%%%`, SECRET, 'session', 0)).toBeNull();
  });

  it('does not count public reads', async () => {
    const client = new Client();
    for (let i = 0; i < 70; i++) await client.get('/api/public/rulesets');
    expect(sqlite.prepare('SELECT * FROM rate_limits').all()).toEqual([]);
  });

  it('limits each visitor to 5 reports an hour', async () => {
    const client = await visitor();
    const report = { targetType: 'ruleset', targetId: 'none', reasonCategory: 'spam' };
    for (let i = 0; i < 5; i++) await client.post('/api/public/reports', report, 404);
    await client.post('/api/public/reports', report, 429);
  });

  it('limits each IP address to 20 human checks in any minute', async () => {
    const client = new Client();
    const from = (ip: string) =>
      client.raw('POST', '/api/public/human-verify', { body: { token: 'x' }, headers: { 'CF-Connecting-IP': ip } });
    clock += 30_000;
    for (let i = 0; i < 20; i++) expect((await from('1.1.1.1')).status).toBe(200);
    const limited = await from('1.1.1.1');
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('Retry-After'))).toBe(30);
    expect((await from('2.2.2.2')).status).toBe(200);

    // Just after the window boundary the previous burst still counts.
    clock += 31_000;
    expect((await from('1.1.1.1')).status).toBe(429);
    clock += 60_000;
    expect((await from('1.1.1.1')).status).toBe(200);
    const stored = sqlite.prepare('SELECT bucket_key FROM rate_limits').all();
    expect(JSON.stringify(stored)).not.toContain('1.1.1.1');
  });
});

describe('authentication', () => {
  const discord = (user: object): AppDeps['fetch'] => async (url, init) => {
    if (url.endsWith('/oauth2/token')) {
      const body = init!.body as URLSearchParams;
      expect(body.get('code')).toBe('the-code');
      expect(body.get('redirect_uri')).toBe('http://localhost/api/auth/discord/callback');
      return Response.json({ access_token: 'discord-token' });
    }
    expect(url).toBe('https://discord.com/api/users/@me');
    expect(init!.headers).toEqual({ Authorization: 'Bearer discord-token' });
    return Response.json(user);
  };

  it('logs in through Discord and promotes initial admins', async () => {
    Object.assign(env, {
      DISCORD_CLIENT_ID: 'id',
      DISCORD_CLIENT_SECRET: 'secret',
      INITIAL_ADMIN_DISCORD_IDS: '7, 42',
    });
    app = makeApp({
      fetch: discord({ id: '42', username: 'boss', global_name: 'Boss', avatar: 'abc' }),
    });
    const client = new Client();
    const start = await client.raw('GET', '/api/auth/discord');
    expect(start.status).toBe(302);
    const authorize = new URL(start.headers.get('Location')!);
    expect(authorize.searchParams.get('scope')).toBe('identify email');
    const state = authorize.searchParams.get('state')!;

    const attacker = new Client();
    const callback = `/api/auth/discord/callback?code=the-code&state=${state}`;
    await attacker.get(callback, 400);

    const done = await client.raw('GET', callback);
    expect(done.status).toBe(302);
    expect(done.headers.get('Location')).toBe('/organizer');
    expect(client.cookies.has('rbd_oauth_state')).toBe(false);
    expect(await client.get('/api/auth/me')).toMatchObject({
      authenticated: true,
      user: {
        discordId: '42',
        username: 'boss',
        displayName: 'Boss',
        avatarUrl: 'https://cdn.discordapp.com/avatars/42/abc.png',
        platformRole: 'admin',
      },
      memberships: [],
      pendingRequests: [],
    });

    const again = await client.raw('GET', `/api/auth/discord?returnTo=${encodeURIComponent('/rules?scope=all')}`);
    const nextState = new URL(again.headers.get('Location')!).searchParams.get('state');
    const returned = await client.raw('GET', `/api/auth/discord/callback?code=the-code&state=${nextState}`);
    expect(returned.headers.get('Location')).toBe('/rules?scope=all');

    clock += 7 * 24 * HOUR;
    expect((await client.get('/api/auth/me')).authenticated).toBe(false);
  });

  it('reports Discord failures without logging anyone in', async () => {
    Object.assign(env, { DISCORD_CLIENT_ID: 'id', DISCORD_CLIENT_SECRET: 'secret' });
    app = makeApp({ fetch: async () => new Response('nope', { status: 401 }) });
    const client = new Client();
    const start = await client.raw('GET', '/api/auth/discord');
    const state = new URL(start.headers.get('Location')!).searchParams.get('state');
    await client.get(`/api/auth/discord/callback?code=x&state=${state}`, 502);
    expect(client.cookies.has('rbd_session')).toBe(false);
  });

  it('offers dev login only when both switches are on', async () => {
    const client = await login('admin');
    expect([...client.cookies.keys()].sort()).toEqual(['rbd_human', 'rbd_session']);
    expect(await client.get('/api/auth/me')).toMatchObject({
      devAuthEnabled: true,
      user: { platformRole: 'admin' },
    });
    expect((await login('admin')).userId).toBe(client.userId);

    await client.post('/api/auth/logout');
    expect((await client.get('/api/auth/me')).authenticated).toBe(false);

    env.DEV_AUTH_BYPASS = 'false';
    await client.post('/api/auth/dev-login', { persona: 'admin' }, 404);
    Object.assign(env, { DEV_AUTH_BYPASS: 'true', APP_ENV: 'production' });
    await client.post('/api/auth/dev-login', { persona: 'admin' }, 404);
    await client.post('/api/dev/seed', undefined, 404);
    expect((await client.get('/api/auth/me')).devAuthEnabled).toBe(false);
  });
});

describe('organization registration', () => {
  it('goes from rejection with feedback to approval', async () => {
    const applicant = await login('applicant');
    const admin = await login('admin');
    const reviewer = await login('reviewer');
    const draft = {
      proposedSlug: 'night-league',
      proposedName: 'Night League',
      description: 'A league',
      contactUrl: 'https://example.com',
      activityEvidence: ACTIVITY,
      representative: { method: 'manual', evidence: 'We run on Matrix; see https://example.com/about' },
      applicantNotes: 'Please',
    };
    await new Client().post('/api/org-requests', draft, 401);
    const bad = [
      { proposedSlug: 'Bad_Slug' },
      { proposedSlug: 'ab-' },
      { contactUrl: 'javascript:1' },
      { contactUrl: '' },
      { activityEvidence: 'too short' },
      { representative: { method: 'manual', evidence: 'short' } },
      { representative: undefined },
    ];
    for (const change of bad) await applicant.post('/api/org-requests', { ...draft, ...change }, 400);
    // A server check must be this user's own and recent.
    await applicant.post(
      '/api/org-requests',
      { ...draft, representative: { method: 'discord_guild', verificationId: 'nope' } },
      409,
    );

    const { request } = await applicant.post('/api/org-requests', draft, 201);
    expect(request.status).toBe('pending');
    expect((await applicant.get('/api/auth/me')).pendingRequests).toHaveLength(1);
    await (await login('organizer')).post('/api/org-requests', draft, 409);

    await applicant.get('/api/admin/org-requests', 403);
    const pending = await admin.get('/api/admin/org-requests?status=pending');
    expect(pending.requests).toMatchObject([
      {
        id: request.id,
        activityEvidence: ACTIVITY,
        representative: { method: 'manual', manualEvidence: draft.representative.evidence },
        applicant: {
          username: 'applicant',
          eligibilityNow: { capability: 'org_owner', eligible: true },
          eligibilityAtApplication: { capability: 'org_application', eligible: true },
        },
      },
    ]);

    const review = `/api/admin/org-requests/${request.id}/review`;
    await applicant.post(review, { decision: 'approve' }, 403);
    await admin.post(review, { decision: 'reject', feedback: ' ' }, 400);
    const feedback = 'Link your Discord server';
    await admin.post(review, { decision: 'reject', feedback });
    await admin.post(review, { decision: 'approve' }, 409);
    expect((await applicant.get('/api/org-requests/mine')).requests).toMatchObject([
      { status: 'rejected', reviewFeedback: feedback },
    ]);
    await applicant.get('/api/orgs/night-league', 404);

    clock += 1000;
    const revised = await applicant.post(
      '/api/org-requests',
      { ...draft, contactUrl: 'https://discord.gg/night' },
      201,
    );
    const approved = await reviewer.post(`/api/admin/org-requests/${revised.request.id}/review`, {
      decision: 'approve',
      feedback: 'Welcome!',
    });
    expect(approved.org).toMatchObject({ slug: 'night-league', contactUrl: 'https://discord.gg/night' });
    expect((await applicant.get('/api/org-requests/mine')).requests[0]).toMatchObject({
      status: 'approved',
      reviewFeedback: 'Welcome!',
    });

    const me = await applicant.get('/api/auth/me');
    expect(me.memberships).toMatchObject([{ orgSlug: 'night-league', role: 'owner' }]);
    expect(me.pendingRequests).toEqual([]);
    const org = await applicant.get('/api/orgs/night-league');
    expect(org.members).toMatchObject([{ userId: applicant.userId, role: 'owner' }]);
    await (await login('organizer')).post('/api/org-requests', draft, 409);
    await admin.post('/api/admin/org-requests/missing/review', { decision: 'approve' }, 404);
  });
});

describe('collaborators', () => {
  it('limits what each role can see and do', async () => {
    const owner = await createOrg();
    const editor = await joinAs(owner, 'editor', 'eddie');
    const admin = await joinAs(owner, 'admin', 'ada');
    await (await login('organizer')).get('/api/orgs/night-league', 403);

    const seenByEditor = await editor.get('/api/orgs/night-league');
    expect(seenByEditor.members).toHaveLength(3);
    expect(seenByEditor).not.toHaveProperty('invites');
    expect(seenByEditor).not.toHaveProperty('apiKeys');
    await editor.post('/api/orgs/night-league/invites', { role: 'editor' }, 403);
    await editor.call('DELETE', `/api/orgs/night-league/members/${admin.userId}`, { status: 403 });

    const ownerPath = `/api/orgs/night-league/members/${owner.userId}`;
    await admin.call('DELETE', ownerPath, { status: 403 });

    // Removing a member also disables the invites they created.
    const { inviteToken } = await admin.post('/api/orgs/night-league/invites', { role: 'admin' }, 201);
    await owner.call('DELETE', `/api/orgs/night-league/members/${admin.userId}`);
    await owner.call('DELETE', `/api/orgs/night-league/members/${admin.userId}`, { status: 404 });
    await admin.get('/api/orgs/night-league', 403);
    await admin.post(`/api/invites/${inviteToken}/accept`, undefined, 410);
  });

  it('enforces invite limits, expiry and revocation', async () => {
    const owner = await createOrg();
    const invites = '/api/orgs/night-league/invites';
    await owner.post(invites, { role: 'owner' }, 400);
    await owner.post(invites, { role: 'editor', expiresInHours: 169 }, 400);
    await owner.post(invites, { role: 'editor', maxUses: 26 }, 400);

    const once = await owner.post(invites, { role: 'editor' }, 201);
    expect(once.invite).toMatchObject({ maxUses: 1, useCount: 0, expiresAt: clock + 72 * HOUR });
    expect(sqlite.prepare('SELECT token_hash FROM org_invites').get()).not.toEqual({
      token_hash: once.inviteToken,
    });
    const accept = `/api/invites/${once.inviteToken}/accept`;
    await new Client().post(accept, undefined, 401);
    await owner.post(accept, undefined, 409);
    const first = await login('collaborator', 'first');
    expect(await first.post(accept)).toMatchObject({ org: { slug: 'night-league' }, role: 'editor' });
    const late = await login('collaborator', 'late');
    await late.post(accept, undefined, 410);

    const short = await owner.post(invites, { role: 'editor', expiresInHours: 1 }, 201);
    const revoked = await owner.post(invites, { role: 'editor' }, 201);
    expect((await owner.get('/api/orgs/night-league')).invites).toHaveLength(2);
    await owner.call('DELETE', `${invites}/${revoked.invite.id}`);
    await late.post(`/api/invites/${revoked.inviteToken}/accept`, undefined, 410);
    clock += HOUR;
    await late.post(`/api/invites/${short.inviteToken}/accept`, undefined, 410);
    await late.post('/api/invites/unknown/accept', undefined, 404);
    expect((await owner.get('/api/orgs/night-league')).invites).toEqual([]);
  });
});

/** Without the source of the project that every published ruleset has. */
const publishedObjects = () => [...objects.keys()].filter((key) => !key.startsWith('projects/'));

describe('caching of public reads', () => {
  const LIVE = 'public, max-age=30, s-maxage=60';
  const VERSION = 'public, max-age=60, s-maxage=300';
  const cacheOf = async (client: Client, path: string, status = 200) => {
    const response = await client.raw('GET', path);
    expect(response.status, path).toBe(status);
    return response.headers.get('Cache-Control');
  };

  it('lets anyone read rulesets, and caches only what everyone may see', async () => {
    const owner = await createPublishedRuleset();
    const anyone = new Client();
    const version = `${PUBLIC_MAIN}/versions/v1.0.0`;
    expect(await cacheOf(anyone, '/api/public/rulesets')).toBe(LIVE);
    expect(await cacheOf(anyone, PUBLIC_MAIN)).toBe(LIVE);
    expect(await cacheOf(anyone, version)).toBe(VERSION);
    for (const format of ['markdown', 'text']) {
      expect(await cacheOf(anyone, `${version}/export?format=${format}`)).toBe(VERSION);
    }

    for (const format of ['json', 'zip']) {
      const path = `${version}/export?format=${format}`;
      expect(await cacheOf(anyone, path, 403)).toBe('no-store');
      expect(await cacheOf(owner, path)).toBe('private, no-store');
    }
    await owner.call('PATCH', `${MAIN}/settings`, { body: { allowDataDownload: true } });
    for (const format of ['json', 'zip']) {
      expect(await cacheOf(anyone, `${version}/export?format=${format}`)).toBe(VERSION);
    }
    expect(anyone.cookies.size).toBe(0);
  });

  it('does the same for temporary events', async () => {
    const creator = await login('applicant');
    const { event } = await creator.post('/api/events', { files: bundle() }, 201);
    const anyone = new Client();
    const path = `/api/public/events/${event.id}`;
    expect(await cacheOf(anyone, path)).toBe(LIVE);
    expect(await cacheOf(anyone, `${path}/export?format=markdown`)).toBe(LIVE);
    for (const format of ['json', 'zip']) {
      expect(await cacheOf(anyone, `${path}/export?format=${format}`, 403)).toBe('no-store');
      expect(await cacheOf(creator, `${path}/export?format=${format}`)).toBe('private, no-store');
    }
    await creator.call('PATCH', `/api/events/${event.id}/settings`, { body: { allowDataDownload: true } });
    expect(await cacheOf(anyone, `${path}/export?format=zip`)).toBe(LIVE);
    clock += 28 * 24 * HOUR;
    expect(await cacheOf(anyone, path, 410)).toBe('no-store');
  });

  it('never stores errors, the human check or anything outside the public reads', async () => {
    const anyone = new Client();
    expect(await cacheOf(anyone, PUBLIC_MAIN, 404)).toBe('no-store');
    expect(await cacheOf(anyone, '/api/public/rulesets?status=nope', 400)).toBe('no-store');
    expect(await cacheOf(anyone, '/api/public/human-status')).toBe('no-store');
    expect(await cacheOf(anyone, '/api/auth/me')).toBe('no-store');

    // An error after the version was found, too.
    await createPublishedRuleset();
    objects.clear();
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const path of [PUBLIC_MAIN, `${PUBLIC_MAIN}/versions/v1.0.0`, `${PUBLIC_MAIN}/versions/v1.0.0/export`]) {
      expect(await cacheOf(anyone, path, 500)).toBe('no-store');
    }
    log.mockRestore();
  });
});

describe('the export policy', () => {
  const FORMATS = ['markdown', 'text', 'json', 'zip'] as const;
  const statuses = async (client: Client, path: string) =>
    Promise.all(FORMATS.map(async (format) => (await client.raw('GET', `${path}${path.includes('?') ? '&' : '?'}format=${format}`)).status));
  const VIEW = { allowTextExport: false, allowDataDownload: false };
  const EXPORT = `${PUBLIC_MAIN}/versions/v1.0.0/export`;
  const manifest = (visibility: string) =>
    bundle({ 'manifest.yaml': `${bundle()['manifest.yaml']!.replace(/^visibility:[^]*$/m, '')}\nvisibility: ${visibility}\n` });

  it('limits the public exports of a ruleset, for its organizers too, and leaves the dump alone', async () => {
    const owner = await createPublishedRuleset();
    const anyone = new Client();
    const set = (body: Json, status = 200) => owner.call('PATCH', `${MAIN}/settings`, { body, status });
    expect(await statuses(anyone, EXPORT)).toEqual([200, 200, 403, 403]);

    const { ruleset } = await set({ visibility: { allowTextExport: false } });
    expect(ruleset).toMatchObject({ allowDataDownload: false, visibility: VIEW });
    expect(await statuses(anyone, EXPORT)).toEqual([403, 403, 403, 403]);
    // Members too: they export from the management side instead.
    expect(await statuses(owner, EXPORT)).toEqual([403, 403, 403, 403]);
    const raw = await owner.raw('GET', `${EXPORT}?format=zip`);
    expect(raw.headers.get('Cache-Control')).toBe('no-store');
    expect(((await raw.json()) as Json).error).toBe('download_disabled');
    const refused = await anyone.raw('GET', `${EXPORT}?format=markdown`);
    expect(refused.headers.get('Cache-Control')).toBe('no-store');
    expect(((await refused.json()) as Json).error).toBe('text_export_disabled');
    // The page itself stays readable, and says what it may offer.
    const page = await anyone.get(PUBLIC_MAIN);
    expect(page.projection.visibility).toMatchObject(VIEW);
    expect(page.projection.killers.the_nurse).toBeDefined();
    expect(await statuses(owner, `${MAIN}/dump`)).toEqual([200, 200, 200, 200]);
    expect(await statuses(owner, `${MAIN}/dump?audience=author`)).toEqual([200, 200, 200, 200]);
    expect(await statuses(await login('organizer'), `${MAIN}/dump`)).toEqual([403, 403, 403, 403]);

    // A new version does not open it again.
    await owner.post(`${MAIN}/publish`, { files: bundle(), versionTag: 'v2' });
    expect((await anyone.raw('GET', `${PUBLIC_MAIN}/versions/v2/export?format=text`)).status).toBe(403);

    // With the text allowed, members get the source data from the public export as well.
    await set({ visibility: { allowTextExport: true } });
    expect(await statuses(anyone, EXPORT)).toEqual([200, 200, 403, 403]);
    expect(await statuses(owner, EXPORT)).toEqual([200, 200, 200, 200]);

    await set({ visibility: { allowTextExport: true, allowDataDownload: true } });
    expect(await statuses(anyone, EXPORT)).toEqual([200, 200, 200, 200]);
    // Withdrawing the text takes the source data with it.
    expect((await set({ visibility: { allowTextExport: false } })).ruleset.visibility).toMatchObject(VIEW);
    expect(await statuses(anyone, EXPORT)).toEqual([403, 403, 403, 403]);
  });

  it('is not widened by clients that do not know it', async () => {
    const owner = await createPublishedRuleset();
    const anyone = new Client();
    await owner.call('PATCH', `${MAIN}/settings`, { body: { visibility: { allowTextExport: false } } });
    const old = { showGeneralRules: true, showGroups: false, showKillerOverrides: true, showNotesInCrafter: true };
    const saved = await owner.call('PATCH', `${MAIN}/settings`, {
      body: { visibility: { ...old, allowDataDownload: false }, allowDataDownload: false, isListed: true },
    });
    expect(saved.ruleset.visibility).toMatchObject(VIEW);
    for (const body of [
      { allowDataDownload: true },
      { visibility: { ...old, allowDataDownload: true }, allowDataDownload: true },
      { visibility: { allowTextExport: false, allowDataDownload: true } },
    ]) {
      expect((await owner.call('PATCH', `${MAIN}/settings`, { body, status: 400 })).error).toBe('export_policy_conflict');
    }
    expect(await statuses(anyone, EXPORT)).toEqual([403, 403, 403, 403]);
  });

  it('reads settings stored before the flag as before, and a stored contradiction as view only', async () => {
    const owner = await createPublishedRuleset();
    const anyone = new Client();
    const store = (config: Json, download: number) =>
      sqlite.prepare('UPDATE rulesets SET visibility_config_json = ?, allow_data_download = ?').run(JSON.stringify(config), download);
    store({ showGroups: false }, 0);
    expect(await statuses(anyone, EXPORT)).toEqual([200, 200, 403, 403]);
    store({ showGroups: false }, 1);
    expect(await statuses(anyone, EXPORT)).toEqual([200, 200, 200, 200]);
    store({ showGroups: false, allowTextExport: false }, 1);
    expect(await statuses(anyone, EXPORT)).toEqual([403, 403, 403, 403]);
    expect((await owner.get('/api/orgs/night-league')).rulesets[0]).toMatchObject({ allowDataDownload: false, visibility: VIEW });
  });

  it('takes the first policy of a ruleset from its manifest', async () => {
    const owner = await createOrg();
    await owner.post(`${MAIN}/publish`, { files: manifest('{ allow_text_export: false }') });
    expect(await statuses(new Client(), EXPORT)).toEqual([403, 403, 403, 403]);
    const conflict = manifest('{ allow_text_export: false, allow_data_download: true }');
    expect((await owner.post(`${MAIN}/preview`, { files: conflict })).ok).toBe(false);
  });

  it('applies to temporary events, for their creator too', async () => {
    const creator = await login('applicant');
    const anyone = new Client();
    const { event } = await creator.post('/api/events', { files: bundle(), visibility: VIEW }, 201);
    const path = `/api/public/events/${event.id}/export`;
    expect(await statuses(anyone, path)).toEqual([403, 403, 403, 403]);
    expect(await statuses(creator, path)).toEqual([403, 403, 403, 403]);
    expect((await anyone.get(`/api/public/events/${event.id}`)).projection.visibility).toMatchObject(VIEW);

    const settings = `/api/events/${event.id}/settings`;
    expect((await creator.call('PATCH', settings, { body: { allowDataDownload: true }, status: 400 })).error).toBe('export_policy_conflict');
    await creator.call('PATCH', settings, { body: { visibility: { allowTextExport: true } } });
    expect(await statuses(anyone, path)).toEqual([200, 200, 403, 403]);
    expect(await statuses(creator, path)).toEqual([200, 200, 200, 200]);
    await creator.call('PATCH', settings, { body: { visibility: { allowDataDownload: true } } });
    expect(await statuses(anyone, path)).toEqual([200, 200, 200, 200]);
    await (await login('organizer')).call('PATCH', settings, { body: { visibility: VIEW }, status: 404 });

    // Files that allow viewing only stay closed for a client that does not send the flag.
    const files = manifest('{ allow_text_export: false }');
    const closed = await creator.post('/api/events', { files, visibility: { showGroups: false }, allowDataDownload: false }, 201);
    expect(closed.event.visibility).toMatchObject(VIEW);
    await creator.post('/api/events', { files, allowDataDownload: true }, 400);
  });

  it('leaves the export of an event to its creator, whatever the policy is', async () => {
    const creator = await login('applicant');
    const { event } = await creator.post('/api/events', { files: bundle(), visibility: VIEW }, 201);
    const dump = `/api/events/${event.id}/dump`;
    expect(await statuses(creator, dump)).toEqual([200, 200, 200, 200]);
    expect(await statuses(new Client(), dump)).toEqual([401, 401, 401, 401]);
    expect(await statuses(await login('organizer'), dump)).toEqual([404, 404, 404, 404]);
    expect((await creator.raw('GET', `${dump}?audience=everyone`)).status).toBe(400);

    // The rulebook is for players, unless the author's version is asked for.
    const text = await creator.raw('GET', `${dump}?format=text`);
    expect(text.headers.get('Cache-Control')).toBe('no-store');
    expect(await text.text()).not.toMatch(GROUP_LEAK);
    expect(await (await creator.raw('GET', `${dump}?format=text&audience=author`)).text()).toMatch(/Titan Bracket/);

    // Ending the event does not matter, but a moderator's decision and the deletion do.
    await creator.call('PATCH', `/api/events/${event.id}/settings`, { body: { archived: true } });
    expect((await creator.raw('GET', dump)).status).toBe(200);
    sqlite.prepare("UPDATE ephemeral_rulesets SET moderation_status = 'hidden'").run();
    expect((await creator.get(dump, 403)).error).toBe('event_hidden');
    sqlite.prepare("UPDATE ephemeral_rulesets SET moderation_status = 'active', purge_at = ?").run(clock);
    await creator.get(dump, 404);
  });

  it('does not stop members from starting a project from a view-only ruleset', async () => {
    const owner = await createPublishedRuleset();
    await owner.call('PATCH', `${MAIN}/settings`, { body: { visibility: VIEW } });
    const base = { orgSlug: 'night-league', rulesetSlug: 'main' };
    await owner.post('/api/projects', { name: 'Copy', base }, 201);
    expect((await (await login('organizer')).post('/api/projects', { name: 'Copy', base }, 403)).error).toBe('download_disabled');
  });

  it('can always be tightened, but loosened only with the publishing requirements', async () => {
    const owner = await createPublishedRuleset();
    const { event } = await owner.post('/api/events', { files: bundle() }, 201);
    const OPEN = { allowTextExport: true, allowDataDownload: true };
    const paths = [`${MAIN}/settings`, `/api/events/${event.id}/settings`];
    for (const path of paths) await owner.call('PATCH', path, { body: { visibility: OPEN } });
    clock = Date.UTC(2026, 6, 3);
    sqlite.prepare('UPDATE ephemeral_rulesets SET ends_at = ?, purge_at = ?').run(clock + 24 * HOUR, clock + 48 * HOUR);
    const stale = await login('applicant', undefined, undefined, { verifiedDaysAgo: 181 });
    for (const path of paths) {
      await stale.call('PATCH', path, { body: { visibility: { allowDataDownload: false } } });
      await stale.call('PATCH', path, { body: { visibility: VIEW } });
      await stale.call('PATCH', path, { body: { visibility: { allowTextExport: true } }, status: 403 });
    }
  });
});

describe('publishing', () => {
  it('previews, publishes and enforces visibility and download settings', async () => {
    const owner = await createOrg();
    const editor = await joinAs(owner, 'editor', 'eddie');
    const player = await visitor();

    const preview = await editor.post(`${MAIN}/preview`, { files: bundle() });
    expect(preview).toMatchObject({
      ok: true,
      diff: null,
      summary: { isNewRuleset: true, versionTag: 'v1.0.0', groups: 1 },
    });
    await player.get(PUBLIC_MAIN, 404);

    const published = await editor.post(`${MAIN}/publish`, { files: bundle() });
    expect(published).toMatchObject({
      ok: true,
      diff: null,
      version: { versionTag: 'v1.0.0', versionNumber: 1, publishedVia: 'web_upload' },
    });
    expect(publishedObjects()).toHaveLength(2);

    const { rulesets } = await player.get('/api/public/rulesets');
    expect(rulesets).toMatchObject([
      {
        slug: 'main',
        name: 'Main Rules',
        latestVersionTag: 'v1.0.0',
        allowDataDownload: false,
        visibility: { showGroups: false },
        org: { slug: 'night-league', name: 'Night League' },
      },
    ]);

    // Hidden groups leave no trace in any public response.
    const hidden = await (await player.raw('GET', PUBLIC_MAIN)).text();
    expect(hidden).not.toMatch(GROUP_LEAK);
    const { projection, ...meta } = JSON.parse(hidden) as Json;
    expect(meta).toMatchObject({ versionTag: 'v1.0.0', latestVersionTag: 'v1.0.0' });
    expect(projection.kind).toBe('public');
    expect(projection).not.toHaveProperty('groups');
    expect(projection.killers.the_nurse).not.toHaveProperty('groupSlugs');
    expect(projection.killers.the_nurse.rules.killer_power_addons.banned.length).toBeGreaterThan(
      projection.killers.the_trapper.rules.killer_power_addons.banned.length,
    );

    const exportPath = `${PUBLIC_MAIN}/versions/v1.0.0/export`;
    for (const format of ['markdown', 'text']) {
      const response = await player.raw('GET', `${exportPath}?format=${format}&locale=ja`);
      expect(response.status).toBe(200);
      expect(await response.text()).not.toMatch(GROUP_LEAK);
    }
    await player.get(`${exportPath}?format=zip`, 403);
    await player.get(`${exportPath}?format=json`, 403);
    await player.get(`${exportPath}?format=pdf`, 400);
    await player.get(`${exportPath}?locale=constructor`, 400);
    expect((await editor.raw('GET', `${exportPath}?format=zip`)).status).toBe(200);
    expect((await (await login('organizer')).raw('GET', `${exportPath}?format=zip`)).status).toBe(403);

    const settings = { body: { allowDataDownload: true } };
    await player.call('PATCH', `${MAIN}/settings`, { ...settings, status: 401 });
    const updated = await editor.call('PATCH', `${MAIN}/settings`, settings);
    expect(updated.ruleset).toMatchObject({
      allowDataDownload: true,
      visibility: { allowDataDownload: true, showGroups: false },
    });
    const zip = await player.raw('GET', `${exportPath}?format=zip`);
    expect(zip.status).toBe(200);
    expect(zip.headers.get('Content-Type')).toBe('application/zip');
    expect(unpackBundleZip(new Uint8Array(await zip.arrayBuffer()))).toEqual(bundle());
    const json = (await player.get(`${exportPath}?format=json`)) as CompiledRuleset;
    expect(json).toMatchObject({ kind: 'compiled', slug: 'main', version: 'v1.0.0' });

    await editor.call('PATCH', `${MAIN}/settings`, {
      body: { visibility: { showGroups: true }, isListed: false },
    });
    const shown = (await player.get(PUBLIC_MAIN)).projection as PublicRulesetProjection;
    expect(shown.groups).toMatchObject([{ slug: 's-tier', killerSlugs: ['the_nurse'] }]);
    expect((await player.get('/api/public/rulesets')).rulesets).toEqual([]);
    expect(shown.visibility.showNotesInCrafter).toBe(true);
    await editor.call('PATCH', `${MAIN}/settings`, { body: { visibility: { showNotesInCrafter: false } } });
    expect((await player.get(PUBLIC_MAIN)).projection.visibility).toMatchObject({
      showNotesInCrafter: false,
      showGroups: true,
    });
    await editor.call('PATCH', `${MAIN}/settings`, { body: { typo: 1 }, status: 400 });
  });

  it('accepts raw, base64 and multipart zips', async () => {
    const owner = await createOrg();
    const zip = packBundleZip(bundle()) as Uint8Array<ArrayBuffer>;
    const form = new FormData();
    form.set('file', new File([zip], 'bundle.zip'));
    form.set('versionTag', 'v3');
    const uploads: [string, RequestOptions][] = [
      ['?versionTag=v1', { body: zip, headers: { 'Content-Type': 'application/zip' } }],
      ['', { body: { zipBase64: Buffer.from(zip).toString('base64'), versionTag: 'v2' } }],
      ['', { body: form }],
    ];
    for (const [index, [query, options]] of uploads.entries()) {
      const { version } = await owner.call('POST', `${MAIN}/publish${query}`, options);
      expect(version).toMatchObject({ versionTag: `v${index + 1}`, versionNumber: index + 1 });
    }

    const bad = { body: new Uint8Array([1, 2]), headers: { 'Content-Type': 'application/zip' } };
    const error = await owner.call('POST', `${MAIN}/publish`, { ...bad, status: 400 });
    expect(error).toMatchObject({ error: 'invalid_bundle', reason: 'invalid_zip' });
    await owner.post(`${MAIN}/preview`, { files: { '../x': '' } }, 400);
    await owner.post(`${MAIN}/preview`, {}, 400);
  });

  it('rejects broken bundles and reused version tags without changing anything', async () => {
    const owner = await createPublishedRuleset();
    const broken = bundle({ 'general.yaml': 'survivor:\n  perks:\n    blacklist: [ded_hard]\n' });

    const preview = await owner.post(`${MAIN}/preview`, { files: broken });
    expect(preview).toMatchObject({ ok: false, diff: null, summary: null });
    const rejected = await owner.post(`${MAIN}/publish`, { files: broken, versionTag: 'v2' }, 400);
    expect(rejected.diagnostics).toMatchObject([{ severity: 'error', code: 'unknown_slug' }]);

    await owner.post(`${MAIN}/publish`, { files: bundle() }, 409);
    await owner.post(`${MAIN}/publish`, { files: bundle(), versionTag: '../v2' }, 400);
    expect(publishedObjects()).toHaveLength(2);
    expect((await owner.get(`${MAIN}/versions`)).versions).toHaveLength(1);
  });

  it('cleans up storage when the database write fails', async () => {
    const owner = await createPublishedRuleset();
    sqlite.exec(`CREATE TRIGGER fail BEFORE INSERT ON ruleset_versions
                 BEGIN SELECT RAISE(ABORT, 'UNIQUE constraint failed: simulated race'); END`);
    await owner.post(`${MAIN}/publish`, { files: bundle(), versionTag: 'v2' }, 409);
    expect(publishedObjects()).toHaveLength(2);
    expect((await owner.get(`${MAIN}/dump?format=json`)).version).toBe('v1.0.0');
  });

  it('keeps visibility settings when a later manifest differs', async () => {
    const owner = await createPublishedRuleset();
    const manifest = bundle()['manifest.yaml']!
      .replace('show_groups: false', 'show_groups: true')
      .replace('"Main Rules"', '"Renamed"');
    await owner.post(`${MAIN}/publish`, {
      files: bundle({ 'manifest.yaml': manifest }),
      versionTag: 'v2',
    });
    const response = await (await visitor()).get(PUBLIC_MAIN);
    expect(response.ruleset.name).toBe('Renamed');
    expect(response.projection).not.toHaveProperty('groups');
  });

  it('serves old versions and dumps everything to members', async () => {
    const owner = await createPublishedRuleset();
    const files = bundle({ 'general.yaml': 'survivor:\n  perks:\n    blacklist: [dead_hard]\n' });
    const preview = await owner.post(`${MAIN}/preview`, { files, versionTag: 'v2' });
    expect(preview.diff.general.rules.survivor_perks.nowBanned).toEqual(['dead_hard']);
    const published = await owner.post(`${MAIN}/publish`, { files, versionTag: 'v2' });
    expect(published.diff).toEqual(preview.diff);

    const player = await visitor();
    const old = await player.get(`${PUBLIC_MAIN}/versions/v1.0.0`);
    expect(old).toMatchObject({ versionTag: 'v1.0.0', latestVersionTag: 'v2', isOutdated: true });
    expect(old.changelogMd).toBe('- The Nurse joins the [hidden].');
    expect(old.versions.map((v: Json) => v.versionTag)).toEqual(['v2', 'v1.0.0']);
    expect(JSON.stringify(old)).not.toMatch(GROUP_LEAK);
    expect(old.projection.baseline.rules.survivor_perks.banned).toEqual([]);
    expect((await player.get(`${PUBLIC_MAIN}/versions/v2`)).isOutdated).toBe(false);
    await player.get(`${PUBLIC_MAIN}/versions/v9`, 404);

    const dump = async (query: string) => (await owner.raw('GET', `${MAIN}/dump?${query}`)).text();
    // The rulebook is for players, unless the author's version is asked for.
    for (const format of ['markdown', 'text']) {
      expect(await dump(`format=${format}`)).not.toMatch(GROUP_LEAK);
      expect(await dump(`format=${format}&audience=author`)).toMatch(/Titan Bracket/);
    }
    expect((await owner.raw('GET', `${MAIN}/dump?audience=everyone`)).status).toBe(400);
    expect(await dump('format=text')).toMatch(/Dead Hard/);
    expect(await dump('format=text&version=v1.0.0')).not.toMatch(/Dead Hard/);
    expect((await owner.raw('GET', `${MAIN}/dump?format=zip`)).status).toBe(200);
    await player.get(`${MAIN}/dump`, 401);
  });
});

describe('publication review', () => {
  const lifted = bundle({
    'general.yaml':
      'survivor:\n  perks:\n    blacklist:\n      - dead_hard\n      - { slug: lithe, except: [{ killer: the_nurse }] }\n',
  });

  it('requires acknowledging newly allowed content, compared with the live version and its hotfix', async () => {
    const owner = await createPublishedRuleset();
    const strict = bundle({ 'general.yaml': 'survivor:\n  perks:\n    blacklist: [dead_hard, lithe]\n' });
    // Only new bans: nothing to acknowledge.
    expect((await owner.post(`${MAIN}/publish`, { files: strict, versionTag: 'v2' })).review).toMatchObject({
      newlyAllowed: [],
      acknowledgement: { required: false },
    });

    const preview = await owner.post(`${MAIN}/preview`, { files: lifted, versionTag: 'v3' });
    expect(preview.review).toMatchObject({
      firstPublication: false,
      previous: { version: 'v2', hotfixActive: false },
      newlyAllowed: [{ slug: 'lithe', from: 'banned', to: 'allowed', killers: ['the_nurse'], baseline: false }],
      exceptions: { added: [{ file: 'general.yaml', slug: 'lithe', killer: 'the_nurse' }] },
      acknowledgement: { required: true },
    });
    const { token } = preview.review.acknowledgement;
    const refused = await owner.post(`${MAIN}/publish`, { files: lifted, versionTag: 'v3' }, 409);
    expect(refused).toMatchObject({ error: 'review_acknowledgement_required', review: { acknowledgement: { token } } });
    await owner.post(`${MAIN}/publish`, { files: lifted, versionTag: 'v3', acknowledgeNewlyAllowed: 'ack-1-0000000000000000' }, 409);
    expect((await owner.get(`${MAIN}/versions`)).versions).toHaveLength(2);
    await owner.post(`${MAIN}/publish`, { files: lifted, versionTag: 'v3', acknowledgeNewlyAllowed: token });

    // A hotfix stays in force on what is published next. A publication cannot withdraw it: every form of upload says so.
    await owner.post(`${MAIN}/hotfix`, { hotfix: { bannedSurvivorPerks: ['bond'], reason: 'Bug' } });
    const zip = packBundleZip(lifted);
    const form = new FormData();
    form.set('file', new File([zip], 'rules.zip'));
    form.set('hotfixResolution', 'discard');
    for (const route of ['preview', 'publish']) {
      expect((await owner.post(`${MAIN}/${route}`, { files: lifted, versionTag: 'v4', hotfixResolution: 'discard' }, 400)).error).toBe('hotfix_discard_unsupported');
      const raw = await owner.raw('POST', `${MAIN}/${route}?versionTag=v4&hotfixResolution=discard`, { body: zip, headers: { 'Content-Type': 'application/zip' } });
      expect([raw.status, ((await raw.json()) as Json).error]).toEqual([400, 'hotfix_discard_unsupported']);
      const multipart = await owner.raw('POST', `${MAIN}/${route}`, { body: form });
      expect([multipart.status, ((await multipart.json()) as Json).error]).toEqual([400, 'hotfix_discard_unsupported']);
    }
    await owner.post(`${MAIN}/preview`, { files: lifted, versionTag: 'v4', hotfixResolution: 'keep' });
    const keeping = await owner.post(`${MAIN}/preview`, { files: lifted, versionTag: 'v4' });
    expect(keeping.review.newlyAllowed).toEqual([]);
    const kept = await owner.post(`${MAIN}/publish`, { files: lifted, versionTag: 'v4' });
    expect(kept.version.hotfix).toMatchObject({ bannedSurvivorPerks: ['bond'] });
    const withdrawn = await owner.post(`${MAIN}/hotfix`, { hotfix: null, acknowledgeNewlyAllowed: token }, 409);
    expect(withdrawn.review).toMatchObject({
      previous: { version: 'v4', hotfixActive: true },
      withdrawnHotfixBans: ['bannedSurvivorPerks: bond'],
      newlyAllowed: [{ slug: 'bond', causes: ['Emergency hotfix ban withdrawn'], origin: 'hotfix' }],
    });
    const done = await owner.post(`${MAIN}/hotfix`, { hotfix: null, acknowledgeNewlyAllowed: withdrawn.review.acknowledgement.token });
    expect(done.version.hotfix).toBeNull();
  });

  it('reviews only deliberate permissions on a first publication', async () => {
    const owner = await createOrg();
    const files = { ...lifted, 'changelog/v1.0.0.md': bundle()['changelog/v1.0.0.md']! };
    const preview = await owner.post(`${MAIN}/preview`, { files });
    expect(preview.review).toMatchObject({
      firstPublication: true,
      newlyAllowed: [{ slug: 'lithe', from: 'absent', killers: ['the_nurse'] }],
      acknowledgement: { required: true },
    });
    await owner.post(`${MAIN}/publish`, { files }, 409);
    await owner.post(`${MAIN}/publish`, { files, acknowledgeNewlyAllowed: preview.review.acknowledgement.token });
  });

  it('requires acknowledging lifted combination bans and loosened team limits even when nothing else is allowed', async () => {
    const owner = await createPublishedRuleset();
    const combo = 'survivor:\n  team_combo_perks_ban:\n    - [lithe, dead_hard]\n';
    await owner.post(`${MAIN}/publish`, { files: bundle({ 'general.yaml': combo }), versionTag: 'v2' });
    const lifted = bundle({ 'general.yaml': `${STARTER_LIMITS.replace('med_kit: 2', 'med_kit: 3')}survivor:\n  team_combo_perks_ban: []\n` });
    const preview = await owner.post(`${MAIN}/preview`, { files: lifted, versionTag: 'v3' });
    expect(preview.review).toMatchObject({
      newlyAllowed: [],
      relaxedCombos: [{ kind: 'survivor_team', perks: ['dead_hard', 'lithe'], baseline: true }],
      relaxedLimits: [{ limit: 'item_type_cap', key: 'med_kit', from: 2, to: 3 }],
      acknowledgement: { required: true },
    });
    const refused = await owner.post(`${MAIN}/publish`, { files: lifted, versionTag: 'v3' }, 409);
    expect(refused.message).toContain('1 combination bans are lifted and 1 team limits are loosened');
    await owner.post(`${MAIN}/publish`, { files: lifted, versionTag: 'v3', acknowledgeNewlyAllowed: preview.review.acknowledgement.token });
  });
});

describe('localized changelogs', () => {
  const body = { en: 'Titan Bracket changes', ja: 'Titan Bracketの変更' };
  const redacted = { en: '[hidden] changes', ja: '[hidden]の変更' };

  it('stores a map per version and redacts every language for the public', async () => {
    const owner = await createPublishedRuleset();
    const changelogMd = { ...body, ko: ' \n' };
    const files = bundle();
    await owner.post(`${MAIN}/preview`, { files, versionTag: 'v2', changelogMd });
    const { version } = await owner.post(`${MAIN}/publish`, { files, versionTag: 'v2', changelogMd });
    expect(version.changelogMd).toEqual(body);
    expect((await owner.get(`${MAIN}/versions`)).versions.map((v: Json) => v.changelogMd)).toEqual([
      body,
      '- The Nurse joins the Titan Bracket.',
    ]);
    const row = sqlite.prepare("SELECT * FROM ruleset_versions WHERE version_tag = 'v2'").get();
    expect(row).toMatchObject({ changelog_json: JSON.stringify(body) });

    const live = await (await visitor()).get(PUBLIC_MAIN);
    expect(live.changelogMd).toEqual(redacted);
    expect(JSON.stringify(live)).not.toMatch(GROUP_LEAK);
  });

  it('falls back to the language files of the workspace', async () => {
    const owner = await createOrg();
    const { 'changelog/v1.0.0.md': _, ...files } = bundle();
    const { version } = await owner.post(`${MAIN}/publish`, {
      files: { ...files, 'changelog/v1.0.0.en.md': body.en, 'changelog/v1.0.0.ja.md': body.ja },
    });
    expect(version).toMatchObject({ versionTag: 'v1.0.0', changelogMd: body });
    const live = await (await visitor()).get(PUBLIC_MAIN);
    expect(live.changelogMd).toEqual(redacted);
    expect(live.projection.changelog).toMatchObject([{ version: 'v1.0.0', body: redacted }]);

    const hotfix = { bannedSurvivorPerks: ['dead_hard'] };
    const patched = await owner.post(`${MAIN}/hotfix`, { hotfix, changelogMd: { ja: '緊急' } });
    expect(patched.version.changelogMd).toEqual({ ja: '緊急' });
  });

  it('keeps text that looks like JSON as text, and validates maps', async () => {
    const owner = await createOrg();
    const publish = (versionTag: string, changelogMd: unknown, status = 200) =>
      owner.post(`${MAIN}/publish`, { files: bundle(), versionTag, changelogMd }, status);
    expect((await publish('v1', '{"en":"x"}')).version.changelogMd).toBe('{"en":"x"}');
    expect((await publish('v2', { en: '', ja: ' ' })).version.changelogMd).toBe('');

    const text = 'x'.repeat(50_000);
    const locales = ['en', 'ja', 'ko', 'fr', 'de', 'es', 'ru'];
    const texts = (value: string, codes = locales) => Object.fromEntries(codes.map((code) => [code, value]));
    for (const invalid of [
      { en: `${text}x` },
      { 'not a locale': 'x' },
      { en: 1 },
      ['x'],
      texts('x', [...'abcdefghijklmnopqrstu'].map((letter) => `a${letter}`)),
      texts(text),
    ]) {
      expect((await publish('v3', invalid, 400)).error).toBe('invalid_request');
    }
  });
});

describe('hotfixes', () => {
  it('bans a bugged perk immediately and keeps earlier hotfixes', async () => {
    const owner = await createPublishedRuleset();
    const player = await visitor();
    const result = await owner.post(`${MAIN}/hotfix`, {
      hotfix: { bannedSurvivorPerks: ['dead_hard'], reason: 'Infinite Endurance bug' },
    });
    expect(result.version).toMatchObject({
      versionTag: 'v1.0.0-hotfix.1',
      versionNumber: 2,
      publishedVia: 'hotfix',
      changelogMd: 'Infinite Endurance bug',
    });
    const diff = result.diff as RulesetDiff;
    expect(diff.general.rules.survivor_perks?.nowBanned).toEqual(['dead_hard']);

    const live = await player.get(PUBLIC_MAIN);
    expect(live.versionTag).toBe('v1.0.0-hotfix.1');
    expect(live.projection.version).toBe('v1.0.0-hotfix.1');
    expect(live.projection.hotfix.reason).toBe('Infinite Endurance bug');
    expect(live.projection.killers.the_nurse.rules.survivor_perks.banned).toContain('dead_hard');

    await owner.post(`${MAIN}/hotfix`, { hotfix: { disabledKillers: ['the_trapper'] } });
    const second = await player.get(PUBLIC_MAIN);
    expect(second.versionTag).toBe('v1.0.0-hotfix.2');
    expect(second.projection.killers.the_trapper.status).toBe('banned');
    expect(second.projection.killers.the_nurse.rules.survivor_perks.banned).toContain('dead_hard');

    await owner.post(`${MAIN}/hotfix`, { hotfix: { reason: 'Nothing' } }, 400);
    const typo = { hotfix: { bannedSurvivorPerks: ['ded_hard'] } };
    expect((await owner.post(`${MAIN}/hotfix`, typo, 400)).diagnostics).toMatchObject([
      { code: 'unknown_slug' },
    ]);

    await owner.post(`${MAIN}/hotfix`, { hotfix: { disabledKillers: ['the_oni'], reason: 'x'.repeat(2_001) } }, 400);
    await owner.post(`${MAIN}/hotfix`, { hotfix: { globalNotesOverride: 'x'.repeat(10_001) } }, 400);
    await owner.post(`${MAIN}/hotfix`, { hotfix: { globalNotesOverride: { 'bad locale': 'x' } } }, 400);

    await owner.call('PATCH', `${MAIN}/settings`, { body: { name: 'x'.repeat(101) }, status: 400 });
    await owner.call('PATCH', `${MAIN}/settings`, { body: { description: 'x'.repeat(2_001) }, status: 400 });
    await owner.call('PATCH', `${MAIN}/settings`, { body: { name: { 'not a locale': 'x' } }, status: 400 });
  });

  it('never replaces a version that was published while the hotfix was being made', async () => {
    const owner = await createPublishedRuleset();
    const storage = env.STORAGE as unknown as { get: (key: string) => Promise<unknown> };
    const get = storage.get;
    let raced = false;
    // The live version has been read; its files are about to be.
    storage.get = async (key) => {
      if (!raced) {
        raced = true;
        await owner.post(`${MAIN}/publish`, { files: { ...bundle(), 'changelog/v9.0.0.md': '---\nversion: "v9.0.0"\n---\n\n- New.\n' } });
      }
      return get.call(storage, key);
    };
    const hotfix = { hotfix: { bannedSurvivorPerks: ['dead_hard'] } };
    expect((await owner.post(`${MAIN}/hotfix`, hotfix, 409)).error).toBe('publish_conflict');
    const tags = async () => (await owner.get(`${MAIN}/versions`)).versions.map((v: { versionTag: string }) => v.versionTag);
    expect((await tags())[0]).toBe('v9.0.0');
    // Applied again after a look at the new version, it builds on that one.
    expect((await owner.post(`${MAIN}/hotfix`, hotfix)).version.versionTag).toBe('v9.0.0-hotfix.1');
  });

  it('names and merges hotfixes', () => {
    expect(nextHotfixTag('v1', ['v1'])).toBe('v1-hotfix.1');
    expect(nextHotfixTag('v1-hotfix.9', ['v1-hotfix.9', 'v1-hotfix.10', 'v2-hotfix.99'])).toBe(
      'v1-hotfix.11',
    );
    expect(
      mergeHotfixes(
        { bannedItems: ['a', 'b'], reason: 'old' },
        { bannedItems: ['b', 'c'], bannedMaps: ['m'] },
      ),
    ).toEqual({ bannedItems: ['a', 'b', 'c'], bannedMaps: ['m'], reason: 'old' });
    // The reason of new notes says nothing about a killer that was disabled without one.
    expect(mergeHotfixes({ disabledKillers: ['the_oni'] }, { globalNotesOverride: 'Ask an admin', reason: 'Outage' })).toEqual({
      disabledKillers: ['the_oni'],
      disabledKillerReasons: {},
      globalNotesOverride: 'Ask an admin',
      reason: 'Outage',
    });
  });
});

describe('temporary rulings', () => {
  const HOTFIX = `${MAIN}/hotfix`;
  const lithe = { category: 'survivor_perks', slug: 'lithe' } as const;
  const strict = () => bundle({ 'general.yaml': 'survivor:\n  perks:\n    blacklist: [lithe]\n' });
  /** The live status of Lithe as players see it. */
  const lithes = async (player: Client, killer = 'the_nurse') => {
    const { allowed } = (await player.get(PUBLIC_MAIN)).projection.killers[killer].rules.survivor_perks;
    return allowed.includes('lithe') ? 'allowed' : 'banned';
  };
  /** Applies a change after acknowledging what it newly allows, as the dialog does. */
  async function acknowledged(client: Client, body: Json) {
    const refused = await client.post(HOTFIX, body, 409);
    expect(refused.error).toBe('review_acknowledgement_required');
    return client.post(HOTFIX, { ...body, acknowledgeNewlyAllowed: refused.review.acknowledgement.token });
  }

  it('allow, replace and withdraw per killer, with a history of who did what', async () => {
    const owner = await createOrg();
    await owner.post(`${MAIN}/publish`, { files: strict() });
    const editor = await joinAs(owner, 'editor', 'eddie');
    const player = await visitor();

    await acknowledged(owner, { change: { apply: [{ ...lithe, verdict: 'allowed' }] } });
    expect(await lithes(player)).toBe('allowed');
    clock += MINUTE;
    await editor.post(HOTFIX, { change: { apply: [{ ...lithe, verdict: 'banned', killers: ['the_nurse', 'the_oni'], reason: 'Bug' }] } });
    expect([await lithes(player), await lithes(player, 'the_oni'), await lithes(player, 'the_trapper')]).toEqual(['banned', 'banned', 'allowed']);

    clock += MINUTE;
    await owner.post(HOTFIX, { change: { reasons: [{ ...lithe, reason: 'Community vote' }] } });
    const detail = await owner.get(HOTFIX);
    expect(detail.rulings).toMatchObject([
      {
        ...lithe,
        verdict: 'allowed',
        reason: 'Community vote',
        normal: 'differs',
        overriddenFor: ['the_nurse', 'the_oni'],
        applied: { at: clock - 2 * MINUTE },
        reasonEdited: { at: clock },
      },
      { killer: 'the_nurse', verdict: 'banned', applied: { at: clock - MINUTE, by: { username: 'eddie' } }, reasonEdited: null },
      { killer: 'the_oni', verdict: 'banned' },
    ]);
    expect(detail.history.map(({ changes }: Json) => changes.map(({ change }: Json) => change))).toEqual([['reason'], ['applied', 'applied'], ['applied']]);

    // One target at a time, back to what is below it.
    await acknowledged(owner, { change: { withdraw: [{ ...lithe, killer: 'the_nurse' }] } });
    expect([await lithes(player), await lithes(player, 'the_oni')]).toEqual(['allowed', 'banned']);
    // For everyone: the ruling for The Oni goes unless it is kept. Without a new reason, the one there is stays.
    expect((await owner.post(HOTFIX, { change: { apply: [{ ...lithe, verdict: 'allowed', keepKillers: ['the_oni'] }] } }, 409)).error).toBe('hotfix_unchanged');
    expect(await lithes(player, 'the_oni')).toBe('banned');
    await acknowledged(owner, { change: { apply: [{ ...lithe, verdict: 'allowed' }] } });
    expect(await lithes(player, 'the_oni')).toBe('allowed');
    expect((await owner.get(HOTFIX)).rulings).toMatchObject([{ ...lithe, reason: 'Community vote' }]);
    await owner.post(HOTFIX, { change: { withdraw: [lithe] } });
    expect(await lithes(player)).toBe('banned');
    expect((await owner.get(HOTFIX)).rulings).toEqual([]);
    expect((await player.get(PUBLIC_MAIN)).projection).not.toHaveProperty('hotfix');
  });

  it('refuse edits of something that is gone, without effect, or for another version', async () => {
    const owner = await createOrg();
    await owner.post(`${MAIN}/publish`, { files: strict() });
    const { versionId } = await owner.get(HOTFIX);
    const ban = { change: { apply: [{ category: 'survivor_perks', slug: 'bond', verdict: 'banned' }] }, expectedVersionId: versionId };
    await owner.post(HOTFIX, ban);
    expect((await owner.post(HOTFIX, ban, 409)).error).toBe('publish_conflict');
    expect((await owner.post(HOTFIX, { change: ban.change }, 409)).error).toBe('hotfix_unchanged');
    expect((await owner.post(HOTFIX, { change: { withdraw: [lithe] } }, 409)).error).toBe('hotfix_changed');
    await owner.post(HOTFIX, {}, 400);
    await owner.post(HOTFIX, { ...ban, hotfix: null }, 400);
    await acknowledged(owner, { hotfix: null });
    expect((await owner.post(HOTFIX, { hotfix: null }, 409)).error).toBe('no_hotfix');
  });

  it('withdraw the notes alone, and keep reasons through the older request', async () => {
    const owner = await createPublishedRuleset();
    const player = await visitor();
    await owner.post(HOTFIX, { change: { apply: [{ category: 'survivor_perks', slug: 'bond', verdict: 'banned', reason: 'Bug' }], disableKillers: [{ killer: 'the_oni' }] } });
    await owner.post(HOTFIX, { hotfix: { globalNotesOverride: 'Ask an admin', reason: 'Outage' } });
    const noted = await owner.get(HOTFIX);
    expect(noted.notes).toMatchObject({ text: 'Ask an admin', reason: 'Outage', applied: { at: clock } });
    expect(noted.disabledKillers[0]).not.toHaveProperty('reason');
    expect(noted.rulings).toMatchObject([{ slug: 'bond', reason: 'Bug' }]);
    // The older request again, without a reason.
    await owner.post(HOTFIX, { hotfix: { bannedSurvivorPerks: ['bond', 'kindred'] } });
    expect((await owner.get(HOTFIX)).rulings).toMatchObject([{ slug: 'bond', reason: 'Bug' }, { slug: 'kindred' }]);
    await owner.post(HOTFIX, { change: { notesReason: 'Fixed soon' } });
    expect((await owner.get(HOTFIX)).notes).toMatchObject({ text: 'Ask an admin', reason: 'Fixed soon' });
    await owner.post(HOTFIX, { change: { withdrawNotes: true } });
    const left = await owner.get(HOTFIX);
    expect([left.notes, left.rulings.length, left.disabledKillers.length]).toEqual([null, 2, 1]);
    expect(JSON.stringify(await player.get(PUBLIC_MAIN))).not.toMatch(/Ask an admin|Fixed soon/);
    expect((await owner.post(HOTFIX, { change: { withdrawNotes: true } }, 409)).missing).toEqual([{ notes: true }]);
  });

  it('are managed by members only', async () => {
    const owner = await createPublishedRuleset();
    const change = { change: { apply: [{ category: 'survivor_perks', slug: 'bond', verdict: 'banned' }] } };
    const stranger = await login('collaborator', 'mallory');
    for (const [client, status] of [[stranger, 404], [new Client(), 401]] as const) {
      expect([status, 403, 404]).toContain((await client.raw('GET', HOTFIX)).status);
      expect([status, 403, 404]).toContain((await client.raw('POST', HOTFIX, { body: change })).status);
    }
    expect((await owner.get(HOTFIX)).rulings).toEqual([]);
  });

  it('stay in force across publications, and sleep unseen while their killer is away', async () => {
    const owner = await createOrg();
    await owner.post(`${MAIN}/publish`, { files: strict() });
    const player = await visitor();
    await acknowledged(owner, { change: { apply: [{ ...lithe, verdict: 'allowed', killers: ['the_oni'], reason: 'Quiet trial' }] } });
    const listed = async () => (await player.get('/api/public/rulesets')).rulesets[0].hasHotfix;
    expect(await listed()).toBe(true);
    // The changelog names the ruling. Its reason is on the ruling only, because the changelog would outlive it.
    const [trial] = (await owner.get(`${MAIN}/versions`)).versions;
    expect(trial).toMatchObject({ changelogMd: { en: expect.stringContaining('Lithe'), ja: expect.any(String) }, publishedVia: 'hotfix' });
    expect(JSON.stringify(trial.changelogMd)).not.toContain('Quiet trial');

    const away = { ...strict(), 'pool.yaml': 'disabled_killers: [the_oni]\n' };
    const { review } = await owner.post(`${MAIN}/preview`, { files: away, versionTag: 'v2' });
    expect(review.hotfixRulings).toMatchObject([{ slug: 'lithe', dormant: true, transition: 'dormant' }]);
    await owner.post(`${MAIN}/publish`, { files: away, versionTag: 'v2' });
    expect((await owner.get(HOTFIX)).rulings).toMatchObject([{ killer: 'the_oni', dormant: true, applied: { by: {} } }]);
    expect(JSON.stringify(await player.get(PUBLIC_MAIN))).not.toContain('Quiet trial');
    expect(await listed()).toBe(false);
    // What happens to a dormant ruling is not told either.
    await owner.post(HOTFIX, { change: { apply: [{ category: 'survivor_perks', slug: 'bond', verdict: 'banned', killers: ['the_oni'] }] } });
    expect((await owner.get(`${MAIN}/versions`)).versions[0]).toMatchObject({ versionTag: 'v2-hotfix.1', changelogMd: '' });
    await owner.post(HOTFIX, { change: { withdraw: [{ category: 'survivor_perks', slug: 'bond', killer: 'the_oni' }] } });
    await owner.call('PATCH', `${MAIN}/settings`, { body: { visibility: { allowDataDownload: true, allowTextExport: true } } });
    for (const format of ['json', 'markdown', 'text']) {
      const response = await player.raw('GET', `${PUBLIC_MAIN}/versions/v2-hotfix.2/export?format=${format}`);
      expect(response.status, format).toBe(200);
      expect(await response.text()).not.toContain('Quiet trial');
    }

    const back = await owner.post(`${MAIN}/preview`, { files: strict(), versionTag: 'v3' });
    expect(back.review.hotfixRulings).toMatchObject([{ transition: 'resumed' }]);
    await owner.post(`${MAIN}/publish`, { files: strict(), versionTag: 'v3', acknowledgeNewlyAllowed: back.review.acknowledgement.token });
    expect(await lithes(player, 'the_oni')).toBe('allowed');
    expect(await listed()).toBe(true);
  });

  it('take over hotfix bans of the older form on the first edit', async () => {
    const owner = await createPublishedRuleset();
    await owner.post(HOTFIX, { hotfix: { bannedSurvivorPerks: ['bond', 'alert'], reason: 'Bug' } });
    expect(await owner.get(HOTFIX)).toMatchObject({ legacy: true, rulings: [{ slug: 'alert', reason: 'Bug' }, { slug: 'bond' }] });
    await acknowledged(owner, { change: { withdraw: [{ category: 'survivor_perks', slug: 'bond' }] } });
    expect(await owner.get(HOTFIX)).toMatchObject({ legacy: false, rulings: [{ slug: 'alert', reason: 'Bug' }] });
    // The older request still adds to what is there.
    await owner.post(HOTFIX, { hotfix: { bannedSurvivorPerks: ['bond'] } });
    expect((await owner.get(HOTFIX)).rulings).toHaveLength(2);
    // Its caller hears nothing about rulings for single killers, so they stay.
    await owner.post(HOTFIX, { change: { apply: [{ ...lithe, verdict: 'banned', killers: ['the_oni'], reason: 'Own' }] } });
    await owner.post(HOTFIX, { hotfix: { bannedSurvivorPerks: ['lithe'], reason: 'All' } });
    expect((await owner.get(HOTFIX)).rulings.filter(({ slug }: Json) => slug === 'lithe')).toMatchObject([
      { verdict: 'banned', reason: 'All' },
      { killer: 'the_oni', reason: 'Own' },
    ]);
  });

  it('give every disabled killer a reason of its own, with a history, and for players', async () => {
    const owner = await createPublishedRuleset();
    const player = await visitor();
    await owner.post(HOTFIX, { hotfix: { disabledKillers: ['the_oni', 'the_trapper'], reason: 'Bug' } });
    const reasons = async () => Object.fromEntries((await owner.get(HOTFIX)).disabledKillers.map(({ killer, reason }: Json) => [killer, reason]));
    expect(await reasons()).toEqual({ the_oni: 'Bug', the_trapper: 'Bug' });
    const edit = { change: { killerReasons: [{ killer: 'the_oni', reason: 'Exploit' }] } };
    clock += MINUTE;
    await owner.post(HOTFIX, edit);
    expect(await reasons()).toEqual({ the_oni: 'Exploit', the_trapper: 'Bug' });
    expect((await owner.post(HOTFIX, edit, 409)).error).toBe('hotfix_unchanged');
    await owner.post(HOTFIX, { change: { killerReasons: [{ killer: 'the_trapper', reason: null }] } });
    expect(await owner.get(HOTFIX)).toMatchObject({
      disabledKillers: [{ killer: 'the_oni', dormant: false, normal: 'differs', reasonEdited: { at: clock } }, { killer: 'the_trapper' }],
      history: [{ changes: [{ change: 'killer_reason', killer: 'the_trapper', previous: { reason: 'Bug' } }] }, {}, {}],
    });
    const { projection } = await player.get(PUBLIC_MAIN);
    expect(projection.hotfix.killerBans).toEqual([{ killer: 'the_oni', reason: 'Exploit' }, { killer: 'the_trapper' }]);
    // Whoever publishes the next version is told that they stay disabled.
    const { review } = await owner.post(`${MAIN}/preview`, { files: bundle({ 'general.yaml': 'survivor:\n  perks:\n    blacklist: [bond]\n' }), versionTag: 'v2' });
    expect(review.hotfixKillers).toMatchObject([{ killer: 'the_oni', reason: 'Exploit' }, { killer: 'the_trapper' }]);
    expect((await owner.post(HOTFIX, { change: { killerReasons: [{ killer: 'the_nurse', reason: 'x' }] } }, 409)).missing).toEqual([{ killer: 'the_nurse' }]);
  });

  it('take several edits in one request, which makes one version', async () => {
    const owner = await createPublishedRuleset();
    const bond = { category: 'survivor_perks', slug: 'bond' } as const;
    await owner.post(HOTFIX, { change: { apply: [{ ...bond, verdict: 'banned' }, { ...lithe, verdict: 'banned' }], disableKillers: [{ killer: 'the_oni', reason: 'Bug' }] } });
    await acknowledged(owner, {
      change: {
        withdraw: [bond],
        reasons: [{ ...lithe, reason: 'Vote' }],
        apply: [{ category: 'survivor_perks', slug: 'alert', verdict: 'banned' }],
        disableKillers: [{ killer: 'the_trapper' }],
        restoreKillers: ['the_oni'],
      },
    });
    const { rulings, disabledKillers, history, versionTag } = await owner.get(HOTFIX);
    expect(versionTag).toBe('v1.0.0-hotfix.2');
    expect(rulings).toMatchObject([{ slug: 'alert' }, { slug: 'lithe', reason: 'Vote' }]);
    expect(disabledKillers).toMatchObject([{ killer: 'the_trapper' }]);
    expect(history[0].changes).toHaveLength(5);
  });

  it('keep a stored ban of a perk that was renamed since', async () => {
    const owner = await createPublishedRuleset();
    await owner.post(HOTFIX, { hotfix: { bannedSurvivorPerks: ['babysitter'] } });
    sqlite.prepare(`UPDATE ruleset_versions SET hotfix_json = '{"bannedSurvivorPerks":["guardian"]}' WHERE published_via = 'hotfix'`).run();
    expect((await owner.get(HOTFIX)).rulings).toMatchObject([{ slug: 'babysitter', verdict: 'banned' }]);
    await owner.post(HOTFIX, { change: { apply: [{ category: 'survivor_perks', slug: 'bond', verdict: 'banned' }] } });
    expect((await owner.get(HOTFIX)).rulings.map(({ slug }: Json) => slug)).toEqual(['babysitter', 'bond']);
  });

  it('do not hide that the files allow more: that is approved when they are published', async () => {
    const owner = await createOrg();
    await owner.post(`${MAIN}/publish`, { files: strict() });
    await acknowledged(owner, { change: { apply: [{ ...lithe, verdict: 'allowed' }] } });
    const relaxed = { files: bundle(), versionTag: 'v2' };
    const refused = await owner.post(`${MAIN}/publish`, relaxed, 409);
    expect(refused).toMatchObject({ error: 'review_acknowledgement_required', review: { newlyAllowed: [], relaxedByFiles: [{ slug: 'lithe', origin: 'files' }] } });
    await owner.post(`${MAIN}/publish`, { ...relaxed, acknowledgeNewlyAllowed: refused.review.acknowledgement.token });
    await owner.post(HOTFIX, { change: { withdraw: [lithe] } });
  });
});

describe('retired publish API keys', () => {
  it('no longer mints, lists, revokes or accepts machine keys', async () => {
    const owner = await createPublishedRuleset();
    await owner.post('/api/orgs/night-league/api-keys', { name: 'x' }, 404);
    await owner.call('DELETE', '/api/orgs/night-league/api-keys/some-id', { status: 404 });
    expect(await owner.get('/api/orgs/night-league')).not.toHaveProperty('apiKeys');
    await new Client().call('POST', KEY_PUBLISH, {
      headers: { Authorization: 'Bearer rbd_live_anything' },
      body: { files: bundle(), versionTag: 'v2' },
      status: 404,
    });
    expect(
      sqlite.prepare("SELECT COUNT(*) AS n FROM ruleset_versions WHERE version_tag = 'v2'").get(),
    ).toEqual({ n: 0 });
  });
});

describe('administration', () => {
  it('manages roles and shows the audit trail', async () => {
    const admin = await login('admin');
    const user = await login('applicant');
    await user.get('/api/admin/audit-logs', 403);
    await user.get('/api/admin/users', 403);

    const { users } = await admin.get('/api/admin/users');
    expect(users).toHaveLength(2);
    const rolePath = (id: string) => `/api/admin/users/${id}/role`;
    const grant = { body: { platformRole: 'reviewer' } };
    await user.call('PATCH', rolePath(user.userId), { ...grant, status: 403 });
    const { user: promoted } = await admin.call('PATCH', rolePath(user.userId), grant);
    expect(promoted.platformRole).toBe('reviewer');

    // The new role works with the existing session.
    const { auditLogs } = await user.get('/api/admin/audit-logs');
    expect(auditLogs).toMatchObject([
      {
        action: 'user.role',
        actorUsername: 'admin',
        targetId: user.userId,
        metadata: { from: 'user', to: 'reviewer' },
      },
    ]);
    await user.get('/api/admin/users', 403);

    await admin.call('PATCH', rolePath(admin.userId), { ...grant, status: 409 });
    await admin.call('PATCH', rolePath('missing'), { ...grant, status: 404 });
    const second = await login('admin', 'second');
    await second.call('PATCH', rolePath(admin.userId), grant);
    await admin.get('/api/admin/users', 403);
  });

  it('records organizer actions', async () => {
    const owner = await createPublishedRuleset();
    await joinAs(owner, 'editor', 'eddie');
    const { auditLogs } = await (await login('admin')).get('/api/admin/audit-logs');
    expect(auditLogs.map((log: Json) => log.action)).toEqual([
      'org.invite.accept',
      'org.invite.create',
      'ruleset.publish',
      'org_request.approve',
    ]);
  });
});

describe('admin moderation', () => {
  it('restricts moderation endpoints to admins', async () => {
    await createPublishedRuleset();
    const reviewer = await login('reviewer');
    const applicant = await login('applicant', 'other');
    const orgRow = sqlite.prepare("SELECT id FROM organizations WHERE slug = 'night-league'").get() as { id: string };
    const rsRow = sqlite.prepare("SELECT id FROM rulesets WHERE slug = 'main'").get() as { id: string };
    const verRow = sqlite.prepare("SELECT id FROM ruleset_versions WHERE version_tag = 'v1.0.0'").get() as { id: string };

    for (const client of [reviewer, applicant]) {
      await client.get('/api/admin/organizations', 403);
      await client.post(`/api/admin/organizations/${orgRow.id}/suspend`, { reason: 'abuse' }, 403);
      await client.post(`/api/admin/organizations/${orgRow.id}/restore`, {}, 403);
      await client.post(`/api/admin/organizations/${orgRow.id}/pause-github-sync`, {}, 403);
      await client.call('PATCH', `/api/admin/rulesets/${rsRow.id}/moderation`, {
        body: { status: 'hidden', reason: 'abuse' },
        status: 403,
      });
      await client.get(`/api/admin/rulesets/${rsRow.id}/versions`, 403);
      await client.call('PATCH', `/api/admin/rulesets/${rsRow.id}/versions/${verRow.id}/moderation`, {
        body: { hidden: true, reason: 'abuse' },
        status: 403,
      });
    }
  });

  it('suspends and restores organizations, revoking invites', async () => {
    const owner = await createPublishedRuleset();
    const admin = await login('admin');
    const player = await visitor();
    const { inviteToken } = await owner.post('/api/orgs/night-league/invites', { role: 'editor' }, 201);

    const { organizations } = await admin.get('/api/admin/organizations');
    expect(organizations).toHaveLength(1);
    const orgId = organizations[0].id as string;
    expect(organizations[0].activeGithubLinkCount).toBe(0);

    await admin.post(`/api/admin/organizations/${orgId}/suspend`, { reason: '' }, 400);
    const suspended = await admin.post(`/api/admin/organizations/${orgId}/suspend`, {
      reason: 'Phishing links',
    });
    expect(suspended).toMatchObject({ revokedInvites: 1, pausedGithubLinks: 0 });
    expect(suspended.org.suspendedReason).toBe('Phishing links');
    await admin.post(`/api/admin/organizations/${orgId}/suspend`, { reason: 'again' }, 409);

    // Public endpoints hide the suspended organization.
    expect((await player.get('/api/public/rulesets')).rulesets).toEqual([]);
    await player.get(PUBLIC_MAIN, 404);
    await player.get(`${PUBLIC_MAIN}/versions/v1.0.0/export`, 404);

    // Organizer writes are blocked.
    await owner.post(`${MAIN}/publish`, { files: bundle(), versionTag: 'v2' }, 403);
    await owner.post(`${MAIN}/hotfix`, { hotfix: { disabledKillers: ['the_oni'] } }, 403);
    await owner.call('PATCH', `${MAIN}/settings`, { body: { isListed: true }, status: 403 });
    await owner.post('/api/orgs/night-league/invites', { role: 'editor' }, 403);
    const invitee = await login('collaborator', 'late');
    await invitee.post(`/api/invites/${inviteToken}/accept`, undefined, 403);

    // Restore brings the org back.
    const restored = await admin.post(`/api/admin/organizations/${orgId}/restore`, { reason: 'Cleared' });
    expect(restored.org.suspendedAt).toBeNull();
    await admin.post(`/api/admin/organizations/${orgId}/restore`, {}, 409);
    expect((await player.get('/api/public/rulesets')).rulesets).toHaveLength(1);
    await owner.post(`${MAIN}/publish`, { files: bundle(), versionTag: 'v2' });

    // Pausing every GitHub link works on active organizations too.
    const paused = await admin.post(`/api/admin/organizations/${orgId}/pause-github-sync`, {
      reason: 'Compromised repository',
    });
    expect(paused).toEqual({ ok: true, pausedCount: 0 });

    const { auditLogs } = await admin.get('/api/admin/audit-logs');
    expect(auditLogs.map((l: Json) => l.action)).toEqual(
      expect.arrayContaining(['org.suspend', 'org.restore', 'org.github_sync.pause_all']),
    );
  });

  it('moderates rulesets and individual versions without leaking hidden changelogs', async () => {
    const owner = await createPublishedRuleset();
    const admin = await login('admin');
    const player = await visitor();
    await owner.post(`${MAIN}/publish`, {
      files: bundle({
        'changelog/v1.0.0.md': '---\nversion: "v1.0.0"\n---\n\nAbusive old note\n',
        'changelog/v2.0.0.md': '---\nversion: "v2.0.0"\n---\n\nClean release\n',
      }),
      versionTag: 'v2.0.0',
    });

    const { organizations } = await admin.get('/api/admin/organizations');
    const rulesetId = organizations[0].rulesets[0].id as string;
    const modPath = `/api/admin/rulesets/${rulesetId}/moderation`;

    // Force-unlist requires a reason, hides from directory even when org keeps isListed=true.
    await admin.call('PATCH', modPath, { body: { status: 'unlisted' }, status: 400 });
    await admin.call('PATCH', modPath, { body: { status: 'unlisted', reason: 'Spam listing' } });
    await owner.call('PATCH', `${MAIN}/settings`, { body: { isListed: true } });
    expect((await player.get('/api/public/rulesets')).rulesets).toEqual([]);
    expect((await player.get(PUBLIC_MAIN)).versionTag).toBe('v2.0.0');

    // Hidden blocks direct URL and export until restored.
    await admin.call('PATCH', modPath, { body: { status: 'hidden', reason: 'Malicious content' } });
    await player.get(PUBLIC_MAIN, 404);
    await player.get(`${PUBLIC_MAIN}/versions/v2.0.0/export`, 404);
    await admin.call('PATCH', modPath, { body: { status: 'active' } });
    expect((await player.get('/api/public/rulesets')).rulesets).toHaveLength(1);

    // Version moderation: hiding v1.0.0 blocks it and strips its changelog from v2.0.0.
    const { versions } = await admin.get(`/api/admin/rulesets/${rulesetId}/versions`);
    const v2 = versions.find((v: Json) => v.versionTag === 'v2.0.0');
    const v1 = versions.find((v: Json) => v.versionTag === 'v1.0.0');
    const vPath = (id: string) => `/api/admin/rulesets/${rulesetId}/versions/${id}/moderation`;

    await admin.call('PATCH', vPath(v1.id), { body: { hidden: true }, status: 400 });
    await admin.call('PATCH', vPath(v1.id), { body: { hidden: true, reason: 'Abusive changelog' } });
    await player.get(`${PUBLIC_MAIN}/versions/v1.0.0`, 404);
    await player.get(`${PUBLIC_MAIN}/versions/v1.0.0/export`, 404);
    const live = await player.get(PUBLIC_MAIN);
    expect(live.versions.map((v: Json) => v.versionTag)).toEqual(['v2.0.0']);
    expect(JSON.stringify(live)).not.toContain('Abusive old note');

    // Hiding the latest version falls back to v1.0.0 once v1.0.0 is restored.
    await admin.call('PATCH', vPath(v1.id), { body: { hidden: false } });
    await admin.call('PATCH', vPath(v2.id), { body: { hidden: true, reason: 'Bad v2' } });
    expect((await player.get(PUBLIC_MAIN)).versionTag).toBe('v1.0.0');
    expect((await player.get('/api/public/rulesets')).rulesets[0].latestVersionTag).toBe('v1.0.0');

    // Hiding all versions removes the ruleset from public routes and the directory.
    await admin.call('PATCH', vPath(v1.id), { body: { hidden: true, reason: 'Bad v1' } });
    expect((await player.get('/api/public/rulesets')).rulesets).toEqual([]);
    await player.get(PUBLIC_MAIN, 404);

    // Restoring v2.0.0 restores public access and audit trail records actions.
    await admin.call('PATCH', vPath(v2.id), { body: { hidden: false } });
    expect((await player.get(PUBLIC_MAIN)).versionTag).toBe('v2.0.0');

    const { auditLogs } = await admin.get('/api/admin/audit-logs');
    expect(auditLogs.map((l: Json) => l.action)).toEqual(
      expect.arrayContaining(['ruleset.moderation', 'version.hide', 'version.restore']),
    );
  });
});

describe('ruleset lifecycle and discovery filters', () => {
  it('auto-archives event rulesets after endsAt, supports manual archive, and filters by org/status', async () => {
    const owner = await createPublishedRuleset();
    await owner.post('/api/dev/seed'); // creates second verified org: sample-league/season-1
    const player = await visitor();

    // Event ruleset without endsAt is rejected.
    await owner.call('PATCH', `${MAIN}/settings`, {
      body: { lifecycleMode: 'event' },
      status: 400,
    });

    // Configure night-league/main as an event ending in 2 hours.
    const endsAt = clock + 2 * HOUR;
    const { ruleset: eventRs } = await owner.call('PATCH', `${MAIN}/settings`, {
      body: { lifecycleMode: 'event', endsAt },
    });
    expect(eventRs).toMatchObject({
      lifecycleMode: 'event',
      endsAt,
      archivedAt: null,
      effectiveStatus: 'active',
    });

    // Both orgs appear as active and in the verified organization filter list.
    const beforeEnd = await player.get('/api/public/rulesets');
    expect(beforeEnd.rulesets.map((r: Json) => `${r.org.slug}/${r.slug}`).sort()).toEqual([
      'night-league/main',
      'sample-league/season-1',
    ]);
    expect(beforeEnd.organizations).toEqual([
      expect.objectContaining({ slug: 'sample-league', activeCount: 1, archivedCount: 0 }),
      expect.objectContaining({ slug: 'night-league', activeCount: 1, archivedCount: 0 }),
    ]);

    // Filter by verified organization.
    const onlyNight = await player.get('/api/public/rulesets?org=night-league');
    expect(onlyNight.rulesets.map((r: Json) => r.slug)).toEqual(['main']);
    expect(onlyNight.organizations).toHaveLength(2);

    // Advance clock past endsAt -> night-league/main auto-archives, while direct link remains readable.
    clock += 2 * HOUR;
    const afterEndActive = await player.get('/api/public/rulesets?status=active');
    expect(afterEndActive.rulesets.map((r: Json) => `${r.org.slug}/${r.slug}`)).toEqual([
      'sample-league/season-1',
    ]);
    const afterEndArchived = await player.get('/api/public/rulesets?status=archived');
    expect(afterEndArchived.rulesets).toMatchObject([
      {
        org: { slug: 'night-league' },
        slug: 'main',
        lifecycleMode: 'event',
        effectiveStatus: 'archived',
      },
    ]);
    expect(afterEndArchived.organizations).toEqual([
      expect.objectContaining({ slug: 'sample-league', activeCount: 1, archivedCount: 0 }),
      expect.objectContaining({ slug: 'night-league', activeCount: 0, archivedCount: 1 }),
    ]);

    const direct = await player.get(PUBLIC_MAIN);
    expect(direct.ruleset.effectiveStatus).toBe('archived');

    // Switching back to permanent clears endsAt and restores active status.
    const { ruleset: restored } = await owner.call('PATCH', `${MAIN}/settings`, {
      body: { lifecycleMode: 'permanent' },
    });
    expect(restored).toMatchObject({
      lifecycleMode: 'permanent',
      endsAt: null,
      effectiveStatus: 'active',
    });

    // Manual archive hides from active list and reveals in archived list.
    await owner.call('PATCH', `${MAIN}/settings`, { body: { archived: true } });
    expect((await player.get('/api/public/rulesets?status=active')).rulesets).toHaveLength(1);
    expect((await player.get('/api/public/rulesets?status=archived')).rulesets).toHaveLength(1);
    expect((await player.get('/api/public/rulesets?status=all')).rulesets).toHaveLength(2);

    // Manual unarchive restores to active list.
    await owner.call('PATCH', `${MAIN}/settings`, { body: { archived: false } });
    expect((await player.get('/api/public/rulesets?status=active')).rulesets).toHaveLength(2);
  });
});

describe('ephemeral temporary events', () => {
  const DAY = 24 * HOUR;

  it('creates, updates, extends, archives, expires, and purges temporary events', async () => {
    const creator = await login('applicant', 'casual-host');
    const player = await visitor();

    // Unauthenticated users cannot create temporary events.
    await new Client().post('/api/events', { files: bundle() }, 401);

    // Create an unreviewed temporary event with default duration (14d) and hidden groups.
    const created = await creator.post(
      '/api/events',
      {
        files: bundle(),
        visibility: { showGroups: false },
      },
      201,
    );
    const eventId = created.event.id as string;
    expect(eventId).toHaveLength(16);
    expect(created.event).toMatchObject({
      revision: 1,
      isTemporary: true,
      isVerified: false,
      effectiveStatus: 'active',
      endsAt: clock + 14 * DAY,
      purgeAt: clock + 28 * DAY,
    });
    expect(objects.size).toBe(2);

    // Temporary events never appear in the public directory.
    expect((await player.get('/api/public/rulesets?status=all')).rulesets).toEqual([]);

    // Visitors can view via direct link, respecting visibility projection.
    const pub = await player.get(`/api/public/events/${eventId}`);
    expect(pub.event).toMatchObject({ id: eventId, isTemporary: true, isVerified: false });
    expect(pub.projection.groups).toBeUndefined();

    // Raw download is blocked for visitors when disabled, but allowed for creator.
    await player.get(`/api/public/events/${eventId}/export?format=zip`, 403);
    const mdRes = await player.raw('GET', `/api/public/events/${eventId}/export?format=markdown`);
    expect(mdRes.status).toBe(200);
    const creatorZip = await creator.raw('GET', `/api/public/events/${eventId}/export?format=zip`);
    expect(creatorZip.status).toBe(200);

    // Overwrite update increments revision and cleans up superseded R2 objects. Formal updates are
    // five minutes apart; creating the event does not start that interval.
    const createdAt = clock;
    const updated = await creator.call('PUT', `/api/events/${eventId}`, {
      body: { files: bundle() },
    });
    expect(updated.event.revision).toBe(2);
    expect(objects.size).toBe(2);

    // An update that allows more than the current revision needs the review acknowledged.
    const lifted = bundle({ 'pool.yaml': 'include_perks: []\n', 'general.yaml': 'survivor:\n  perks:\n    blacklist: []\n' });
    const banning = bundle({ 'general.yaml': 'survivor:\n  perks:\n    blacklist: [lithe]\n' });
    const discard = await creator.call('PUT', `/api/events/${eventId}`, { body: { files: banning, hotfixResolution: 'discard' }, status: 400 });
    expect(discard.error).toBe('hotfix_discard_unsupported');
    const soon = await creator.call('PUT', `/api/events/${eventId}`, { body: { files: banning }, status: 429 });
    expect(soon).toMatchObject({ error: 'update_too_soon', nextUpdateAt: clock + 5 * 60_000 });
    clock += 5 * 60_000;
    await creator.call('PUT', `/api/events/${eventId}`, { body: { files: banning } });
    clock += 5 * 60_000;
    const refused = await creator.call('PUT', `/api/events/${eventId}`, { body: { files: lifted }, status: 409 });
    expect(refused).toMatchObject({ error: 'review_acknowledgement_required', review: { newlyAllowed: [{ slug: 'lithe' }] } });
    const acknowledged = await creator.call('PUT', `/api/events/${eventId}`, {
      body: { files: lifted, acknowledgeNewlyAllowed: refused.review.acknowledgement.token },
    });
    expect(acknowledged.event.revision).toBe(4);

    // Extend up to 30 days from creation, rejecting durations past the cap.
    await creator.call('PATCH', `/api/events/${eventId}/settings`, {
      body: { endsAt: createdAt + 31 * DAY },
      status: 400,
    });
    const extendedEndsAt = createdAt + 30 * DAY;
    const extended = await creator.call('PATCH', `/api/events/${eventId}/settings`, {
      body: { endsAt: extendedEndsAt },
    });
    expect(extended.event).toMatchObject({
      endsAt: extendedEndsAt,
      purgeAt: extendedEndsAt + 14 * DAY,
    });

    // Advance past endsAt -> grace period (read-only archived, still readable by link).
    clock = extendedEndsAt + HOUR;
    const gracePlayer = await visitor();
    const graceCreator = await login('applicant', 'casual-host');
    const graceView = await gracePlayer.get(`/api/public/events/${eventId}`);
    expect(graceView.event.effectiveStatus).toBe('archived');
    await graceCreator.call('PUT', `/api/events/${eventId}`, {
      body: { files: bundle() },
      status: 409,
    });

    // Advance past purgeAt -> immediate 410 Gone, then Cron purge removes D1 + R2.
    clock = extendedEndsAt + 14 * DAY;
    const expiredPlayer = await visitor();
    const expiredCreator = await login('applicant', 'casual-host');
    await expiredPlayer.get(`/api/public/events/${eventId}`, 410);
    expect((await expiredCreator.get('/api/events/mine')).events).toEqual([]);

    const purgeResult = await purgeExpiredEphemeralRulesets(env, clock);
    expect(purgeResult).toEqual({ scanned: 1, purged: 1, failed: 0 });
    expect(objects.size).toBe(0);
    await expiredPlayer.get(`/api/public/events/${eventId}`, 404);
  });

  it('enforces per-user quotas and user suspension without a cap on updates', async () => {
    env.EPHEMERAL_MAX_ACTIVE_PER_USER = '2';
    const creator = await login('applicant', 'quota-host');

    const first = await creator.post('/api/events', { files: bundle() }, 201);
    const second = await creator.post('/api/events', { files: bundle() }, 201);
    await creator.post('/api/events', { files: bundle() }, 409);

    for (let i = 0; i < 12; i += 1) {
      await creator.call('PUT', `/api/events/${first.event.id}`, { body: { files: bundle() } });
      clock += 5 * 60_000;
    }

    // Deleting frees a slot immediately.
    await creator.call('DELETE', `/api/events/${second.event.id}`);
    const third = await creator.post('/api/events', { files: bundle() }, 201);
    expect((await creator.get('/api/events/mine')).usage.activeCount).toBe(2);

    // Suspended users cannot create/update events or request organizations.
    sqlite
      .prepare("UPDATE users SET suspended_at = ?, suspended_reason = 'Spam' WHERE id = ?")
      .run(clock, creator.userId);
    await creator.post('/api/events', { files: bundle() }, 403);
    await creator.call('PUT', `/api/events/${third.event.id}`, {
      body: { files: bundle() },
      status: 403,
    });
    const blocked = await creator.post(
      '/api/org-requests',
      await application(creator, { proposedSlug: 'blocked-org' }),
      403,
    );
    expect(blocked.eligibility.unmet).toContainEqual({ code: 'user_suspended' });
    // Remediation stays available: archiving and deleting.
    await creator.call('PATCH', `/api/events/${third.event.id}/settings`, {
      body: { archived: true },
    });
    await creator.call('DELETE', `/api/events/${third.event.id}`);
  });
});

describe('abuse reports and admin temporary event / user moderation', () => {
  it('handles abuse reports, temporary event moderation, and user suspension with purge', async () => {
    const admin = await login('admin');
    const reviewer = await login('reviewer');
    const creator = await login('applicant', 'bad-actor');
    const reporter = await visitor();

    const { event } = await creator.post('/api/events', { files: bundle() }, 201);
    const eventId = event.id as string;

    // Submit abuse report for the temporary event; duplicate open report is rejected.
    const reported = await reporter.post(
      '/api/public/reports',
      {
        targetType: 'ephemeral_ruleset',
        targetId: eventId,
        reasonCategory: 'impersonation',
        details: 'Pretending to be an official league',
      },
      201,
    );
    expect(reported.ok).toBe(true);
    await reporter.post(
      '/api/public/reports',
      {
        targetType: 'ephemeral_ruleset',
        targetId: eventId,
        reasonCategory: 'spam',
      },
      409,
    );
    await reporter.post(
      '/api/public/reports',
      { targetType: 'ephemeral_ruleset', targetId: 'missing-id', reasonCategory: 'spam' },
      404,
    );

    // Reviewer can inspect reports, but only admin can resolve or moderate events/users.
    const { reports } = await reviewer.get('/api/admin/reports?status=open');
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({
      targetType: 'ephemeral_ruleset',
      targetId: eventId,
      reasonCategory: 'impersonation',
      status: 'open',
    });
    await reviewer.call('PATCH', `/api/admin/reports/${reported.reportId}`, {
      body: { status: 'resolved' },
      status: 403,
    });
    await reviewer.get('/api/admin/events', 403);

    // Admin searches temporary events, hides and restores one.
    const { events: found } = await admin.get(`/api/admin/events?q=${eventId}`);
    expect(found).toHaveLength(1);
    expect(found[0].owner.username).toBe('bad-actor');

    await admin.call('PATCH', `/api/admin/events/${eventId}/moderation`, {
      body: { status: 'hidden', reason: 'Impersonation' },
    });
    await reporter.get(`/api/public/events/${eventId}`, 404);

    await admin.call('PATCH', `/api/admin/events/${eventId}/moderation`, {
      body: { status: 'active' },
    });
    expect((await reporter.get(`/api/public/events/${eventId}`)).event.id).toBe(eventId);

    // Admin suspends user and purges all their temporary events.
    await admin.post(`/api/admin/users/${admin.userId}/suspend`, { reason: 'self' }, 409);
    const suspended = await admin.post(`/api/admin/users/${creator.userId}/suspend`, {
      reason: 'Repeated impersonation',
      deleteEphemeralEvents: true,
    });
    expect(suspended.deletedEvents).toBe(1);
    expect(suspended.user.suspendedReason).toBe('Repeated impersonation');
    expect(objects.size).toBe(0);
    await creator.post('/api/events', { files: bundle() }, 403);

    // Admin resolves report and restores user later.
    const resolved = await admin.call('PATCH', `/api/admin/reports/${reported.reportId}`, {
      body: { status: 'resolved', resolutionNote: 'Event deleted and user suspended' },
    });
    expect(resolved.report.status).toBe('resolved');

    const restored = await admin.post(`/api/admin/users/${creator.userId}/restore`, {
      reason: 'Appeal accepted',
    });
    expect(restored.user.suspendedAt).toBeNull();
    await creator.post('/api/events', { files: bundle() }, 201);
  });
});

describe('suspended platform staff', () => {
  it('ends every admin and reviewer power, including lifting the own suspension', async () => {
    const admin = await login('admin');
    const rogue = await login('admin', 'rogue');
    const reviewer = await login('reviewer', 'rogue-reviewer');
    for (const staff of [rogue, reviewer]) {
      await staff.get('/api/admin/org-requests');
      await admin.post(`/api/admin/users/${staff.userId}/suspend`, { reason: 'Compromised' });
      const refused = await staff.get('/api/admin/org-requests', 403);
      expect(refused.error).toBe('account_suspended');
      await staff.post(`/api/admin/users/${staff.userId}/restore`, {}, 403);
    }
    await rogue.post(`/api/admin/users/${admin.userId}/suspend`, { reason: 'Revenge' }, 403);

    await admin.post(`/api/admin/users/${rogue.userId}/restore`, {});
    await rogue.get('/api/admin/users');
  });

  it('does not count a suspended admin as the one who remains', async () => {
    const admin = await login('admin');
    const other = await login('admin', 'other');
    await admin.post(`/api/admin/users/${other.userId}/suspend`, { reason: 'Away' });
    const demote = (userId: string, status?: number) =>
      admin.call('PATCH', `/api/admin/users/${userId}/role`, { body: { platformRole: 'user' }, status });
    expect((await demote(admin.userId, 409)).error).toBe('last_admin');
    await demote(other.userId);
  });
});

describe('request size', () => {
  const padding = (bytes: number) => 'x'.repeat(bytes);

  it('refuses large bodies on routes that anyone can call, before validating them', async () => {
    const client = new Client();
    for (const path of ['/api/oauth/register', '/api/public/human-verify', '/api/auth/dev-login']) {
      const refused = await client.post(path, { padding: padding(65 * 1024) }, 413);
      expect(refused.error).toBe('payload_too_large');
    }
    // Without a Content-Length the limit applies while reading.
    const stream = new Blob([JSON.stringify({ redirect_uris: ['https://a.example/cb'], padding: padding(65 * 1024) })]).stream();
    const response = await app.fetch(
      new Request('http://localhost/api/oauth/register', { method: 'POST', body: stream, duplex: 'half' } as RequestInit),
      env,
    );
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM oauth_clients').get()).toEqual({ n: 0 });

    const registration = { redirect_uris: ['https://a.example/cb'], client_name: 'App' };
    await client.post('/api/oauth/register', { ...registration, grant_types: Array(21).fill('x') }, 400);
    await client.post('/api/oauth/register', registration, 201);
  });

  it('still accepts large rulesets from organizers', async () => {
    const owner = await createOrg();
    const files = bundle({ 'groups/notes.yaml': `# ${padding(200 * 1024)}\n` });
    const response = await owner.raw('POST', `${MAIN}/preview`, { body: { files } });
    expect(response.status).not.toBe(413);
  });
});

describe('account deletion', () => {
  const remove = (client: Client, username: string, status?: number) =>
    client.call('DELETE', '/api/auth/me', { body: { username }, status });
  const count = (sql: string, ...params: string[]) =>
    (sqlite.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get(...params) as { n: number }).n;

  it('deletes the profile, events, projects and their files, and logs out', async () => {
    const admin = await login('admin');
    const user = await login('applicant', 'leaver');
    await user.post('/api/auth/dev-guild-verify', { guildId: GUILD_ID }, 201);
    await user.post('/api/events', { files: bundle() }, 201);
    await user.post('/api/projects', { name: 'Mine', slug: 'mine', files: bundle() }, 201);
    await admin.post(`/api/admin/users/${user.userId}/suspend`, { reason: 'Check' });
    await admin.post(`/api/admin/users/${user.userId}/restore`, {});
    expect(objects.size).toBeGreaterThan(0);

    expect((await remove(user, 'someone-else', 400)).error).toBe('confirmation_mismatch');
    await remove(new Client(), 'leaver', 401);
    const session = user.cookies.get('rbd_session')!;
    await remove(user, 'leaver');

    expect(user.cookies.has('rbd_session')).toBe(false);
    user.cookies.set('rbd_session', session);
    expect((await user.get('/api/auth/me')).authenticated).toBe(false);
    for (const table of ['ephemeral_rulesets', 'projects', 'project_snapshots', 'discord_guild_verifications']) {
      expect(count(table), table).toBe(0);
    }
    expect(count('users WHERE id = ?', user.userId)).toBe(0);
    // The audit trail stays, without the name.
    expect(count("audit_logs WHERE action IN ('user.suspend', 'user.restore', 'user.delete') AND target_id = ?", user.userId)).toBe(3);
    expect(count("audit_logs WHERE metadata_json LIKE '%leaver%'")).toBe(0);

    await drainPendingDeletions(env, Date.now());
    expect(objects.size).toBe(0);
  });

  it('keeps what a member did for an organization, and their other data goes', async () => {
    const owner = await createPublishedRuleset();
    const manager = await joinAs(owner, 'admin', 'helper');
    await manager.post('/api/orgs/night-league/invites', { role: 'editor' }, 201);
    sqlite.prepare('UPDATE ruleset_versions SET published_by_user_id = ?').run(manager.userId);

    await remove(manager, 'helper');
    expect(count('ruleset_versions WHERE published_by_user_id IS NULL')).toBe(1);
    expect(count('org_members WHERE user_id = ?', manager.userId)).toBe(0);
    expect(count('org_invites WHERE created_by_user_id = ?', manager.userId)).toBe(0);
    await (await visitor()).get(PUBLIC_MAIN);
  });

  it('refuses organization owners, suspended accounts and the last active admin', async () => {
    const owner = await createOrg();
    const refused = await remove(owner, 'applicant', 409);
    expect(refused).toMatchObject({
      error: 'owns_organization',
      organizations: [{ slug: 'night-league', name: 'Night League' }],
    });

    const admin = await login('admin');
    expect((await remove(admin, 'admin', 409)).error).toBe('last_admin');
    const second = await login('admin', 'second');
    await admin.post(`/api/admin/users/${second.userId}/suspend`, { reason: 'Away' });
    expect((await remove(second, 'second', 403)).error).toBe('account_suspended');
    expect((await remove(admin, 'admin', 409)).error).toBe('last_admin');
    await admin.post(`/api/admin/users/${second.userId}/restore`, {});
    await remove(admin, 'admin');
    expect(count('users WHERE id = ?', owner.userId)).toBe(1);
  });
});

describe('dev seed', () => {
  it('creates the sample league once', async () => {
    const client = await visitor();
    expect((await client.post('/api/dev/seed')).seeded).toBe(true);
    expect((await client.post('/api/dev/seed')).seeded).toBe(false);
    const { rulesets } = await client.get('/api/public/rulesets');
    expect(rulesets).toMatchObject([
      { org: { slug: 'sample-league', name: 'DBD Competitive League' }, latestVersionTag: 'v1.0.0' },
    ]);
    const owner = await login('organizer');
    expect((await owner.get('/api/orgs/sample-league')).role).toBe('owner');
  });

  it('adds the states that reviewers of the signed-in pages need', async () => {
    const client = await visitor();
    await client.post('/api/dev/seed');

    const admin = await login('admin');
    const { requests } = await admin.get('/api/admin/org-requests');
    expect(requests.map((r: Json) => r.status).sort()).toEqual(['pending', 'pending', 'rejected']);
    const { reports } = await admin.get('/api/admin/reports');
    expect(reports.map((r: Json) => r.status).sort()).toEqual(['dismissed', 'open', 'open', 'resolved']);
    const { events } = await admin.get('/api/admin/events');
    expect(events).toHaveLength(3);

    const organizer = await login('organizer');
    const { personal, organizations } = await organizer.get('/api/projects');
    const slugs = (projects: Json[]) => projects.map((p) => p.slug).sort();
    expect(slugs(personal.projects)).toEqual(['broken-draft', 'old-cup', 'weekend-cup']);
    expect(organizations.map((org: Json) => [org.slug, slugs(org.projects)])).toEqual([
      ['sample-league', ['season-1', 'season-2']],
      ['recheck-league', []],
    ]);
    const invalid = sqlite.prepare('SELECT p.slug FROM projects p WHERE p.source_snapshot_id <> p.good_snapshot_id').all();
    expect(invalid).toEqual([{ slug: 'broken-draft' }]);
    // Being the owner of a suspended organization would block the main account.
    expect((await organizer.get('/api/auth/me')).eligibility.orgOwner.eligible).toBe(true);
    const suspended = await login('organizer', 'suspended-org-owner');
    expect((await suspended.get('/api/auth/me')).memberships).toMatchObject([
      { orgSlug: 'suspended-league', suspendedAt: expect.any(Number) },
    ]);
    expect((await (await login('applicant', 'suspended-user')).get('/api/auth/me')).user.suspendedAt).toEqual(expect.any(Number));
    expect((await (await login('collaborator')).get('/api/orgs/sample-league')).role).toBe('editor');

    // Build Watch: the applicant plays, the collaborator is a teammate, the league has its own list.
    const watched = async (client: Client) =>
      (await client.get('/api/watch/lists')).watchlists.map((w: Json) => [w.name, w.status, w.totalBuilds, w.invalidBuilds]);
    const player = await login('applicant');
    expect(await watched(player)).toEqual([
      ['Fog Squad', 'active', 3, 1],
      ['Friday updates', 'active', 0, 0],
      ['Last week', 'target_unavailable', 1, 0],
      ['Starter builds', 'active', 3, 1],
    ]);
    expect(await watched(organizer)).toEqual([
      ['Recommended builds', 'active', 2, 0],
      ['Gallery showcase', 'active', 12, 2],
    ]);
    expect((await watched(await login('collaborator'))).map(([name]: Json) => name)).toEqual([
      'Fog Squad', 'Recommended builds', 'Gallery showcase',
    ]);
    const team = await player.get('/api/watch/lists/dev-watch-team');
    expect(team).toMatchObject({ members: [{}, {}], invites: [{}], tokens: [{}] });
    // A check must never call the made-up address of its webhook.
    expect(team.webhooks).toMatchObject([{ pausedAt: expect.any(Number) }]);
    // The sample builds break the rules on purpose only, not with content that does not exist.
    expect(team.builds.flatMap((b: Json) => b.violations.map((v: Json) => v.code)).sort()).toEqual([
      'item_type_cap_exceeded', 'perk_repetition_exceeded',
    ]);

    // Published before the rules for people changed.
    expect(team.gallery).toMatchObject({ publisherType: 'unverified', withheld: ['introduction', 'websiteUrl'] });

    // The galleries have fixed addresses, and only content that exists.
    for (const [id, sheets] of [['dev-showcase', 11], ['dev-anonymous', 3]] as const) {
      const gallery = await client.get(`/api/public/galleries/${id}`);
      expect(gallery.sheets).toHaveLength(sheets);
      expect(gallery.gallery.publisherType).toBe(id === 'dev-showcase' ? 'organization' : 'anonymous');
      const codes = gallery.sheets.flatMap((s: Json) => s.violations.map((v: Json) => v.code));
      expect([...new Set(codes)].sort()).toEqual(
        id === 'dev-showcase' ? ['item_type_cap_exceeded', 'perk_repetition_exceeded'] : ['item_type_cap_exceeded'],
      );
    }

    // Seeding again brings back only what is gone.
    const cup = personal.projects.find((p: Json) => p.slug === 'weekend-cup');
    await organizer.call('DELETE', `/api/projects/${cup.id}`);
    expect((await client.post('/api/dev/seed')).seeded).toBe(true);
    expect((await organizer.get('/api/projects')).personal.projects).toHaveLength(3);
    expect((await client.post('/api/dev/seed')).seeded).toBe(false);
  });
});

describe('Discord eligibility policy', () => {
  const DAY = 24 * HOUR;
  const snowflakeAt = (ms: number) => ((BigInt(ms) - 1_420_070_400_000n) << 22n).toString();

  it('derives exact account ages and six calendar months', () => {
    const created = Date.UTC(2025, 0, 1, 12);
    expect(snowflakeTimestamp(snowflakeAt(created))).toBe(created);
    expect(snowflakeTimestamp('175928847299117063')).toBe(1462015105796);
    expect(snowflakeTimestamp('dev-admin')).toBeNull();
    expect(snowflakeTimestamp('99999999999999999999')).toBeNull();
    expect(elapsedDays(created, created + 180 * DAY - 1)).toBe(179);
    expect(elapsedDays(created, created + 180 * DAY)).toBe(180);
    expect(addCalendarMonths(Date.UTC(2026, 7, 31), 6)).toBe(Date.UTC(2027, 1, 28));
    expect(addCalendarMonths(Date.UTC(2026, 0, 15, 9), 6)).toBe(Date.UTC(2026, 6, 15, 9));
    expect(guildPermissionBasis({ owner: true })).toBe('owner');
    expect(guildPermissionBasis({ permissions: String(1n << 3n) })).toBe('administrator');
    expect(guildPermissionBasis({ permissions: '32' })).toBe('manage_guild');
    expect(guildPermissionBasis({ permissions: '2147483648' })).toBeNull();
  });

  const discordApi =
    (user: Record<string, unknown>, guilds: object[] = []): AppDeps['fetch'] =>
    async (url) => {
      if (url.endsWith('/oauth2/token')) return Response.json({ access_token: 'discord-token' });
      if (url.endsWith('/users/@me/guilds')) return Response.json(guilds);
      return Response.json(user);
    };

  async function oauth(client: Client, query = '') {
    const start = await client.raw('GET', `/api/auth/discord${query}`);
    expect(start.status).toBe(302);
    const authorize = new URL(start.headers.get('Location')!);
    const state = authorize.searchParams.get('state');
    const done = await client.raw('GET', `/api/auth/discord/callback?code=c&state=${state}`);
    return { scope: authorize.searchParams.get('scope'), location: done.headers.get('Location') };
  }

  it('stores facts but no e-mail, binds re-confirmation and checks only the chosen server', async () => {
    Object.assign(env, { DISCORD_CLIENT_ID: 'id', DISCORD_CLIENT_SECRET: 'secret' });
    const id = snowflakeAt(clock - 200 * DAY);
    const profile = {
      id,
      username: 'host',
      email: 'host@example.com',
      verified: true,
      mfa_enabled: false,
    };
    const otherGuild = { id: '222222222222222222', name: 'Other', owner: true };
    app = makeApp({
      fetch: discordApi(profile, [otherGuild, { id: GUILD_ID, name: 'Night', permissions: '32' }]),
    });
    const client = new Client();
    expect((await oauth(client)).scope).toBe('identify email');
    const row = sqlite.prepare('SELECT * FROM users WHERE discord_id = ?').get(id) as Json;
    expect(JSON.stringify(row)).not.toContain('host@example.com');
    expect(row).toMatchObject({
      discord_account_created_at: clock - 200 * DAY,
      discord_email_verified: 1,
      discord_mfa_enabled: 0,
      discord_verified_at: clock,
    });
    const me = await client.get('/api/auth/me');
    expect(me.eligibility.temporaryEvent.eligible).toBe(true);
    expect(me.eligibility.orgManager.unmet).toEqual([
      { code: 'mfa_required' },
    ]);
    expect(me.eligibility.orgOwner.unmet).toContainEqual({
      code: 'account_too_new',
      eligibleAt: clock + 160 * DAY,
      requiredDays: 360,
      currentDays: 200,
    });

    // Guild checks request the guilds scope and store only the chosen server.
    await new Client().get(`/api/auth/discord?purpose=guild&guildId=${GUILD_ID}`, 401);
    await client.get('/api/auth/discord?purpose=guild&guildId=not-a-number', 400);
    const guild = await oauth(client, `?purpose=guild&guildId=${GUILD_ID}`);
    expect(guild).toEqual({ scope: 'identify email guilds', location: '/organizer?discord=guild_verified' });
    const stored = sqlite.prepare('SELECT * FROM discord_guild_verifications').all() as Json[];
    expect(stored).toMatchObject([{ guild_id: GUILD_ID, permission_basis: 'manage_guild' }]);
    expect(JSON.stringify(stored)).not.toContain('Other');
    expect((await client.get('/api/auth/me')).guildVerifications).toHaveLength(1);
    const missing = await oauth(client, '?purpose=guild&guildId=333333333333333333');
    expect(missing.location).toBe('/organizer?discord=guild_not_found');

    app = makeApp({ fetch: discordApi(profile, [{ id: GUILD_ID, name: 'Night', permissions: '0' }]) });
    expect((await oauth(client, `?purpose=guild&guildId=${GUILD_ID}`)).location).toBe(
      '/organizer?discord=guild_not_permitted',
    );

    // Another Discord account never refreshes this user's facts.
    clock += DAY;
    app = makeApp({ fetch: discordApi({ ...profile, id: snowflakeAt(clock - 999 * DAY), mfa_enabled: true }) });
    expect((await oauth(client, '?purpose=reconfirm')).location).toBe(
      '/organizer?discord=account_mismatch',
    );
    expect((await client.get('/api/auth/me')).discord.mfaEnabled).toBe(false);
    app = makeApp({ fetch: discordApi({ ...profile, mfa_enabled: true }) });
    expect((await oauth(client, '?purpose=reconfirm')).location).toBe(
      '/organizer?discord=reconfirmed',
    );
    expect((await client.get('/api/auth/me')).eligibility.orgManager.eligible).toBe(true);

    // Bot or system accounts never qualify.
    app = makeApp({ fetch: discordApi({ ...profile, id: snowflakeAt(clock - 999 * DAY), bot: true }) });
    const bot = new Client();
    await oauth(bot);
    expect((await bot.get('/api/auth/me')).eligibility.temporaryEvent.unmet).toContainEqual({
      code: 'bot_or_system_account',
    });
  });

  describe('the page that a re-confirmation returns to', () => {
    const profile = { id: snowflakeAt(Date.UTC(2020, 0, 1)), username: 'guest', verified: true, mfa_enabled: true };
    const INVITE = '/watch/invite/abc_DEF-1';
    const reconfirm = (returnTo: string) => `?purpose=reconfirm&returnTo=${encodeURIComponent(returnTo)}`;
    let client: Client;

    beforeEach(async () => {
      Object.assign(env, { DISCORD_CLIENT_ID: 'id', DISCORD_CLIENT_SECRET: 'secret' });
      app = makeApp({ fetch: discordApi(profile) });
      client = new Client();
      await oauth(client);
    });

    /** Leaves for Discord, and returns the address that Discord answers to. */
    async function leave(query: string) {
      const start = await client.raw('GET', `/api/auth/discord${query}`);
      expect(start.status).toBe(302);
      return `/api/auth/discord/callback?state=${new URL(start.headers.get('Location')!).searchParams.get('state')}`;
    }
    const arrive = async (address: string) => (await client.raw('GET', address)).headers.get('Location');

    it('is the one it was started from, with its search', async () => {
      expect(await oauth(client, reconfirm(INVITE))).toEqual({ scope: 'identify email', location: `${INVITE}?discord=reconfirmed` });
      const { location } = await oauth(client, reconfirm('/organizer?invite=abc&view=night%26league&discord=cancelled'));
      const url = new URL(location!, 'http://localhost');
      expect(url.pathname).toBe('/organizer');
      expect(Object.fromEntries(url.searchParams)).toEqual({ invite: 'abc', view: 'night&league', discord: 'reconfirmed' });
      expect(url.searchParams.getAll('discord')).toHaveLength(1);
    });

    it('is the organizer page for any other address, and without one', async () => {
      const bad = ['', 'https://evil.example/', '//evil.example/', '/\\evil.example', '/unknown', '/api/auth/logout', '/embed/gallery/abc', '/watch/invite/a/b', `${INVITE}#x`, `${INVITE}\n`, `/?x=${'a'.repeat(3000)}`];
      for (const page of bad) expect((await oauth(client, reconfirm(page))).location, page).toBe('/organizer?discord=reconfirmed');
      expect((await oauth(client, '?purpose=reconfirm')).location).toBe('/organizer?discord=reconfirmed');
    });

    it('keeps the longest address in a cookie that browsers accept', async () => {
      const longest = `/?x=${'a'.repeat(2800 - 4)}`;
      const callback = await leave(reconfirm(longest));
      expect('rbd_oauth_state'.length + client.cookies.get('rbd_oauth_state')!.length).toBeLessThanOrEqual(4096);
      expect(await arrive(`${callback}&code=c`)).toBe(`${longest}&discord=reconfirmed`);
      expect((await oauth(client, reconfirm(`${longest}a`))).location).toBe('/organizer?discord=reconfirmed');
    });

    it('is the same after a cancelled or refused one, which changes nothing', async () => {
      const facts = () => sqlite.prepare('SELECT * FROM users WHERE discord_id = ?').get(profile.id);
      const before = facts();
      clock += HOUR;
      expect(await arrive(`${await leave(reconfirm(INVITE))}&error=access_denied`)).toBe(`${INVITE}?discord=cancelled`);

      app = makeApp({ fetch: discordApi({ ...profile, id: snowflakeAt(Date.UTC(2021, 0, 1)) }) });
      expect((await oauth(client, reconfirm(INVITE))).location).toBe(`${INVITE}?discord=account_mismatch`);

      app = makeApp({ fetch: discordApi(profile) });
      const callback = await leave(reconfirm(INVITE));
      client.cookies.delete('rbd_session');
      expect(await arrive(`${callback}&code=c`)).toBe(`${INVITE}?discord=session_mismatch`);
      expect(facts()).toEqual(before);
    });

    it('needs the login to start, and the state to return', async () => {
      await new Client().get(`/api/auth/discord${reconfirm(INVITE)}`, 401);
      await leave(reconfirm(INVITE));
      for (const answer of ['code=c', 'error=access_denied']) {
        const cookie = client.cookies.get('rbd_oauth_state')!;
        const response = await client.raw('GET', `/api/auth/discord/callback?state=forged&${answer}`);
        expect([response.status, response.headers.get('Location')]).toEqual([400, null]);
        client.cookies.set('rbd_oauth_state', cookie);
      }
    });

    it('does not apply to a server check or a cancelled login', async () => {
      const guild = `?purpose=guild&guildId=${GUILD_ID}&returnTo=${encodeURIComponent(INVITE)}`;
      expect((await oauth(client, guild)).location).toBe('/organizer?discord=guild_not_found');
      const login = await leave(`?returnTo=${encodeURIComponent(INVITE)}`);
      expect(await arrive(`${login}&error=access_denied`)).toBe('/organizer?discord=cancelled');
    });
  });

  it('gates temporary events at 180 days and treats missing facts as re-confirm', async () => {
    const young = await login('applicant', 'young', 179);
    const denied = await young.post('/api/events', { files: bundle() }, 403);
    expect(denied).toMatchObject({
      error: 'eligibility_unmet',
      eligibility: {
        capability: 'temporary_event',
        unmet: [{ code: 'account_too_new', requiredDays: 180, currentDays: 179 }],
      },
    });
    const ready = await login('applicant', 'ready', 180, { mfaEnabled: false });
    await ready.post('/api/events', { files: bundle() }, 201);

    const legacy = await login('applicant', 'legacy');
    sqlite
      .prepare('UPDATE users SET discord_verified_at = NULL, discord_mfa_enabled = NULL WHERE id = ?')
      .run(legacy.userId);
    const stale = await legacy.post('/api/events', { files: bundle() }, 403);
    expect(stale.eligibility.unmet).toEqual([{ code: 'discord_reconfirm_required' }]);
    expect((await legacy.get('/api/auth/me')).authenticated).toBe(true);

    const unverified = await login('applicant', 'noemail', 400, { emailVerified: false });
    expect(
      (await unverified.post('/api/events', { files: bundle() }, 403)).eligibility.unmet,
    ).toEqual([{ code: 'email_unverified' }]);
  });

  it('applies role thresholds and MFA to invites, publishing and role changes', async () => {
    const owner = await createOrg();
    const editorInvite = await owner.post('/api/orgs/night-league/invites', { role: 'editor', maxUses: 5 }, 201);
    const adminInvite = await owner.post('/api/orgs/night-league/invites', { role: 'admin', maxUses: 5 }, 201);

    const newbie = await login('collaborator', 'newbie', 6);
    const tooNew = await newbie.post(`/api/invites/${editorInvite.inviteToken}/accept`, undefined, 403);
    expect(tooNew.eligibility.unmet[0]).toMatchObject({ code: 'account_too_new', requiredDays: 7 });

    // Collaborators need 7 days; MFA only once they publish directly.
    const editor = await login('collaborator', 'editor', 7, { mfaEnabled: false });
    await editor.post(`/api/invites/${editorInvite.inviteToken}/accept`);
    const noMfa = await editor.post(`${MAIN}/publish`, { files: bundle() }, 403);
    expect(noMfa.eligibility).toMatchObject({ capability: 'org_collaborator', mfaRequired: true });
    await editor.post(`${MAIN}/preview`, { files: bundle() });

    // Managers need 90 days and MFA.
    const manager = await login('collaborator', 'manager', 89);
    await manager.post(`/api/invites/${adminInvite.inviteToken}/accept`, undefined, 403);
    const managerNoMfa = await login('collaborator', 'manager2', 90, { mfaEnabled: false });
    await managerNoMfa.post(`/api/invites/${adminInvite.inviteToken}/accept`, undefined, 403);
    const okManager = await login('collaborator', 'manager3', 90);
    await okManager.post(`/api/invites/${adminInvite.inviteToken}/accept`);

    // Promotion checks the target; demotion is remediation.
    const role = (userId: string) => `/api/orgs/night-league/members/${userId}/role`;
    const target = await owner.call('PATCH', role(editor.userId), { body: { role: 'admin' }, status: 403 });
    expect(target).toMatchObject({ error: 'target_eligibility_unmet' });
    await okManager.call('PATCH', role(editor.userId), { body: { role: 'admin' }, status: 403 });
    await owner.call('PATCH', role(okManager.userId), { body: { role: 'editor' } });
    await owner.call('PATCH', role(okManager.userId), { body: { role: 'admin' } });
    await owner.call('PATCH', role(owner.userId), { body: { role: 'editor' }, status: 409 });
    const members = (await owner.get('/api/orgs/night-league')).members;
    expect(members.find((m: Json) => m.userId === okManager.userId).role).toBe('admin');
  });

  it('re-validates at approval and re-confirms every six months', async () => {
    const applicant = await login('applicant');
    const { request } = await applicant.post('/api/org-requests', await application(applicant), 201);
    // The applicant turns off MFA before review.
    await login('applicant', undefined, undefined, { mfaEnabled: false });
    const reviewer = await login('reviewer');
    const review = `/api/admin/org-requests/${request.id}/review`;
    const ineligible = await reviewer.post(review, { decision: 'approve' }, 409);
    expect(ineligible).toMatchObject({
      error: 'applicant_ineligible',
      eligibility: { unmet: [{ code: 'mfa_required' }] },
    });
    const owner = await login('applicant');
    await reviewer.post(review, { decision: 'approve' });

    // Account facts follow the six-month reconfirmation only (no extra 24-hour re-login), but the
    // server check linked to an application must be from the last 24 hours.
    const { verification: oldCheck } = await owner.post(
      '/api/auth/dev-guild-verify',
      { guildId: GUILD_ID },
      201,
    );
    clock += 2 * DAY;
    const staleGuild = await owner.post(
      '/api/org-requests',
      {
        ...(await application(owner)),
        proposedSlug: 'second-league',
        representative: { method: 'discord_guild', verificationId: oldCheck.id },
      },
      409,
    );
    expect(staleGuild.error).toBe('guild_verification_required');
    await owner.post(
      '/api/org-requests',
      { ...(await application(owner)), proposedSlug: 'second-league' },
      201,
    );

    await owner.post(`${MAIN}/publish`, { files: bundle() });

    // Six calendar months later the facts must be re-confirmed: writes stop, reads and remediation stay.
    // (The facts were confirmed on Jan 3; a new session keeps those facts.)
    clock = Date.UTC(2026, 6, 3);
    const staleOwner = await login('applicant', undefined, undefined, { verifiedDaysAgo: 181 });
    expect((await staleOwner.get('/api/auth/me')).discord).toMatchObject({
      verifiedAt: Date.UTC(2026, 0, 3),
      reconfirmBy: Date.UTC(2026, 6, 3),
    });
    const expired = await staleOwner.post(`${MAIN}/publish`, { files: bundle() }, 403);
    expect(expired.eligibility.unmet).toEqual([{ code: 'discord_reconfirm_expired' }]);
    await staleOwner.get('/api/orgs/night-league');
    await staleOwner.call('PATCH', `${MAIN}/settings`, { body: { isListed: false } });
    await staleOwner.call('PATCH', `${MAIN}/settings`, { body: { isListed: true }, status: 403 });

    // Re-confirming clears the user, but the representative check has lapsed too.
    const fresh = await login('applicant');
    const representative = await fresh.post(`${MAIN}/publish`, { files: bundle() }, 403);
    expect(representative).toMatchObject({
      error: 'org_representative_recheck_required',
      representative: { status: 'expired', method: 'discord_guild', guildId: GUILD_ID },
    });

    // Manual evidence waits for a reviewer.
    await fresh.post('/api/orgs/night-league/representative', {
      method: 'manual',
      evidence: 'Our server moved; see https://example.com/announcement',
    });
    const reviewer2 = await login('reviewer');
    const { rechecks } = await reviewer2.get('/api/admin/representative-rechecks');
    expect(rechecks).toMatchObject([{ org: { slug: 'night-league' }, ownerUsername: 'applicant' }]);
    expect(rechecks[0]).toMatchObject({ method: 'manual', submittedByOwner: true });
    await reviewer2.post(
      `/api/admin/organizations/${rechecks[0].org.id}/representative/review`,
      { decision: 'reject', feedback: 'Show the new server', submittedAt: rechecks[0].submittedAt },
    );
    // A fresh check of the approved server renews immediately.
    const { verification } = await fresh.post(
      '/api/auth/dev-guild-verify',
      { guildId: GUILD_ID },
      201,
    );
    const updated = await fresh.post('/api/orgs/night-league/representative', {
      method: 'discord_guild',
      verificationId: verification.id,
    });
    expect(updated).toMatchObject({
      outcome: 'verified',
      org: { representative: { status: 'verified', basis: 'owner', guildId: GUILD_ID } },
    });
    await fresh.post(`${MAIN}/publish`, { files: bundle({ 'changelog/v1.0.1.md': '- x\n' }), versionTag: 'v1.0.1' });
  });

  it('transfers ownership only to an eligible member, without a 24-hour re-login', async () => {
    const owner = await createOrg();
    const young = await joinAs(owner, 'admin', 'young-admin', 100);
    const veteran = await joinAs(owner, 'admin', 'veteran', 400);
    const transfer = '/api/orgs/night-league/transfer-ownership';
    await young.post(transfer, { userId: veteran.userId }, 403);
    const tooNew = await owner.post(transfer, { userId: young.userId }, 403);
    expect(tooNew.error).toBe('target_eligibility_unmet');
    expect(tooNew.eligibility.unmet[0]).toMatchObject({ code: 'account_too_new', requiredDays: 360 });
    const noMfa = await joinAs(owner, 'admin', 'no-mfa', 400);
    await login('collaborator', 'no-mfa', 400, { mfaEnabled: false });
    const noMfaTarget = await owner.post(transfer, { userId: noMfa.userId }, 403);
    expect(noMfaTarget.eligibility.unmet).toEqual([{ code: 'mfa_required' }]);

    // Facts confirmed a few days ago are fine: only the six-month reconfirmation applies.
    clock += 3 * DAY;
    await owner.post(transfer, { userId: veteran.userId });

    const members = (await veteran.get('/api/orgs/night-league')).members as Json[];
    expect(members.find((m) => m.userId === veteran.userId).role).toBe('owner');
    expect(members.find((m) => m.userId === owner.userId).role).toBe('admin');
    expect((await veteran.get('/api/orgs/night-league')).org.ownerUserId).toBe(veteran.userId);
    await owner.post(transfer, { userId: young.userId }, 403);
  });

  it('makes a new owner prove representation and keeps the approved server bound', async () => {
    const owner = await createPublishedRuleset();
    const veteran = await joinAs(owner, 'admin', 'veteran', 400);
    const rechecksPath = '/api/admin/representative-rechecks';
    // The old owner has pending evidence when ownership moves.
    await owner.post('/api/orgs/night-league/representative', {
      method: 'manual',
      evidence: 'Old owner evidence: https://example.com/old-owner',
    });
    const reviewer = await login('reviewer');
    const [pendingBefore] = (await reviewer.get(rechecksPath)).rechecks;
    expect(pendingBefore).toMatchObject({ method: 'manual', submittedByOwner: true });

    await owner.post('/api/orgs/night-league/transfer-ownership', { userId: veteran.userId });

    // The old proof and the pending evidence are gone, atomically with the transfer.
    expect((await reviewer.get(rechecksPath)).rechecks).toEqual([]);
    await reviewer.post(
      `/api/admin/organizations/${pendingBefore.org.id}/representative/review`,
      { decision: 'confirm', submittedAt: pendingBefore.submittedAt },
      404,
    );
    const blocked = await veteran.post(
      `${MAIN}/publish`,
      { files: bundle({ 'changelog/v1.0.1.md': '- x\n' }), versionTag: 'v1.0.1' },
      403,
    );
    expect(blocked).toMatchObject({
      error: 'org_representative_recheck_required',
      representative: { status: 'owner_changed', method: null, verifiedAt: null, guildId: GUILD_ID },
    });
    // The old owner can no longer act for the organization.
    await owner.post(
      '/api/orgs/night-league/representative',
      { method: 'manual', evidence: 'Old owner evidence: https://example.com/old-owner' },
      403,
    );

    // A fresh check of the approved server by the new owner renews automatically.
    const { verification } = await veteran.post('/api/auth/dev-guild-verify', { guildId: GUILD_ID, basis: 'administrator' }, 201);
    const renewed = await veteran.post('/api/orgs/night-league/representative', {
      method: 'discord_guild',
      verificationId: verification.id,
    });
    expect(renewed).toMatchObject({
      outcome: 'verified',
      org: { representative: { status: 'verified', basis: 'administrator', guildId: GUILD_ID, ownerChangedAt: null } },
    });
    await veteran.post(`${MAIN}/publish`, { files: bundle({ 'changelog/v1.0.1.md': '- x\n' }), versionTag: 'v1.0.1' });
  });

  it('renews automatically only for the approved server; other servers need a reviewer', async () => {
    const owner = await createOrg();
    const OTHER = '876543210987654321';
    let reviewer = await login('reviewer');
    const rechecksPath = '/api/admin/representative-rechecks';
    const repPath = '/api/orgs/night-league/representative';
    const check = async (client: Client, guildId: string) =>
      (await client.post('/api/auth/dev-guild-verify', { guildId, guildName: 'Elsewhere' }, 201))
        .verification.id as string;

    // An unrelated server the owner manages does not renew the verification.
    const other = await owner.post(repPath, { method: 'discord_guild', verificationId: await check(owner, OTHER) });
    expect(other).toMatchObject({
      outcome: 'pending_review',
      org: {
        representative: {
          status: 'verified',
          guildId: GUILD_ID,
          pendingReview: true,
          pendingMethod: 'discord_guild',
          pendingGuildId: OTHER,
        },
      },
    });
    let [item] = (await reviewer.get(rechecksPath)).rechecks;
    expect(item).toMatchObject({
      method: 'discord_guild',
      guild: { guildId: OTHER, basis: 'owner' },
      approvedGuild: { guildId: GUILD_ID },
      submittedByOwner: true,
    });
    const review = `/api/admin/organizations/${item.org.id}/representative/review`;
    // A review of an older submission is refused (no stale approvals).
    await reviewer.post(review, { decision: 'confirm', submittedAt: item.submittedAt - 1 }, 409);
    // Once the organization's six months lapse, the other server still cannot renew it alone.
    clock = addCalendarMonths(clock, 6);
    const owner2 = await login('applicant');
    reviewer = await login('reviewer');
    await owner2.post(repPath, { method: 'discord_guild', verificationId: await check(owner2, OTHER) });
    const lapsed = await owner2.get('/api/orgs/night-league');
    expect(lapsed.org.representative).toMatchObject({ status: 'expired', pendingGuildId: OTHER });
    [item] = (await reviewer.get(rechecksPath)).rechecks;
    await reviewer.post(review, { decision: 'confirm', submittedAt: item.submittedAt });
    const switched = (await owner2.get('/api/orgs/night-league')).org.representative;
    expect(switched).toMatchObject({ status: 'verified', method: 'discord_guild', guildId: OTHER, pendingReview: false });

    // The newly approved server now renews automatically; the old one no longer does.
    const old = await owner2.post(repPath, { method: 'discord_guild', verificationId: await check(owner2, GUILD_ID) });
    expect(old.outcome).toBe('pending_review');
    const same = await owner2.post(repPath, { method: 'discord_guild', verificationId: await check(owner2, OTHER) });
    expect(same).toMatchObject({ outcome: 'verified', org: { representative: { pendingReview: false } } });
  });

  it('sends any server check of a manually verified organization to a reviewer', async () => {
    const applicant = await login('applicant');
    const { request } = await applicant.post(
      '/api/org-requests',
      await application(applicant, {
        representative: { method: 'manual', evidence: 'We run on Matrix; see https://example.com/about' },
      }),
      201,
    );
    const reviewer = await login('reviewer');
    await reviewer.post(`/api/admin/org-requests/${request.id}/review`, { decision: 'approve' });
    const org = (await applicant.get('/api/orgs/night-league')).org;
    expect(org.representative).toMatchObject({ status: 'verified', method: 'manual', guildId: null });

    const { verification } = await applicant.post('/api/auth/dev-guild-verify', { guildId: GUILD_ID }, 201);
    const result = await applicant.post('/api/orgs/night-league/representative', {
      method: 'discord_guild',
      verificationId: verification.id,
    });
    expect(result).toMatchObject({
      outcome: 'pending_review',
      org: { representative: { method: 'manual', guildId: null, pendingGuildId: GUILD_ID } },
    });
    // Legacy organizations (no verification, no approved server) behave the same way.
    sqlite
      .prepare(
        `UPDATE organizations SET representative_method = NULL, representative_verified_at = NULL,
           representative_verified_user_id = NULL`,
      )
      .run();
    const legacy = await applicant.post('/api/orgs/night-league/representative', {
      method: 'discord_guild',
      verificationId: verification.id,
    });
    expect(legacy).toMatchObject({ outcome: 'pending_review', org: { representative: { status: 'missing' } } });
    // A server check older than 24 hours cannot be linked.
    clock += 2 * DAY;
    const stale = await applicant.post(
      '/api/orgs/night-league/representative',
      { method: 'discord_guild', verificationId: verification.id },
      409,
    );
    expect(stale.error).toBe('guild_verification_required');
  });
});
