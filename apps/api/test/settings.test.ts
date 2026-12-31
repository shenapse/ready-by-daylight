import { createStarterWorkspace } from '@rbd/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { Env } from '../src/types.js';
import { createD1, createR2 } from './mocks.js';

// Settings that two people change at the same time, or from pages that are out of date.

type Json = any;
const DAY = 24 * 60 * 60_000;
const ORG = '/api/orgs/night-league';
const MAIN = `${ORG}/rulesets/main`;
const VIEW = { allowTextExport: false, allowDataDownload: false };
const DATA = { allowTextExport: true, allowDataDownload: true };

let clock: number;
let env: Env;
let app: ReturnType<typeof createApp>;
let sqlite: ReturnType<typeof createD1>['sqlite'];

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
  };
  app = createApp({ now: () => clock, turnstileVerifier: async () => true });
});

class Client {
  private cookie = '';

  async call(method: string, path: string, body?: unknown, status = 200): Promise<Json> {
    const response = await app.fetch(
      new Request(`http://localhost${path}`, {
        method,
        headers: { Cookie: this.cookie, ...(body !== undefined && { 'Content-Type': 'application/json' }) },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      }),
      env,
    );
    this.cookie = response.headers.getSetCookie()[0]?.split(';')[0] ?? this.cookie;
    const text = await response.text();
    expect(response.status, `${method} ${path}: ${text.slice(0, 300)}`).toBe(status);
    return JSON.parse(text) as Json;
  }

  get = (path: string) => this.call('GET', path);
  post = (path: string, body: unknown = {}, status?: number) => this.call('POST', path, body, status);
}

async function login(persona: string, username?: string, facts: Json = {}): Promise<Client> {
  const client = new Client();
  await client.post('/api/auth/dev-login', { persona, username, ...facts });
  return client;
}

const files = (name = 'Main Rules', version = 'v1.0.0') => {
  const { 'changelog/v0.1.0.md': _draft, ...starter } = createStarterWorkspace({ slug: 'main', name });
  return { ...starter, [`changelog/${version}.md`]: `---\nversion: "${version}"\n---\n\n- Release.\n` };
};

/** Something with settings, two people (or two windows) that manage it, and a way to publish it again. */
interface Subject {
  table: 'rulesets' | 'ephemeral_rulesets';
  action: string;
  path: string;
  one: Client;
  two: Client;
  read: () => Promise<Json>;
  republish: () => Promise<Json>;
  hotfix: () => Promise<Json>;
}

const HOTFIX = { change: { apply: [{ category: 'survivor_perks', slug: 'bond', verdict: 'banned' }] } };

async function ruleset(): Promise<Subject> {
  const one = await login('applicant');
  const guild = { guildId: '123456789012345678', guildName: 'Night League' };
  const { verification } = await one.post('/api/auth/dev-guild-verify', guild, 201);
  const { request } = await one.post(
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
  const { inviteToken } = await one.post(`${ORG}/invites`, { role: 'admin' }, 201);
  const two = await login('collaborator', 'ada');
  await two.post(`/api/invites/${inviteToken}/accept`);
  await one.post(`${MAIN}/publish`, { files: files() });
  return {
    table: 'rulesets',
    action: 'ruleset.settings',
    path: `${MAIN}/settings`,
    one,
    two,
    read: async () => (await one.get(ORG)).rulesets[0],
    republish: () => one.post(`${MAIN}/publish`, { files: files('New Rules', 'v2.0.0') }),
    hotfix: () => one.post(`${MAIN}/hotfix`, HOTFIX),
  };
}

async function event(): Promise<Subject> {
  const one = await login('applicant');
  const { event } = await one.post('/api/events', { files: files(), durationDays: 5 }, 201);
  return {
    table: 'ephemeral_rulesets',
    action: 'ephemeral_event.settings',
    path: `/api/events/${event.id}/settings`,
    one,
    two: await login('applicant'),
    read: async () => (await one.get('/api/events/mine')).events[0],
    republish: () => one.call('PUT', `/api/events/${event.id}`, { files: files('New Rules', 'v2.0.0') }),
    hotfix: () => one.post(`/api/events/${event.id}/hotfix`, HOTFIX),
  };
}

/** Lets `change` happen after a request has read and checked everything, just before it writes. */
function beforeWrite(change: () => Promise<unknown>, times = 1) {
  const { DB } = env;
  const race = { writes: 0 };
  const racing = {
    prepare: (sql: string) => DB.prepare(sql),
    batch: async (statements: Parameters<typeof DB.batch>[0]) => {
      race.writes += 1;
      env.DB = DB;
      if (race.writes <= times) await change();
      const results = await DB.batch(statements);
      if (race.writes < times) env.DB = racing;
      return results;
    },
  } as unknown as typeof DB;
  env.DB = racing;
  return race;
}

describe.each([
  ['a ruleset', ruleset],
  ['a temporary event', event],
])('settings of %s that somebody else changes meanwhile', (_name, create) => {
  let subject: Subject;
  let save: (who: Client, seen: Json, changes: Json, status?: number) => Promise<Json>;
  const audited = () => sqlite.prepare('SELECT COUNT(*) AS n FROM audit_logs WHERE action = ?').get(subject.action)!.n;

  beforeEach(async () => {
    subject = await create();
    save = async (who, seen, changes, status) => {
      const body = { ...changes, ...(seen && { expectedSettingsVersion: seen.settingsVersion }) };
      const answer = await who.call('PATCH', subject.path, body, status);
      return answer.ruleset ?? answer.event ?? answer;
    };
  });

  /** The settings allow the source data, and end in a while. */
  const open = async () =>
    save(subject.one, await subject.read(), {
      visibility: DATA,
      endsAt: clock + 3 * DAY,
      ...(subject.table === 'rulesets' && { lifecycleMode: 'event' }),
    });

  it('keeps a withdrawn download withdrawn when a page from before saves the end date', async () => {
    const seen = await open();
    const { one, two } = subject;
    await save(one, seen, { visibility: { allowDataDownload: false } });
    expect((await save(two, seen, { endsAt: clock + 4 * DAY }, 409)).error).toBe('settings_changed');
    expect(await subject.read()).toMatchObject({ allowDataDownload: false, endsAt: seen.endsAt });
    expect(audited()).toBe(2);

    // Looking again is enough, and changes only what was chosen.
    await save(two, await subject.read(), { endsAt: clock + 4 * DAY });
    expect(await subject.read()).toMatchObject({ allowDataDownload: false, endsAt: clock + 4 * DAY });
  });

  it('does not let an old page allow again what was withdrawn', async () => {
    const seen = await subject.read();
    await save(subject.one, await save(subject.one, seen, { visibility: { allowDataDownload: true } }), { visibility: VIEW });
    for (const visibility of [DATA, { showGroups: true }, { allowDataDownload: true }]) {
      expect((await save(subject.two, seen, { visibility }, 409)).error).toBe('settings_changed');
    }
    expect((await subject.read()).visibility).toMatchObject({ ...VIEW, showGroups: false });
  });

  it('refuses the second of two different values for the same setting', async () => {
    const seen = await open();
    await save(subject.one, seen, { endsAt: clock + 2 * DAY });
    await save(subject.two, seen, { endsAt: clock + 5 * DAY }, 409);
    await save(subject.two, seen, { archived: false }, 409);
    expect((await subject.read()).endsAt).toBe(clock + 2 * DAY);
  });

  it.each([
    ['the download is withdrawn', { visibility: { allowDataDownload: false } }],
    ['the same setting is saved', { endsAt: () => clock + 2 * DAY }],
  ])('notices at the write itself that %s', async (_what, change) => {
    const seen = await open();
    const theirs: Json = 'endsAt' in change ? { endsAt: change.endsAt!() } : change;
    beforeWrite(() => save(subject.one, seen, theirs));
    expect((await save(subject.two, seen, { endsAt: clock + 4 * DAY }, 409)).error).toBe('settings_changed');
    expect(await subject.read()).toMatchObject({ endsAt: seen.endsAt, ...theirs });
    // Neither the refused save nor its audit entry is there.
    expect(audited()).toBe(2);
  });

  it('lets one of two simultaneous saves win, and tells the other', async () => {
    const seen = await open();
    const attempt = (who: Client, endsAt: number) =>
      save(who, seen, { endsAt }).then(() => endsAt, () => null);
    const results = await Promise.all([attempt(subject.one, clock + 2 * DAY), attempt(subject.two, clock + 4 * DAY)]);
    expect(results.filter((result) => result !== null)).toEqual([(await subject.read()).endsAt]);
    expect(audited()).toBe(2);
  });

  it('applies withdrawals that meet each other, also without a version', async () => {
    const seen = await open();
    const other = { visibility: { showNotesInCrafter: false } };
    beforeWrite(() => save(subject.one, null, { visibility: { allowDataDownload: false } }));
    await save(subject.two, seen, other);
    expect((await subject.read()).visibility).toMatchObject({ allowDataDownload: false, allowTextExport: true, showNotesInCrafter: false });

    beforeWrite(() => save(subject.one, null, { visibility: VIEW }));
    await save(subject.two, null, { archived: true });
    expect(await subject.read()).toMatchObject({ archivedAt: clock, endsAt: seen.endsAt, visibility: VIEW });
    expect(audited()).toBe(5);
  });

  it('refuses anything else from a client that names no version', async () => {
    await open();
    for (const changes of [{ endsAt: clock + 4 * DAY }, { archived: false }, { name: 'Other' }, { visibility: { showGroups: true } }]) {
      expect((await save(subject.two, null, changes, 428)).error).toBe('settings_version_required');
    }
    // A withdrawal does not carry anything else along.
    const off = { allowDataDownload: false };
    for (const changes of [
      { visibility: off, endsAt: clock + 4 * DAY },
      { visibility: { ...off, showGroups: true } },
      { visibility: off, archived: false },
      { visibility: { allowDataDownload: true }, ...off },
      { archived: true, name: 'Other' },
    ]) {
      expect((await save(subject.two, null, changes, 428)).error).toBe('settings_version_required');
    }
    expect((await subject.read()).allowDataDownload).toBe(true);
    // Old pages sent every flag, and would have allowed the download again.
    await save(subject.one, null, { visibility: { allowDataDownload: false } });
    const { visibility } = await subject.read();
    await save(subject.two, null, { visibility: { ...visibility, allowDataDownload: true } }, 428);
    expect(audited()).toBe(2);
    // The version is no way around the other checks.
    const stranger = await login('organizer');
    await save(stranger, await subject.read(), { visibility: VIEW }, subject.table === 'rulesets' ? 403 : 404);
  });

  it('goes together with a publication and temporary rulings, except for the name', async () => {
    const seen = await open();
    clock += 60 * 60_000;
    await subject.hotfix();
    beforeWrite(subject.republish);
    expect(await save(subject.two, seen, { visibility: { showGroups: true } })).toMatchObject({ name: 'New Rules' });
    expect((await subject.read()).visibility).toMatchObject({ ...DATA, showGroups: true });

    const named = await subject.read();
    beforeWrite(async () => sqlite.prepare(`UPDATE ${subject.table} SET name_json = '"Newest"'`).run());
    await save(subject.two, named, { name: 'Mine' }, 409);
    await save(subject.two, named, { name: 'Mine' }, 409);
    expect(await save(subject.two, await subject.read(), { name: 'Mine' })).toMatchObject({ name: 'Mine' });
  });

  it('gives up instead of saving over settings that never stand still', async () => {
    await open();
    let flag = 0;
    const flip = async () => sqlite.prepare(`UPDATE ${subject.table} SET allow_data_download = ?`).run((flag ^= 1));
    await flip();
    const race = beforeWrite(flip, 99);
    expect((await save(subject.two, null, { archived: true }, 409)).error).toBe('settings_changed');
    expect(race.writes).toBe(5);
    expect(audited()).toBe(1);
  });

  it('shows the version to nobody but those who manage it', async () => {
    const { settingsVersion, id } = await subject.read();
    expect(settingsVersion).toMatch(/^[0-9a-f]{16}\.[0-9a-f]{16}$/);
    const page = subject.table === 'rulesets' ? '/api/public/rulesets/night-league/main' : `/api/public/events/${id}`;
    const visitor = new Client();
    await visitor.post('/api/public/human-verify', { token: 'XXXX.DUMMY.TOKEN.XXXX' });
    expect(JSON.stringify(await visitor.get(page))).not.toContain('settingsVersion');
  });
});

it('never lifts the moderation of a ruleset by saving its settings', async () => {
  const { path, one, read } = await ruleset();
  const admin = await login('admin');
  const moderate = async (status: string) =>
    admin.call('PATCH', `/api/admin/rulesets/${(await read()).id}/moderation`, { status, reason: 'Abuse' });
  const visitor = new Client();
  await visitor.post('/api/public/human-verify', { token: 'XXXX.DUMMY.TOKEN.XXXX' });
  const open = { isListed: true, archived: false, visibility: DATA };
  const seen = await read();
  beforeWrite(() => moderate('hidden'));
  await one.call('PATCH', path, { ...open, expectedSettingsVersion: seen.settingsVersion });
  await one.call('PATCH', path, { ...open, expectedSettingsVersion: (await read()).settingsVersion });
  expect(await read()).toMatchObject({ moderationStatus: 'hidden', moderationReason: 'Abuse' });
  await visitor.call('GET', '/api/public/rulesets/night-league/main', undefined, 404);
  await moderate('unlisted');
  await one.call('PATCH', path, { ...open, expectedSettingsVersion: (await read()).settingsVersion });
  expect(await read()).toMatchObject({ moderationStatus: 'unlisted' });
  expect((await visitor.get('/api/public/rulesets')).rulesets).toEqual([]);
});

it('does not change an event that a moderator hides at the last moment', async () => {
  const { path, one, read } = await event();
  const { settingsVersion } = await read();
  beforeWrite(async () => sqlite.prepare("UPDATE ephemeral_rulesets SET moderation_status = 'hidden'").run());
  const body = { visibility: { showGroups: true }, expectedSettingsVersion: settingsVersion };
  expect((await one.call('PATCH', path, body, 403)).error).toBe('event_hidden');
});
