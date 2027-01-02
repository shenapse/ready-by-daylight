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

describe('what an update changes', () => {
  const preview = async (body: Json) => (await player.post(`${LISTS}/${list}/gallery/preview`, { settings: SETTINGS, ...body })).changes;
  const loaded = async () => (await player.get(`${LISTS}/${list}`)).gallery;
  const NOTHING = { mode: 'update', added: [], updated: [], removed: [], settings: [], newlyUnlisted: false };

  it('is everything in a gallery that opens', async () => {
    const build = await addBuild('Runner', solo('lithe', 'Meg'));
    const sheets = [sheetOf(build)];
    const all = { added: [{ title: 'Runner', kind: 'survivor', killer: null }], updated: [], removed: [], unchangedCount: 0, settings: [] };
    expect(await preview({ sheets })).toMatchObject({ mode: 'first', ...all });
    await put({ sheets });
    await player.delete(`${LISTS}/${list}/gallery`);
    expect(await preview({ sheets })).toMatchObject({ mode: 'republish', ...all });
  });

  it('names added, updated and removed sheets, and counts the rest', async () => {
    const [kept, edited, dropped, added] = [
      await addBuild('Kept', solo('lithe')), await addBuild('Edited', solo('lithe')), await addBuild('Dropped', killer), await addBuild('Added', killer),
    ];
    const { gallery } = await put({ sheets: [kept, edited, dropped].map((build) => sheetOf(build)) });
    const ids = (await view(gallery.id)).sheets.map(({ id }: Json) => id);
    expect(await preview({ sheets: [kept, edited, dropped].map((build) => sheetOf(build)) })).toEqual({ ...NOTHING, unchangedCount: 3 });
    const now = await edit(edited, { title: 'Better', build: solo('dead_hard') });
    const answer = await player.post(`${LISTS}/${list}/gallery/preview`, { settings: SETTINGS, sheets: [sheetOf(kept), sheetOf(now), sheetOf(added)] });
    expect(answer.changes).toMatchObject({
      mode: 'update',
      added: [{ id: answer.preview.sheets[2].id, title: 'Added', kind: 'killer', killer: 'the_nurse' }],
      updated: [{ id: ids[1], title: 'Better', before: { title: 'Edited' }, after: { title: 'Better' } }],
      removed: [{ id: ids[2], title: 'Dropped', kind: 'killer', killer: 'the_nurse' }],
      unchangedCount: 1,
      settings: [],
    });
    const [{ before, after }] = answer.changes.updated;
    expect([before.build.survivor.perks[0], after.build.survivor.perks[0]]).toEqual(['lithe', 'dead_hard']);
    expect(JSON.stringify(answer)).not.toContain(kept.id);
  });

  it('reports a setting once, with the names that it makes public', async () => {
    const [one, two] = [await addBuild('One', solo('lithe', 'Meg')), await addBuild('Two', solo('lithe', 'Ada'))];
    const sheets = [sheetOf(one), sheetOf(two)];
    await put({ sheets });
    const settings = { ...SETTINGS, showPlayerNames: true, showDates: true, violationDisplay: 'hide' };
    expect(await preview({ sheets, settings })).toEqual({
      ...NOTHING,
      unchangedCount: 2,
      settings: [
        { field: 'showPlayerNames', before: false, after: true, playerNames: ['Meg', 'Ada'] },
        { field: 'showDates', before: false, after: true },
        { field: 'violationDisplay', before: 'warn', after: 'hide' },
      ],
    });
    await put({ sheets, settings, expectedRevision: 1 });
    expect((await preview({ sheets })).settings[0]).toEqual({ field: 'showPlayerNames', before: true, after: false });
    expect(await preview({ sheets })).toMatchObject({ updated: [], unchangedCount: 2 });
  });

  it('counts a nickname only where visitors see it, and never reveals it otherwise', async () => {
    const build = await addBuild('One', solo('lithe', 'Meg'));
    await put({ sheets: [sheetOf(build)] });
    const now = await edit(build, { build: solo('lithe', 'SECRET') });
    const hidden = await preview({ sheets: [sheetOf(now)] });
    expect(hidden).toEqual({ ...NOTHING, unchangedCount: 1 });
    const settings = { ...SETTINGS, showPlayerNames: true };
    await put({ sheets: [sheetOf(build)], settings, expectedRevision: 1 }, 200);
    const shown = await preview({ sheets: [sheetOf(now)], settings });
    expect(shown.updated).toMatchObject([{ before: { build: { survivor: { playerLabel: 'Meg' } } }, after: { build: { survivor: { playerLabel: 'SECRET' } } } }]);
  });

  it('warns about an unlisted ruleset until somebody published it as one', async () => {
    const sheets = [sheetOf(await addBuild('One', solo('lithe')))];
    const isNew = async () => (await preview({ sheets })).newlyUnlisted;
    const list_ = (isListed: number) => sqlite.prepare('UPDATE rulesets SET is_listed = ?').run(isListed);
    expect(await isNew()).toBe(false);
    list_(0);
    expect(await isNew()).toBe(true);
    list_(1);
    await put({ sheets });
    list_(0);
    expect(await isNew()).toBe(true);
    await put({ sheets, expectedRevision: 1 });
    expect(await isNew()).toBe(false);
    // Published before this was recorded: once more rather than never.
    sqlite.prepare('UPDATE watch_galleries SET published_unlisted = NULL').run();
    expect(await isNew()).toBe(true);
    sqlite.prepare('UPDATE watch_galleries SET published_unlisted = 1').run();
    await player.delete(`${LISTS}/${list}/gallery`);
    expect(await preview({ sheets })).toMatchObject({ mode: 'republish', newlyUnlisted: true });
    expect((await loaded()).isPublished).toBe(false);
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
    expect(changes).toEqual({
      created: 0,
      updated: 1,
      deleted: 2,
      unchanged: 0,
      endedSheets: 1,
      gallery: { added: 0, updated: 0, skipped: 1, reason: 'off' },
    });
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

describe('auto-publish', () => {
  const at = () => `${LISTS}/${list}`;
  const toggle = (enabled: boolean, status?: number, client = player) =>
    client.patch(`${at()}/gallery/auto-publish`, { enabled }, status);
  const load = async (client = player): Promise<Json> => (await client.get(at())).gallery;
  const summary = async (client = player): Promise<Json> =>
    (await client.get(LISTS)).watchlists.find(({ id }: Json) => id === list).gallery;
  const add = (body: Json, client = player): Promise<Json> => client.post(`${at()}/builds`, body, 201);
  const change = (build: Json, changes: Json, client = player): Promise<Json> =>
    client.patch(`${at()}/builds/${build.id}`, { expectedRevision: build.revision, ...changes });
  const stored = (buildId: string) => row('SELECT * FROM watch_gallery_sheets WHERE build_id = ?', buildId);
  const audits = (action = 'watchlist.gallery.auto_publish') =>
    (sqlite.prepare('SELECT * FROM audit_logs WHERE action = ? ORDER BY rowid').all(action) as Json[]).map((entry) => ({
      actor: entry.actor_user_id,
      ...JSON.parse(entry.metadata_json),
    }));
  const invited = async (owner = player, name = 'editor') => {
    const { inviteToken } = await owner.post(`${at()}/invites`, {}, 201);
    const editor = await login(name);
    await editor.post(`/api/watch/invites/${inviteToken}/accept`);
    return editor;
  };
  const apiClient = async (owner = player) =>
    new Client((await owner.post(`${at()}/tokens`, { name: 'Bot', access: 'sync' }, 201)).token);
  const sync = (service: Client, builds: Json[], more: Json = {}) =>
    service.put(`/api/watch/v1/lists/${list}/builds`, { builds, ...more });
  const item = (externalId: string, perk = 'bond') => ({ externalId, title: externalId.toUpperCase(), build: solo(perk) });
  /** One published build, and the switch turned on. */
  const open = async (settings: Json = {}) => {
    const build = await addBuild('Runner', solo('lithe', 'Meg'));
    await put({ sheets: [sheetOf(build)], settings: { ...SETTINGS, ...settings } });
    return { build, gallery: (await toggle(true)).gallery };
  };
  const inOrganization = async () => {
    list = (await organizer.post(LISTS, { name: 'Org', orgSlug: 'night-league', target: RULESET }, 201)).watchlist.id;
    const { builds } = await add({ title: 'Nurse', build: killer }, organizer);
    await put({ sheets: [sheetOf(builds[0], { description: 'Kept' })] }, 200, organizer);
    await toggle(true, 200, organizer);
    return builds[0];
  };
  const member = (client: Client, role: string) =>
    sqlite
      .prepare("INSERT OR REPLACE INTO org_members (org_id, user_id, role, joined_at) SELECT id, ?, ?, 0 FROM organizations WHERE slug = 'night-league'")
      .run(client.userId, role);

  describe('the switch', () => {
    it('is off at first, and needs a published gallery to be turned on', async () => {
      expect((await toggle(true, 409)).error).toBe('gallery_not_published');
      await toggle(false, 404);
      const build = await addBuild('Runner', solo('lithe'));
      const { gallery } = await put({ sheets: [sheetOf(build)] });
      expect(gallery).toMatchObject({ autoPublish: { enabled: false, status: 'off', pauseReason: null }, canAutoPublish: true });
      await player.delete(`${at()}/gallery`);
      expect((await toggle(true, 409)).error).toBe('gallery_not_published');
      await player.patch(`${at()}/gallery/auto-publish`, { enabled: 'yes' }, 400);
      expect(audits('watchlist.gallery.auto_publish_setting')).toEqual([]);
    });

    it('changes nothing else, and publishes nothing by itself', async () => {
      const build = await addBuild('Runner', solo('lithe'));
      await put({ sheets: [sheetOf(build)] });
      await addBuild('Not published', killer);
      await edit(build, { title: 'Pending' });
      sqlite.prepare("UPDATE watch_galleries SET ended_sheets = 2, settings_json = json_set(settings_json, '$.logo', 'old')").run();
      const before = { ...row('SELECT * FROM watch_galleries') };
      const { gallery } = await toggle(true);
      expect(gallery).toMatchObject({ autoPublish: { enabled: true, status: 'active', pauseReason: null }, revision: 1, withheld: ['logo'] });
      expect(gallery.sheets.map(({ title }: Json) => title)).toEqual(['Runner']);
      expect({ ...row('SELECT * FROM watch_galleries') }).toEqual({ ...before, auto_publish: 1, auto_publish_enabled_by: player.userId });
      expect((await toggle(false)).gallery.autoPublish).toEqual({ enabled: false, status: 'off', pauseReason: null });
      expect({ ...row('SELECT * FROM watch_galleries') }).toEqual(before);
      expect(audits('watchlist.gallery.auto_publish_setting')).toEqual([
        { actor: player.userId, enabled: true },
        { actor: player.userId, enabled: false },
      ]);
    });

    it('is for managers only', async () => {
      await open();
      const editor = await invited();
      await toggle(false, 403, editor);
      await toggle(true, 403, editor);
      await toggle(false, 404, await login('stranger'));
      await toggle(false, 401, visitor);
      expect(await load(editor)).toMatchObject({ autoPublish: { status: 'active' }, canAutoPublish: false });
      expect(await summary(editor)).toMatchObject({ autoPublish: 'active', canAutoPublish: false });
    });

    it('turns off whatever the state of the gallery is', async () => {
      const { build, gallery } = await open();
      const on = () => sqlite.prepare('UPDATE watch_galleries SET auto_publish = 1, auto_publish_enabled_by = ?').run(player.userId);
      const isOff = async () => expect((await toggle(false)).gallery.autoPublish.enabled).toBe(false);
      await player.delete(`${at()}/builds/${build.id}?expectedRevision=1`);
      expect((await load()).sheets).toEqual([]);
      await isOff();
      on();
      await (await login('root', 'admin')).patch(`/api/admin/galleries/${gallery.id}/moderation`, { status: 'hidden', reason: 'Spam' });
      expect((await toggle(true, 403)).error).toBe('gallery_hidden');
      await isOff();
      on();
      await player.delete(`${at()}/gallery`);
      await isOff();

      await inOrganization();
      sqlite.prepare('UPDATE organizations SET representative_verified_at = 1').run();
      expect((await toggle(true, 403, organizer)).error).toBe('org_representative_recheck_required');
      expect((await toggle(false, 200, organizer)).gallery.autoPublish.enabled).toBe(false);
    });
  });

  describe('added builds', () => {
    it('are published at the end, with everything else as it was', async () => {
      const { build, gallery } = await open();
      sqlite.prepare("UPDATE watch_galleries SET ended_sheets = 2, settings_json = json_set(settings_json, '$.logo', 'old')").run();
      const before = { ...row('SELECT * FROM watch_galleries') };
      clock += HOUR;
      const answer = await add({ title: 'Nurse', build: killer, note: 'SECRET-NOTE' });
      expect(answer.gallery).toEqual({ added: 1, skipped: 0 });
      const bulk = await add({ builds: ['a', 'b', 'c'].map((title) => ({ title, build: solo('bond') })) });
      expect(bulk.gallery).toEqual({ added: 3, skipped: 0 });
      const shown = await view(gallery.id);
      expect(shown.sheets.map(({ title }: Json) => title)).toEqual(['Runner', 'Nurse', 'a', 'b', 'c']);
      expect(JSON.stringify(shown)).not.toMatch(/SECRET|Meg/);
      expect(new Set(shown.sheets.map(({ id }: Json) => id)).size).toBe(5);
      expect(await load()).toMatchObject({ revision: 3, epoch: gallery.epoch, endedSheets: 2, withheld: ['logo'], updatedAt: clock });
      const after = { ...row('SELECT * FROM watch_galleries') };
      expect(after).toEqual({ ...before, revision: 3, write_id: expect.any(String), updated_at: clock });
      expect(stored(answer.builds[0].id)).toMatchObject({ position: 1, description: null, source_revision: 1, published_at: clock });
      expect(stored(bulk.builds[2].id).position).toBe(4);
      expect(stored(build.id).updated_at).toBe(clock - HOUR);
      expect(audits()).toEqual([
        { actor: player.userId, added: 1, updated: 0 },
        { actor: player.userId, added: 3, updated: 0 },
      ]);
      // The copies are checked like any other.
      await publishRules('v2', ['bond']);
      expect((await load()).sheets.filter(({ status }: Json) => status === 'invalid')).toHaveLength(3);
    });

    it('are published in many chunks', async () => {
      await inOrganization();
      const builds = Array.from({ length: 90 }, (_, i) => ({ title: `#${i}`, build: solo('bond') }));
      expect((await add({ builds }, organizer)).gallery).toEqual({ added: 90, skipped: 0 });
      const { sheets, revision } = await load(organizer);
      expect(sheets.map(({ title }: Json) => title)).toEqual(['Nurse', ...builds.map(({ title }) => title)]);
      expect(revision).toBe(2);
    });

    it('stay out on request, and while it is off', async () => {
      const build = await addBuild('Runner', solo('lithe'));
      expect((await add({ title: 'None yet', build: killer })).gallery).toEqual({ added: 0, skipped: 1, reason: 'off' });
      await put({ sheets: [sheetOf(build)] });
      expect((await add({ title: 'Off', build: killer })).gallery).toEqual({ added: 0, skipped: 1, reason: 'off' });
      await toggle(true);
      expect((await add({ title: 'One', build: killer, publish: false })).gallery).toEqual({ added: 0, skipped: 1, reason: 'opted_out' });
      const many = [1, 2].map((n) => ({ title: `Many ${n}`, build: killer }));
      expect((await add({ builds: many, publish: false })).gallery).toEqual({ added: 0, skipped: 2, reason: 'opted_out' });
      expect(await load()).toMatchObject({ revision: 1, sheets: [{ title: 'Runner' }] });
      expect(audits()).toEqual([]);
      await player.post(`${at()}/builds`, { title: 'Bad', build: killer, publish: 'no' }, 400);
    });

    it('are published with violations, which the display setting decides about', async () => {
      const { gallery } = await open({ violationDisplay: 'hide' });
      await publishRules('v2', ['bond']);
      expect((await add({ title: 'Broken', build: solo('bond') })).gallery).toEqual({ added: 1, skipped: 0 });
      expect((await view(gallery.id)).sheets.map(({ title }: Json) => title)).toEqual(['Runner']);
      expect((await load()).sheets[1]).toMatchObject({ title: 'Broken', status: 'invalid', violationCount: 1 });
    });

    it('roll back with the builds when those do not fit', async () => {
      await open();
      const before = [row('SELECT COUNT(*) AS n FROM watch_gallery_sheets').n, (await load()).revision];
      const builds = Array.from({ length: 50 }, (_, i) => ({ title: `#${i}`, build: killer }));
      expect((await player.post(`${at()}/builds`, { builds }, 409)).error).toBe('build_limit_exceeded');
      expect([row('SELECT COUNT(*) AS n FROM watch_gallery_sheets').n, (await load()).revision]).toEqual(before);
      expect(audits()).toEqual([]);
    });
  });

  describe('edits', () => {
    it('of a published build update its sheet in place, with earlier changes', async () => {
      const build = await addBuild('Runner', solo('lithe'));
      const other = await addBuild('Other', killer);
      const { gallery } = await put({ sheets: [sheetOf(build), sheetOf(other)] });
      const pending = await edit(build, { build: solo('bond') });
      await toggle(true);
      const before = { ...stored(build.id) };
      clock += HOUR;
      const answer = await change(pending, { title: 'Faster runner' });
      expect(answer.gallery).toEqual({ outcome: 'updated' });
      const shown = await view(gallery.id);
      expect(shown.sheets.map(({ title }: Json) => title)).toEqual(['Faster runner', 'Other']);
      expect(shown.sheets[0].build.survivor.perks[0]).toBe('bond');
      const after = { ...stored(build.id) };
      expect(after).toMatchObject({ public_id: before.public_id, position: 0, published_at: before.published_at, source_revision: 3, updated_at: clock });
      expect(after.snapshot_id).not.toBe(before.snapshot_id);
      expect(await load()).toMatchObject({ revision: 2, epoch: gallery.epoch });
      expect(audits()).toEqual([{ actor: player.userId, added: 0, updated: 1 }]);
    });

    it('keep the description', async () => {
      const nurseBuild = await inOrganization();
      await change(nurseBuild, { title: 'New title' }, organizer);
      expect((await load(organizer)).sheets).toMatchObject([{ title: 'New title', description: 'Kept' }]);
    });

    it('are checked, and published with violations', async () => {
      const { build } = await open();
      await publishRules('v2', ['bond']);
      expect((await change(build, { build: solo('bond') })).gallery).toEqual({ outcome: 'updated' });
      expect((await load()).sheets[0]).toMatchObject({ status: 'invalid', violationCount: 1 });
      expect(stored(build.id).last_violations_hash).toBe(row('SELECT * FROM watchlist_builds WHERE id = ?', build.id).last_violations_hash);
    });

    it('never publish a build that is not there', async () => {
      await open();
      const { builds } = await add({ title: 'Kept out', build: killer, publish: false });
      expect((await change(builds[0], { title: 'Still out' })).gallery).toEqual({ outcome: 'none' });
      expect(await load()).toMatchObject({ revision: 1, sheets: [{ title: 'Runner' }] });
    });

    it('stay out on request, and are published by the next one', async () => {
      const { build } = await open();
      const answer = await change(build, { title: 'Quiet', publish: false });
      expect(answer.gallery).toEqual({ outcome: 'skipped', reason: 'opted_out' });
      expect(await load()).toMatchObject({ revision: 1, sheets: [{ title: 'Runner', revision: 1 }] });
      expect((await change(answer.build, { build: solo('bond') })).gallery).toEqual({ outcome: 'updated' });
      expect((await load()).sheets[0]).toMatchObject({ title: 'Quiet', revision: 3 });
      await toggle(false);
      expect((await change({ id: build.id, revision: 3 }, { title: 'Off' })).gallery).toEqual({ outcome: 'skipped', reason: 'off' });
      await player.delete(`${at()}/gallery`);
      expect((await change({ id: build.id, revision: 4 }, { title: 'Closed' })).gallery).toEqual({ outcome: 'none' });
    });

    it('that visitors cannot see keep the copy current without counting', async () => {
      const { build } = await open();
      const before = row('SELECT * FROM watch_galleries');
      const snapshot = stored(build.id);
      clock += HOUR;
      const renamed = await change(build, { build: solo('lithe', 'Jake') });
      expect(renamed.gallery).toEqual({ outcome: 'unchanged' });
      expect({ ...row('SELECT * FROM watch_galleries') }).toEqual({ ...before });
      const noted = await change(renamed.build, { note: 'SECRET', externalUrl: 'https://example.com/a' });
      expect(noted.gallery).toEqual({ outcome: 'unchanged' });
      expect(stored(build.id)).toMatchObject({ source_revision: 3, updated_at: snapshot.updated_at });
      expect(stored(build.id).build_json).toContain('Jake');
      expect(stored(build.id).snapshot_id).not.toBe(snapshot.snapshot_id);
      expect(audits()).toEqual([]);
    });

    it('of a nickname count while names are shown', async () => {
      const { build, gallery } = await open({ showPlayerNames: true });
      expect((await change(build, { build: solo('lithe', 'Jake') })).gallery).toEqual({ outcome: 'updated' });
      expect((await view(gallery.id)).sheets[0].build.survivor.playerLabel).toBe('Jake');
    });

    it('that lose against another edit publish nothing', async () => {
      const { build } = await open();
      await change(build, { title: 'First' });
      await player.patch(`${at()}/builds/${build.id}`, { expectedRevision: 1, title: 'Second' }, 409);
      // Both read revision 2 before either writes.
      const answers = await Promise.all(
        ['Left', 'Right'].map((title) => player.raw('PATCH', `${at()}/builds/${build.id}`, { expectedRevision: 2, title })),
      );
      const statuses = answers.map(({ status }) => status);
      expect([...statuses].sort()).toEqual([200, 409]);
      const winner = statuses[0] === 200 ? 'Left' : 'Right';
      expect((await load()).sheets[0]).toMatchObject({ title: winner, revision: 3 });
      expect((await load()).revision).toBe(3);
    });
  });

  describe('who triggers it', () => {
    it('is no invited editor, whose edits a manager publishes later', async () => {
      const { build } = await open();
      const editor = await invited();
      expect((await add({ title: 'By an editor', build: killer }, editor)).gallery).toEqual({ added: 0, skipped: 1, reason: 'guest' });
      const answer = await change(build, { title: 'By an editor' }, editor);
      expect(answer.gallery).toEqual({ outcome: 'skipped', reason: 'guest' });
      expect(await load()).toMatchObject({ revision: 1, sheets: [{ title: 'Runner' }] });
      await change(answer.build, { build: solo('bond') });
      expect((await load()).sheets).toMatchObject([{ title: 'By an editor' }]);
    });

    it('is no editor or guest of an organization, and no manager who lacks the requirements', async () => {
      const nurseBuild = await inOrganization();
      const guest = await invited(organizer, 'guest');
      const editor = await login('org-editor');
      member(editor, 'editor');
      const manager = await login('org-admin');
      member(manager, 'admin');
      for (const client of [guest, editor]) {
        expect((await add({ title: 'X', build: killer }, client)).gallery.reason).toBe('guest');
        expect((await summary(client)).canAutoPublish).toBe(false);
      }
      expect((await summary(manager)).canAutoPublish).toBe(true);
      const { build, gallery } = await change(nurseBuild, { title: 'By an admin' }, manager);
      expect(gallery).toEqual({ outcome: 'updated' });
      sqlite.prepare('UPDATE users SET discord_mfa_enabled = 0 WHERE id = ?').run(manager.userId);
      expect((await summary(manager)).canAutoPublish).toBe(false);
      expect((await load(manager)).canAutoPublish).toBe(false);
      expect((await change(build, { title: 'Without MFA' }, manager)).gallery).toEqual({ outcome: 'skipped', reason: 'guest' });
    });

    it('is the Sync API, for what it adds and for published builds', async () => {
      await open();
      const service = await apiClient();
      const first = await sync(service, [item('a'), item('b')]);
      expect(first.changes).toMatchObject({ created: 2, gallery: { added: 2, updated: 0, skipped: 0 } });
      const quiet = await sync(service, [item('a'), item('b'), item('c')], { publish: false });
      expect(quiet.changes.gallery).toEqual({ added: 0, updated: 0, skipped: 1, reason: 'opted_out' });
      // "c" is no published build, so nobody is told that it was left out.
      const second = await sync(service, [item('a', 'kindred'), item('c', 'kindred'), item('d')]);
      expect(second.changes).toMatchObject({ created: 1, updated: 2, deleted: 1, endedSheets: 1, gallery: { added: 1, updated: 1, skipped: 0 } });
      expect(second.changes.gallery).not.toHaveProperty('reason');
      const gallery = await load();
      expect(gallery.sheets.map(({ title }: Json) => title)).toEqual(['Runner', 'A', 'D']);
      expect(gallery.endedSheets).toBe(1);
      expect((await sync(service, [item('a', 'kindred'), item('c', 'kindred'), item('d')])).changes.gallery).toEqual({ added: 0, updated: 0, skipped: 0 });
      expect((await load()).revision).toBe(gallery.revision);
      expect(audits().at(-1)).toEqual({ actor: null, added: 1, updated: 1, token: 'Bot' });
    });

    it('is the Sync API for a single build', async () => {
      await open();
      const service = await apiClient();
      const one = (externalId: string, body: Json, status: number) =>
        service.put(`/api/watch/v1/lists/${list}/builds/${externalId}`, body, status);
      const body = { title: 'A', build: solo('bond') };
      expect((await one('a', body, 201)).changes).toEqual({ gallery: { added: 1, updated: 0, skipped: 0 } });
      expect((await one('a', { ...body, title: 'A2' }, 200)).changes.gallery.updated).toBe(1);
      expect((await one('a', { ...body, title: 'A3', publish: false }, 200)).changes.gallery).toMatchObject({ skipped: 1, reason: 'opted_out' });
      expect((await load()).sheets[1].title).toBe('A2');
    });
  });

  describe('a pause', () => {
    const skips = async (build: Json, reason: string, client = player) => {
      expect((await load(client)).autoPublish).toEqual({ enabled: true, status: 'paused', pauseReason: reason });
      expect(await summary(client)).toMatchObject({ autoPublish: 'paused', pauseReason: reason });
      const sheets = row('SELECT COUNT(*) AS n FROM watch_gallery_sheets').n;
      expect((await add({ title: 'New', build: killer }, client)).gallery).toEqual({ added: 0, skipped: 1, reason });
      const { revision } = row('SELECT revision FROM watchlist_builds WHERE id = ?', build.id);
      const answer = await change({ id: build.id, revision }, { title: `Now ${reason}` }, client);
      expect(answer.gallery).toEqual({ outcome: 'skipped', reason });
      expect(row('SELECT COUNT(*) AS n FROM watch_gallery_sheets').n).toBe(sheets);
      expect(stored(build.id).title).not.toBe(`Now ${reason}`);
    };
    const resumes = async (client = player) => {
      expect(await summary(client)).toMatchObject({ autoPublish: 'active', pauseReason: null });
      expect((await add({ title: 'After', build: killer }, client)).gallery).toEqual({ added: 1, skipped: 0 });
    };

    it('lasts while the gallery is withdrawn, and ends with the next publication', async () => {
      const { build } = await open();
      await player.delete(`${at()}/gallery`);
      await skips(build, 'withdrawn');
      await put({ expectedRevision: 2, sheets: [{ buildId: build.id, revision: 1 }] });
      await resumes();
    });

    it('lasts while a moderator hides the gallery', async () => {
      const { build, gallery } = await open();
      const admin = await login('root', 'admin');
      const moderate = (status: string) => admin.patch(`/api/admin/galleries/${gallery.id}/moderation`, { status, reason: 'Spam' });
      await moderate('hidden');
      expect(await load()).toMatchObject({ revision: 1, epoch: gallery.epoch + 1 });
      await skips(build, 'hidden');
      await moderate('active');
      await resumes();
    });

    it('lasts while the rules are not available', async () => {
      const { build } = await open();
      sqlite.prepare("UPDATE rulesets SET moderation_status = 'hidden'").run();
      await evaluateWatchlist(serviceContext(env, deps), list);
      await skips(build, 'target_unavailable');
      sqlite.prepare("UPDATE rulesets SET moderation_status = 'active'").run();
      await evaluateWatchlist(serviceContext(env, deps), list);
      await resumes();
    });

    it('lasts while the representative check has lapsed', async () => {
      const nurseBuild = await inOrganization();
      const { at: verifiedAt } = row('SELECT representative_verified_at AS at FROM organizations');
      sqlite.prepare('UPDATE organizations SET representative_verified_at = 1').run();
      await skips(nurseBuild, 'representative', organizer);
      const service = await apiClient(organizer);
      expect((await sync(service, [item('a')])).changes.gallery).toEqual({ added: 0, updated: 0, skipped: 1, reason: 'representative' });
      sqlite.prepare('UPDATE organizations SET representative_verified_at = ?').run(verifiedAt);
      await resumes(organizer);
    });

    it('lasts from when the person who turned it on stops managing until another manager takes over', async () => {
      const nurseBuild = await inOrganization();
      const manager = await login('org-admin');
      member(manager, 'admin');
      await toggle(true, 200, manager);
      member(manager, 'editor');
      await skips(nurseBuild, 'enabler_lost', organizer);
      expect((await toggle(true, 200, organizer)).gallery.autoPublish.status).toBe('active');
      expect(row('SELECT auto_publish_enabled_by AS id FROM watch_galleries').id).toBe(organizer.userId);
      await resumes(organizer);
    });
  });

  it('counts revisions, and only decisions of people as epochs', async () => {
    const { build, gallery } = await open();
    const state = async () => {
      const { revision, epoch } = await load();
      return [revision, epoch - gallery.epoch];
    };
    await add({ title: 'Nurse', build: killer });
    expect(await state()).toEqual([2, 0]);
    // What was previewed before is not what would be published any more.
    expect((await put({ expectedRevision: 1, sheets: [sheetOf(build)] }, 409)).error).toBe('gallery_changed');
    await put({ expectedRevision: 2, sheets: [sheetOf(build)] });
    expect(await state()).toEqual([3, 1]);
    expect((await load()).autoPublish.status).toBe('active');
    await player.delete(`${at()}/gallery`);
    expect(await state()).toEqual([4, 2]);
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
