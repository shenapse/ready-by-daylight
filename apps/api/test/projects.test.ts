import { type BalancingFileMap, createStarterWorkspace, packBundleZip } from '@rbd/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { deleteEphemeralEvent } from '../src/ephemeral.js';
import { purgeInactiveProjects } from '../src/projects.js';
import { drainPendingDeletions } from '../src/storage-gc.js';
import type { Env } from '../src/types.js';
import { asFreshPage, beforeStorageReads, createD1, createR2 } from './mocks.js';

// Projects: the working source of personal events and organization rulesets.

type Json = any;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const MIB = 1024 * 1024;

let clock: number;
let env: Env;
let app: ReturnType<typeof createApp>;
let sqlite: ReturnType<typeof createD1>['sqlite'];
let objects: ReturnType<typeof createR2>['objects'];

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
    SESSION_SECRET: 'test-session-secret',
    TURNSTILE_SITE_KEY: 'site-key',
  };
  app = createApp({ now: () => clock, turnstileVerifier: async () => true });
});

class Client {
  readonly cookies = new Map<string, string>();
  userId = '';

  async raw(method: string, path: string, body?: unknown) {
    const response = await app.fetch(
      new Request(`http://localhost${path}`, {
        method,
        headers: {
          ...(body !== undefined && { 'Content-Type': 'application/json' }),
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
  delete = (path: string, status?: number) => this.call('DELETE', path, undefined, status);
}

async function login(persona: string, username?: string, facts: Record<string, unknown> = {}) {
  const client = new Client();
  client.userId = (await client.post('/api/auth/dev-login', { persona, username, ...facts })).user.id;
  return client;
}
const host = (facts?: Record<string, unknown>) => login('applicant', 'host', { mfaEnabled: false, ...facts });

async function createOrg(slug = 'night-league', username?: string) {
  const owner = await login('applicant', username);
  const { verification } = await owner.post(
    '/api/auth/dev-guild-verify',
    { guildId: slug === 'night-league' ? '123456789012345678' : '223456789012345678', guildName: slug },
    201,
  );
  const { request } = await owner.post(
    '/api/org-requests',
    {
      proposedSlug: slug,
      proposedName: slug,
      contactUrl: 'https://discord.gg/night',
      activityEvidence: 'Weekly scrims since 2024: https://example.com/brackets',
      representative: { method: 'discord_guild', verificationId: verification.id },
    },
    201,
  );
  await (await login('reviewer')).post(`/api/admin/org-requests/${request.id}/review`, { decision: 'approve' });
  return owner;
}

function files(banned: string[] = ['lithe'], extra: BalancingFileMap = {}): BalancingFileMap {
  const { 'changelog/v0.1.0.md': _draft, ...starter } = createStarterWorkspace({ slug: 'main', name: 'Friday Cup' });
  return {
    ...starter,
    'general.yaml': `survivor:\n  perks:\n    blacklist: [${banned.join(', ')}]\n`,
    'changelog/v1.0.0.md': '---\nversion: "v1.0.0"\n---\n\n- First release.\n',
    ...extra,
  };
}
const BROKEN = files([], { 'general.yaml': 'survivor: [' });

async function personalProject(client: Client, content = files(), name = 'Friday Cup') {
  const { project } = await client.post('/api/projects', { name, files: content }, 201);
  return { project, path: `/api/projects/${project.id}` };
}

/** Reviews the target, then publishes exactly what was reviewed. */
async function publish(client: Client, path: string, target: Json, options: Json = {}, status = 200) {
  const review = await client.post(`${path}/review`, { target: { kind: target.kind, eventId: target.eventId }, ...options });
  return client.post(
    `${path}/publish`,
    {
      snapshotId: review.snapshotId,
      target: {
        ...target,
        ...(target.kind === 'event' && { expectedRevision: review.expectedRevision }),
        ...(target.kind === 'ruleset' && { expectedVersionId: review.expectedVersionId }),
      },
      acknowledgeNewlyAllowed: review.review.acknowledgement.token,
      ...options,
    },
    status,
  );
}

const history = async (client: Client, path: string): Promise<Json[]> => (await client.get(`${path}/snapshots`)).snapshots;
const revisions = async (client: Client, path: string) => (await history(client, path)).map(({ revision }) => revision);

describe('the history of a project', () => {
  /** Uploads versions that differ in a comment, up to `last`. */
  const upload = async (client: Client, path: string, from: number, last: number) => {
    for (let revision = from; revision < last; revision += 1) {
      await client.post(`${path}/upload`, { files: files(['lithe'], { 'notes.yaml': `# ${revision}\n` }), expectedRevision: revision });
    }
  };

  it('lists the versions without errors, newest first and without their findings', async () => {
    const owner = await host();
    const { path, project } = await personalProject(owner);
    for (const revision of [1, 2]) await owner.post(`${path}/upload`, { files: { ...BROKEN, 'notes.yaml': `# ${revision}` }, expectedRevision: revision });
    await upload(owner, path, 3, 4);
    await owner.post(`${path}/upload`, { files: BROKEN, expectedRevision: 4 });
    const { snapshots, limit } = await owner.get(`${path}/snapshots`);
    expect(limit).toBe(20);
    expect(snapshots).toMatchObject([
      { revision: 4, via: 'upload', valid: true, createdBy: { username: 'host' } },
      { revision: 1, id: project.source.id, via: 'upload' },
    ]);
    expect(snapshots[0]).not.toHaveProperty('diagnostics');
    // Of the versions with errors only the newest files are stored.
    expect(sqlite.prepare('SELECT revision FROM project_snapshots WHERE valid = 0').all()).toMatchObject([{ revision: 5 }]);
  });

  it('keeps 20 versions, and older ones only while the project points to them', async () => {
    const owner = await host();
    const { path, project } = await personalProject(owner);
    await owner.put(`${path}/baseline`, { from: 'snapshot', snapshotId: project.source.id });
    await upload(owner, path, 1, 22);
    expect(await revisions(owner, path)).toEqual([...Array.from({ length: 20 }, (_, i) => 22 - i), 1]);
    await owner.delete(`${path}/baseline`);
    expect(await revisions(owner, path)).toEqual(Array.from({ length: 20 }, (_, i) => 22 - i));
    await drainPendingDeletions(env, Date.now() + 11 * MINUTE);
    expect([...objects.keys()].filter((key) => key.startsWith('projects/'))).toHaveLength(20);
  });

  it('stores nothing for files that are the newest already', async () => {
    const owner = await host();
    const { path } = await personalProject(owner);
    await upload(owner, path, 1, 2);
    const stored = objects.size;
    const same = files(['lithe'], { 'notes.yaml': '# 1\n' });
    expect((await owner.post(`${path}/upload`, { files: same, expectedRevision: 2 })).project).toMatchObject({ revision: 2, previousGood: { revision: 1 } });
    expect((await owner.post(`${path}/upload`, { files: same, expectedRevision: 1 }, 409)).error).toBe('project_changed');
    expect((await owner.post(`${path}/restore`, { from: 'good', expectedRevision: 2 })).project.revision).toBe(2);
    expect(objects.size).toBe(stored);
    // Broken files do not count as the newest valid version.
    await owner.post(`${path}/upload`, { files: BROKEN, expectedRevision: 2 });
    expect((await owner.post(`${path}/restore`, { from: 'good', expectedRevision: 3 })).project).toMatchObject({ revision: 4, sourceValid: true });
  });

  it('builds on the live version again when that is restored, also without a new version', async () => {
    const owner = await createOrg();
    const { project } = await owner.post('/api/projects', { orgSlug: 'night-league', slug: 'main', name: 'Main', files: files() }, 201);
    const path = `/api/projects/${project.id}`;
    await publish(owner, path, { kind: 'ruleset' });
    sqlite.prepare("UPDATE projects SET base_version_id = 'another'").run();
    expect((await owner.get(path)).project.published.behindLive).toBe(true);
    const restored = (await owner.post(`${path}/restore`, { from: 'published', expectedRevision: 1 })).project;
    expect(restored).toMatchObject({ revision: 1, published: { behindLive: false } });
  });

  it('opens, compares, exports, restores and keeps any version by its ID', async () => {
    const owner = await host();
    const { path } = await personalProject(owner, files(['dead_hard']));
    await upload(owner, path, 1, 4);
    const [newest, , second, first] = await history(owner, path);
    expect(await owner.get(`${path}/preview?snapshot=${first.id}`)).toMatchObject({ isLatest: false, snapshot: { revision: 1 }, availableCompareBases: ['previous_good'] });
    // Nothing is compared with itself.
    const { previousGood } = (await owner.get(path)).project;
    expect((await owner.get(`${path}/preview?snapshot=${previousGood.id}`)).availableCompareBases).toEqual([]);
    const compared = await owner.get(`${path}/compare?base=${first.id}`);
    expect(compared).toMatchObject({ snapshot: { id: newest.id }, base: { id: first.id, revision: 1 }, review: { newlyAllowed: [{ slug: 'dead_hard' }] } });
    expect((await owner.get(`${path}/compare?base=previous_good&snapshot=${first.id}`)).snapshot.revision).toBe(1);
    const exported = await owner.raw('GET', `${path}/export?snapshot=${second.id}`);
    expect(exported.headers.get('Content-Disposition')).toContain('-r2.zip');
    expect((await owner.put(`${path}/baseline`, { from: 'snapshot', snapshotId: second.id })).project.baseline.revision).toBe(2);
    const { project } = await owner.post(`${path}/restore`, { from: 'snapshot', snapshotId: first.id, expectedRevision: 4 });
    expect(project.source).toMatchObject({ revision: 5, via: 'restore', label: '#1' });
    expect((await owner.get(`${path}/files`)).files['general.yaml']).toContain('dead_hard');

    // Broken files have an ID too, but are neither a preview nor a baseline.
    const broken = (await owner.post(`${path}/upload`, { files: BROKEN, expectedRevision: 5 })).project.source.id;
    await owner.get(`${path}/preview?snapshot=${broken}`, 409);
    expect((await owner.put(`${path}/baseline`, { from: 'snapshot', snapshotId: broken }, 409)).error).toBe('baseline_invalid');
    await owner.get(`${path}/preview?snapshot=oldest`, 400);
  });

  it('never leads to the version of another project', async () => {
    const owner = await host();
    const { path } = await personalProject(owner);
    await upload(owner, path, 1, 2);
    const other = (await personalProject(owner, files(['bond']), 'Other')).project.source.id;
    for (const request of [`preview?snapshot=${other}`, `compare?base=${other}`, `compare?base=previous_good&snapshot=${other}`, `export?snapshot=${other}`]) {
      await owner.get(`${path}/${request}`, 404);
    }
    await owner.post(`${path}/restore`, { from: 'snapshot', snapshotId: other, expectedRevision: 2 }, 404);
    await owner.put(`${path}/baseline`, { from: 'snapshot', snapshotId: other }, 404);
    await owner.delete(`${path}/snapshots/${other}`, 404);
    await (await login('applicant', 'stranger')).get(`${path}/snapshots`, 404);
  });

  it('lets go of a single version, but of none that the project points to', async () => {
    const owner = await host({ mfaEnabled: true });
    const { path } = await personalProject(owner);
    await upload(owner, path, 1, 5);
    await owner.post(`${path}/upload`, { files: BROKEN, expectedRevision: 5 });
    const ids = new Map((await history(owner, path)).map(({ revision, id }) => [revision, id]));
    await owner.put(`${path}/baseline`, { from: 'snapshot', snapshotId: ids.get(1) });
    const source = (await owner.get(path)).project.source.id;
    for (const id of [source, ids.get(5), ids.get(4), ids.get(1)]) {
      expect((await owner.delete(`${path}/snapshots/${id}`, 409)).error).toBe('snapshot_in_use');
    }
    await owner.delete(`${path}/snapshots/${ids.get(2)}`);
    await owner.delete(`${path}/snapshots/${ids.get(2)}`, 404);
    expect(await revisions(owner, path)).toEqual([5, 4, 3, 1]);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'project.snapshot.delete'").get()).toEqual({ n: 1 });
    await drainPendingDeletions(env, Date.now() + 11 * MINUTE);
    expect([...objects.keys()].filter((key) => key.startsWith('projects/'))).toHaveLength(5);

    sqlite.prepare("UPDATE projects SET management = 'github'").run();
    expect((await owner.delete(`${path}/snapshots/${ids.get(3)}`, 409)).error).toBe('project_github_managed');
    await owner.post(`${path}/restore`, { from: 'snapshot', snapshotId: ids.get(3), expectedRevision: 6 }, 409);
    expect(await revisions(owner, path)).toEqual([5, 4, 3, 1]);
    await owner.get(`${path}/preview?snapshot=${ids.get(3)}`);
    await owner.get(`${path}/compare?base=${ids.get(3)}`);
  });

  it('keeps a version that becomes the baseline while another write would let go of it', async () => {
    const owner = await host();
    const { path } = await personalProject(owner);
    await upload(owner, path, 1, 20);
    const oldest = (await history(owner, path)).at(-1)!;
    const storage = env.STORAGE;
    let raced = false;
    // The files are uploaded before the write is committed.
    env.STORAGE = {
      ...storage,
      put: async (...args: Parameters<typeof storage.put>) => {
        const result = await storage.put(...args);
        if (!raced) {
          raced = true;
          await owner.put(`${path}/baseline`, { from: 'snapshot', snapshotId: oldest.id });
        }
        return result;
      },
    } as unknown as typeof storage;
    await upload(owner, path, 20, 21);
    env.STORAGE = storage;
    expect(raced).toBe(true);
    expect((await owner.get(path)).project).toMatchObject({ revision: 21, baseline: { id: oldest.id } });
    expect(await revisions(owner, path)).toHaveLength(21);
  });

  it('looks up stored zips and the history by an index', () => {
    const plan = (sql: string) => sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map(({ detail }) => detail).join('\n');
    expect(plan("SELECT 1 FROM project_snapshots WHERE source_r2_key = 'x'")).toContain('idx_project_snapshots_r2_key');
    const listed = plan("SELECT id FROM project_snapshots WHERE project_id = 'x' AND valid = 1 AND via <> 'baseline' ORDER BY revision DESC");
    expect(listed).toContain('idx_project_snapshots_history');
    expect(listed).not.toContain('TEMP B-TREE');
  });
});

describe('personal projects', () => {
  it('needs an account of 180 days, a verified email and a recent login, but no MFA', async () => {
    for (const facts of [{ accountAgeDays: 7 }, { accountAgeDays: 179 }, { emailVerified: false }, { verifiedDaysAgo: 200 }]) {
      const refused = await (await host(facts)).post('/api/projects', { name: 'Cup' }, 403);
      expect(refused.error, JSON.stringify(facts)).toBe('eligibility_unmet');
    }
    const owner = await host({ accountAgeDays: 180 });
    const { project, path } = await personalProject(owner);
    expect(project).toMatchObject({ owner: { kind: 'personal' }, management: 'rbd', revision: 1, sourceValid: true });

    // Every way to use the server checks again; looking, exporting and deleting stay possible.
    const young = await host({ accountAgeDays: 7 });
    const target = { kind: 'new_event' };
    await young.post(`${path}/upload`, { files: files(), expectedRevision: 1 }, 403);
    await young.post(`${path}/restore`, { from: 'good', expectedRevision: 1 }, 403);
    await young.post(`${path}/review`, { target }, 403);
    await young.post(`${path}/publish`, { snapshotId: project.source.id, target }, 403);
    await young.post(`${path}/share`, {}, 403);
    await young.post(`${path}/mcp-tokens`, { access: 'read', name: 'x' }, 403);
    await young.post(`${path}/github/prepare`, {}, 403);
    await young.put(`${path}/baseline`, { from: 'good' }, 403);
    await young.get(path);
    await young.get(`${path}/preview`);
    expect((await young.raw('GET', `${path}/export`)).headers.get('Content-Type')).toBe('application/zip');
    await young.delete(path);
  });

  it('allows five projects of 2 MiB each', async () => {
    const owner = await host();
    const comment = `# ${'x'.repeat(1000)}\n`.repeat(500);
    const large = files([], Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`notes-${i}.yaml`, comment])));
    // The size of the files counts, however well they compress.
    const zipBase64 = Buffer.from(packBundleZip(large)).toString('base64');
    expect(zipBase64.length).toBeLessThan(MIB);
    expect((await owner.post('/api/projects', { name: 'Big', zipBase64 }, 413)).error).toBe('project_too_large');
    const created = await Promise.all(
      Array.from({ length: 5 }, (_, i) => owner.post('/api/projects', { name: `Cup ${i}` }, 201)),
    );
    expect((await owner.post('/api/projects', { name: 'Sixth' }, 409)).error).toBe('project_limit_reached');
    await owner.delete(`/api/projects/${created[0].project.id}`);
    await owner.post('/api/projects', { name: 'Sixth' }, 201);
    expect((await owner.get('/api/projects')).personal).toMatchObject({ limit: 5, maxBytes: 2 * MIB, projects: { length: 5 } });
  });

  it('refuses stale writes and keeps the last version without errors', async () => {
    const owner = await host();
    const { path } = await personalProject(owner);
    await owner.post(`${path}/upload`, { files: files(['lithe', 'dead_hard']), expectedRevision: 1 });
    expect((await owner.post(`${path}/upload`, { files: files(), expectedRevision: 1 }, 409)).error).toBe('project_changed');
    await owner.post(`${path}/upload`, { files: files() }, 400);
    const race = await Promise.all(
      ['bond', 'kindred'].map((perk) => owner.raw('POST', `${path}/upload`, { files: files([perk]), expectedRevision: 2 })),
    );
    expect(race.map((response) => response.status).sort()).toEqual([200, 409]);

    const { project } = await owner.post(`${path}/upload`, { files: BROKEN, expectedRevision: 3 });
    expect(project).toMatchObject({
      sourceValid: false,
      source: { revision: 4, valid: false },
      good: { revision: 3, valid: true },
      previousGood: { revision: 2 },
    });
    expect(project.source.diagnostics.length).toBeGreaterThan(0);
    expect(await owner.get(`${path}/preview`)).toMatchObject({ isLatest: false, snapshot: { revision: 3 } });
    await owner.get(`${path}/preview?snapshot=source`, 409);
    // Nothing older is published in its place.
    expect((await owner.post(`${path}/review`, { target: { kind: 'new_event' } }, 409)).error).toBe('source_invalid');
    await owner.post(`${path}/publish`, { snapshotId: project.good.id, target: { kind: 'new_event' } }, 409);

    const restored = await owner.post(`${path}/restore`, { from: 'good', expectedRevision: 4 });
    expect(restored.project).toMatchObject({ sourceValid: true, source: { revision: 5, via: 'restore' } });
    expect((await owner.get(`${path}/compare?base=previous_good`)).diff).toBeTruthy();
  });

  it('compares with a chosen baseline, which outlives later versions', async () => {
    const owner = await host();
    const { path } = await personalProject(owner);
    await owner.get(`${path}/compare?base=baseline`, 404);
    await owner.put(`${path}/baseline`, { from: 'good' });
    for (const [i, perk] of ['dead_hard', 'bond', 'kindred'].entries()) {
      await owner.post(`${path}/upload`, { files: files([perk]), expectedRevision: i + 1 });
    }
    const compared = await owner.get(`${path}/compare?base=baseline`);
    expect(compared.review.newlyAllowed).toMatchObject([{ slug: 'lithe' }]);
    expect((await owner.get(path)).project.baseline.revision).toBe(1);
    // Other people see nothing at all.
    const stranger = await login('applicant', 'stranger');
    await stranger.get(path, 404);
    await stranger.put(`${path}/baseline`, { from: 'good' }, 404);
    await owner.delete(`${path}/baseline`);
    // It is a part of the history all the same.
    expect(await revisions(owner, path)).toEqual([4, 3, 2, 1]);
  });

  it('becomes inactive after 180 days without use and is deleted 30 days later, events excepted', async () => {
    let owner = await host();
    const { path, project } = await personalProject(owner);
    clock += 100 * DAY;
    owner = await host();
    await owner.get(path);
    clock += 170 * DAY;
    owner = await host();
    const { event } = await publish(owner, path, { kind: 'new_event', durationDays: 30 });
    clock += 180 * DAY;
    owner = await host();
    const { inactivity } = (await owner.get(path)).project;
    expect(inactivity).toMatchObject({ inactive: true, deletedAt: clock + 30 * DAY });
    expect((await owner.post(`${path}/upload`, { files: files(), expectedRevision: 1 }, 409)).error).toBe('project_inactive');
    await owner.post(`${path}/share`, {}, 409);
    await (await host({ accountAgeDays: 100 })).post(`${path}/reactivate`, {}, 403);
    owner = await host();
    expect((await owner.post(`${path}/reactivate`)).project.inactivity.inactive).toBe(false);
    await owner.post(`${path}/reactivate`, {}, 409);

    clock += 210 * DAY - 1;
    expect(await purgeInactiveProjects(env.DB, clock)).toBe(0);
    clock += 1;
    expect(await purgeInactiveProjects(env.DB, clock)).toBe(1);
    await (await host()).get(path, 404);
    const row = sqlite.prepare('SELECT id, project_id FROM ephemeral_rulesets').get();
    expect(row).toEqual({ id: event.id, project_id: null });
    expect(project.id).toBeTruthy();
  });
});

describe('the preview for project members', () => {
  const GROUPED = (banned: string[] = ['lithe']) => {
    const { 'groups/s-tier.yaml': _starter, ...own } = files(banned, {
      'groups/assignment.yaml': `groups:
  - { slug: covert-tier, name: Secret Tier }
  - { slug: other-tier, name: Other Tier }
exclusive: [[covert-tier, other-tier]]
assignments:
  covert-tier: [the_nurse]
`,
      // Never lifts anything: a warning.
      'groups/covert-tier.yaml': 'survivor:\n  perks:\n    blacklist:\n      - { slug: bond, except: [{ group: other-tier }] } # hush\n',
    });
    return own;
  };

  it('adds the full ruleset and its diagnostics to what players would see', async () => {
    const owner = await host();
    const { path } = await personalProject(owner, GROUPED());
    const preview = await owner.get(`${path}/preview`);
    expect(preview).toMatchObject({
      isLatest: true,
      sourceSnapshot: null,
      sourceDiagnostics: [],
      availableCompareBases: [],
      ruleset: { kind: 'compiled', exclusiveGroups: [['covert-tier', 'other-tier']], killers: { the_nurse: { groupSlugs: ['covert-tier'] } } },
      projection: { kind: 'public' },
    });
    expect(preview.ruleset.killers.the_nurse.rules.survivor_perks.provenance.bond).toMatchObject({ status: 'banned', reason: 'hush' });
    expect(preview.diagnostics).toEqual([expect.objectContaining({ code: 'unused_exception', file: 'groups/covert-tier.yaml', line: 4 })]);
    // The projection is still exactly the public one.
    expect(JSON.stringify(preview.projection)).not.toMatch(/covert|hush|exclusiveGroups/);

    await (await login('applicant', 'stranger')).get(`${path}/preview`, 404);
    await new Client().get(`${path}/preview`, 401);
  });

  it('tells the displayed version from newer files with errors', async () => {
    const owner = await host();
    const { path } = await personalProject(owner, GROUPED());
    await owner.post(`${path}/upload`, { files: GROUPED(['dead_hard']), expectedRevision: 1 });
    await owner.post(`${path}/upload`, { files: BROKEN, expectedRevision: 2 });
    const preview = await owner.get(`${path}/preview`);
    expect(preview).toMatchObject({ isLatest: false, snapshot: { revision: 2, valid: true }, sourceSnapshot: { revision: 3, valid: false } });
    expect(preview.sourceDiagnostics[0]).toMatchObject({ severity: 'error', file: 'general.yaml' });
    expect(preview.diagnostics.every(({ severity }: Json) => severity === 'warning')).toBe(true);
    expect(preview.availableCompareBases).toEqual(['previous_good']);
    await owner.put(`${path}/baseline`, { from: 'good' });
    expect((await owner.get(`${path}/preview`)).availableCompareBases).toEqual(['previous_good', 'baseline']);
    expect((await owner.get(`${path}/preview?snapshot=previous_good`)).availableCompareBases).toEqual(['baseline']);
  });

  it('compares any version and returns the reference without reasons', async () => {
    const owner = await host();
    const { path } = await personalProject(owner, GROUPED());
    await owner.post(`${path}/upload`, { files: GROUPED(['dead_hard']), expectedRevision: 1 });
    await owner.put(`${path}/baseline`, { from: 'good' });
    const compared = await owner.get(`${path}/compare?base=previous_good`);
    expect(compared.before).toMatchObject({ kind: 'compiled', baseline: { rules: { survivor_perks: { banned: ['lithe'] } } } });
    expect(JSON.stringify(compared.before)).not.toContain('"provenance"');
    const older = await owner.get(`${path}/compare?base=baseline&snapshot=previous_good`);
    expect(older).toMatchObject({ snapshot: { revision: 1 }, review: { newlyAllowed: [{ slug: 'dead_hard' }] } });
    await owner.get(`${path}/compare?base=published`, 404);
  });

  it('keeps all of it out of the preview link', async () => {
    const owner = await host();
    const { path } = await personalProject(owner, GROUPED());
    const { token } = await owner.post(`${path}/share`, {}, 201);
    await owner.post(`${path}/upload`, { files: BROKEN, expectedRevision: 1 });
    const response = await new Client().raw('GET', `/api/shared/${token}`);
    const text = await response.text();
    expect(Object.keys(JSON.parse(text)).sort()).toEqual(['expiresAt', 'preview', 'projection', 'updatedAt']);
    for (const secret of ['ruleset"', 'diagnostics', 'exclusiveGroups', 'sourceSnapshot', 'availableCompareBases', 'covert-tier', 'Secret Tier', 'other-tier', 'hush', 'groupSlugs', '.yaml']) {
      expect(text, secret).not.toContain(secret);
    }
  });
});

describe('publishing events from a project', () => {
  it('creates several events and updates each explicitly, five minutes apart', async () => {
    const owner = await host();
    const { path } = await personalProject(owner);
    const first = (await publish(owner, path, { kind: 'new_event' })).event;
    const second = (await publish(owner, path, { kind: 'new_event', durationDays: 3 })).event;
    expect(first.endsAt).toBe(clock + 14 * DAY);

    await owner.post(`${path}/upload`, { files: files(['lithe', 'dead_hard']), expectedRevision: 1 });
    const { project } = await owner.get(path);
    expect(project.events).toHaveLength(2);
    expect(project.events.every((event: Json) => event.hasUnpublishedChanges)).toBe(true);
    // Changing the project changes no event.
    const player = new Client();
    const banned = async (id: string) =>
      JSON.stringify((await player.get(`/api/public/events/${id}`)).projection).includes('dead_hard');
    const before = await player.get(`/api/public/events/${first.id}`);

    const updated = await publish(owner, path, { kind: 'event', eventId: first.id });
    expect(updated.event.revision).toBe(2);
    expect(updated.project.events.find((event: Json) => event.id === first.id).hasUnpublishedChanges).toBe(false);
    expect(updated.project.events.find((event: Json) => event.id === second.id).hasUnpublishedChanges).toBe(true);
    expect((await player.get(`/api/public/events/${first.id}`)).projection).not.toEqual(before.projection);
    expect(await banned(first.id)).toBe(true);

    expect((await publish(owner, path, { kind: 'event', eventId: first.id }, {}, 429)).error).toBe('update_too_soon');
    clock += 5 * MINUTE;
    await publish(owner, path, { kind: 'event', eventId: first.id });

    // Direct uploads cannot go around the project, and another project cannot take the event.
    expect((await owner.put(`/api/events/${first.id}`, { files: files() }, 409)).error).toBe('event_managed_by_project');
    const other = await personalProject(owner, files(), 'Other');
    const taken = await owner.post(`${other.path}/review`, { target: { kind: 'event', eventId: first.id } }, 409);
    expect(taken.error).toBe('event_managed_by_project');

    // Deleting the project leaves both events as they are.
    await owner.delete(path);
    await player.get(`/api/public/events/${first.id}`);
    await player.get(`/api/public/events/${second.id}`);
  });

  it('publishes only what was reviewed', async () => {
    const owner = await host();
    const { path, project } = await personalProject(owner);
    const review = await owner.post(`${path}/review`, { target: { kind: 'new_event' } });
    expect(review).toMatchObject({ snapshotId: project.source.id, diff: null, visibility: { allowTextExport: true, allowDataDownload: false } });
    await owner.post(`${path}/upload`, { files: files(['bond']), expectedRevision: 1 });
    const stale = await owner.post(`${path}/publish`, { snapshotId: review.snapshotId, target: { kind: 'new_event' } }, 409);
    expect(stale.error).toBe('project_changed');
    expect((await owner.get(path)).project.events).toEqual([]);

    const { event } = await publish(owner, path, { kind: 'new_event' });
    await owner.post(`${path}/upload`, { files: files(['kindred']), expectedRevision: 2 });
    const update = await owner.post(`${path}/review`, { target: { kind: 'event', eventId: event.id } });
    // A hotfix after the review changes the public version, so the review no longer holds.
    await owner.post(`/api/events/${event.id}/hotfix`, { hotfix: { disabledKillers: ['the_oni'] } });
    const late = await owner.post(
      `${path}/publish`,
      {
        snapshotId: update.snapshotId,
        target: { kind: 'event', eventId: event.id, expectedRevision: update.expectedRevision },
        acknowledgeNewlyAllowed: update.review.acknowledgement.token,
      },
      409,
    );
    expect(late.error).toBe('event_conflict');
  });

  it('applies hotfixes to the public version only and keeps them until they are withdrawn', async () => {
    const owner = await host();
    const { path } = await personalProject(owner);
    const { event } = await publish(owner, path, { kind: 'new_event' });
    const HOTFIX = `/api/events/${event.id}/hotfix`;
    const player = new Client();
    const oni = async () => (await player.get(`/api/public/events/${event.id}`)).projection.killers.the_oni.status;

    const fixed = await owner.post(HOTFIX, { hotfix: { disabledKillers: ['the_oni'], reason: 'Bug' } });
    expect(fixed.event).toMatchObject({ revision: 2, hotfix: { disabledKillers: ['the_oni'] } });
    expect(await oni()).toBe('banned');
    // The draft is untouched, and hotfixes do not wait for or delay formal updates.
    expect((await owner.get(path)).project).toMatchObject({ revision: 1, events: [{ hasUnpublishedChanges: false }] });
    await owner.post(HOTFIX, { hotfix: { bannedSurvivorPerks: ['bond'] } });

    await owner.post(`${path}/upload`, { files: files(['lithe', 'dead_hard']), expectedRevision: 1 });
    const target = { kind: 'event', eventId: event.id };
    const kept = await publish(owner, path, target);
    expect(kept.event.hotfix).toMatchObject({ disabledKillers: ['the_oni'] });
    expect(JSON.stringify(kept.event.hotfix)).toContain('bond');
    expect(await oni()).toBe('banned');
    clock += 5 * MINUTE;
    // No kind of publication withdraws it.
    const { snapshotId, expectedRevision } = await owner.post(`${path}/review`, { target });
    const DISCARD = { hotfixResolution: 'discard' };
    const refusals = [
      ...[{ ...target, expectedRevision }, { kind: 'new_event' }].flatMap((each) => [
        owner.post(`${path}/review`, { target: { ...each, expectedRevision: undefined }, ...DISCARD }, 400),
        owner.post(`${path}/publish`, { snapshotId, target: each, ...DISCARD }, 400),
      ]),
    ];
    for (const refusal of refusals) expect((await refusal).error).toBe('hotfix_discard_unsupported');
    expect(await oni()).toBe('banned');
    const dropped = await owner.post(HOTFIX, { hotfix: null }, 409);
    await owner.post(HOTFIX, { hotfix: null, acknowledgeNewlyAllowed: dropped.review.acknowledgement.token });
    expect(await oni()).toBe('allowed');

    // Also while GitHub manages the project, with a limit of their own.
    sqlite.prepare("UPDATE projects SET management = 'github'").run();
    await owner.post(HOTFIX, { hotfix: { disabledKillers: ['the_oni'] } });
    const cleared = await owner.post(HOTFIX, { hotfix: null }, 409);
    expect(cleared.error).toBe('review_acknowledgement_required');
    await owner.post(HOTFIX, { hotfix: null, acknowledgeNewlyAllowed: cleared.review.acknowledgement.token });
    // Rulings are edited one at a time, and an allowance takes two requests: twenty more edits must go through.
    const note = (text: string, status = 200) => owner.post(HOTFIX, { hotfix: { globalNotesOverride: text } }, status);
    for (let i = 0; i < 20; i += 1) await note(`Note ${i}`);
    sqlite.prepare("UPDATE rate_limits SET request_count = 59 WHERE bucket_key LIKE 'event-hotfix:%'").run();
    await note('The last one');
    expect((await note('One more', 429)).error).toBe('rate_limited');
  });

  it('manages the temporary rulings of an event across its updates', async () => {
    const owner = await host();
    const { path } = await personalProject(owner);
    const { event } = await publish(owner, path, { kind: 'new_event' });
    const HOTFIX = `/api/events/${event.id}/hotfix`;
    const player = new Client();
    const perks = async (killer: string) => (await player.get(`/api/public/events/${event.id}`)).projection.killers[killer].rules.survivor_perks;
    const ban = { category: 'survivor_perks', slug: 'bond', verdict: 'banned', killers: ['the_nurse'] };

    const applied = await owner.post(HOTFIX, { change: { apply: [ban] }, expectedRevision: 1 });
    expect(applied.event.revision).toBe(2);
    expect((await perks('the_nurse')).banned).toContain('bond');
    expect((await perks('the_oni')).allowed).toContain('bond');
    expect((await owner.post(HOTFIX, { change: { apply: [ban] }, expectedRevision: 1 }, 409)).error).toBe('event_conflict');
    // Only the creator sees who did it.
    await player.get(HOTFIX, 401);
    expect(await owner.get(HOTFIX)).toMatchObject({
      revision: 2,
      rulings: [{ slug: 'bond', killer: 'the_nurse', applied: { at: clock, by: {} }, reasonEdited: null }],
      history: [{ versionLabel: 'rev-2', changes: [{ change: 'applied', slug: 'bond' }] }],
    });

    clock += 5 * MINUTE;
    const updated = await publish(owner, path, { kind: 'event', eventId: event.id });
    expect(updated.event.hotfix.rulings).toHaveLength(1);
    const lift = { change: { withdraw: [{ category: 'survivor_perks', slug: 'bond', killer: 'the_nurse' }] } };
    const refused = await owner.post(HOTFIX, lift, 409);
    expect(refused.error).toBe('review_acknowledgement_required');
    const lifted = await owner.post(HOTFIX, { ...lift, acknowledgeNewlyAllowed: refused.review.acknowledgement.token });
    expect(lifted.event).toMatchObject({ hotfix: null });
    expect((await owner.get(HOTFIX)).history).toHaveLength(2);
  });

  it('shows the current rulings although another save replaces the stored rules during the read', async () => {
    const owner = await host();
    const { path } = await personalProject(owner);
    const { event } = await publish(owner, path, { kind: 'new_event' });
    const HOTFIX = `/api/events/${event.id}/hotfix`;
    const storage = env.STORAGE;
    let reads = 0;
    // The event is read, then somebody saves, which deletes the objects that the read is about to ask for.
    const racing = (saves: number) => ({
      ...storage,
      get: async (key: string) => {
        reads += 1;
        if (reads <= saves) {
          env.STORAGE = storage;
          await owner.post(HOTFIX, { change: { apply: [{ category: 'survivor_perks', slug: 'bond', verdict: 'banned', reason: `Save ${reads}` }] } });
          env.STORAGE = racing(saves);
        }
        return storage.get(key);
      },
    }) as unknown as typeof storage;
    env.STORAGE = racing(1);
    expect(await owner.get(HOTFIX)).toMatchObject({ revision: 2, rulings: [{ slug: 'bond', reason: 'Save 1', applied: { at: clock } }], history: [{ versionLabel: 'rev-2' }] });

    // Rules that are gone without a newer revision stay an error.
    env.STORAGE = { ...storage, get: async () => null } as unknown as typeof storage;
    expect((await owner.get(HOTFIX, 500)).error).toBe('storage_error');
  });
});

describe('reads and writes of an event that another request replaces meanwhile', () => {
  const COMMENT = { 'general.yaml': `# Only a comment\n${files()['general.yaml']}` };
  let owner: Client;
  let path: string;
  let id: string;
  let EVENT: string;
  let PUBLIC: string;
  let HOTFIX: string;

  beforeEach(async () => {
    owner = await host();
    ({ path } = await personalProject(owner));
    id = (await publish(owner, path, { kind: 'new_event' })).event.id;
    EVENT = `/api/events/${id}`;
    PUBLIC = `/api/public/events/${id}`;
    HOTFIX = `${EVENT}/hotfix`;
  });

  const ban = (slug: string) => ({ change: { apply: [{ category: 'survivor_perks', slug, verdict: 'banned' }] } });
  /** A save by somebody else: revision 2, whose predecessor's objects are gone. */
  const save = () => owner.post(HOTFIX, ban('bond'));
  const settings = (body: Json) => owner.call('PATCH', `${EVENT}/settings`, body);
  const eventObjects = () => [...objects.keys()].filter((key) => key.startsWith('ephemeral/'));
  const row = () => sqlite.prepare('SELECT * FROM ephemeral_rulesets WHERE id = ?').get(id) as Json;
  const audited = (action: string) => sqlite.prepare('SELECT COUNT(*) AS n FROM audit_logs WHERE action = ?').get(action)!.n;
  const hide = async () => sqlite.prepare("UPDATE ephemeral_rulesets SET moderation_status = 'hidden'").run();
  const READS = (): Array<[Client, string]> => [
    [new Client(), PUBLIC],
    [new Client(), `${PUBLIC}/export?format=markdown`],
    [new Client(), `${PUBLIC}/export?format=text`],
    [owner, `${PUBLIC}/export?format=json`],
    [owner, `${PUBLIC}/export?format=zip`],
    [owner, `${EVENT}/dump?format=markdown`],
    [owner, `${EVENT}/dump?format=zip`],
  ];

  it('shows the public page of the newer revision, rules and details alike', async () => {
    const race = beforeStorageReads(env, save);
    const { event, projection } = await new Client().get(PUBLIC);
    expect(race.reads).toBe(2);
    expect(event).toMatchObject({ revision: 2, hotfixAt: clock });
    expect(projection.killers.the_oni.rules.survivor_perks.banned).toContain('bond');
  });

  it('exports the newer revision under its own name', async () => {
    for (const [i, [client, url]] of READS().slice(1).entries()) {
      const race = beforeStorageReads(env, () => owner.post(HOTFIX, { hotfix: { globalNotesOverride: `Note ${i}` } }));
      const response = await client.raw('GET', url);
      race.restore();
      expect(response.status, url).toBe(200);
      expect(response.headers.get('Content-Disposition'), url).toContain(`-rev-${i + 2}.`);
      if (/markdown|text|json/.test(url)) expect(await response.text(), url).toContain(`Note ${i}`);
    }
  });

  it('checks who may see what again before it answers with the newer revision', async () => {
    const attempts: Array<[string, () => Promise<unknown>, number, string]> = [
      [PUBLIC, hide, 404, 'not_found'],
      [`${PUBLIC}/export?format=markdown`, hide, 404, 'not_found'],
      [PUBLIC, async () => (clock = row().purge_at), 410, 'event_expired'],
      [`${PUBLIC}/export?format=markdown`, () => settings({ visibility: { allowTextExport: false } }), 403, 'text_export_disabled'],
      [PUBLIC, () => owner.delete(EVENT), 404, 'not_found'],
    ];
    const before = clock;
    for (const [url, change, status, code] of attempts) {
      const race = beforeStorageReads(env, async () => {
        await save().catch(() => owner.post(HOTFIX, { hotfix: { globalNotesOverride: 'Again' } }));
        await change();
      });
      const refused = await new Client().raw('GET', url);
      race.restore();
      expect([refused.status, ((await refused.json()) as Json).error], url).toEqual([status, code]);
      expect(refused.headers.get('Cache-Control')).toBe('no-store');
      clock = before;
      sqlite.prepare("UPDATE ephemeral_rulesets SET moderation_status = 'active', hotfix_json = NULL").run();
    }
  });

  it('reports data that is lost, after one look, and stops when every read meets a new revision', async () => {
    const storage = env.STORAGE;
    for (const [client, url] of READS()) {
      env.STORAGE = { ...storage, get: async () => null } as unknown as typeof storage;
      const lost = beforeStorageReads(env, async () => undefined);
      expect((await client.get(url, 500)).error, url).toBe('storage_error');
      expect(lost.reads, url).toBe(1);
    }
    env.STORAGE = storage;
    const race = beforeStorageReads(env, (n) => owner.post(HOTFIX, { hotfix: { globalNotesOverride: `Note ${n}` } }), { times: 99 });
    expect((await new Client().get(PUBLIC, 500)).error).toBe('storage_error');
    expect(race.reads).toBe(4);
  });

  it('reviews the draft against one revision, which can then be published', async () => {
    await owner.post(`${path}/upload`, { files: files(['dead_hard']), expectedRevision: 1 });
    const race = beforeStorageReads(env, save);
    const review = await owner.post(`${path}/review`, { target: { kind: 'event', eventId: id } });
    race.restore();
    expect(review).toMatchObject({ expectedRevision: 2, hotfix: { rulings: [{ slug: 'bond' }] } });
    expect(review.review.newlyAllowed).toMatchObject([{ slug: 'lithe' }]);
    const target = { kind: 'event', eventId: id, expectedRevision: review.expectedRevision };
    const body = { snapshotId: review.snapshotId, target };
    expect((await owner.post(`${path}/publish`, body, 409)).error).toBe('review_acknowledgement_required');
    const { event } = await owner.post(`${path}/publish`, { ...body, acknowledgeNewlyAllowed: review.review.acknowledgement.token });
    expect(event).toMatchObject({ revision: 3, hotfix: { rulings: [{ slug: 'bond' }] } });

    const hidden = beforeStorageReads(env, async () => {
      await owner.post(HOTFIX, ban('kindred'));
      await hide();
    });
    expect((await owner.post(`${path}/review`, { target: { kind: 'event', eventId: id } }, 403)).error).toBe('event_hidden');
    hidden.restore();
  });

  it.each([
    ['temporary rulings', 1],
    ['temporary rulings, at their second read', 2],
    ['a formal update', 1],
  ])('never saves %s over a newer revision', async (name, at) => {
    await owner.post(`${path}/upload`, { files: files(['lithe', 'dead_hard']), expectedRevision: 1 });
    const { snapshotId } = await owner.post(`${path}/review`, { target: { kind: 'event', eventId: id } });
    const race = beforeStorageReads(env, async (n) => n === at && save(), { times: at });
    const refused = name.startsWith('a formal')
      ? await owner.post(`${path}/publish`, { snapshotId, target: { kind: 'event', eventId: id, expectedRevision: 1 } }, 409)
      : await owner.post(HOTFIX, ban('kindred'), 409);
    race.restore();
    expect(refused).toMatchObject({ error: 'event_conflict', revision: 2 });
    // Only the other save counts, once, and nothing is left behind.
    expect(row()).toMatchObject({ revision: 2, last_formal_update_at: null });
    expect(row().hotfix_json).not.toContain('kindred');
    expect([audited('ephemeral_event.hotfix'), audited('ephemeral_event.update')]).toEqual([1, 0]);
    expect(eventObjects().sort()).toEqual([row().compiled_ir_r2_key, row().source_bundle_r2_key].sort());
  });

  it('tells a save apart from an event that is hidden, deleted or lost', async () => {
    const attempt = async (change: () => Promise<unknown>, status: number) => {
      const race = beforeStorageReads(env, change);
      const { error } = await owner.post(HOTFIX, ban('kindred'), status);
      race.restore();
      return error;
    };
    const storage = env.STORAGE;
    env.STORAGE = { ...storage, get: async () => null } as unknown as typeof storage;
    expect(await attempt(async () => undefined, 500)).toBe('storage_error');
    env.STORAGE = storage;
    expect(await attempt(async () => { await save(); await hide(); }, 403)).toBe('event_hidden');
    sqlite.prepare("UPDATE ephemeral_rulesets SET moderation_status = 'active'").run();
    expect(await attempt(() => owner.delete(EVENT), 404)).toBe('not_found');
  });

  it('takes the baseline from the revision that it names, and stores it once', async () => {
    const race = beforeStorageReads(env, save);
    const { project } = await owner.put(`${path}/baseline`, { from: 'event', eventId: id });
    race.restore();
    expect(project.baseline).toMatchObject({ label: `${id} rev-2` });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM project_snapshots WHERE via = 'baseline'").get()).toEqual({ n: 1 });
  });

  it('sets and clears the baseline without compiling the project to compare it', async () => {
    await owner.post(`${path}/upload`, { files: files(['lithe'], COMMENT), expectedRevision: 1 });
    const uncompared = [{ hasUnpublishedChanges: true, onlyFilesChanged: null }];
    const set = (await owner.put(`${path}/baseline`, { from: 'good' })).project;
    expect(set).toMatchObject({ baseline: { revision: 2 }, events: uncompared, liveEvents: uncompared });
    expect((await owner.delete(`${path}/baseline`)).project).toMatchObject({ baseline: null, events: uncompared });
    expect((await owner.get(path)).project.events).toMatchObject([{ onlyFilesChanged: true }]);
  });

  it('compares the project with the revision that it lists', async () => {
    await owner.post(`${path}/upload`, { files: files(['lithe'], COMMENT), expectedRevision: 1 });
    const race = beforeStorageReads(env, save);
    expect((await owner.get(path)).project.events).toMatchObject([{ revision: 2, hasUnpublishedChanges: true, onlyFilesChanged: true }]);
    race.restore();
    // The project stays readable while the event's data is lost, and without an event that is gone.
    const storage = env.STORAGE;
    env.STORAGE = { ...storage, get: async (key: string) => (key.startsWith('ephemeral/') ? null : storage.get(key)) } as unknown as typeof storage;
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect((await owner.get(path)).project.events).toMatchObject([{ revision: 2, onlyFilesChanged: false }]);
    expect(logged).toHaveBeenCalledOnce();
    logged.mockRestore();
    env.STORAGE = storage;
    const deleted = beforeStorageReads(env, () => owner.delete(EVENT));
    expect((await owner.get(path)).project.events).toEqual([]);
    deleted.restore();
  });

  it('is not found while it is being deleted, and leaves nothing behind', async () => {
    const stale = row();
    await save();
    const storage = env.STORAGE;
    let seen: number | undefined;
    env.STORAGE = {
      ...storage,
      delete: async (keys: string[]) => {
        await storage.delete(keys);
        seen = (await new Client().raw('GET', PUBLIC)).status;
      },
    } as unknown as typeof storage;
    // The row was read before the save.
    await deleteEphemeralEvent(env, stale, owner.userId, clock, 'ephemeral_event.delete');
    env.STORAGE = storage;
    expect(seen).toBe(404);
    expect(eventObjects()).toEqual([]);
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM r2_pending_deletions').get()).toEqual({ n: 0 });
    await deleteEphemeralEvent(env, stale, owner.userId, clock, 'ephemeral_event.delete');
    expect(audited('ephemeral_event.delete')).toBe(1);
  });

  it('leaves the objects of a deleted event to the cron when R2 fails', async () => {
    const storage = env.STORAGE;
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    env.STORAGE = { ...storage, delete: () => Promise.reject(new Error('R2 is down')) } as unknown as typeof storage;
    await owner.delete(EVENT);
    env.STORAGE = storage;
    logged.mockRestore();
    await new Client().get(PUBLIC, 404);
    expect(eventObjects()).toHaveLength(2);
    expect(await drainPendingDeletions(env, Date.now())).toMatchObject({ deleted: 2, failed: 0 });
    expect(eventObjects()).toEqual([]);
  });

  /** Lets `change` happen just before the next write to D1. */
  const beforeWrite = (change: () => Promise<unknown>) => {
    const { DB } = env;
    env.DB = {
      prepare: (sql: string) => DB.prepare(sql),
      batch: async (statements: Parameters<typeof DB.batch>[0]) => {
        env.DB = DB;
        await change();
        return DB.batch(statements);
      },
    } as unknown as typeof DB;
  };

  it('keeps the name of an update that is published while settings are saved', async () => {
    const renamed = files(['lithe'], { 'manifest.yaml': files()['manifest.yaml']!.replaceAll('Friday Cup', 'Sunday Cup') });
    await owner.post(`${path}/upload`, { files: renamed, expectedRevision: 1 });
    beforeWrite(() => publish(owner, path, { kind: 'event', eventId: id }));
    const { event } = await settings({ archived: true });
    expect(event).toMatchObject({ revision: 2, name: 'Sunday Cup', effectiveStatus: 'archived' });
    beforeWrite(() => owner.delete(EVENT));
    expect((await owner.call('PATCH', `${EVENT}/settings`, { archived: true }, 404)).error).toBe('not_found');
    expect(audited('ephemeral_event.settings')).toBe(1);
  });

  it('does the same for the settings of a published ruleset', async () => {
    const organizer = await createOrg('night-league', 'organizer');
    const org = { orgSlug: 'night-league', slug: 'main', name: 'Main' };
    const { project } = await organizer.post('/api/projects', { ...org, files: files() }, 201);
    const draft = `/api/projects/${project.id}`;
    await publish(organizer, draft, { kind: 'ruleset' });
    const renamed = files(['lithe'], { 'manifest.yaml': files()['manifest.yaml']!.replaceAll('Friday Cup', 'Sunday Cup') });
    await organizer.post(`${draft}/upload`, { files: renamed, expectedRevision: 1 });
    beforeWrite(() => publish(organizer, draft, { kind: 'ruleset', versionTag: 'v2' }));
    const { ruleset } = await organizer.call('PATCH', '/api/orgs/night-league/rulesets/main/settings', { isListed: false });
    expect(ruleset).toMatchObject({ name: 'Sunday Cup', isListed: false });
  });

  it('says that a project was deleted while its files were read, but reports lost files', async () => {
    const remove = async () => {
      await owner.delete(path);
      await drainPendingDeletions(env, Date.now());
    };
    const storage = env.STORAGE;
    env.STORAGE = { ...storage, get: async () => null } as unknown as typeof storage;
    expect((await owner.get(`${path}/files`, 500)).error).toBe('storage_error');
    env.STORAGE = storage;
    const race = beforeStorageReads(env, remove, { prefix: 'projects/' });
    expect((await owner.get(`${path}/files`, 404)).error).toBe('not_found');
    race.restore();
  });
});

describe('organization projects', () => {
  it('follows the published ruleset and limits unpublished projects to ten', async () => {
    const owner = await createOrg();
    const org = { orgSlug: 'night-league' };
    for (let i = 0; i < 10; i += 1) await owner.post('/api/projects', { ...org, slug: `season-${i}`, name: 'S' }, 201);
    expect((await owner.post('/api/projects', { ...org, slug: 'extra', name: 'S' }, 409)).error).toBe('project_limit_reached');
    expect((await owner.post('/api/projects', { ...org, slug: 'season-1', name: 'S' }, 409)).error).toBe('project_exists');
    const { organizations } = await owner.get('/api/projects');
    const path = `/api/projects/${organizations[0].projects.find((p: Json) => p.slug === 'season-0').id}`;

    const upload = await owner.post(`${path}/upload`, { files: files(), expectedRevision: 1 });
    expect(upload.project.source.valid).toBe(true);
    const { version, project } = await publish(owner, path, { kind: 'ruleset' });
    expect(version).toMatchObject({ versionTag: 'v1.0.0' });
    expect(project.published).toMatchObject({ hasUnpublishedChanges: false, behindLive: false });
    expect((await owner.get(`${path}/preview`)).availableCompareBases).toContain('published');
    // A draft is compared with the published files. The hotfix on top is not part of either.
    await owner.post('/api/orgs/night-league/rulesets/season-0/hotfix', {
      change: { apply: [{ category: 'survivor_perks', slug: 'bond', verdict: 'banned' }] },
    });
    const { diff, review } = await owner.get(`${path}/compare?base=published`);
    expect(JSON.stringify([diff, review])).not.toContain('bond');
    // A published ruleset frees its slot.
    await owner.post('/api/projects', { ...org, slug: 'extra', name: 'S' }, 201);
    expect((await owner.get('/api/projects')).organizations[0]).toMatchObject({ unpublishedCount: 10, unpublishedLimit: 10 });

    // Deleting the project keeps the ruleset, and a new one starts from the live files.
    await owner.delete(path);
    expect((await owner.get('/api/orgs/night-league/rulesets/season-0/versions')).versions).toHaveLength(2);
    const again = await owner.post('/api/projects', { ...org, slug: 'season-0', name: 'S' }, 201);
    expect(again.project.published).toMatchObject({ hasUnpublishedChanges: false, behindLive: false });
  });

  it('starts from no rules, from the live version or from another published ruleset', async () => {
    const owner = await createOrg();
    const org = { orgSlug: 'night-league' };
    const source = files(['lithe'], { 'manifest.yaml': `${files()['manifest.yaml']}description: "Theirs"\n` });
    const { project: first } = await owner.post('/api/projects', { ...org, slug: 'main', name: 'Main', files: source }, 201);
    const { version } = await publish(owner, `/api/projects/${first.id}`, { kind: 'ruleset' });
    await owner.delete(`/api/projects/${first.id}`);
    const base = { ...org, rulesetSlug: 'main' };
    const start = async (client: Client, input: Json) => {
      const { project } = await client.post('/api/projects', { name: 'New', ...input }, 201);
      const { files: content } = await client.get(`/api/projects/${project.id}/files`);
      return { project, content };
    };
    const discard = ({ project }: Json) => owner.delete(`/api/projects/${project.id}`);

    // The own slug: the live rules, or a replacement that still knows what is live.
    const live = await start(owner, { ...org, slug: 'main', base: 'live' });
    expect(live.project.published).toMatchObject({ hasUnpublishedChanges: false, behindLive: false });
    await discard(live);
    const empty = await start(owner, { ...org, slug: 'main', base: 'empty' });
    expect(Object.keys(empty.content).sort()).toEqual(['general.yaml', 'manifest.yaml']);
    expect(empty.project).toMatchObject({ source: { via: 'create', valid: true }, published: { hasUnpublishedChanges: true, behindLive: false } });
    await discard(empty);
    await owner.post('/api/projects', { ...org, slug: 'other', name: 'S', base: 'live' }, 404);
    await owner.post('/api/projects', { name: 'S', base: 'empty', files: files() }, 400);

    // Downloads are off: members may copy, others may not.
    const outsider = await host();
    expect((await outsider.post('/api/projects', { name: 'S', base }, 403)).error).toBe('download_disabled');
    const own = await start(owner, { ...org, slug: 'season-2', name: 'Season 2', base });
    expect(own.project).toMatchObject({ slug: 'season-2', published: null, source: { via: 'copy', valid: true, label: 'night-league/main v1.0.0' } });
    const audit = sqlite.prepare("SELECT metadata_json FROM audit_logs WHERE action = 'project.create' AND target_id = ?").get(own.project.id) as Json;
    expect(JSON.parse(audit.metadata_json).basedOn).toEqual({ ...base, versionTag: 'v1.0.0' });

    sqlite.prepare('UPDATE rulesets SET allow_data_download = 1').run();
    const { project, content } = await start(outsider, { name: 'Mine', base });
    expect(project.source.valid).toBe(true);
    expect(content['general.yaml']).toBe(source['general.yaml']);
    expect(content['manifest.yaml']).toContain('name: "Mine"');
    expect(content['manifest.yaml']).not.toContain('Theirs');
    expect(Object.keys(content).some((path) => path.startsWith('changelog/'))).toBe(false);

    // What the public cannot open is no base either.
    const [listed] = (await owner.get('/api/projects')).organizations[0].rulesets;
    expect(listed).toMatchObject({ slug: 'main', latestVersionTag: 'v1.0.0', hasHotfix: false, usableAsBase: true });
    sqlite.prepare('UPDATE ruleset_versions SET hidden_at = 1 WHERE id = ?').run(version.id);
    await outsider.post('/api/projects', { name: 'S', base }, 404);
    expect((await owner.get('/api/projects')).organizations[0].rulesets[0]).toMatchObject({ slug: 'main', usableAsBase: false });
    sqlite.prepare('UPDATE ruleset_versions SET hidden_at = NULL').run();
    sqlite.prepare("UPDATE rulesets SET moderation_status = 'hidden'").run();
    await outsider.post('/api/projects', { name: 'S', base }, 404);
  });

  it('keeps the seven-day editors, who may draft but need MFA to publish', async () => {
    const owner = await createOrg();
    const { inviteToken } = await owner.post('/api/orgs/night-league/invites', { role: 'editor' }, 201);
    const facts = { accountAgeDays: 8, mfaEnabled: false };
    const editor = await login('collaborator', 'eddie', facts);
    await editor.post(`/api/invites/${inviteToken}/accept`);
    const { project } = await editor.post('/api/projects', { orgSlug: 'night-league', slug: 'main', name: 'M', files: files() }, 201);
    const path = `/api/projects/${project.id}`;
    const review = await editor.post(`${path}/review`, { target: { kind: 'ruleset' } });
    const body = { snapshotId: review.snapshotId, target: { kind: 'ruleset', expectedVersionId: null } };
    await editor.post(`${path}/publish`, body, 403);
    await editor.post('/api/projects', { name: 'Personal' }, 403);
    await editor.delete(path, 403);
    const withMfa = await login('collaborator', 'eddie', { ...facts, mfaEnabled: true });
    await withMfa.post(`${path}/publish`, body);
    // Reviewed against no live version, so publishing twice conflicts.
    await withMfa.post(`${path}/publish`, body, 409);
  });

  it('never publishes across owners, and copies the source only', async () => {
    const owner = await createOrg();
    const { path, project } = await personalProject(owner);
    await owner.post(`${path}/share`, {}, 201);
    for (const target of [{ kind: 'ruleset' }]) {
      expect((await owner.post(`${path}/review`, { target }, 403)).error).toBe('cross_owner_publication');
    }
    const outsider = await host();
    const theirs = await personalProject(outsider);
    await outsider.post(`${theirs.path}/copy`, { orgSlug: 'night-league', slug: 'main' }, 403);
    await owner.post(`${theirs.path}/copy`, { orgSlug: 'night-league', slug: 'main' }, 404);

    const copy = await owner.post(`${path}/copy`, { orgSlug: 'night-league', slug: 'main' }, 201);
    expect(copy.project).toMatchObject({
      owner: { kind: 'org', orgSlug: 'night-league' },
      management: 'rbd',
      share: null,
      published: null,
      source: { via: 'copy', valid: true },
    });
    expect(copy.project.id).not.toBe(project.id);
    const orgPath = `/api/projects/${copy.project.id}`;
    expect((await owner.post(`${orgPath}/review`, { target: { kind: 'new_event' } }, 403)).error).toBe('cross_owner_publication');
    await owner.post(`${orgPath}/copy`, { orgSlug: 'night-league', slug: 'two' }, 403);
    // Suspending the organization stops writing, not exporting.
    sqlite.prepare('UPDATE organizations SET suspended_at = 1').run();
    await owner.post(`${orgPath}/upload`, { files: files(), expectedRevision: 1 }, 403);
    expect((await owner.raw('GET', `${orgPath}/export`)).status).toBe(200);
  });
});

describe('preview links', () => {
  it('shows only the newest working version, for seven days, without a login', async () => {
    const owner = await host();
    const { path, project } = await personalProject(owner);
    const { token, expiresAt } = await owner.post(`${path}/share`, {}, 201);
    expect(expiresAt).toBe(clock + 7 * DAY);
    expect(JSON.stringify(sqlite.prepare('SELECT * FROM project_share_links').all())).not.toContain(token);
    const SHARED = `/api/shared/${token}`;

    const player = new Client();
    const response = await player.raw('GET', SHARED);
    expect(response.status).toBe(200);
    // Not cached, so that revoking the link takes effect at once.
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('X-Robots-Tag')).toContain('noindex');
    const text = await response.text();
    const shared = JSON.parse(text) as Json;
    expect(shared).toMatchObject({ preview: true, expiresAt, projection: { killers: expect.any(Object) } });
    for (const secret of [project.id, project.slug, owner.userId, '"host"', 'general.yaml', 'snapshot', 'revision']) {
      expect(text, secret).not.toContain(secret);
    }
    expect((await player.get('/api/public/rulesets?status=all')).rulesets).toEqual([]);
    await player.get(`/api/public/events/${token}`, 404);

    // It follows the newest version that works.
    await owner.post(`${path}/upload`, { files: files(['dead_hard']), expectedRevision: 1 });
    const followed = await player.get(SHARED);
    expect(followed.projection).not.toEqual(shared.projection);
    await owner.post(`${path}/upload`, { files: BROKEN, expectedRevision: 2 });
    expect((await player.get(SHARED)).projection).toEqual(followed.projection);

    // One link per project, never extended: a new one replaces it.
    clock += DAY;
    const later = new Client();
    const second = await owner.post(`${path}/share`, {}, 201);
    await later.get(SHARED, 404);
    await later.get(`/api/shared/${second.token}`);
    await owner.delete(`${path}/share`);
    await later.get(`/api/shared/${second.token}`, 404);

    const third = await owner.post(`${path}/share`, {}, 201);
    clock += 7 * DAY;
    await new Client().get(`/api/shared/${third.token}`, 404);
  });

  it('needs MFA of organization editors to issue one, but not to look, edit or revoke', async () => {
    const owner = await createOrg();
    const { inviteToken } = await owner.post('/api/orgs/night-league/invites', { role: 'editor' }, 201);
    const facts = { accountAgeDays: 8, mfaEnabled: false };
    const editor = await login('collaborator', 'eddie', facts);
    await editor.post(`/api/invites/${inviteToken}/accept`);
    const { project } = await editor.post('/api/projects', { orgSlug: 'night-league', slug: 'main', name: 'M', files: files() }, 201);
    const path = `/api/projects/${project.id}`;
    const refused = await editor.post(`${path}/share`, {}, 403);
    expect(refused).toMatchObject({ error: 'eligibility_unmet' });
    expect(JSON.stringify(refused)).toContain('mfa');
    expect(sqlite.prepare('SELECT * FROM project_share_links').all()).toEqual([]);

    const withMfa = await login('collaborator', 'eddie', { ...facts, mfaEnabled: true });
    const { token } = await withMfa.post(`${path}/share`, {}, 201);
    // Without MFA again: no new link in its place, but everything else goes on.
    const without = await login('collaborator', 'eddie', facts);
    await without.post(`${path}/share`, {}, 403);
    const player = new Client();
    await player.get(`/api/shared/${token}`);
    await without.get(`${path}/preview`);
    await without.post(`${path}/upload`, { files: files(['dead_hard']), expectedRevision: 1 });
    await without.delete(`${path}/share`);
    await player.get(`/api/shared/${token}`, 404);

    // A personal project that does not use GitHub needs no MFA.
    const solo = await host();
    await solo.post(`${(await personalProject(solo)).path}/share`, {}, 201);
  });

  it('ends with the project and with the suspension of whoever shared it', async () => {
    const owner = await host();
    const { path } = await personalProject(owner);
    const { token } = await owner.post(`${path}/share`, {}, 201);
    const player = new Client();
    sqlite.prepare('UPDATE users SET suspended_at = 1 WHERE id = ?').run(owner.userId);
    await player.get(`/api/shared/${token}`, 404);
    sqlite.prepare('UPDATE users SET suspended_at = NULL').run();
    await player.get(`/api/shared/${token}`);
    await owner.delete(path);
    await player.get(`/api/shared/${token}`, 404);
  });
});

describe('editing on the website', () => {
  const edited = (content: BalancingFileMap, banned: string[]) => ({ ...content, 'general.yaml': files(banned)['general.yaml']! });

  it('hands out the newest files and saves a batch as one unpublished version', async () => {
    const client = await host();
    const { path } = await personalProject(client);
    const { files: loaded, revision } = await client.get(`${path}/files`);
    expect(loaded).toEqual(files());
    expect(revision).toBe(1);

    const next = edited(loaded, ['lithe', 'dead_hard']);
    const { project } = await client.put(`${path}/files`, { files: next, expectedRevision: revision });
    expect(project).toMatchObject({ revision: 2, events: [], source: { via: 'upload', label: 'web_edit', valid: true }, previousGood: { revision: 1 } });
    expect((await client.get(`${path}/files`)).files).toEqual(next);

    const audit = sqlite.prepare("SELECT metadata_json FROM audit_logs WHERE action = 'project.edit'").all() as { metadata_json: string }[];
    expect(audit).toHaveLength(1);
    expect(JSON.parse(audit[0]!.metadata_json)).toMatchObject({ revision: 2, changedFiles: ['general.yaml'], changedFileCount: 1 });
  });

  it('keeps an unchanged project as it is', async () => {
    const client = await host();
    const { path } = await personalProject(client);
    const { project } = await client.put(`${path}/files`, { files: files(), expectedRevision: 1 });
    expect(project.revision).toBe(1);
  });

  it('refuses a stale save and writes nothing', async () => {
    const client = await host();
    const { path } = await personalProject(client);
    await client.post(`${path}/upload`, { files: files(['dead_hard']), expectedRevision: 1 });
    expect((await client.put(`${path}/files`, { files: files(['iron_will']), expectedRevision: 1 }, 409)).error).toBe('project_changed');
    expect(await client.get(`${path}/files`)).toEqual({ revision: 2, files: files(['dead_hard']) });
  });

  it('stores files with errors as a draft, like an upload', async () => {
    const client = await host();
    const { path } = await personalProject(client);
    const { project } = await client.put(`${path}/files`, { files: BROKEN, expectedRevision: 1 });
    expect(project).toMatchObject({ sourceValid: false, good: { revision: 1 } });
    expect((await client.get(`${path}/files`)).files).toEqual(BROKEN);
  });

  it('checks the input and the size limit', async () => {
    const client = await host();
    const { path } = await personalProject(client);
    await client.put(`${path}/files`, { files: files() }, 400);
    await client.put(`${path}/files`, { files: { '../general.yaml': '' }, expectedRevision: 1 }, 400);
    const tooLong = files([], { 'changelog/v1.0.0.md': 'x'.repeat(MIB) });
    expect(await client.put(`${path}/files`, { files: tooLong, expectedRevision: 1 }, 400)).toMatchObject({ error: 'invalid_bundle', reason: 'file_too_large' });
    const large = files([], Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`changelog/v${n}.0.0.md`, 'x'.repeat(MIB / 2 - 1)])));
    expect((await client.put(`${path}/files`, { files: large, expectedRevision: 1 }, 413)).error).toBe('project_too_large');
  });

  it('is closed to strangers, while GitHub manages the files, and once the project is inactive', async () => {
    const client = await host();
    const { project, path } = await personalProject(client);
    const stranger = await login('applicant', 'stranger');
    await stranger.get(`${path}/files`, 404);
    await stranger.put(`${path}/files`, { files: files([]), expectedRevision: 1 }, 404);

    const body = { files: files([]), expectedRevision: 1 };
    sqlite.prepare("UPDATE projects SET management = 'github' WHERE id = ?").run(project.id);
    const secured = await host({ mfaEnabled: true });
    expect((await secured.put(`${path}/files`, body, 409)).error).toBe('project_github_managed');
    sqlite.prepare("UPDATE projects SET management = 'rbd' WHERE id = ?").run(project.id);

    clock += 181 * DAY;
    const later = await host();
    expect((await later.put(`${path}/files`, body, 409)).error).toBe('project_inactive');
    expect((await later.get(`${path}/files`)).revision).toBe(1);
  });

  it('saves organization projects, but not once the organization is suspended', async () => {
    const owner = await createOrg('night-league', 'owner');
    const { project } = await owner.post('/api/projects', { orgSlug: 'night-league', slug: 'main', name: 'Main', files: files() }, 201);
    const path = `/api/projects/${project.id}`;
    const saved = await owner.put(`${path}/files`, { files: files(['dead_hard']), expectedRevision: 1 });
    expect(saved.project).toMatchObject({ revision: 2, published: null });
    sqlite.prepare('UPDATE organizations SET suspended_at = ?').run(clock);
    await owner.put(`${path}/files`, { files: files(['iron_will']), expectedRevision: 2 }, 403);
    expect((await owner.get(`${path}/files`)).revision).toBe(2);
  });
});
