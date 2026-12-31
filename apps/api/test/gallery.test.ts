import { readFileSync } from 'node:fs';
import { type BalancingFileMap, createStarterWorkspace } from '@rbd/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { serviceContext } from '../src/github/sync.js';
import type { AppDeps, Env } from '../src/types.js';
import { evaluateWatchlist, sweepWatchlists } from '../src/watch.js';
import { createD1, createR2 } from './mocks.js';

type Json = any;
const HOUR = 60 * 60_000;
const DISCORD_URL = `https://discord.com/api/webhooks/123456789012345678/${'a'.repeat(68)}`;
const GENERIC_URL = 'https://hooks.example.com/rbd';
const PIXEL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

let clock: number;
let env: Env;
let deps: AppDeps;
let app: ReturnType<typeof createApp>;
let sqlite: ReturnType<typeof createD1>['sqlite'];
let sent: Array<{ url: string; body: Json }>;

const row = (sql: string, ...params: string[]) => sqlite.prepare(sql).get(...params) as Json;

class Client {
  readonly cookies = new Map<string, string>();
  userId = '';
  constructor(readonly bearer?: string) {}

  async raw(method: string, path: string, body?: unknown): Promise<Response> {
    const response = await app.fetch(
      new Request(`http://localhost${path}`, {
        method,
        headers: {
          ...(body !== undefined && { 'Content-Type': 'application/json' }),
          ...(this.bearer && { Authorization: `Bearer ${this.bearer}` }),
          Cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; '),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      }),
      env,
    );
    for (const cookie of response.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(cookie)!;
      this.cookies.set(name!, value!);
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
  put = (path: string, body: unknown, status?: number) => this.call('PUT', path, body, status);
  patch = (path: string, body: unknown, status?: number) => this.call('PATCH', path, body, status);
  delete = (path: string, status?: number) => this.call('DELETE', path, undefined, status);
}

async function login(username: string, persona = 'applicant') {
  const client = new Client();
  client.userId = (await client.post('/api/auth/dev-login', { persona, username })).user.id;
  return client;
}

const MAIN = '/api/orgs/night-league/rulesets/main';
const LISTS = '/api/watch/lists';
const RULESET = { type: 'ruleset', orgSlug: 'night-league', rulesetSlug: 'main' };

const survivor = (perk: string, playerLabel?: string) => ({
  perks: [perk, null, null, null],
  addons: [null, null],
  ...(playerLabel && { playerLabel }),
});
const solo = (perk: string, playerLabel?: string) => ({ mode: 'solo_survivor', survivor: survivor(perk, playerLabel) });
const nurse = { killerSlug: 'the_nurse', perks: ['corrupt_intervention', null, null, null], addons: [null, null] };
const killer = { mode: 'solo_killer', killer: nurse };

const SETTINGS = {
  teamName: null,
  logo: null,
  introduction: null,
  websiteUrl: null,
  discordUrl: null,
  showPlayerNames: false,
  showDates: false,
  violationDisplay: 'warn',
};

let organizer: Client;
let player: Client;
let list: string;
const visitor = new Client();

function files(banned: string[]): BalancingFileMap {
  const { 'changelog/v0.1.0.md': _draft, ...workspace } = createStarterWorkspace({ slug: 'main', name: 'Main Rules' });
  return { ...workspace, 'general.yaml': `survivor:\n  perks:\n    blacklist: [${banned.join(', ')}]\n` };
}

async function publishRules(versionTag: string, banned: string[]) {
  const body = { files: files(banned), versionTag };
  const { review, diagnostics } = await organizer.post(`${MAIN}/preview`, body);
  expect(review, JSON.stringify(diagnostics)).not.toBeNull();
  await organizer.post(`${MAIN}/publish`, { ...body, acknowledgeNewlyAllowed: review.acknowledgement.token ?? undefined });
}

beforeEach(async () => {
  clock = Date.UTC(2026, 0, 1);
  const d1 = createD1();
  sqlite = d1.sqlite;
  sent = [];
  env = {
    DB: d1.DB,
    STORAGE: createR2().STORAGE,
    APP_ENV: 'development',
    DEV_AUTH_BYPASS: 'true',
    SESSION_SECRET: 'test-session-secret-of-32-characters-or-more',
    TURNSTILE_SITE_KEY: 'site-key',
  };
  deps = {
    now: () => clock,
    turnstileVerifier: async () => true,
    fetch: async (url, init = {}) => {
      sent.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(null, { status: 204 });
    },
  };
  app = createApp(deps);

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
  await (await login('rev', 'reviewer')).post(`/api/admin/org-requests/${request.id}/review`, { decision: 'approve' });
  await publishRules('v1', []);
  player = await login('player');
  list = (await player.post(LISTS, { name: 'SECRET-LIST', target: RULESET }, 201)).watchlist.id;
});

const addBuild = async (title: string, build: unknown, extra: Record<string, unknown> = {}): Promise<Json> =>
  (await player.post(`${LISTS}/${list}/builds`, { title, build, ...extra }, 201)).builds[0];
const sheetOf = (build: Json, extra: Record<string, unknown> = {}) => ({
  buildId: build.id,
  revision: build.revision,
  ...extra,
});
const put = (body: Record<string, unknown>, status?: number, client = player) =>
  client.put(`${LISTS}/${list}/gallery`, { expectedRevision: 0, settings: SETTINGS, ...body }, status);
const view = (id: string, status?: number) => visitor.get(`/api/public/galleries/${id}`, status);
const edit = async (build: Json, changes: Record<string, unknown>) =>
  (await player.patch(`${LISTS}/${list}/builds/${build.id}`, { expectedRevision: build.revision, ...changes })).build;

describe('publishing', () => {
  it('shows only the chosen fields of the chosen builds to anyone with the link', async () => {
    const build = await addBuild('Runner', solo('dead_hard', 'SECRET-PLAYER'), {
      note: 'SECRET-NOTE',
      externalUrl: 'https://example.com/SECRET-URL',
    });
    await addBuild('SECRET-BUILD', killer);
    const { gallery } = await put({ sheets: [sheetOf(build)] });
    expect(gallery.path).toBe(`/gallery/${gallery.id}`);
    expect(gallery.id.length).toBeGreaterThanOrEqual(22);

    const response = await visitor.raw('GET', `/api/public/galleries/${gallery.id}`);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('X-Robots-Tag')).toContain('noindex');
    const text = await response.text();
    expect(text).not.toMatch(/SECRET|player|revision/i);
    for (const id of [list, build.id, player.userId]) expect(text).not.toContain(id);
    const body = JSON.parse(text);
    expect(body.ruleset).toMatchObject({ orgName: 'Night League', path: '/rules/night-league/main', versionLabel: 'v1' });
    expect(body.gallery).toMatchObject({ teamName: null, publisherType: 'anonymous', updatedAt: null });
    expect(body.sheets).toEqual([
      {
        id: expect.any(String),
        title: 'Runner',
        description: null,
        build: {
          mode: 'solo_survivor',
          againstKillerSlug: null,
          survivor: { perks: ['dead_hard', null, null, null], item: null, addons: [null, null], offering: null },
        },
        status: 'valid',
        violationCount: 0,
        violations: [],
        dates: null,
      },
    ]);
  });

  it('shows the name of the publisher, player names and dates when asked to', async () => {
    const build = await addBuild('Runner', solo('dead_hard', 'Meg'));
    const settings = {
      ...SETTINGS,
      teamName: ' Fog Squad ',
      showPlayerNames: true,
      showDates: true,
    };
    const { preview } = await player.post(`${LISTS}/${list}/gallery/preview`, { settings, sheets: [sheetOf(build)] });
    expect(row('SELECT COUNT(*) AS n FROM watch_galleries').n).toBe(0);
    const { gallery } = await put({ settings, sheets: [sheetOf(build)] });
    const shown = await view(gallery.id);
    expect(shown.gallery).toMatchObject({ teamName: 'Fog Squad', publisherType: 'unverified', updatedAt: clock });
    expect(shown.sheets[0].build.survivor.playerLabel).toBe('Meg');
    expect(shown.sheets[0].dates).toEqual({ publishedAt: clock, updatedAt: clock, checkedAt: clock });
    // The preview is what visitors get, apart from the addresses that did not exist yet.
    const withoutIds = ({ gallery: { id: _, ...profile }, sheets, ...rest }: Json) => ({
      ...rest,
      profile,
      sheets: sheets.map(({ id: _id, ...sheet }: Json) => sheet),
    });
    expect(withoutIds(shown)).toEqual(withoutIds(preview));
  });

  it('takes settings that still have a grouping, and forgets it', async () => {
    const build = await addBuild('Runner', solo('lithe'));
    const old = { ...SETTINGS, defaultGroup: 'side' };
    const { gallery } = await put({ sheets: [sheetOf(build)] });
    sqlite.prepare('UPDATE watch_galleries SET settings_json = ?').run(JSON.stringify(old));
    expect((await view(gallery.id)).gallery).not.toHaveProperty('defaultGroup');
    const loaded = (await player.get(`${LISTS}/${list}`)).gallery;
    const again = await put({ sheets: [sheetOf(build)], settings: { ...loaded.settings, defaultGroup: 'side' }, expectedRevision: loaded.revision });
    expect(again.gallery.settings).toEqual(SETTINGS);
  });

  it('refuses unsafe links, and every logo', async () => {
    const sheets = [sheetOf(await addBuild('Runner', solo('dead_hard')))];
    for (const settings of [
      { websiteUrl: 'http://example.com' },
      { websiteUrl: 'javascript:alert(1)' },
      { discordUrl: 'https://discord.gg.example.com/fog' },
      { discordUrl: 'https://example.com/invite/fog' },
      { logo: PIXEL },
    ]) {
      expect((await put({ settings: { ...SETTINGS, ...settings }, sheets }, 400)).error).toBe('invalid_request');
    }
  });

  it('refuses temporary events', async () => {
    const { event } = await player.post('/api/events', { files: files([]), durationDays: 3 }, 201);
    list = (await player.post(LISTS, { name: 'Event', target: { type: 'ephemeral_ruleset', id: event.id } }, 201)).watchlist.id;
    const build = await addBuild('Runner', solo('dead_hard'));
    expect((await put({ sheets: [sheetOf(build)] }, 409)).error).toBe('gallery_unsupported');
  });

  it('is for owners and managers only', async () => {
    const build = await addBuild('Runner', solo('dead_hard'));
    const { inviteToken } = await player.post(`${LISTS}/${list}/invites`, {}, 201);
    const editor = await login('editor');
    await editor.post(`/api/watch/invites/${inviteToken}/accept`);
    await put({ sheets: [sheetOf(build)] }, 403, editor);
    await editor.post(`${LISTS}/${list}/gallery/preview`, { settings: SETTINGS, sheets: [sheetOf(build)] }, 403);
    await put({ sheets: [sheetOf(build)] }, 404, await login('stranger'));
    await put({ sheets: [sheetOf(build)] }, 401, visitor);
    await put({ sheets: [sheetOf(build)] });
    await editor.delete(`${LISTS}/${list}/gallery`, 403);
    expect((await editor.get(`${LISTS}/${list}`)).gallery.isPublished).toBe(true);
  });

  it('lets an organization manager publish', async () => {
    const own = (await organizer.post(LISTS, { name: 'Org', orgSlug: 'night-league', target: RULESET }, 201)).watchlist.id;
    const { builds } = await organizer.post(`${LISTS}/${own}/builds`, { title: 'Nurse', build: killer }, 201);
    const body = { expectedRevision: 0, settings: SETTINGS, sheets: [sheetOf(builds[0])] };
    const { gallery } = await organizer.put(`${LISTS}/${own}/gallery`, body);
    expect((await view(gallery.id)).sheets).toHaveLength(1);
    sqlite.prepare("UPDATE organizations SET suspended_at = 1 WHERE slug = 'night-league'").run();
    await view(gallery.id, 404);
  });

  it('names its watchlist to those who may manage it, and to nobody else', async () => {
    const watchlistOf = async (client: Client, id: string) => (await client.get(`/api/watch/galleries/${id}`)).watchlistId;
    const build = await addBuild('Runner', solo('lithe'));
    const { inviteToken } = await player.post(`${LISTS}/${list}/invites`, {}, 201);
    const editor = await login('editor');
    await editor.post(`/api/watch/invites/${inviteToken}/accept`);
    const { gallery } = await put({ sheets: [sheetOf(build)] });
    expect(await watchlistOf(player, gallery.id)).toBe(list);
    // No difference between a gallery of others and none at all.
    for (const client of [editor, organizer]) expect(await watchlistOf(client, gallery.id)).toBeNull();
    expect(await watchlistOf(player, 'missing')).toBeNull();
    await visitor.get(`/api/watch/galleries/${gallery.id}`, 401);

    const own = (await organizer.post(LISTS, { name: 'Org', orgSlug: 'night-league', target: RULESET }, 201)).watchlist.id;
    const { builds } = await organizer.post(`${LISTS}/${own}/builds`, { title: 'Nurse', build: killer }, 201);
    const publication = { expectedRevision: 0, settings: SETTINGS, sheets: [sheetOf(builds[0])] };
    const shared = (await organizer.put(`${LISTS}/${own}/gallery`, publication)).gallery.id;
    // Somebody from outside the organization who edits this one list.
    const guest = await organizer.post(`${LISTS}/${own}/invites`, {}, 201);
    await editor.post(`/api/watch/invites/${guest.inviteToken}/accept`);
    expect((await editor.get(`${LISTS}/${own}`)).watchlist.canManage).toBe(false);
    expect(await watchlistOf(organizer, shared)).toBe(own);
    for (const client of [editor, player]) expect(await watchlistOf(client, shared)).toBeNull();
    // Members of the organization who only edit do not manage it either.
    const addMember = (role: string) =>
      sqlite
        .prepare("INSERT OR REPLACE INTO org_members (org_id, user_id, role, joined_at) SELECT id, ?, ?, 0 FROM organizations WHERE slug = 'night-league'")
        .run(player.userId, role);
    addMember('editor');
    expect(await watchlistOf(player, shared)).toBeNull();
    addMember('admin');
    expect(await watchlistOf(player, shared)).toBe(own);
  });

  it('publishes an unlisted ruleset, and tells the manager that it is one', async () => {
    const build = await addBuild('Runner', solo('dead_hard'));
    expect((await player.get(`${LISTS}/${list}`)).target.isUnlisted).toBe(false);
    sqlite.prepare('UPDATE rulesets SET is_listed = 0').run();
    const details = await put({ sheets: [sheetOf(build)] });
    expect(details.target.isUnlisted).toBe(true);
    expect((await view(details.gallery.id)).ruleset.path).toBe('/rules/night-league/main');
  });
});

describe('what a publisher may show', () => {
  const PROFILE = { introduction: 'SECRET-INTRO', websiteUrl: 'https://example.com/SECRET', discordUrl: 'https://discord.gg/SECRET' };
  const store = (settings: Json) => sqlite.prepare('UPDATE watch_galleries SET settings_json = ?').run(JSON.stringify({ ...SETTINGS, ...settings }));
  const describeSheets = (description: string) => sqlite.prepare('UPDATE watch_gallery_sheets SET description = ?').run(description);
  /** From here on the organizer's own list is used. */
  const asOrganization = async () => {
    list = (await organizer.post(LISTS, { name: 'Org', orgSlug: 'night-league', target: RULESET }, 201)).watchlist.id;
    const { builds } = await organizer.post(`${LISTS}/${list}/builds`, { title: 'Nurse', build: killer }, 201);
    return builds[0];
  };

  it('is only a short name for a person, in the preview as well', async () => {
    const build = await addBuild('Runner', solo('lithe'));
    const refused = async (body: Json, fields: string[]) => {
      const content = { settings: SETTINGS, sheets: [sheetOf(build)], ...body };
      const preview = await player.post(`${LISTS}/${list}/gallery/preview`, content, 400);
      for (const answer of [preview, await put(content, 400)]) expect(answer).toMatchObject({ error: 'gallery_field_not_allowed', fields });
    };
    for (const [field, value] of Object.entries(PROFILE)) await refused({ settings: { ...SETTINGS, [field]: value } }, [field]);
    await refused({ sheets: [sheetOf(build, { description: 'Fast' })] }, ['description']);
    for (const teamName of ['x'.repeat(41), 'Fog\nSquad', 'Fog\u202eSquad', 'https://a.test', 'www.a.test', 'ｄｉｓｃｏｒｄ．ｇｇ／ｆｏｇ', '\u200b\u3164', '😀'.repeat(41)]) {
      await refused({ settings: { ...SETTINGS, teamName } }, ['teamName']);
    }
    expect(row('SELECT COUNT(*) AS n FROM watch_galleries').n).toBe(0);
    for (const [revision, teamName] of ['😀'.repeat(40), 'チーム霧 / Fog.gg', 'Night League'].entries()) {
      const { gallery } = await put({ expectedRevision: revision, settings: { ...SETTINGS, teamName }, sheets: [sheetOf(build)] });
      // Also with the name of the organizer: nobody has verified it.
      expect((await view(gallery.id)).gallery).toMatchObject({ teamName, publisherType: 'unverified' });
    }
  });

  it('is everything but a logo or another name for an organization', async () => {
    const build = await asOrganization();
    const publish = (settings: Json, revision: number, status?: number) =>
      put({ expectedRevision: revision, settings: { ...SETTINGS, ...settings }, sheets: [sheetOf(build, { description: 'Fast' })] }, status, organizer);
    for (const teamName of ['Fog', 'night league']) expect((await publish({ teamName }, 0, 400)).fields).toEqual(['teamName']);
    await publish({ logo: PIXEL }, 0, 400);

    const anonymous = await publish(PROFILE, 0);
    expect(anonymous.gallery).toMatchObject({ publisherType: 'anonymous', withheld: [] });
    const { id } = anonymous.gallery;
    expect(await view(id)).toMatchObject({
      gallery: { ...PROFILE, teamName: null, publisherType: 'anonymous', logo: null },
      sheets: [{ description: 'Fast' }],
    });
    await publish({ teamName: 'Night League' }, 1);
    expect((await view(id)).gallery).toMatchObject({ teamName: 'Night League', publisherType: 'organization' });
  });

  it('holds for what a person published before, without changing what is stored', async () => {
    const build = await addBuild('Runner', solo('lithe'));
    const { gallery } = await put({ settings: { ...SETTINGS, showDates: true }, sheets: [sheetOf(build)] });
    store({ ...PROFILE, teamName: 'SECRET '.repeat(7), logo: PIXEL, showDates: true });
    describeSheets('SECRET-TEXT');
    const stored = row('SELECT settings_json FROM watch_galleries');

    const shown = await view(gallery.id);
    expect(JSON.stringify(shown)).not.toMatch(/SECRET|data:image/);
    expect(shown.gallery).toMatchObject({ teamName: null, publisherType: 'anonymous', logo: null, introduction: null, websiteUrl: null, discordUrl: null });
    expect(shown.sheets).toMatchObject([{ title: 'Runner', description: null }]);
    const loaded = (await player.get(`${LISTS}/${list}`)).gallery;
    expect(JSON.stringify(loaded)).not.toMatch(/SECRET|data:image/);
    expect(loaded.withheld).toEqual(['teamName', 'logo', 'introduction', 'websiteUrl', 'discordUrl', 'description']);
    expect(row('SELECT settings_json FROM watch_galleries')).toEqual(stored);

    // What was loaded can be published as it is. Visitors see no change, so the sheet has no newer date.
    const publishedAt = clock;
    clock += HOUR;
    const again = await put({ expectedRevision: 1, settings: loaded.settings, sheets: [sheetOf(build)] });
    expect(again.gallery.withheld).toEqual([]);
    expect((await view(gallery.id)).sheets[0].dates.updatedAt).toBe(publishedAt);
    expect(JSON.stringify([row('SELECT settings_json FROM watch_galleries'), row('SELECT description FROM watch_gallery_sheets')])).not.toContain('SECRET');
  });

  it('keeps a short name that a person already had', async () => {
    const { gallery } = await put({ sheets: [sheetOf(await addBuild('Runner', solo('lithe')))] });
    store({ ...PROFILE, teamName: 'Fog Squad' });
    expect((await view(gallery.id)).gallery).toMatchObject({ teamName: 'Fog Squad', publisherType: 'unverified', introduction: null });
    expect((await player.get(`${LISTS}/${list}`)).gallery.withheld).toEqual(['introduction', 'websiteUrl', 'discordUrl']);
  });

  it('takes only the logo from an organization, for good with the next publication', async () => {
    const build = await asOrganization();
    const { gallery } = await put({ sheets: [sheetOf(build, { description: 'Fast' })] }, 200, organizer);
    store({ ...PROFILE, teamName: 'Night League', logo: PIXEL });
    const expected = { gallery: { ...PROFILE, teamName: 'Night League', publisherType: 'organization', logo: null }, sheets: [{ description: 'Fast' }] };
    expect(await view(gallery.id)).toMatchObject(expected);
    const loaded = (await organizer.get(`${LISTS}/${list}`)).gallery;
    expect(loaded.withheld).toEqual(['logo']);
    expect(row('SELECT settings_json AS s FROM watch_galleries').s).toContain(PIXEL);
    const sheets = [sheetOf(build, { description: loaded.sheets[0].description })];
    await put({ expectedRevision: 1, settings: loaded.settings, sheets }, 200, organizer);
    expect(row('SELECT settings_json AS s FROM watch_galleries').s).not.toContain('data:image');
    expect(await view(gallery.id)).toMatchObject(expected);
  });

  it('refuses the same in the preview of an organization, whose registered name can be long', async () => {
    const build = await asOrganization();
    const preview = (settings: Json, status?: number) =>
      organizer.post(`${LISTS}/${list}/gallery/preview`, { settings: { ...SETTINGS, ...settings }, sheets: [sheetOf(build)] }, status);
    expect(await preview({ teamName: 'Fog' }, 400)).toMatchObject({ error: 'gallery_field_not_allowed', fields: ['teamName'] });
    expect((await preview({ logo: PIXEL }, 400)).error).toBe('invalid_request');
    // As long as an application allows.
    const teamName = 'Night League '.repeat(8).slice(0, 100);
    sqlite.prepare('UPDATE organizations SET name = ?').run(teamName);
    expect((await preview({ teamName })).preview.gallery).toMatchObject({ teamName, publisherType: 'organization' });
    const { gallery } = await put({ settings: { ...SETTINGS, teamName }, sheets: [sheetOf(build)] }, 200, organizer);
    expect((await view(gallery.id)).gallery.teamName).toBe(teamName);
  });

  it('needs a current representative check of an organization to publish, and for nothing else', async () => {
    const own = await addBuild('Runner', solo('lithe'));
    const personal = list;
    const build = await asOrganization();
    const verified = row('SELECT * FROM organizations');
    const change = (sql: string) => sqlite.prepare(`UPDATE organizations SET ${sql}`).run();
    const restore = () =>
      sqlite
        .prepare('UPDATE organizations SET representative_method = ?, representative_verified_at = ?, representative_verified_user_id = ?')
        .run(verified.representative_method, verified.representative_verified_at, verified.representative_verified_user_id);
    const statusOf = async (client: Client) => (await client.get(`${LISTS}/${list}`)).watchlist.representativeStatus;
    const LAPSES = {
      missing: 'representative_method = NULL, representative_verified_at = NULL, representative_verified_user_id = NULL',
      expired: 'representative_verified_at = 1',
      owner_changed: `representative_verified_user_id = '${player.userId}'`,
    };
    const refused = async (body: Json) => {
      for (const [status, sql] of Object.entries(LAPSES)) {
        change(sql);
        expect(await put(body, 403, organizer)).toMatchObject({ error: 'org_representative_recheck_required', representative: { status } });
        expect(await statusOf(organizer)).toBe(status);
        restore();
      }
    };
    await refused({ sheets: [sheetOf(build)] });
    expect(row('SELECT COUNT(*) AS n FROM watch_galleries').n).toBe(0);
    const { gallery } = await put({ settings: { ...SETTINGS, teamName: 'Night League' }, sheets: [sheetOf(build)] }, 200, organizer);
    await refused({ expectedRevision: 1, sheets: [sheetOf(build)] });

    change(LAPSES.expired);
    expect((await view(gallery.id)).gallery.publisherType).toBe('organization');
    await organizer.post(`${LISTS}/${list}/gallery/preview`, { settings: SETTINGS, sheets: [sheetOf(build)] });
    await organizer.post(`${LISTS}/${list}/builds`, { title: 'Another', build: killer }, 201);
    await organizer.patch(`${LISTS}/${list}`, { name: 'Renamed' });
    // Whoever only edits does not learn about it.
    const { inviteToken } = await organizer.post(`${LISTS}/${list}/invites`, {}, 201);
    await player.post(`/api/watch/invites/${inviteToken}/accept`);
    expect(await statusOf(player)).toBeNull();
    expect((await organizer.delete(`${LISTS}/${list}/gallery`)).gallery.isPublished).toBe(false);
    // A person publishes for themselves, also by the rules of this organization.
    list = personal;
    await put({ sheets: [sheetOf(own)] });
    expect(await statusOf(player)).toBeNull();
  });

  it('never names an organization that was anonymous or had another name', async () => {
    const build = await asOrganization();
    const { gallery } = await put({ sheets: [sheetOf(build)] }, 200, organizer);
    describeSheets('Fast');
    for (const [teamName, withheld] of [[null, []], ['Fog', ['teamName']]] as const) {
      store({ ...PROFILE, teamName });
      const shown = await view(gallery.id);
      expect(shown.gallery).toMatchObject({ ...PROFILE, teamName: null, publisherType: 'anonymous' });
      expect(shown.sheets[0].description).toBe('Fast');
      expect((await organizer.get(`${LISTS}/${list}`)).gallery).toMatchObject({ settings: { teamName: null }, withheld });
    }
  });
});

describe('the published copy', () => {
  it('changes only when it is published again', async () => {
    const build = await addBuild('Runner', solo('dead_hard'));
    const other = await addBuild('Nurse', killer);
    const first = await put({ sheets: [sheetOf(build), sheetOf(other)] });
    const id = first.gallery.id;
    clock += HOUR;
    const edited = await edit(build, { title: 'Healer', build: solo('kindred') });
    expect((await view(id)).sheets.map(({ title }: Json) => title)).toEqual(['Runner', 'Nurse']);

    // Keeping the old copy while something else changes.
    const kept = await put({
      expectedRevision: 1,
      settings: { ...SETTINGS, teamName: 'Fog' },
      sheets: [sheetOf(build), sheetOf(other)],
    });
    expect(kept.gallery.sheets[0]).toMatchObject({ title: 'Runner', revision: 1 });

    const updated = await put({ expectedRevision: 2, sheets: [sheetOf(edited)] });
    expect(updated.gallery.id).toBe(id);
    const { sheets } = await view(id);
    expect(sheets).toHaveLength(1);
    expect(sheets[0]).toMatchObject({ title: 'Healer', build: { survivor: { perks: ['kindred', null, null, null] } } });
  });

  it('is not replaced by somebody who reviewed something else', async () => {
    const build = await addBuild('Runner', solo('dead_hard'));
    await put({ sheets: [sheetOf(build)] });
    expect((await put({ sheets: [sheetOf(build)] }, 409)).error).toBe('gallery_changed');
    const edited = await edit(build, { title: 'Two' });
    await edit(edited, { title: 'Three' });
    // Neither what is published nor what is there now.
    expect((await put({ expectedRevision: 1, sheets: [sheetOf(edited)] }, 409)).error).toBe('gallery_changed');
  });

  it('rolls back when a build is edited or deleted while it is published', async () => {
    const build = await addBuild('Runner', solo('dead_hard'));
    const batch = env.DB.batch.bind(env.DB);
    for (const change of ['UPDATE watchlist_builds SET revision = 9', 'DELETE FROM watchlist_builds']) {
      sqlite.prepare('UPDATE watchlist_builds SET revision = 1').run();
      env.DB.batch = (async (statements: any) => {
        sqlite.prepare(change).run();
        env.DB.batch = batch;
        return batch(statements);
      }) as typeof env.DB.batch;
      expect((await put({ sheets: [sheetOf(build)] }, 409)).error).toBe('gallery_changed');
      expect(row('SELECT COUNT(*) AS n FROM watch_galleries').n).toBe(0);
    }
  });

  it('goes when its build is deleted, also by a sync', async () => {
    const mine = await addBuild('Runner', solo('dead_hard'));
    const { token } = await player.post(`${LISTS}/${list}/tokens`, { name: 'Bot', access: 'sync' }, 201);
    const service = new Client(token);
    const sync = (builds: unknown[]) => service.put(`/api/watch/v1/lists/${list}/builds`, { builds });
    const synced = (externalId: string, perk: string) => ({ externalId, title: externalId, build: solo(perk) });
    const { builds } = await sync([synced('a', 'bond'), synced('b', 'bond')]);
    const { gallery } = await put({ sheets: builds.map((build: Json) => sheetOf(build)) });
    const titles = async () => (await view(gallery.id)).sheets.map(({ title }: Json) => title);

    await sync([synced('a', 'kindred'), synced('c', 'bond')]);
    expect(await titles()).toEqual(['Runner', 'a']);
    expect((await view(gallery.id)).sheets[1].build.survivor.perks[0]).toBe('bond');
    // A build that comes back is a new one.
    await sync([synced('a', 'kindred'), synced('b', 'bond')]);
    expect(await titles()).toEqual(['Runner', 'a']);
    await player.delete(`${LISTS}/${list}/builds/${mine.id}?expectedRevision=1`);
    expect(await titles()).toEqual(['a']);
  });

  it('is checked again when the rules change while it is published', async () => {
    const build = await addBuild('Runner', solo('dead_hard'));
    const batch = env.DB.batch.bind(env.DB);
    env.DB.batch = (async (statements: any) => {
      env.DB.batch = batch;
      await publishRules('v2', ['dead_hard']);
      return batch(statements);
    }) as typeof env.DB.batch;
    const { gallery } = await put({ sheets: [sheetOf(build)] });
    expect(gallery.sheets[0]).toMatchObject({ status: 'invalid' });
    expect(await view(gallery.id)).toMatchObject({
      ruleset: { versionLabel: 'v2' },
      sheets: [{ status: 'invalid', violationCount: 1 }],
    });
  });

  it('is gone for good with its watchlist or the account', async () => {
    const build = await addBuild('Runner', solo('dead_hard'));
    const first = (await put({ sheets: [sheetOf(build)] })).gallery.id;
    await player.delete(`${LISTS}/${list}`);
    expect(await view(first, 404)).toEqual(await view('unknown', 404));

    list = (await player.post(LISTS, { name: 'Again', target: RULESET }, 201)).watchlist.id;
    const second = (await put({ sheets: [sheetOf(await addBuild('Runner', solo('dead_hard')))] })).gallery.id;
    expect(second).not.toBe(first);
    await player.call('DELETE', '/api/auth/me', { username: 'player' });
    await view(second, 404);
    expect(row('SELECT (SELECT COUNT(*) FROM watch_galleries) + (SELECT COUNT(*) FROM watch_gallery_sheets) AS n').n).toBe(0);
  });

  it('can be viewed any number of times without a write', async () => {
    const { gallery } = await put({ sheets: [sheetOf(await addBuild('Runner', solo('dead_hard')))] });
    const changes = () => row('SELECT total_changes() AS n').n;
    const before = changes();
    for (let i = 0; i < 130; i += 1) await view(gallery.id);
    expect(changes()).toBe(before);
  });

  it('is withdrawn and opened again at the same address', async () => {
    const build = await addBuild('Runner', solo('dead_hard'));
    const { gallery } = await put({ sheets: [sheetOf(build)] });
    const withdrawn = await player.delete(`${LISTS}/${list}/gallery`);
    expect(withdrawn.gallery).toMatchObject({ isPublished: false, revision: 2 });
    const gone = await view(gallery.id, 404);
    expect(gone).toEqual(await view('unknown', 404));
    expect((await put({ expectedRevision: 2, sheets: [sheetOf(build)] })).gallery.id).toBe(gallery.id);
    await view(gallery.id);
  });
});

describe('sheets that end with their builds', () => {
  const synced = (externalId: string, perk = 'bond') => ({
    externalId,
    title: externalId.toUpperCase(),
    build: solo(perk, 'SECRET-PLAYER'),
    note: 'SECRET-NOTE',
    externalUrl: `https://example.com/${externalId}`,
  });
  const ended = async () => (await player.get(`${LISTS}/${list}`)).gallery.endedSheets;
  const told = () => sent.filter(({ url, body }) => url === GENERIC_URL && body.event === 'gallery_sheets_removed').map(({ body }) => body);
  let service: Client;
  let gallery: Json;
  let builds: Json[];
  const sync = (items: unknown[], more: Json = {}, status?: number) =>
    service.put(`/api/watch/v1/lists/${list}/builds`, { builds: items, ...more }, status);

  beforeEach(async () => {
    const { token } = await player.post(`${LISTS}/${list}/tokens`, { name: 'SECRET-TOKEN', access: 'sync' }, 201);
    service = new Client(token);
    builds = (await sync([synced('a'), synced('b'), synced('c')])).builds;
    ({ gallery } = await put({ sheets: builds.slice(0, 2).map((build) => sheetOf(build)) }));
    await player.post(`${LISTS}/${list}/webhooks`, { kind: 'generic', url: GENERIC_URL }, 201);
    await player.post(`${LISTS}/${list}/webhooks`, { kind: 'discord', url: DISCORD_URL }, 201);
  });

  it('are counted and announced when a sync leaves builds out', async () => {
    const { changes } = await sync([synced('a', 'kindred')]);
    // "c" was never published.
    expect(changes).toEqual({ created: 0, updated: 1, deleted: 2, unchanged: 0, endedSheets: 1 });
    expect(await ended()).toBe(1);
    expect(told()).toEqual([
      expect.objectContaining({
        regressions: [],
        resolved: [],
        totals: { builds: 1, invalid: 0 },
        removedSheets: [
          {
            id: builds[1]!.id,
            title: 'B',
            externalId: 'b',
            externalUrl: 'https://example.com/b',
            url: `http://localhost/watch/${list}?tab=gallery`,
          },
        ],
      }),
    ]);
    // `gallery` has another shape, and belongs to the events about violations.
    expect(told()[0]).not.toHaveProperty('gallery');
    const embed = sent.find(({ url }) => url === DISCORD_URL)!.body.embeds[0];
    expect(embed.title).toBe('1 published sheet removed');
    expect(embed.description).toContain('**B**');
    expect(JSON.stringify(sent)).not.toContain('SECRET-PLAYER');
    expect(JSON.stringify(sent)).not.toMatch(/SECRET-(?:NOTE|TOKEN)/);
    expect((await player.get(`${LISTS}/${list}`)).deliveries.map(({ eventType }: Json) => eventType)).toContain('gallery_sheets_removed');
    // Visitors learn nothing about it.
    expect(JSON.stringify(await view(gallery.id))).not.toMatch(/ended|removed/i);

    // The same sync again is no news.
    expect((await sync([synced('a', 'kindred')])).changes).toMatchObject({ deleted: 0, endedSheets: 0 });
    expect(told()).toHaveLength(1);
  });

  it('are all of them when the list is empty, and the count starts anew with a publication', async () => {
    expect((await sync([])).changes).toMatchObject({ deleted: 3, endedSheets: 2 });
    expect((await view(gallery.id)).sheets).toEqual([]);
    expect(await ended()).toBe(2);
    expect(told()).toHaveLength(1);
    const again = await sync([synced('a')]);
    expect(again.changes).toMatchObject({ created: 1, endedSheets: 0 });
    const next = await put({ expectedRevision: 1, sheets: [sheetOf(again.builds[0])] });
    expect(next.gallery).toMatchObject({ id: gallery.id, endedSheets: 0 });
  });

  it('are counted for people and single deletions as well', async () => {
    expect(await service.delete(`/api/watch/v1/lists/${list}/builds/a`)).toEqual({ ok: true, endedSheets: 1 });
    expect(await service.delete(`/api/watch/v1/lists/${list}/builds/c`)).toEqual({ ok: true, endedSheets: 0 });
    expect(await player.delete(`${LISTS}/${list}/builds/${builds[1]!.id}?expectedRevision=1`)).toEqual({ ok: true, endedSheets: 1 });
    expect(await ended()).toBe(2);
    expect(told()).toHaveLength(2);
  });

  it('are no news while the gallery is withdrawn, or when the manager leaves them out', async () => {
    await put({ expectedRevision: 1, sheets: [sheetOf(builds[0]!)] });
    expect((await sync([synced('a')])).changes).toMatchObject({ deleted: 2, endedSheets: 0 });
    await player.delete(`${LISTS}/${list}/gallery`);
    expect((await sync([])).changes).toMatchObject({ deleted: 1, endedSheets: 0 });
    expect(await ended()).toBe(0);
    expect(told()).toEqual([]);
  });

  it('are only those that were really deleted when another change comes first', async () => {
    const batch = env.DB.batch.bind(env.DB);
    env.DB.batch = (async (statements: any) => {
      env.DB.batch = batch;
      sqlite.prepare("UPDATE watchlist_builds SET revision = 5 WHERE external_id = 'a'").run();
      return batch(statements);
    }) as typeof env.DB.batch;
    // The first attempt deletes "b" and "c", the second "a".
    expect((await sync([])).changes).toMatchObject({ deleted: 3, endedSheets: 2 });
    expect(await ended()).toBe(2);
    expect(told()).toHaveLength(1);
    expect(told()[0].removedSheets.map(({ title }: Json) => title)).toEqual(['B', 'A']);
  });

  it('are announced even if the rest of the sync fails', async () => {
    const batch = env.DB.batch.bind(env.DB);
    // Somebody edits "a" before every attempt.
    env.DB.batch = (async (statements: any) => {
      sqlite.prepare("UPDATE watchlist_builds SET revision = revision + 1 WHERE external_id = 'a'").run();
      return batch(statements);
    }) as typeof env.DB.batch;
    expect((await sync([], {}, 409)).error).toBe('build_changed');
    env.DB.batch = batch;
    expect((await view(gallery.id)).sheets.map(({ title }: Json) => title)).toEqual(['A']);
    expect(told().map((body) => body.removedSheets.length)).toEqual([1]);
    expect(await ended()).toBe(1);
  });

  it('do not make the sync fail when nobody can be told', async () => {
    deps.fetch = async () => {
      throw new Error('offline');
    };
    expect((await sync([])).changes.endedSheets).toBe(2);
    expect(await ended()).toBe(2);
  });
});

describe('checking published copies', () => {
  const publishBroken = async (settings: Record<string, unknown> = {}) => {
    const build = await addBuild('Runner', solo('dead_hard'));
    const { gallery } = await put({ settings: { ...SETTINGS, ...settings }, sheets: [sheetOf(build)] });
    return { build, gallery };
  };

  it('notifies about a copy that breaks although its build was fixed', async () => {
    const { build, gallery } = await publishBroken();
    await player.post(`${LISTS}/${list}/webhooks`, { kind: 'discord', url: DISCORD_URL }, 201);
    await player.post(`${LISTS}/${list}/webhooks`, { kind: 'generic', url: GENERIC_URL }, 201);
    await edit(build, { build: solo('kindred') });
    await publishRules('v2', ['dead_hard']);

    const generic = sent.filter(({ url }) => url === GENERIC_URL);
    expect(generic).toHaveLength(1);
    expect(generic[0]!.body).toMatchObject({
      event: 'build_regression',
      regressions: [],
      gallery: { regressions: [{ id: build.id, title: 'Runner', url: `http://localhost/watch/${list}?tab=gallery` }] },
    });
    expect(Object.keys(generic[0]!.body.gallery)).toEqual(['regressions', 'resolved']);
    expect(generic[0]!.body).not.toHaveProperty('removedSheets');
    const embed = sent.find(({ url }) => url === DISCORD_URL)!.body.embeds[0];
    expect(embed.title).toBe('1 build needs a fix');
    expect(embed.description).toContain('(published sheet)');

    const shown = await view(gallery.id);
    expect(shown.ruleset.versionLabel).toBe('v2');
    expect(shown.sheets[0]).toMatchObject({ status: 'invalid', violationCount: 1 });
    expect(shown.sheets[0].violations[0]).not.toHaveProperty('provenance');
    // The same result again is no news.
    await evaluateWatchlist(serviceContext(env, deps), list);
    expect(sent.filter(({ url }) => url === GENERIC_URL)).toHaveLength(1);
  });

  it('mentions a build once when its copy breaks as well', async () => {
    await publishBroken();
    await player.post(`${LISTS}/${list}/webhooks`, { kind: 'discord', url: DISCORD_URL }, 201);
    await publishRules('v2', ['dead_hard']);
    const embed = sent[0]!.body.embeds[0];
    expect(embed.title).toBe('1 build needs a fix');
    expect(embed.description.match(/Runner/g)).toHaveLength(1);
    expect(embed.description).toContain('(also published)');
  });

  it('never shows a result of an earlier version, and leaves hidden sheets out until they pass', async () => {
    const { gallery } = await publishBroken();
    const hide = async (violationDisplay: string) =>
      sqlite.prepare('UPDATE watch_galleries SET settings_json = ?').run(JSON.stringify({ ...SETTINGS, violationDisplay }));
    // The new version is live, but its check is lost.
    env.GITHUB_SYNC_QUEUE = { send: async () => undefined, sendBatch: async () => undefined } as never;
    await publishRules('v2', ['dead_hard']);
    expect((await view(gallery.id)).sheets[0]).toMatchObject({ status: 'checking', violations: [] });
    await hide('hide');
    expect((await view(gallery.id)).sheets).toEqual([]);

    delete env.GITHUB_SYNC_QUEUE;
    // Only the sheet is left behind.
    sqlite.prepare('UPDATE watchlists SET last_evaluated_version_key = (SELECT id FROM ruleset_versions ORDER BY version_number DESC LIMIT 1)').run();
    sqlite.prepare('UPDATE watchlist_builds SET last_checked_version_key = (SELECT id FROM ruleset_versions ORDER BY version_number DESC LIMIT 1)').run();
    expect(await sweepWatchlists(serviceContext(env, deps))).toBe(1);
    expect(await sweepWatchlists(serviceContext(env, deps))).toBe(0);
    const hidden = await view(gallery.id);
    expect(JSON.stringify(hidden)).not.toContain('Runner');
    await hide('collapse');
    expect(await view(gallery.id)).toMatchObject({ gallery: { collapseViolations: true }, sheets: [{ status: 'invalid' }] });
    await publishRules('v3', []);
    await hide('hide');
    expect((await view(gallery.id)).sheets).toHaveLength(1);
  });

  it('closes when the rules or the publisher are unavailable', async () => {
    const { gallery } = await publishBroken();
    for (const [off, on] of [
      ["UPDATE rulesets SET moderation_status = 'hidden'", "UPDATE rulesets SET moderation_status = 'active'"],
      ['UPDATE rulesets SET archived_at = 1', 'UPDATE rulesets SET archived_at = NULL'],
      ['UPDATE organizations SET suspended_at = 1', 'UPDATE organizations SET suspended_at = NULL'],
      [`UPDATE users SET suspended_at = 1 WHERE id = '${player.userId}'`, 'UPDATE users SET suspended_at = NULL'],
    ]) {
      await view(gallery.id);
      sqlite.prepare(off!).run();
      expect((await view(gallery.id, 404)).error).toBe('not_found');
      sqlite.prepare(on!).run();
    }
    sqlite.prepare('DELETE FROM rulesets').run();
    await view(gallery.id, 404);
  });
});

describe('moderation', () => {
  it('takes reports and hides a gallery', async () => {
    const build = await addBuild('Runner', solo('dead_hard'));
    const { gallery } = await put({ sheets: [sheetOf(build)] });
    const report = { targetType: 'build_gallery', targetId: gallery.id, reasonCategory: 'impersonation' };
    const reporter = new Client();
    await reporter.post('/api/public/reports', report, 403);
    await reporter.post('/api/public/human-verify', { token: 'ok' });
    await reporter.post('/api/public/reports', { ...report, targetId: 'unknown' }, 404);
    await reporter.post('/api/public/reports', report, 201);

    const admin = await login('boss', 'admin');
    const { reports } = await admin.get('/api/admin/reports');
    expect(reports[0]).toMatchObject({
      targetLabel: gallery.path,
      gallery: { moderationStatus: 'active', owner: { kind: 'user', id: player.userId, name: 'player' } },
    });
    const moderate = `/api/admin/galleries/${gallery.id}/moderation`;
    await player.patch(moderate, { status: 'hidden', reason: 'x' }, 403);
    await admin.patch(moderate, { status: 'hidden' }, 400);
    await admin.patch(moderate, { status: 'hidden', reason: 'Not that team' });
    await view(gallery.id, 404);
    expect((await player.get(`${LISTS}/${list}`)).gallery).toMatchObject({
      isHiddenByModerator: true,
      moderationReason: 'Not that team',
    });
    expect((await put({ expectedRevision: 1, sheets: [sheetOf(build)] }, 403)).error).toBe('gallery_hidden');
    await admin.patch(moderate, { status: 'active' });
    await view(gallery.id);
  });
});

it('migration keeps earlier reports and accepts galleries', () => {
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const db = new DatabaseSync(':memory:');
  const migrate = (name: string) => db.exec(readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8'));
  migrate('0001_initial');
  migrate('0002_build_watch');
  db.exec(`
    INSERT INTO users (id, discord_id, discord_username, created_at, updated_at) VALUES ('u1', '1', 'reporter', 1, 1);
    INSERT INTO abuse_reports (id, target_type, target_id, target_label, reporter_user_id, reporter_ip_hash, reason_category,
      details, status, resolver_user_id, resolution_note, created_at, resolved_at)
      VALUES ('a1', 'ruleset', 'r1', 'league/main', 'u1', 'hash', 'spam', 'Why', 'resolved', 'u1', 'Done', 5, 6);
    INSERT INTO watchlists (id, name, owner_user_id, target_type, target_name_json, created_at, updated_at)
      VALUES ('w1', 'List', 'u1', 'ruleset', '"Rules"', 1, 1);
    INSERT INTO watchlist_deliveries (id, watchlist_id, event_type, version_key, status, http_status, error_message, created_at)
      VALUES ('d2', 'w1', 'test', NULL, 'sent', 204, NULL, 3), ('d1', 'w1', 'team_fix', 'v1', 'failed', 500, 'http_500', 3);
  `);
  const reports = () => db.prepare("SELECT * FROM abuse_reports WHERE id = 'a1'").get();
  const before = reports();
  const deliveries = () => db.prepare('SELECT * FROM watchlist_deliveries ORDER BY rowid').all();
  const delivered = deliveries();
  expect(delivered).toHaveLength(2);
  const report = (type: string) =>
    db.exec(`INSERT INTO abuse_reports (id, target_type, target_id, target_label, reporter_ip_hash, reason_category, created_at)
      VALUES ('${type}', '${type}', 'g1', '/gallery/g1', 'hash', 'spam', 7)`);
  expect(() => report('build_gallery')).toThrow(/CHECK/);
  migrate('0003_build_gallery');
  expect(reports()).toEqual(before);
  expect(deliveries()).toEqual(delivered);
  db.exec("UPDATE watchlist_deliveries SET event_type = 'gallery_sheets_removed' WHERE id = 'd1'");
  report('build_gallery');
  expect(() => report('player')).toThrow(/CHECK/);
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
});
