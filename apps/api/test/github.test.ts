import { createHash, createHmac, createVerify, generateKeyPairSync, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Queue } from '@cloudflare/workers-types';
import { type BalancingFileMap, createStarterWorkspace } from '@rbd/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { pemToPkcs8 } from '../src/github/client.js';
import {
  handleSyncBatch,
  isBalancingPath,
  isValidBranch,
  normalizeDirectory,
  recoverGitHubSync,
  RUN_ACTIVE,
  serviceContext,
} from '../src/github/sync.js';
import { ApiError } from '../src/http.js';
import { publishVersion } from '../src/rulesets.js';
import type { AppDeps, Env, GitHubSyncMessage, OrgRow } from '../src/types.js';
import { asFreshPage, beforeStorageReads, createD1, createR2 } from './mocks.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const APP_ID = '12345';
const CLIENT_ID = 'Iv1.testclient';
const WEBHOOK_SECRET = 'webhook-secret';
const INSTALLATION = 77;
const REPO_ID = 555;
const OTHER_REPO_ID = 556;
const MAIN = '/api/orgs/night-league/rulesets/main';
/** The GitHub routes of the project under test. */
let GITHUB = '';

// GitHub hands out PKCS#1 keys; the Worker must accept them as they are.
const { privateKey: PRIVATE_KEY, publicKey: PUBLIC_KEY } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

const hash = (text: string) => createHash('sha1').update(text).digest('hex');

// ---------------------------------------------------------------------------
// A fake GitHub
// ---------------------------------------------------------------------------

interface TreeEntry {
  path: string;
  mode: string;
  type: 'blob' | 'tree';
  sha: string;
  size?: number;
}

interface Release {
  tag_name: string;
  draft: boolean;
  prerelease: boolean;
  published_at: string;
  target_commitish: string;
}

class FakeGitHub {
  readonly commits = new Map<string, { tree: string; message: string }>();
  readonly trees = new Map<string, { entries: TreeEntry[]; recursive: TreeEntry[] }>();
  readonly blobs = new Map<string, string>();
  readonly branches = new Map<string, string>();
  readonly tags = new Map<string, string>();
  readonly releases: Release[] = [];
  readonly log: Array<{ method: string; path: string; auth: string; body?: unknown }> = [];
  readonly failures: Array<{ pattern: RegExp; status: number; times: number }> = [];
  readonly installationTokens = new Set<string>();
  readonly revokedUserTokens: string[] = [];
  repositories = [
    { id: REPO_ID, full_name: 'night/rules', default_branch: 'main', private: true },
    { id: OTHER_REPO_ID, full_name: 'night/other', default_branch: 'main', private: false },
  ];
  #counter = 0;

  #tree(files: Record<string, string>, prefix: string): string {
    const names = new Map<string, 'blob' | 'tree'>();
    for (const path of Object.keys(files)) {
      if (!path.startsWith(prefix)) continue;
      const rest = path.slice(prefix.length);
      const [first, ...more] = rest.split('/');
      names.set(first!, more.length > 0 ? 'tree' : 'blob');
    }
    const entries: TreeEntry[] = [...names]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, type]) => {
        if (type === 'tree') {
          return { path: name, mode: '040000', type, sha: this.#tree(files, `${prefix}${name}/`) };
        }
        const content = files[`${prefix}${name}`]!;
        const sha = hash(`blob:${content}`);
        this.blobs.set(sha, content);
        return { path: name, mode: '100644', type, sha, size: Buffer.byteLength(content) };
      });
    const recursive = entries.flatMap((entry) =>
      entry.type === 'tree'
        ? [entry, ...this.trees.get(entry.sha)!.recursive.map((e) => ({ ...e, path: `${entry.path}/${e.path}` }))]
        : [entry],
    );
    const sha = hash(`tree:${JSON.stringify(entries)}`);
    this.trees.set(sha, { entries, recursive });
    return sha;
  }

  /** Commits `files` (whole repository) to `branch` and returns the commit SHA. */
  commit(files: Record<string, string>, message = 'Update rules', branch = 'main'): string {
    this.#counter += 1;
    const tree = this.#tree(files, '');
    const sha = hash(`commit:${this.#counter}:${tree}`);
    this.commits.set(sha, { tree, message });
    this.branches.set(branch, sha);
    return sha;
  }

  release(tag: string, sha: string, options: Partial<Release> = {}): Release {
    this.tags.set(tag, sha);
    const release = {
      tag_name: tag,
      draft: false,
      prerelease: false,
      published_at: new Date(clock).toISOString(),
      target_commitish: 'main',
      ...options,
    };
    this.releases.push(release);
    return release;
  }

  failNext(pattern: RegExp, status: number, times = 1) {
    this.failures.push({ pattern, status, times });
  }

  calls(pattern: RegExp) {
    return this.log.filter((entry) => pattern.test(`${entry.method} ${entry.path}`));
  }

  readonly fetch = async (url: string, init: RequestInit = {}): Promise<Response> => {
    const method = init.method ?? 'GET';
    const parsed = new URL(url);
    const path = `${parsed.pathname}${parsed.search}`;
    const auth = new Headers(init.headers).get('Authorization') ?? '';
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    this.log.push({ method, path, auth, body });
    const json = (value: unknown, status = 200) =>
      new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });

    const failure = this.failures.find((f) => f.times > 0 && f.pattern.test(`${method} ${path}`));
    if (failure) {
      failure.times -= 1;
      return json({ message: 'injected' }, failure.status);
    }

    if (parsed.host === 'github.com' && parsed.pathname === '/login/oauth/access_token') {
      expect(body).toMatchObject({ client_id: CLIENT_ID, client_secret: 'client-secret' });
      return body.code === 'good-code' ? json({ access_token: 'user-token' }) : json({ error: 'bad_verification_code' });
    }
    expect(parsed.host).toBe('api.github.com');

    if (method === 'DELETE' && path === `/applications/${CLIENT_ID}/token`) {
      this.revokedUserTokens.push(body.access_token);
      return new Response(null, { status: 204 });
    }
    if (path.startsWith('/user')) {
      expect(auth).toBe('Bearer user-token');
      if (path === '/user') return json({ id: 1001, login: 'octo' });
      if (path === '/user/installations?per_page=100') {
        return json({
          installations: [
            { id: INSTALLATION, app_id: Number(APP_ID), account: { login: 'night', id: 9, type: 'Organization' } },
            { id: 99, app_id: 1, account: { login: 'other-app', id: 10, type: 'User' } },
          ],
        });
      }
      if (path.startsWith(`/user/installations/${INSTALLATION}/repositories`)) {
        return json({ repositories: parsed.searchParams.get('page') === '1' ? this.repositories : [] });
      }
      return json({ message: 'Not Found' }, 404);
    }
    if (method === 'POST' && path === `/app/installations/${INSTALLATION}/access_tokens`) {
      verifyAppJwt(auth);
      expect(body).toEqual({ repository_ids: [REPO_ID], permissions: { contents: 'read', metadata: 'read' } });
      const token = `inst-token-${this.installationTokens.size + 1}`;
      this.installationTokens.add(token);
      return json({ token, expires_at: new Date(clock + HOUR).toISOString() }, 201);
    }

    // Repository reads: only with an installation token.
    expect(this.installationTokens.has(auth.replace('Bearer ', ''))).toBe(true);
    expect(method).toBe('GET');
    if (path === `/repositories/${REPO_ID}`) return json(this.repositories[0]);
    const repoPath = /^\/repos\/night\/rules(\/.*)$/.exec(path)?.[1];
    if (!repoPath) return json({ message: 'Not Found' }, 404);
    let match: RegExpExecArray | null;
    if ((match = /^\/git\/ref\/heads\/(.+)$/.exec(repoPath))) {
      const sha = this.branches.get(decodeURIComponent(match[1]!));
      return sha ? json({ object: { type: 'commit', sha } }) : json({ message: 'Not Found' }, 404);
    }
    if ((match = /^\/git\/ref\/tags\/(.+)$/.exec(repoPath))) {
      const sha = this.tags.get(decodeURIComponent(match[1]!));
      return sha ? json({ object: { type: 'commit', sha } }) : json({ message: 'Not Found' }, 404);
    }
    if ((match = /^\/git\/commits\/([0-9a-f]{40})$/.exec(repoPath))) {
      const commit = this.commits.get(match[1]!);
      return commit ? json({ tree: { sha: commit.tree }, message: commit.message }) : json({}, 404);
    }
    if ((match = /^\/git\/trees\/([0-9a-f]{40})(\?recursive=1)?$/.exec(repoPath))) {
      const tree = this.trees.get(match[1]!);
      if (!tree) return json({}, 404);
      return json({ sha: match[1], tree: match[2] ? tree.recursive : tree.entries, truncated: false });
    }
    if ((match = /^\/git\/blobs\/([0-9a-f]{40})$/.exec(repoPath))) {
      const content = this.blobs.get(match[1]!);
      if (content === undefined) return json({}, 404);
      return json({ content: Buffer.from(content).toString('base64').replace(/(.{60})/g, '$1\n'), encoding: 'base64', size: Buffer.byteLength(content) });
    }
    if ((match = /^\/releases\/tags\/(.+)$/.exec(repoPath))) {
      const release = this.releases.find((r) => r.tag_name === decodeURIComponent(match![1]!));
      return release ? json(release) : json({}, 404);
    }
    if (repoPath === '/releases/latest') {
      const latest = this.releases.filter((r) => !r.draft && !r.prerelease).at(-1);
      return latest ? json(latest) : json({}, 404);
    }
    return json({ message: 'Not Found' }, 404);
  };
}

function verifyAppJwt(auth: string) {
  const [header, payload, signature] = auth.replace('Bearer ', '').split('.');
  const verifier = createVerify('RSA-SHA256');
  verifier.update(`${header}.${payload}`);
  expect(verifier.verify(PUBLIC_KEY, Buffer.from(signature!, 'base64url'))).toBe(true);
  const claims = JSON.parse(Buffer.from(payload!, 'base64url').toString());
  expect(claims.iss).toBe(APP_ID);
  expect(claims.exp - claims.iat).toBeLessThanOrEqual(600);
}

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

let clock: number;
let env: Env;
let app: ReturnType<typeof createApp>;
let github: FakeGitHub;
let deps: AppDeps;
let sqlite: ReturnType<typeof createD1>['sqlite'];
/** Everything in R2, by key. */
let stored: ReturnType<typeof createR2>['objects'];
let queued: Array<{ runId: string; delaySeconds?: number }>;

beforeEach(() => {
  clock = Date.UTC(2026, 0, 1);
  const d1 = createD1();
  sqlite = d1.sqlite;
  github = new FakeGitHub();
  queued = [];
  const r2 = createR2();
  stored = r2.objects;
  const queue = {
    async send(body: GitHubSyncMessage, options?: { delaySeconds?: number }) {
      queued.push({ runId: body.runId, delaySeconds: options?.delaySeconds });
    },
  };
  env = {
    DB: d1.DB,
    STORAGE: r2.STORAGE,
    APP_ENV: 'development',
    DEV_AUTH_BYPASS: 'true',
    SESSION_SECRET: 'test-session-secret',
    GITHUB_APP_ID: APP_ID,
    GITHUB_APP_SLUG: 'rbd-sync',
    GITHUB_APP_CLIENT_ID: CLIENT_ID,
    GITHUB_APP_CLIENT_SECRET: 'client-secret',
    GITHUB_APP_PRIVATE_KEY: PRIVATE_KEY,
    GITHUB_WEBHOOK_SECRET: WEBHOOK_SECRET,
    GITHUB_SYNC_QUEUE: queue as unknown as Queue<GitHubSyncMessage>,
  };
  deps = { now: () => clock, fetch: github.fetch, turnstileVerifier: async () => true };
  app = createApp(deps);
});

type Json = any;

class Client {
  readonly cookies = new Map<string, string>();
  userId = '';

  async raw(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const response = await app.fetch(
      new Request(`http://localhost${path}`, {
        method,
        headers: {
          ...(body !== undefined && { 'Content-Type': 'application/json' }),
          ...(this.cookies.size > 0 && {
            Cookie: [...this.cookies].map(([n, v]) => `${n}=${v}`).join('; '),
          }),
          ...headers,
        },
        ...(body !== undefined && { body: JSON.stringify(asFreshPage(sqlite, method, path, body)) }),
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

  async call(method: string, path: string, body?: unknown, status = 200) {
    const response = await this.raw(method, path, body);
    const text = await response.text();
    expect(response.status, `${method} ${path}: ${text.slice(0, 500)}`).toBe(status);
    return JSON.parse(text) as Json;
  }

  get = (path: string, status?: number) => this.call('GET', path, undefined, status);
  post = (path: string, body?: unknown, status?: number) => this.call('POST', path, body ?? {}, status);
  patch = (path: string, body: unknown, status?: number) => this.call('PATCH', path, body, status);
}

async function login(persona: string, username?: string, facts: Record<string, unknown> = {}) {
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

async function joinAs(owner: Client, role: 'admin' | 'editor', username: string) {
  const { inviteToken } = await owner.post('/api/orgs/night-league/invites', { role }, 201);
  const member = await login('collaborator', username);
  await member.post(`/api/invites/${inviteToken}/accept`);
  return member;
}

const STARTER_LIMITS =
  'team_constraints:\n  max_perk_repetition: 1\n  item_type_caps: { med_kit: 2, toolbox: 1 }\n';
const changelog = (version: string, text = '- Update.') =>
  `---\nversion: "${version}"\n---\n\n${text}\n`;

/** A balancing bundle: Lithe and the given perks are banned; changelog files up to `version`. */
function bundle(version: string, { banned = ['lithe'], general }: { banned?: string[]; general?: string } = {}) {
  const { 'changelog/v0.1.0.md': _draft, ...files } = createStarterWorkspace({ slug: 'main', name: 'Main Rules' });
  const versions = ['v1.0.0', 'v1.1.0', 'v1.2.0', 'v1.3.0', 'v1.4.0', 'v1.5.0'];
  const result: BalancingFileMap = {
    ...files,
    'general.yaml': `${STARTER_LIMITS}${general ?? `survivor:\n  perks:\n    blacklist: [${banned.join(', ')}]\n`}`,
  };
  for (const v of versions.slice(0, versions.indexOf(version) + 1)) {
    result[`changelog/${v}.md`] = changelog(v, `- Changes in ${v}.`);
  }
  return result;
}

const LIFT_LITHE = 'survivor:\n  perks:\n    blacklist:\n      - { slug: lithe, except: [{ killer: the_nurse }] }\n';

/** The whole repository: the bundle under `balancing/`, plus files the sync must ignore. */
const repository = (files: BalancingFileMap, extra: Record<string, string> = {}) => ({
  'README.md': '# Night League rules\n',
  '.github/workflows/ci.yaml': 'on: push\n',
  ...Object.fromEntries(Object.entries(files).map(([path, content]) => [`balancing/${path}`, content])),
  'balancing/.hidden.yaml': 'secret: true\n',
  'balancing/notes.txt': 'not part of the bundle\n',
  ...extra,
});

const projectId = () => GITHUB.split('/')[3]!;

async function authorize(client: Client, project = projectId()): Promise<string> {
  const start = await client.raw('GET', `/api/github/connect?project=${project}`);
  expect(start.status).toBe(302);
  const location = new URL(start.headers.get('Location')!, 'http://localhost');
  if (location.pathname.startsWith('/workspace')) return location.search;
  expect(location.origin + location.pathname).toBe('https://github.com/login/oauth/authorize');
  expect(location.searchParams.get('client_id')).toBe(CLIENT_ID);
  const state = location.searchParams.get('state')!;
  const done = await client.raw('GET', `/api/github/callback?code=good-code&state=${encodeURIComponent(state)}`);
  expect(done.status).toBe(302);
  return new URL(done.headers.get('Location')!, 'http://localhost').search;
}

/** The same for creating projects: personal ones, or those of `org`. */
async function authorizeNew(client: Client, org?: string): Promise<string> {
  const start = await client.raw('GET', `/api/github/connect?new=1${org === undefined ? '' : `&org=${org}`}`);
  expect(start.status).toBe(302);
  const location = new URL(start.headers.get('Location')!, 'http://localhost');
  if (location.pathname.startsWith('/workspace')) return location.pathname + location.search;
  const state = location.searchParams.get('state')!;
  const done = await client.raw('GET', `/api/github/callback?code=good-code&state=${encodeURIComponent(state)}`);
  expect(done.status).toBe(302);
  return done.headers.get('Location')!;
}

const SOURCE = { installationId: INSTALLATION, repositoryId: REPO_ID, branch: 'main', directory: 'balancing' };

async function createProject(client: Client, input: Record<string, unknown> = {}) {
  const { project } = await client.post('/api/projects', { orgSlug: 'night-league', slug: 'main', name: 'Main Rules', ...input }, 201);
  GITHUB = `/api/projects/${project.id}/github`;
  return project;
}

/** Reads the repository, then hands the project over to it. */
async function linkMain(client: Client, modes: Record<string, unknown> = {}, source: Record<string, unknown> = {}) {
  const { candidate, autoPublish } = await client.post(`${GITHUB}/prepare`, { ...SOURCE, ...source });
  const input = { candidateId: candidate.id, publishMode: 'push', confirm: true, ...modes };
  await client.post(`${GITHUB}/confirm`, {
    ...input,
    ...(autoPublish && { autoPublish: { ...autoPublish, decision: input.publishMode === 'manual' ? 'manual' : 'continue' } }),
  });
  return (await client.get(GITHUB)).link;
}

function signedRequest(event: string, payload: unknown, deliveryId: string = randomUUID(), secret = WEBHOOK_SECRET) {
  const body = JSON.stringify(payload);
  const signature = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
  return app.fetch(
    new Request('http://localhost/api/github/webhook', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-GitHub-Event': event,
        'X-GitHub-Delivery': deliveryId,
        'X-Hub-Signature-256': signature,
      },
      body,
    }),
    env,
  );
}

async function deliver(event: string, payload: unknown, deliveryId?: string): Promise<Json> {
  const response = await signedRequest(event, payload, deliveryId);
  expect(response.status).toBeLessThan(300);
  return response.json();
}

const push = (sha: string, modified = ['balancing/general.yaml'], branch = 'main') => ({
  ref: `refs/heads/${branch}`,
  after: sha,
  deleted: false,
  repository: { id: REPO_ID, full_name: 'night/rules' },
  installation: { id: INSTALLATION },
  head_commit: { message: 'Update rules\n\nDetails' },
  commits: [{ added: [], modified, removed: [] }],
});

/** Runs the queue consumer until nothing is left (retries go back in the queue). */
async function drain(rounds = 10) {
  const outcomes: Array<{ runId: string; result: 'ack' | 'retry'; delaySeconds?: number }> = [];
  for (let round = 0; round < rounds && queued.length > 0; round += 1) {
    const batch = queued.splice(0);
    await handleSyncBatch(
      batch.map((message) => ({
        body: { runId: message.runId },
        ack: () => outcomes.push({ runId: message.runId, result: 'ack' }),
        retry: (options?: { delaySeconds?: number }) => {
          outcomes.push({ runId: message.runId, result: 'retry', delaySeconds: options?.delaySeconds });
          queued.push({ runId: message.runId });
        },
      })),
      env,
      deps,
    );
  }
  return outcomes;
}

const runs = () =>
  sqlite.prepare('SELECT * FROM github_sync_runs ORDER BY created_at, rowid').all() as Json[];
const versions = () =>
  sqlite.prepare('SELECT version_tag, published_via, published_by_user_id FROM ruleset_versions ORDER BY version_number').all() as Json[];
/** The hotfix of the live version. */
const liveHotfix = () =>
  JSON.parse((sqlite.prepare('SELECT hotfix_json FROM ruleset_versions ORDER BY version_number DESC LIMIT 1').get() as Json).hotfix_json);
const linkRow = () => sqlite.prepare('SELECT * FROM github_project_links WHERE deleted_at IS NULL').get() as Json;

/** Owner with an organization, an authorized grant and a link on `main` that publishes pushes, published once. */
async function linkedOrg() {
  const owner = await createOrg();
  await createProject(owner);
  const sha = github.commit(repository(bundle('v1.0.0')));
  expect(await authorize(owner)).toContain('github=authorized');
  const link = await linkMain(owner);
  await deliver('push', push(sha));
  await drain();
  return { owner, link };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('GitHub App configuration', () => {
  it('reports itself as unconfigured and refuses webhooks without its secrets', async () => {
    delete env.GITHUB_WEBHOOK_SECRET;
    const owner = await createOrg();
    await createProject(owner);
    expect(await owner.get(GITHUB)).toMatchObject({ configured: false, link: null });
    expect(await authorize(owner)).toContain('github=not_configured');
    expect((await signedRequest('push', push('a'.repeat(40)))).status).toBe(503);
  });

  it('converts PKCS#1 keys and validates branches, directories and paths', () => {
    expect(pemToPkcs8(PRIVATE_KEY)[0]).toBe(0x30);
    expect(() => pemToPkcs8('not a key')).toThrow(/PEM/);
    expect(isValidBranch('main')).toBe(true);
    expect(isValidBranch('release/2026')).toBe(true);
    for (const bad of ['', '../x', 'a..b', '/main', 'main/', '.hidden', 'x.lock', 'a b', '-x']) {
      expect(isValidBranch(bad), bad).toBe(false);
    }
    expect(normalizeDirectory('')).toBe('');
    expect(normalizeDirectory('./balancing/')).toBe('balancing');
    expect(normalizeDirectory('leagues/main')).toBe('leagues/main');
    for (const bad of ['../x', 'a/../b', '.github', 'a//b', 'a\\b']) {
      expect(normalizeDirectory(bad), bad).toBeNull();
    }
    expect(isBalancingPath('manifest.yaml')).toBe(true);
    expect(isBalancingPath('changelog/v1.0.0.ja.md')).toBe(true);
    expect(isBalancingPath('README.md')).toBe(false);
    expect(isBalancingPath('.hidden.yaml')).toBe(false);
    expect(isBalancingPath('notes.txt')).toBe(false);
  });
});

describe('connecting repositories', () => {
  it('binds only repositories the manager proved access to, and never stores GitHub tokens', async () => {
    const owner = await createOrg();
    const editor = await joinAs(owner, 'editor', 'eddie');
    const project = await createProject(owner);
    github.commit(repository(bundle('v1.0.0')));

    // Editors cannot start the authorization; a forged state is refused.
    expect(await authorize(editor)).toContain('github=forbidden');
    const start = await owner.raw('GET', `/api/github/connect?project=${project.id}`);
    expect((await owner.raw('GET', '/api/github/callback?code=good-code&state=forged')).headers.get('Location')).toContain(
      'github=state_mismatch',
    );
    // The state cookie is single use.
    const state = new URL(start.headers.get('Location')!).searchParams.get('state')!;
    expect((await owner.raw('GET', `/api/github/callback?code=good-code&state=${state}`)).headers.get('Location')).toContain(
      'github=state_mismatch',
    );
    const install = await owner.raw('GET', `/api/github/connect?project=${project.id}&install=1`);
    expect(install.headers.get('Location')).toMatch(/^https:\/\/github\.com\/apps\/rbd-sync\/installations\/new\?state=/);

    // Reading a repository needs a fresh grant first.
    expect((await owner.post(`${GITHUB}/prepare`, SOURCE, 403)).error).toBe('github_access_unproven');

    expect(await authorize(owner)).toBe('?github=authorized');
    expect(github.revokedUserTokens).toEqual(['user-token']);
    const status = await owner.get(GITHUB);
    expect(status).toMatchObject({
      configured: true,
      canInstall: true,
      canManage: true,
      canAutoPublish: true,
      grant: {
        githubLogin: 'octo',
        repositories: [
          { installationId: INSTALLATION, repositoryId: REPO_ID, fullName: 'night/rules' },
          { installationId: INSTALLATION, repositoryId: OTHER_REPO_ID, fullName: 'night/other' },
        ],
      },
    });
    // Installations of other Apps are ignored.
    expect(sqlite.prepare('SELECT installation_id FROM github_installations').all()).toEqual([
      { installation_id: INSTALLATION },
    ]);
    // The grant belongs to this project only.
    const first = GITHUB;
    await createProject(owner, { slug: 'second' });
    await owner.post(`${GITHUB}/prepare`, SOURCE, 403);
    GITHUB = first;

    await owner.post(`${GITHUB}/prepare`, { ...SOURCE, repositoryId: 999 }, 403);
    await owner.post(`${GITHUB}/prepare`, { ...SOURCE, branch: '../main' }, 400);
    await owner.post(`${GITHUB}/prepare`, { ...SOURCE, directory: '../secrets' }, 400);
    await editor.post(`${GITHUB}/prepare`, SOURCE, 403);
    const link = await linkMain(owner, { publishMode: 'manual' });
    expect(link).toMatchObject({
      projectId: project.id,
      repositoryFullName: 'night/rules',
      syncMode: 'push',
      publishMode: 'manual',
      enabled: true,
      responsibleUserId: owner.userId,
      linkedGithubLogin: 'octo',
    });

    // Editors see the status but no grant.
    const seenByEditor = await editor.get(GITHUB);
    expect(seenByEditor).toMatchObject({ canManage: false, grant: null, link: { id: link.id } });

    // The grant expires after 30 minutes.
    clock += 31 * MINUTE;
    await owner.post(`${GITHUB}/prepare`, SOURCE, 403);

    const dump = JSON.stringify(sqlite.prepare('SELECT * FROM github_access_grants').all()) +
      JSON.stringify(sqlite.prepare('SELECT * FROM github_project_links').all()) +
      JSON.stringify(sqlite.prepare('SELECT * FROM audit_logs').all());
    expect(dump).not.toMatch(/user-token|inst-token|client-secret|BEGIN RSA/);
    const actions = (sqlite.prepare('SELECT action FROM audit_logs').all() as Json[]).map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(['github.grant', 'project.management.github']));
  });

  it('shows the difference first, and keeps the project as it is when anything goes wrong', async () => {
    const owner = await createOrg();
    const project = await createProject(owner, { files: bundle('v1.0.0') });
    const PROJECT = `/api/projects/${project.id}`;
    await authorize(owner);

    // Errors in the repository never replace working files.
    github.commit(repository({ ...bundle('v1.0.0'), 'general.yaml': 'survivor: [' }));
    const invalid = await owner.post(`${GITHUB}/prepare`, SOURCE, 422);
    expect(invalid.error).toBe('invalid_ruleset');
    expect(invalid.diagnostics.length).toBeGreaterThan(0);
    expect((await owner.post(`${GITHUB}/prepare`, { ...SOURCE, branch: 'missing' }, 422)).error).toBe('ref_not_found');
    expect((await owner.post(`${GITHUB}/prepare`, { ...SOURCE, directory: 'nothing' }, 422)).error).toBe('directory_not_found');
    github.failNext(/git\/trees/, 502);
    expect((await owner.post(`${GITHUB}/prepare`, SOURCE, 502)).error).toBe('github_unavailable');
    expect((await owner.get(PROJECT)).project).toMatchObject({ management: 'rbd', revision: 1, sourceValid: true });

    const sha = github.commit(repository(bundle('v1.0.0', { banned: ['dead_hard'] })));
    const prepared = await owner.post(`${GITHUB}/prepare`, SOURCE);
    expect(prepared.candidate).toMatchObject({ commitSha: sha, repositoryFullName: 'night/rules' });
    expect(prepared.review.newlyAllowed).toMatchObject([{ slug: 'lithe' }]);
    expect((await owner.get(PROJECT)).project.management).toBe('rbd');

    // An edit after the check makes it stale; so does time.
    await owner.post(`${PROJECT}/upload`, { files: bundle('v1.1.0'), expectedRevision: 1 });
    const confirm = { candidateId: prepared.candidate.id, confirm: true };
    expect((await owner.post(`${GITHUB}/confirm`, confirm, 409)).error).toBe('project_changed');
    await owner.post(`${GITHUB}/confirm`, { candidateId: prepared.candidate.id }, 400);
    const late = await owner.post(`${GITHUB}/prepare`, SOURCE);
    clock += 31 * MINUTE;
    expect((await owner.post(`${GITHUB}/confirm`, { ...confirm, candidateId: late.candidate.id }, 409)).error).toBe('candidate_expired');
    expect((await owner.get(PROJECT)).project).toMatchObject({ management: 'rbd', revision: 2 });

    // What was shown is what is taken over, even if the branch moved on. Nothing is published.
    await authorize(owner);
    const { candidate } = await owner.post(`${GITHUB}/prepare`, SOURCE);
    github.commit(repository(bundle('v1.2.0')));
    const { project: moved } = await owner.post(`${GITHUB}/confirm`, { ...confirm, candidateId: candidate.id });
    expect(moved).toMatchObject({ management: 'github', managementEpoch: 2, source: { via: 'github', label: sha, valid: true } });
    expect(versions()).toEqual([]);
    expect((await owner.get(GITHUB)).link).toMatchObject({ syncMode: 'push', publishMode: 'manual' });
    // Confirming twice does nothing.
    await owner.post(`${GITHUB}/confirm`, { ...confirm, candidateId: candidate.id }, 409);
  });

  it('lets only GitHub write until the project is explicitly returned', async () => {
    const { owner } = await linkedOrg();
    const PROJECT = `/api/projects/${projectId()}`;
    const { project } = await owner.get(PROJECT);
    const upload = { files: bundle('v1.1.0'), expectedRevision: project.revision };
    const refused = async () => {
      for (const [path, body] of [
        [`${PROJECT}/upload`, upload],
        [`${PROJECT}/restore`, { from: 'good', expectedRevision: project.revision }],
        [`${MAIN}/publish`, { files: bundle('v1.1.0') }],
      ] as const) {
        expect((await owner.post(path, body, 409)).error, path).toBe('project_github_managed');
      }
    };
    await refused();
    // Pausing and even removing the link do not hand the files back.
    await owner.patch(GITHUB, { enabled: false });
    await refused();
    await owner.call('DELETE', GITHUB);
    await refused();
    expect((await owner.raw('GET', `${PROJECT}/export`)).status).toBe(200);

    await owner.post(`${PROJECT}/management/rbd`, { expectedEpoch: project.managementEpoch + 1 }, 409);
    const returned = await owner.post(`${PROJECT}/management/rbd`, { expectedEpoch: project.managementEpoch });
    expect(returned.project).toMatchObject({ management: 'rbd', managementEpoch: project.managementEpoch + 1 });
    await owner.post(`${PROJECT}/upload`, upload);
    // The published version never changed.
    expect(versions()).toHaveLength(1);
  });

  it('opens GitHub to personal projects with MFA, for drafts only', async () => {
    const player = await login('organizer', 'solo', { mfaEnabled: true });
    await createProject(player, { orgSlug: undefined, slug: 'solo' });
    github.commit(repository(bundle('v1.0.0')));
    const withoutMfa = await login('organizer', 'solo', { mfaEnabled: false });
    expect(await authorize(withoutMfa)).toContain('github=eligibility_unmet');
    const again = await login('organizer', 'solo', { mfaEnabled: true });
    await authorize(again);
    const { candidate } = await again.post(`${GITHUB}/prepare`, SOURCE);
    for (const publishMode of ['push', 'release']) {
      const refused = await again.post(`${GITHUB}/confirm`, { candidateId: candidate.id, publishMode, confirm: true }, 400);
      expect(refused.error).toBe('auto_publish_unavailable');
    }
    await again.post(`${GITHUB}/confirm`, { candidateId: candidate.id, confirm: true });
    const sha = github.commit(repository(bundle('v1.1.0', { banned: [] })));
    await deliver('push', push(sha));
    await drain();
    expect(runs().at(-1)).toMatchObject({ status: 'drafted', purpose: 'draft', commit_sha: sha });
    expect((await again.get(`/api/projects/${projectId()}`)).project).toMatchObject({ source: { label: sha }, events: [] });

    // Syncs do not keep a project alive, and an inactive one stops syncing.
    const used = (sqlite.prepare('SELECT last_used_at AS at FROM projects').get() as Json).at;
    clock += 181 * 24 * HOUR;
    await deliver('push', push(github.commit(repository(bundle('v1.2.0')))));
    await drain();
    expect((sqlite.prepare('SELECT last_used_at AS at FROM projects').get() as Json).at).toBe(used);
    expect(linkRow().enabled).toBe(0);
  });
});

describe('starting a project from a repository', () => {
  const count = (table: string) => (sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as Json).n as number;
  const grants = () => sqlite.prepare('SELECT user_id, project_id, org_id FROM github_access_grants ORDER BY rowid').all() as Json[];
  const orgId = (slug = 'night-league') => (sqlite.prepare('SELECT id FROM organizations WHERE slug = ?').get(slug) as Json).id as string;
  const auditOf = (action: string) =>
    (sqlite.prepare('SELECT * FROM audit_logs WHERE action = ? ORDER BY rowid').all(action) as Json[]).map((row) => ({
      ...row,
      metadata: JSON.parse(row.metadata_json),
    }));
  const solo = (mfaEnabled = true) => login('organizer', 'solo', { mfaEnabled });
  const create = (client: Client, input: Json = {}, status = 201) =>
    client.post('/api/projects', { name: 'Main Rules', github: SOURCE, ...input }, status);
  const inOrg = { orgSlug: 'night-league', slug: 'main' };
  /** Nothing is left behind: no project, snapshot, link or stored file. */
  const expectNothing = (projects = 0) => {
    expect(count('projects')).toBe(projects);
    expect(count('project_snapshots')).toBe(projects);
    expect(count('github_project_links')).toBe(0);
    expect(count('r2_pending_deletions')).toBe(0);
    expect(stored.size).toBe(projects);
  };

  it('creates personal projects in one step, managed by GitHub from the start', async () => {
    const player = await solo();
    const sha = github.commit(repository(bundle('v1.0.0')));
    expect(await player.get('/api/github/grant')).toEqual({ configured: true, canInstall: true, canManage: true, grant: null });
    expect((await create(player, {}, 403)).error).toBe('github_access_unproven');

    expect(await authorizeNew(player)).toBe('/workspace?github=authorized');
    expect(grants()).toEqual([{ user_id: player.userId, project_id: null, org_id: null }]);
    expect(auditOf('github.grant')).toMatchObject([{ target_type: 'user', target_id: player.userId }]);
    expect((await player.get('/api/github/grant')).grant).toMatchObject({
      githubLogin: 'octo',
      repositories: [{ repositoryId: REPO_ID, fullName: 'night/rules' }, { repositoryId: OTHER_REPO_ID }],
    });

    const { project } = await create(player, { slug: 'first' });
    expect(project).toMatchObject({
      slug: 'first',
      management: 'github',
      managementEpoch: 1,
      revision: 1,
      sourceValid: true,
      source: { via: 'github', label: sha, valid: true, revision: 1 },
      good: { label: sha },
    });
    const link = linkRow();
    expect(link).toMatchObject({
      project_id: project.id,
      repository_id: REPO_ID,
      repository_full_name: 'night/rules',
      branch: 'main',
      directory: 'balancing',
      sync_mode: 'push',
      publish_mode: 'manual',
      enabled: 1,
      responsible_user_id: player.userId,
      linked_github_login: 'octo',
      last_synced_sha: sha,
      last_synced_at: clock,
      last_checked_at: null,
    });
    expect(link.last_synced_tree_sha).toMatch(/^[0-9a-f]{40}$/);
    const source = { repositoryId: REPO_ID, repository: 'night/rules', branch: 'main', directory: 'balancing', commitSha: sha, linkId: link.id };
    expect(auditOf('project.create')).toMatchObject([{ target_id: project.id, metadata: { slug: 'first', ...source } }]);
    expect(auditOf('project.management.github')).toMatchObject([
      {
        target_id: project.id,
        metadata: { slug: 'first', ...source, epoch: 1, syncMode: 'push', publishMode: 'manual', endsAccess: false, githubLogin: 'octo' },
      },
    ]);
    expect(count('r2_pending_deletions')).toBe(0);

    // The grant is not used up: another folder or repository can follow within its 30 minutes.
    clock += 29 * MINUTE;
    await create(player, { slug: 'second' });
    expect(count('github_project_links')).toBe(2);
    clock += 2 * MINUTE;
    expect((await create(player, { slug: 'third' }, 403)).error).toBe('github_access_unproven');
    expect((await player.get('/api/github/grant')).grant).toBeNull();
  });

  it('picks up a push whose webhook came before the project existed', async () => {
    const player = await solo();
    github.commit(repository(bundle('v1.0.0')));
    await authorizeNew(player);
    const { project } = await create(player);
    const next = github.commit(repository(bundle('v1.1.0', { banned: ['lithe', 'dead_hard'] })));
    // Without waiting for an hour, because the link was never checked.
    expect(await recoverGitHubSync(serviceContext(env, deps))).toMatchObject({ checked: 1, created: 1 });
    await drain();
    expect((await player.get(`/api/projects/${project.id}`)).project).toMatchObject({ revision: 2, source: { label: next } });
  });

  it('creates organization projects, also for a ruleset that is live', async () => {
    const owner = await createOrg();
    await owner.post(`${MAIN}/publish`, { files: bundle('v1.0.0') });
    // The ruleset outlives its first project.
    sqlite.exec('DELETE FROM projects');
    github.commit(repository(bundle('v1.1.0', { banned: ['lithe', 'dead_hard'] })));
    expect(await authorizeNew(owner, 'night-league')).toBe('/workspace?github=authorized');
    expect(grants()).toEqual([{ user_id: owner.userId, project_id: null, org_id: orgId() }]);
    expect(auditOf('github.grant')).toMatchObject([{ target_type: 'organization', target_id: orgId() }]);

    expect((await create(owner, { orgSlug: 'night-league' }, 400)).error).toBe('invalid_request');
    const { project } = await create(owner, inOrg);
    expect(project).toMatchObject({
      owner: { kind: 'org', orgSlug: 'night-league' },
      management: 'github',
      published: { version: { versionTag: 'v1.0.0' }, hasUnpublishedChanges: true, behindLive: false },
    });
    expect(sqlite.prepare('SELECT base_version_id FROM projects').get()).toEqual(
      sqlite.prepare('SELECT latest_version_id AS base_version_id FROM rulesets').get(),
    );
    expect(auditOf('project.create').at(-1)!.metadata).toMatchObject({ orgSlug: 'night-league', repository: 'night/rules' });
    expect(versions()).toHaveLength(1);
    // The new project has no grant of its own.
    expect((await owner.get(`/api/projects/${project.id}/github`)).grant).toBeNull();
  });

  it('keeps grants within the owner they were made for', async () => {
    const owner = await createOrg();
    sqlite.exec(`
      INSERT INTO organizations (id, slug, name, owner_user_id, representative_method, representative_verified_at,
        representative_verified_user_id, created_at, updated_at)
        SELECT 'o2', 'other', 'Other', owner_user_id, representative_method, representative_verified_at,
          representative_verified_user_id, 1, 1 FROM organizations;
      INSERT INTO org_members (org_id, user_id, role, joined_at) VALUES ('o2', '${owner.userId}', 'owner', 1);
    `);
    github.commit(repository(bundle('v1.0.0')));
    const refused = async (input: Json) => expect((await create(owner, input, 403)).error).toBe('github_access_unproven');
    const other = { orgSlug: 'other', slug: 'main' };

    await authorizeNew(owner);
    await refused(inOrg);
    sqlite.exec('DELETE FROM github_access_grants');
    await authorizeNew(owner, 'night-league');
    await refused({});
    await refused(other);
    // A project's own grant does not create others, and theirs does not connect it.
    const project = await createProject(owner, { slug: 'second' });
    expect((await owner.post(`${GITHUB}/prepare`, SOURCE, 403)).error).toBe('github_access_unproven');
    sqlite.exec('DELETE FROM github_access_grants');
    await authorize(owner, project.id);
    await refused(inOrg);

    // One of each at most, however often they are renewed.
    for (const org of [undefined, undefined, 'night-league', 'night-league', 'other']) await authorizeNew(owner, org);
    expect(grants()).toEqual([
      { user_id: owner.userId, project_id: project.id, org_id: null },
      { user_id: owner.userId, project_id: null, org_id: null },
      { user_id: owner.userId, project_id: null, org_id: orgId() },
      { user_id: owner.userId, project_id: null, org_id: 'o2' },
    ]);
    await create(owner, other);
    // Renewing one took no other away.
    await create(owner, inOrg);
  });

  it('is for people who may connect repositories, and says why others may not', async () => {
    const withoutMfa = await solo(false);
    github.commit(repository(bundle('v1.0.0')));
    expect(await authorizeNew(withoutMfa)).toBe('/workspace?github=eligibility_unmet');
    expect((await create(withoutMfa, {}, 403)).error).toBe('eligibility_unmet');
    expect(await withoutMfa.get('/api/github/grant')).toMatchObject({ canManage: false, grant: null });
    // They may still create other projects.
    await withoutMfa.post('/api/projects', { name: 'Mine' }, 201);

    const owner = await createOrg();
    const editor = await joinAs(owner, 'editor', 'eddie');
    expect(await authorizeNew(editor, 'night-league')).toBe('/workspace?github=forbidden');
    expect((await create(editor, inOrg, 403)).error).toBe('forbidden');
    expect(await editor.get('/api/github/grant?org=night-league')).toMatchObject({ configured: true, canManage: false, grant: null });
    expect(await authorizeNew(withoutMfa, 'night-league')).toBe('/workspace?github=not_found');
    await withoutMfa.get('/api/github/grant?org=night-league', 404);
    await withoutMfa.get('/api/github/grant?org=missing', 404);
    await create(withoutMfa, inOrg, 403);
    await new Client().get('/api/github/grant', 401);

    expect(await withoutMfa.get('/api/projects')).toMatchObject({
      github: { configured: true, canInstall: true },
      personal: {
        canConnectGitHub: false,
        gitHubBlocker: { error: 'eligibility_unmet', eligibility: { unmet: [{ code: 'mfa_required' }] } },
      },
    });
    expect((await editor.get('/api/projects')).organizations).toMatchObject([
      { slug: 'night-league', canConnectGitHub: false, gitHubBlocker: { error: 'forbidden' } },
    ]);
    await authorizeNew(owner, 'night-league');
    const listed = await owner.get('/api/projects');
    expect(listed.organizations).toMatchObject([{ canConnectGitHub: true, gitHubBlocker: null }]);
    // Names of private repositories stay out of the list.
    expect(JSON.stringify(listed)).not.toContain('night/rules');
  });

  it('looks the person up once for the list, however many organizations there are', async () => {
    const owner = await createOrg();
    const db = env.DB as unknown as { prepare: (sql: string) => unknown };
    const prepare = db.prepare;
    let queries: string[] = [];
    db.prepare = (sql) => {
      queries.push(sql);
      return prepare.call(db, sql);
    };
    const list = async () => {
      queries = [];
      const { personal, organizations } = await owner.get('/api/projects');
      return { queries: queries.length, sanctions: queries.filter((sql) => /owner_user_id = \? AND suspended_at/.test(sql)).length, personal, organizations };
    };
    const one = await list();
    expect(one.sanctions).toBe(1);
    for (let i = 0; i < 3; i += 1) {
      sqlite.exec(`
        INSERT INTO organizations (id, slug, name, owner_user_id, suspended_at, created_at, updated_at)
          VALUES ('x${i}', 'x${i}', 'X', '${owner.userId}', ${i === 0 ? 1 : 'NULL'}, 1, 1);
        INSERT INTO org_members (org_id, user_id, role, joined_at) VALUES ('x${i}', '${owner.userId}', 'owner', 1);`);
    }
    const four = await list();
    expect(four.organizations).toHaveLength(4);
    expect(four.queries).toBe(one.queries);
    // What was looked up still counts for every owner.
    const suspended = { error: 'eligibility_unmet', eligibility: { unmet: [{ code: 'owns_suspended_organization' }] } };
    expect(four.personal.gitHubBlocker).toMatchObject(suspended);
    expect(four.organizations.find((org: Json) => org.slug === 'night-league').gitHubBlocker).toMatchObject(suspended);
    expect(four.organizations.find((org: Json) => org.slug === 'x0').gitHubBlocker).toMatchObject({ error: 'org_suspended' });

    delete env.GITHUB_APP_ID;
    const without = await list();
    expect(without.sanctions).toBe(0);
    expect(without.personal).toMatchObject({ canConnectGitHub: false, gitHubBlocker: null });
  });

  it('checks the person again when GitHub returns, and binds the state to its scope', async () => {
    const owner = await createOrg();
    const admin = await joinAs(owner, 'admin', 'ada');
    const start = await admin.raw('GET', '/api/github/connect?new=1&org=night-league');
    const state = new URL(start.headers.get('Location')!).searchParams.get('state')!;
    await owner.patch(`/api/orgs/night-league/members/${admin.userId}/role`, { role: 'editor' });
    const done = await admin.raw('GET', `/api/github/callback?code=good-code&state=${state}`);
    expect(done.headers.get('Location')).toBe('/workspace?github=forbidden');

    await owner.raw('GET', '/api/github/connect?new=1');
    const forged = await owner.raw('GET', '/api/github/callback?code=good-code&state=forged');
    expect(forged.headers.get('Location')).toBe('/workspace?github=state_mismatch');
    expect(grants()).toEqual([]);
    const install = await owner.raw('GET', '/api/github/connect?new=1&org=night-league&install=1');
    expect(install.headers.get('Location')).toMatch(/^https:\/\/github\.com\/apps\/rbd-sync\/installations\/new\?state=/);
  });

  it('creates nothing from a repository version that cannot be used', async () => {
    const player = await solo();
    await authorizeNew(player);
    const refused = async (source: Json, status: number, error: string) => {
      const answer = await create(player, { github: { ...SOURCE, ...source } }, status);
      expect(answer.error).toBe(error);
      expectNothing();
      return answer;
    };
    const sha = github.commit(repository({ ...bundle('v1.0.0'), 'general.yaml': 'survivor: [' }));
    const invalid = await refused({}, 422, 'invalid_ruleset');
    expect(invalid.commitSha).toBe(sha);
    expect(invalid.diagnostics.length).toBeGreaterThan(0);
    await refused({ directory: 'nothing' }, 422, 'directory_not_found');
    await refused({ directory: '' }, 422, 'missing_manifest');
    await refused({ branch: 'missing' }, 422, 'ref_not_found');
    github.failNext(/git\/trees/, 502);
    await refused({}, 502, 'github_unavailable');

    // Refused without asking GitHub.
    const asked = github.log.length;
    await refused({ directory: '../secrets' }, 400, 'invalid_request');
    await refused({ branch: '../main' }, 400, 'invalid_request');
    await refused({ repositoryId: 999 }, 403, 'github_access_unproven');
    for (const modes of [{ syncMode: 'manual' }, { publishMode: 'push' }]) await refused(modes, 400, 'invalid_request');
    for (const other of [{ base: 'empty' }, { files: bundle('v1.0.0') }]) {
      expect((await create(player, other, 400)).error).toBe('invalid_request');
    }
    sqlite.exec('UPDATE github_installations SET suspended_at = 1');
    await refused({}, 409, 'installation_unavailable');
    delete env.GITHUB_WEBHOOK_SECRET;
    await refused({}, 503, 'not_configured');
    expect((await player.get('/api/projects')).github).toEqual({ configured: false, canInstall: false });
    expect(github.log).toHaveLength(asked);
    expect(auditOf('project.create')).toEqual([]);
  });

  it('refuses a taken slug and too many projects before reading the repository', async () => {
    const player = await solo();
    github.commit(repository(bundle('v1.0.0')));
    await authorizeNew(player);
    await player.post('/api/projects', { name: 'Taken', slug: 'taken' }, 201);
    const asked = github.log.length;
    expect((await create(player, { slug: 'taken' }, 409)).error).toBe('project_exists');
    for (let i = 0; i < 4; i += 1) await player.post('/api/projects', { name: 'More' }, 201);
    expect((await create(player, {}, 409)).error).toBe('project_limit_reached');
    expect(github.log).toHaveLength(asked);
    expectNothing(5);
  });

  it('answers cleanly when the slug, the last place or the access goes while it reads', async () => {
    const owner = await createOrg();
    const INSERT = /INSERT INTO projects/;
    github.commit(repository(bundle('v1.0.0')));
    await authorizeNew(owner, 'night-league');
    const row = (id: string, slug: string) =>
      sqlite.exec(`INSERT INTO projects (id, org_id, slug, name, source_snapshot_id, last_used_at, created_at, updated_at)
        VALUES ('${id}', '${orgId()}', '${slug}', 'X', 's', 1, 1, 1)`);
    const attempt = async (client: Client, meanwhile: () => Promise<unknown>, error: string) => {
      let uploaded = 0;
      const raced = beforeBatch(INSERT, async () => {
        uploaded = stored.size;
        await meanwhile();
      });
      expect((await create(client, inOrg, 409)).error).toBe(error);
      raced();
      // The files were stored already, and are gone again.
      expect(uploaded).toBe(1);
      expect([...stored.keys()]).toEqual([]);
      expect(count('r2_pending_deletions')).toBe(0);
      expect(count('github_project_links')).toBe(0);
      expect(auditOf('project.create')).toEqual([]);
      expect(auditOf('project.management.github')).toEqual([]);
      sqlite.exec('DELETE FROM projects');
    };
    await attempt(owner, async () => row('p1', 'main'), 'project_exists');
    await attempt(owner, async () => { for (let i = 0; i < 10; i += 1) row(`p${i}`, `s${i}`); }, 'project_limit_reached');
    await attempt(owner, async () => sqlite.exec('UPDATE github_installations SET deleted_at = 1'), 'project_not_created');
    await authorizeNew(owner, 'night-league');
    await attempt(owner, async () => sqlite.exec('DELETE FROM github_access_grants'), 'project_not_created');

    const admin = await joinAs(owner, 'admin', 'ada');
    await authorizeNew(admin, 'night-league');
    await attempt(
      admin,
      () => owner.patch(`/api/orgs/night-league/members/${admin.userId}/role`, { role: 'editor' }),
      'project_not_created',
    );
  });

  it("ends a removed member's grant for the organization, and no other", async () => {
    const owner = await createOrg();
    await joinAs(owner, 'admin', 'ada');
    const admin = await login('collaborator', 'ada', { accountAgeDays: 400, mfaEnabled: true });
    await authorizeNew(owner, 'night-league');
    await authorizeNew(admin, 'night-league');
    await authorizeNew(admin);
    await owner.call('DELETE', `/api/orgs/night-league/members/${admin.userId}`);
    expect(grants()).toEqual([
      { user_id: owner.userId, project_id: null, org_id: orgId() },
      { user_id: admin.userId, project_id: null, org_id: null },
    ]);
    // Rejoining does not bring it back.
    const again = await joinAs(owner, 'admin', 'ada');
    expect((await again.get('/api/github/grant?org=night-league')).grant).toBeNull();
    // Nor does an authorization that was under way when they were removed.
    const raced = beforeBatch(/INSERT INTO github_access_grants/, () =>
      owner.call('DELETE', `/api/orgs/night-league/members/${again.userId}`));
    await authorizeNew(again, 'night-league');
    raced();
    expect(grants().filter((grant) => grant.user_id === again.userId && grant.org_id !== null)).toEqual([]);
  });

  it('shares the limit on repository checks with connecting', async () => {
    const player = await solo();
    github.commit(repository({ ...bundle('v1.0.0'), 'general.yaml': 'survivor: [' }));
    await authorizeNew(player);
    const buckets = () =>
      (sqlite.prepare("SELECT bucket_key, request_count FROM rate_limits WHERE bucket_key LIKE '%:user:%'").all() as Json[])
        .map(({ bucket_key: key, request_count: n }) => [key.split(':')[0], n]);
    await create(player, {}, 422);
    expect(buckets()).toEqual(expect.arrayContaining([['project-create', 1], ['github-prepare', 1]]));
    sqlite.exec("UPDATE rate_limits SET request_count = 20 WHERE bucket_key LIKE 'github-prepare%'");
    expect((await create(player, {}, 429)).error).toBe('rate_limited');
  });
});

describe('webhooks', () => {
  it('verifies signatures and de-duplicates deliveries', async () => {
    const { owner } = await linkedOrg();
    const sha = github.commit(repository(bundle('v1.1.0')));

    const forged = await signedRequest('push', push(sha), randomUUID(), 'wrong-secret');
    expect(forged.status).toBe(401);
    const unsigned = await app.fetch(
      new Request('http://localhost/api/github/webhook', {
        method: 'POST',
        headers: { 'X-GitHub-Event': 'push', 'X-GitHub-Delivery': 'x' },
        body: JSON.stringify(push(sha)),
      }),
      env,
    );
    expect(unsigned.status).toBe(401);
    expect(await deliver('ping', { zen: 'hi' })).toMatchObject({ ok: true });

    const delivery = randomUUID();
    const first = await deliver('push', push(sha), delivery);
    expect(first.runs).toHaveLength(1);
    expect(queued).toEqual([{ runId: first.runs[0], delaySeconds: 20 }]);
    expect(await deliver('push', push(sha), delivery)).toMatchObject({ runs: [], ignored: 'duplicate_delivery' });

    // Other branches, deletions, untouched directories and unrelated repositories make no runs.
    expect((await deliver('push', push(sha, undefined, 'dev'))).runs).toEqual([]);
    expect((await deliver('push', { ...push(sha), deleted: true, after: '0'.repeat(40) })).runs).toEqual([]);
    expect((await deliver('push', push(sha, ['README.md', 'balancing-old/x.yaml']))).runs).toEqual([]);
    expect((await deliver('push', { ...push(sha), repository: { id: OTHER_REPO_ID } })).runs).toEqual([]);
    expect((await deliver('issues', { action: 'opened' })).ignored).toBe('event_not_used');

    await drain();
    expect(versions().map((v) => v.version_tag)).toEqual(['v1.0.0', 'v1.1.0']);
    expect((await owner.get(GITHUB)).link.latestRun).toMatchObject({ status: 'published', versionTag: 'v1.1.0' });
  });
});

describe('sync processing', () => {
  it('publishes the pinned commit through the normal pipeline with a repository-scoped read token', async () => {
    const { owner, link } = await linkedOrg();
    expect(versions()).toEqual([{ version_tag: 'v1.0.0', published_via: 'github', published_by_user_id: owner.userId }]);
    const [run] = runs();
    expect(run).toMatchObject({ source: 'push', status: 'published', version_tag: 'v1.0.0', attempts: 1 });
    expect(run.commit_sha).toBe(github.branches.get('main'));
    expect(run.commit_message).toBe('Update rules');

    // Only the balancing files were downloaded: no README, workflow, hidden or text files.
    // The check before the switch read them; the sync of the same tree did not read them again.
    const blobPaths = github.calls(/git\/blobs/).length;
    expect(blobPaths).toBe(Object.keys(bundle('v1.0.0')).length);
    expect(github.calls(/access_tokens/)).toHaveLength(2);

    const detail = await owner.get(`/api/orgs/night-league/rulesets/main/versions`);
    expect(detail.versions[0]).toMatchObject({ versionTag: 'v1.0.0', publishedVia: 'github' });
    const audit = sqlite.prepare("SELECT metadata_json FROM audit_logs WHERE action = 'ruleset.publish'").get() as Json;
    expect(JSON.parse(audit.metadata_json)).toMatchObject({
      via: 'github',
      github: { linkId: link.id, repository: 'night/rules', repositoryId: REPO_ID, commitSha: run.commit_sha },
    });
    expect(linkRow()).toMatchObject({ last_synced_sha: run.commit_sha, last_version_id: expect.any(String) });

    // A manual sync without changes finishes as unchanged, and is rate limited.
    await owner.post(`${GITHUB}/sync`, {}, 202);
    await drain();
    await owner.post(`${GITHUB}/sync`, {}, 429);
    expect(runs().at(-1)).toMatchObject({ source: 'manual', status: 'unchanged' });
    expect(versions()).toHaveLength(1);

    // A commit that only touches files outside the bundle changes nothing either.
    clock += 2 * MINUTE;
    github.commit(repository(bundle('v1.0.0'), { 'README.md': '# Updated\n' }));
    await owner.post(`${GITHUB}/sync`, {}, 202);
    await drain();
    expect(runs().at(-1)).toMatchObject({ status: 'unchanged' });
    expect(versions()).toHaveLength(1);
  });

  it('syncs but does not publish changes without effect, and keeps a live hotfix', async () => {
    const { owner } = await linkedOrg();
    const commented = (version: string, note: string, options: Parameters<typeof bundle>[1] = {}): BalancingFileMap => {
      const files: BalancingFileMap = bundle(version, options);
      return { ...files, 'manifest.yaml': `# ${note}\n${files['manifest.yaml']}` };
    };
    const project = async () => (await owner.get(`/api/projects/${projectId()}`)).project;
    const { revision } = await project();

    await deliver('push', push(github.commit(repository(commented('v1.0.0', 'first')))));
    await drain();
    expect(runs().at(-1)).toMatchObject({ status: 'unchanged', error_code: 'content_unchanged', version_tag: 'v1.0.0' });
    expect(versions()).toHaveLength(1);
    // The project has the new files nevertheless.
    expect(await project()).toMatchObject({
      revision: revision + 1,
      published: { hasUnpublishedChanges: true, onlyFilesChanged: true, behindLive: false },
    });

    // A changelog text is read by players, so it is published, under a tag of its own.
    const files = commented('v1.0.0', 'first');
    const changelog = Object.keys(files).find((path) => path.startsWith('changelog/'))!;
    const reworded = { ...files, [changelog]: `${files[changelog]}\n- Reworded.\n` };
    await deliver('push', push(github.commit(repository(reworded)), [`balancing/${changelog}`]));
    await drain();
    expect(runs().at(-1)).toMatchObject({ status: 'published' });
    expect(versions()).toHaveLength(2);
    expect((await project()).published).toMatchObject({ hasUnpublishedChanges: false, onlyFilesChanged: false });

    // Also on top of such a version, and with a hotfix, which would otherwise ask for a decision.
    sqlite.prepare("UPDATE ruleset_versions SET hotfix_json = '{}' WHERE version_number = 2").run();
    const again = { ...reworded, 'manifest.yaml': `# second\n${reworded['manifest.yaml']}` };
    await deliver('push', push(github.commit(repository(again))));
    await drain();
    expect(runs().at(-1)).toMatchObject({ status: 'unchanged', error_code: 'content_unchanged' });
    expect(versions()).toHaveLength(2);
    sqlite.prepare('UPDATE ruleset_versions SET hotfix_json = NULL').run();

    // The next real change goes live as usual.
    await deliver('push', push(github.commit(repository(commented('v1.1.0', 'third', { banned: ['lithe', 'dead_hard'] })))));
    await drain();
    expect(runs().at(-1)).toMatchObject({ status: 'published', version_tag: 'v1.1.0' });
  });

  it('collapses bursts and out-of-order deliveries into the branch head', async () => {
    await linkedOrg();
    const older = github.commit(repository(bundle('v1.1.0', { banned: ['lithe', 'dead_hard'] })));
    const newer = github.commit(repository(bundle('v1.2.0', { banned: ['lithe', 'dead_hard', 'sprint_burst'] })));
    // GitHub delivers the newer push first.
    await deliver('push', push(newer));
    await deliver('push', push(older));
    await drain();
    expect(versions().map((v) => v.version_tag)).toEqual(['v1.0.0', 'v1.2.0']);
    const [, first, second] = runs();
    expect(first).toMatchObject({ event_sha: newer, commit_sha: newer, status: 'published' });
    expect(second).toMatchObject({ event_sha: older, status: 'superseded', superseded_by_run_id: first.id });

    // A late redelivery of the old push cannot roll the ruleset back.
    await deliver('push', push(older));
    await drain();
    expect(runs().at(-1)).toMatchObject({ commit_sha: newer, status: 'unchanged' });
    expect(versions()).toHaveLength(2);
  });

  it('waits for a person when content becomes allowed, and publishes only what was reviewed', async () => {
    const { owner } = await linkedOrg();
    const editor = await joinAs(owner, 'editor', 'eddie');
    const sha = github.commit(repository(bundle('v1.1.0', { general: LIFT_LITHE })));
    await deliver('push', push(sha));
    await drain();
    expect(versions()).toHaveLength(1);
    const run = runs().at(-1);
    expect(run).toMatchObject({ status: 'awaiting_approval', version_tag: 'v1.1.0' });

    const status = await owner.get(GITHUB);
    expect(status.link).toMatchObject({ pendingApprovals: 1, latestRun: { status: 'awaiting_approval', approvalReasons: ['review_acknowledgement'] } });
    const { run: detail } = await editor.get(`${GITHUB}/runs/${run.id}`);
    expect(detail.review.newlyAllowed).toMatchObject([{ slug: 'lithe' }]);
    expect(detail.diff).not.toBeNull();

    // The repository moves on, but approval publishes the reviewed commit's files.
    github.commit(repository(bundle('v1.1.0', { banned: [] })));
    await editor.post(`${GITHUB}/runs/${run.id}/approve`, {}, 403);
    const refused = await owner.post(`${GITHUB}/runs/${run.id}/approve`, {}, 409);
    expect(refused.error).toBe('review_acknowledgement_required');
    const approved = await owner.post(`${GITHUB}/runs/${run.id}/approve`, {
      acknowledgeNewlyAllowed: detail.review.acknowledgement.token,
    });
    expect(approved).toMatchObject({ version: { versionTag: 'v1.1.0', publishedVia: 'github' }, run: { status: 'published' } });
    expect(versions().at(-1)).toMatchObject({ published_by_user_id: owner.userId });
    await owner.post(`${GITHUB}/runs/${run.id}/approve`, {}, 409);
    const actions = (sqlite.prepare('SELECT action FROM audit_logs').all() as Json[]).map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(['github.sync.await_approval', 'github.sync.approve']));
  });

  it('can be rejected, and is re-reviewed when the live version changed meanwhile', async () => {
    const { owner } = await linkedOrg();
    const sha = github.commit(repository(bundle('v1.1.0', { general: LIFT_LITHE })));
    await deliver('push', push(sha));
    await drain();
    const run = runs().at(-1);

    // Someone publishes a hotfix meanwhile.
    await owner.post(`${MAIN}/hotfix`, { hotfix: { disabledKillers: ['the_oni'] } });
    const { run: detail } = await owner.get(`${GITHUB}/runs/${run.id}`);
    const changed = await owner.post(
      `${GITHUB}/runs/${run.id}/approve`,
      { acknowledgeNewlyAllowed: detail.review.acknowledgement.token },
      409,
    );
    expect(changed.error).toBe('review_changed');
    expect(changed.approvalReasons).toEqual(['review_acknowledgement']);
    expect(changed.review.newlyAllowed.map((e: Json) => e.slug)).toEqual(['lithe']);

    await owner.post(`${GITHUB}/runs/${run.id}/reject`, { reason: 'Not this season' });
    expect(runs().at(-1)).toMatchObject({ status: 'rejected', decided_by_user_id: owner.userId, staging_r2_key: null });
    // The cron does not bring a rejected commit back.
    clock += HOUR;
    await recoverGitHubSync(serviceContext(env, deps));
    expect(queued).toEqual([]);
  });

  it('publishes with a live hotfix, which stays in force, and still waits for other reasons', async () => {
    const { owner } = await linkedOrg();
    await owner.post(`${MAIN}/hotfix`, { hotfix: { disabledKillers: ['the_oni'] } });
    const sha = github.commit(repository(bundle('v1.1.0', { banned: ['lithe', 'dead_hard'] })));
    await deliver('push', push(sha));
    await drain();
    expect(runs().at(-1)).toMatchObject({ status: 'published', version_tag: 'v1.1.0' });
    expect(versions().map((v) => v.published_via)).toEqual(['github', 'hotfix', 'github']);
    expect(liveHotfix()).toEqual({ disabledKillers: ['the_oni'] });

    await deliver('push', push(github.commit(repository(bundle('v1.2.0', { general: LIFT_LITHE })))));
    await drain();
    const run = runs().at(-1);
    expect(run.status).toBe('awaiting_approval');
    // As runs from before hotfixes stayed in force. Their review assumed that the hotfix would go.
    const stale = JSON.parse(run.review_json);
    stale.newlyAllowed.push({ ...stale.newlyAllowed[0], category: 'killers', slug: 'the_oni' });
    stale.acknowledgement.token = 'ack-1-0000000000000000';
    sqlite
      .prepare(
        `UPDATE github_sync_runs SET approval_reasons_json = '["review_acknowledgement","hotfix_conflict"]', review_json = ?, review_fingerprint = NULL WHERE id = ?`,
      )
      .run(JSON.stringify(stale), run.id);
    const approve = (token: string, status = 200) => owner.post(`${GITHUB}/runs/${run.id}/approve`, { acknowledgeNewlyAllowed: token }, status);
    // The new review replaces it, also for the same live version, and is asked about once.
    const changed = await approve('ack-1-0000000000000000', 409);
    expect(changed).toMatchObject({ error: 'review_changed', approvalReasons: ['review_acknowledgement'] });
    const { run: detail } = await owner.get(`${GITHUB}/runs/${run.id}`);
    expect(detail).toMatchObject({ status: 'awaiting_approval', approvalReasons: ['review_acknowledgement'] });
    expect(detail.review.newlyAllowed.map(({ slug }: Json) => slug)).toEqual(['dead_hard', 'lithe']);
    expect(detail.review.hotfixKillers).toMatchObject([{ killer: 'the_oni' }]);
    await approve('ack-1-0000000000000000', 409);
    await approve(detail.review.acknowledgement.token);
    expect(liveHotfix()).toEqual({ disabledKillers: ['the_oni'] });
  });

  it('keeps a waiting approval valid while only reasons of rulings change', async () => {
    const { owner } = await linkedOrg();
    const oni = (reason: string) => ({ change: { killerReasons: [{ killer: 'the_oni', reason }] } });
    await owner.post(`${MAIN}/hotfix`, { change: { disableKillers: [{ killer: 'the_oni', reason: 'Bug' }] } });
    await deliver('push', push(github.commit(repository(bundle('v1.1.0', { general: LIFT_LITHE })))));
    await drain();
    const run = runs().at(-1);
    const { run: detail } = await owner.get(`${GITHUB}/runs/${run.id}`);
    const body = { acknowledgeNewlyAllowed: detail.review.acknowledgement.token };

    // Another ruling is another review, although nothing else becomes allowed.
    await owner.post(`${MAIN}/hotfix`, { change: { disableKillers: [{ killer: 'the_wraith' }] } });
    expect((await owner.post(`${GITHUB}/runs/${run.id}/approve`, body, 409)).error).toBe('review_changed');
    await owner.post(`${MAIN}/hotfix`, oni('Exploit'));
    const live = sqlite.prepare('SELECT id FROM ruleset_versions ORDER BY version_number DESC LIMIT 1').get() as Json;
    await owner.post(`${GITHUB}/runs/${run.id}/approve`, body);
    expect(runs().at(-1)).toMatchObject({ status: 'published', base_version_id: live.id });
    expect(liveHotfix()).toEqual({ disabledKillers: ['the_oni', 'the_wraith'], disabledKillerReasons: { the_oni: 'Exploit' } });
  });

  it('waits when the files allow what a ruling decides already', async () => {
    const { owner } = await linkedOrg();
    const allow = { change: { apply: [{ category: 'survivor_perks', slug: 'lithe', verdict: 'allowed' }] } };
    const { review } = await owner.post(`${MAIN}/hotfix`, allow, 409);
    await owner.post(`${MAIN}/hotfix`, { ...allow, acknowledgeNewlyAllowed: review.acknowledgement.token });
    await deliver('push', push(github.commit(repository(bundle('v1.1.0', { banned: [] })))));
    await drain();
    const run = runs().at(-1);
    expect(run).toMatchObject({ status: 'awaiting_approval' });
    const { run: detail } = await owner.get(`${GITHUB}/runs/${run.id}`);
    expect(detail.review).toMatchObject({ newlyAllowed: [], relaxedByFiles: [{ slug: 'lithe' }] });
    await owner.post(`${GITHUB}/runs/${run.id}/approve`, { acknowledgeNewlyAllowed: detail.review.acknowledgement.token });
  });

  it('retries transient GitHub errors and fails permanent ones with their reason', async () => {
    const { owner, link } = await linkedOrg();
    const sha = github.commit(repository(bundle('v1.1.0', { banned: ['lithe', 'dead_hard'] })));
    github.failNext(/git\/trees/, 502);
    await deliver('push', push(sha));
    const outcomes = await drain();
    expect(outcomes.map((o) => o.result)).toEqual(['retry', 'ack']);
    expect(outcomes[0]!.delaySeconds).toBe(60);
    expect(runs().at(-1)).toMatchObject({ status: 'published', attempts: 2 });

    // Broken YAML is a permanent failure with diagnostics; the link stays enabled.
    const broken = github.commit(repository({ ...bundle('v1.2.0'), 'general.yaml': 'survivor: [' }));
    await deliver('push', push(broken));
    await drain();
    expect(runs().at(-1)).toMatchObject({ status: 'failed', error_code: 'invalid_ruleset', attempts: 1 });
    const { run } = await owner.get(`${GITHUB}/runs/${runs().at(-1).id}`);
    expect(run.diagnostics.length).toBeGreaterThan(0);
    expect(linkRow()).toMatchObject({ enabled: 1, last_error_code: 'invalid_ruleset' });

    // Rate limits wait as long as GitHub asks.
    const next = github.commit(repository(bundle('v1.2.0', { banned: ['lithe', 'dead_hard', 'sprint_burst'] })));
    github.failNext(/access_tokens/, 429, 1);
    await deliver('push', push(next));
    const limited = await drain();
    expect(limited[0]).toMatchObject({ result: 'retry', delaySeconds: 60 });
    expect(runs().at(-1)).toMatchObject({ status: 'published', version_tag: 'v1.2.0' });
  });

  it('pauses when the responsible manager or the organization no longer qualifies', async () => {
    const { owner, link } = await linkedOrg();
    // The owner turns MFA off.
    await login('applicant', undefined, { mfaEnabled: false });
    const sha = github.commit(repository(bundle('v1.1.0', { banned: ['lithe', 'dead_hard'] })));
    await deliver('push', push(sha));
    await drain();
    expect(runs().at(-1)).toMatchObject({ status: 'failed', error_code: 'responsible_ineligible' });
    expect(linkRow()).toMatchObject({ enabled: 0, paused_reason: 'responsible_ineligible' });
    // Webhooks for paused links make no runs; pausing needs no eligibility, resuming does.
    expect((await deliver('push', push(sha))).runs).toEqual([]);
    await owner.patch(GITHUB, { enabled: true }, 403);
    const fresh = await login('applicant');
    const resumed = await fresh.patch(GITHUB, { enabled: true });
    expect(resumed.link).toMatchObject({ enabled: true, pausedReason: null, responsibleUserId: fresh.userId });
    await deliver('push', push(sha));
    await drain();
    expect(versions().map((v) => v.version_tag)).toEqual(['v1.0.0', 'v1.1.0']);

    // A manager who is demoted stops being responsible.
    const admin = await joinAs(fresh, 'admin', 'ada');
    await admin.patch(GITHUB, { syncMode: 'push' }, 403);
    await authorize(admin);
    await admin.patch(GITHUB, { syncMode: 'push' });
    expect(linkRow().responsible_user_id).toBe(admin.userId);
    await fresh.patch(`/api/orgs/night-league/members/${admin.userId}/role`, { role: 'editor' });
    expect(linkRow()).toMatchObject({ enabled: 0, paused_reason: 'responsible_demoted' });

    // Suspending the organization pauses links and cancels queued runs.
    await fresh.patch(GITHUB, { enabled: true });
    const next = github.commit(repository(bundle('v1.2.0', { banned: ['lithe', 'dead_hard', 'sprint_burst'] })));
    await deliver('push', push(next));
    const platformAdmin = await login('admin');
    const orgId = (sqlite.prepare('SELECT id FROM organizations').get() as Json).id;
    const suspended = await platformAdmin.post(`/api/admin/organizations/${orgId}/suspend`, { reason: 'Abuse' });
    expect(suspended.pausedGithubLinks).toBe(1);
    await drain();
    expect(runs().at(-1)).toMatchObject({ status: 'cancelled', error_code: 'link_paused' });
    expect(versions()).toHaveLength(2);
  });

  it('never turns automatic publication or a paused link on again from a page that is out of date', async () => {
    const { owner } = await linkedOrg();
    const admin = await joinAs(owner, 'admin', 'ada');
    await authorize(admin);
    await owner.patch(GITHUB, { publishMode: 'push' });
    const seen = (await admin.get(GITHUB)).link;
    const stale = { expectedSettingsVersion: seen.settingsVersion };
    const audits = () => sqlite.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action LIKE 'github.link.%'").get()!.n;

    await owner.patch(GITHUB, { publishMode: 'manual' });
    const before = audits();
    // The page sends both modes, whichever was changed.
    const refused = await admin.patch(GITHUB, { syncMode: 'push', publishMode: 'push', ...stale }, 409);
    expect(refused.error).toBe('settings_changed');
    expect((await admin.patch(GITHUB, { syncMode: 'manual', expectedSettingsVersion: undefined }, 428)).error).toBe('settings_version_required');
    expect(linkRow()).toMatchObject({ publish_mode: 'manual', sync_mode: 'push', responsible_user_id: owner.userId });

    // Pausing works from any page, also at the moment when somebody else saves.
    const mode = beforeBatch(/UPDATE github_project_links SET sync_mode/, () => owner.patch(GITHUB, { syncMode: 'manual' }));
    await admin.patch(GITHUB, { enabled: false, expectedSettingsVersion: undefined });
    mode();
    expect(linkRow()).toMatchObject({ enabled: 0, sync_mode: 'manual', publish_mode: 'manual' });

    await owner.patch(GITHUB, { enabled: true });
    const pause = beforeBatch(/UPDATE github_project_links SET sync_mode/, () => owner.patch(GITHUB, { enabled: false }));
    expect((await admin.patch(GITHUB, { syncMode: 'push' }, 409)).error).toBe('settings_changed');
    pause();
    expect(linkRow()).toMatchObject({ enabled: 0, sync_mode: 'manual', responsible_user_id: owner.userId });
    // One change of modes, two pauses and one resumption; nothing that was refused.
    expect(audits()).toBe(Number(before) + 4);
    await admin.patch(GITHUB, { syncMode: 'push' });
    expect(linkRow()).toMatchObject({ enabled: 0, sync_mode: 'push', responsible_user_id: admin.userId });
  });

  it('saves modes from a page that was loaded before a sync', async () => {
    const { owner } = await linkedOrg();
    const { settingsVersion } = (await owner.get(GITHUB)).link;
    clock += 60_000;
    await deliver('push', push(github.commit(repository(bundle('v1.1.0', { banned: ['lithe', 'dead_hard'] })))));
    const before = linkRow().last_synced_sha;
    await drain();
    expect(linkRow().last_synced_sha).not.toBe(before);
    // Pausing together with anything else is no withdrawal.
    await owner.patch(GITHUB, { enabled: false, publishMode: 'push', expectedSettingsVersion: undefined }, 428);
    await owner.patch(GITHUB, { syncMode: 'manual', publishMode: 'manual', expectedSettingsVersion: settingsVersion });
    expect(linkRow()).toMatchObject({ enabled: 1, sync_mode: 'manual', publish_mode: 'manual' });
  });

  it('pauses links when the App loses the installation or the repository', async () => {
    const { owner, link } = await linkedOrg();
    await deliver('installation_repositories', {
      action: 'removed',
      installation: { id: INSTALLATION },
      repositories_removed: [{ id: REPO_ID }],
    });
    expect(linkRow()).toMatchObject({ enabled: 0, paused_reason: 'repository_removed' });
    await owner.patch(GITHUB, { enabled: true });
    await deliver('installation', { action: 'suspend', installation: { id: INSTALLATION, account: { login: 'night' } } });
    expect(linkRow()).toMatchObject({ enabled: 0, paused_reason: 'installation_suspended' });
    expect((await owner.patch(GITHUB, { enabled: true }, 409)).error).toBe('installation_unavailable');
    await deliver('installation', { action: 'unsuspend', installation: { id: INSTALLATION, account: { login: 'night' } } });
    await owner.patch(GITHUB, { enabled: true });

    // Removing a link keeps its history.
    await owner.call('DELETE', GITHUB);
    expect((await owner.get(GITHUB)).link).toBeNull();
    expect((await owner.get(`${GITHUB}/runs`)).runs.length).toBeGreaterThan(0);
    expect(runs().length).toBeGreaterThan(0);
    await owner.call('DELETE', GITHUB, undefined, 404);
  });

  it('filters other branches on manual release sync and recovery too', async () => {
    const owner = await createOrg();
    const sha = github.commit(repository(bundle('v1.0.0')));
    await createProject(owner);
    await authorize(owner);
    const link = await linkMain(owner, { publishMode: 'release' });
    clock += HOUR;
    github.release('other', sha, { target_commitish: 'dev' });
    expect(await recoverGitHubSync(serviceContext(env, deps))).toMatchObject({ checked: 1, created: 0 });
    // Asking for a sync never publishes, and publishing a release has to be confirmed.
    await owner.post(`${GITHUB}/sync`, { target: 'release' }, 400);
    await owner.post(`${GITHUB}/publish-release`, {}, 400);
    expect(runs()).toEqual([]);
    await owner.post(`${GITHUB}/publish-release`, { confirm: true }, 202);
    await drain();
    expect(runs().at(-1)).toMatchObject({ error_code: 'release_branch_mismatch' });
    expect(versions()).toHaveLength(0);
  });

  it('invalidates old approvals on a revert and cancels stale runs on a source change', async () => {
    const { owner } = await linkedOrg();
    const relaxed = github.commit(repository(bundle('v1.1.0', { general: LIFT_LITHE })));
    await deliver('push', push(relaxed));
    await drain();
    expect(runs().at(-1).status).toBe('awaiting_approval');
    await deliver('push', push(github.commit(repository(bundle('v1.0.0')))));
    await drain();
    expect(runs().slice(-2).map(r => r.status)).toEqual(['superseded', 'unchanged']);
    await deliver('push', push(github.commit(repository(bundle('v1.2.0', { general: LIFT_LITHE })))));
    await drain();
    await deliver('push', push(relaxed));
    const moved = github.commit(repository(bundle('v1.0.0')), 'New branch', 'new');
    await linkMain(owner, {}, { branch: 'new' });
    await drain();
    expect(runs().slice(-2).map(r => r.status)).toEqual(['cancelled', 'cancelled']);
    expect(linkRow()).toMatchObject({ branch: 'new', last_synced_sha: moved });
    expect(versions()).toHaveLength(1);
  });

  it('follows published releases only', async () => {
    const owner = await createOrg();
    const first = github.commit(repository(bundle('v1.0.0')));
    await createProject(owner);
    await authorize(owner);
    const link = await linkMain(owner, { publishMode: 'release' });
    // Pushes only update the draft.
    await deliver('push', push(first));
    await drain();
    expect(versions()).toEqual([]);

    clock += HOUR;
    const release = github.release('season-1', first);
    const payload = (r: Json, action = 'published') => ({
      action,
      release: r,
      repository: { id: REPO_ID },
      installation: { id: INSTALLATION },
    });
    expect((await deliver('release', payload({ ...release, prerelease: true }))).runs).toEqual([]);
    expect((await deliver('release', payload(release, 'created'))).runs).toEqual([]);
    expect((await deliver('release', payload({ ...release, target_commitish: 'dev' }))).runs).toEqual([]);
    await deliver('release', payload(release));
    await drain();
    expect(versions()).toMatchObject([{ version_tag: 'season-1', published_via: 'github' }]);
    expect(linkRow()).toMatchObject({ last_release_tag: 'season-1' });

    // An older release delivered late is skipped.
    clock += HOUR;
    const second = github.commit(repository(bundle('v1.1.0', { banned: ['lithe', 'dead_hard'] })));
    const newer = github.release('season-2', second);
    const stale = github.release('season-0', first, { published_at: new Date(clock - 2 * HOUR).toISOString() });
    await deliver('release', payload(newer));
    await drain();
    await deliver('release', payload(stale));
    await drain();
    expect(runs().at(-1)).toMatchObject({ status: 'superseded', error_code: 'older_release' });
    expect(versions().map((v) => v.version_tag)).toEqual(['season-1', 'season-2']);
    expect(link).toMatchObject({ syncMode: 'push', publishMode: 'release' });
  });

  it('publishes a release from its own commit without touching a newer draft', async () => {
    const owner = await createOrg();
    await createProject(owner);
    const released = github.commit(repository(bundle('v1.0.0')));
    // From before release publishing: only a person can ask for it.
    github.release('season-0', released);
    await authorize(owner);
    await linkMain(owner, { publishMode: 'release' });
    expect(await recoverGitHubSync(serviceContext(env, deps))).toMatchObject({ created: 0 });
    clock += HOUR;
    const release = github.release('season-1', released);
    const newer = github.commit(repository({ ...bundle('v1.1.0'), 'general.yaml': 'survivor: [' }));
    await deliver('push', push(newer));
    await deliver('release', {
      action: 'published', release, repository: { id: REPO_ID }, installation: { id: INSTALLATION },
    });
    await drain();
    expect(versions().map((v) => v.version_tag)).toEqual(['season-1']);
    expect(runs().map((r) => [r.purpose, r.status])).toEqual([['draft', 'failed'], ['release', 'published']]);
    const { project } = await owner.get(`/api/projects/${projectId()}`);
    expect(project).toMatchObject({
      sourceValid: false,
      source: { label: newer, valid: false },
      good: { label: released, valid: true },
      published: { hasUnpublishedChanges: true },
    });
    // The previous state still previews, but is never published in place of the broken one.
    await owner.get(`/api/projects/${projectId()}/preview`);
    const review = await owner.post(`/api/projects/${projectId()}/review`, { target: { kind: 'ruleset' } }, 409);
    expect(review.error).toBe('source_invalid');
  });

  it('syncs only by hand when chosen, and drafts wait for a manual publication', async () => {
    const owner = await createOrg();
    await createProject(owner);
    github.commit(repository(bundle('v1.0.0')));
    await authorize(owner);
    await linkMain(owner, { syncMode: 'manual', publishMode: 'manual' });
    await owner.patch(GITHUB, { publishMode: 'push' }, 400);
    const sha = github.commit(repository(bundle('v1.1.0')));
    expect((await deliver('push', push(sha))).runs).toEqual([]);
    clock += HOUR;
    expect(await recoverGitHubSync(serviceContext(env, deps))).toMatchObject({ checked: 0 });
    expect((await owner.post(`${GITHUB}/publish-release`, { confirm: true }, 409)).error).toBe('release_publishing_off');
    await owner.post(`${GITHUB}/sync`, {}, 202);
    await drain();
    expect(runs().at(-1)).toMatchObject({ status: 'drafted', commit_sha: sha });
    expect(versions()).toEqual([]);

    const PROJECT = `/api/projects/${projectId()}`;
    const review = await owner.post(`${PROJECT}/review`, { target: { kind: 'ruleset' } });
    const publish = {
      snapshotId: review.snapshotId,
      target: { kind: 'ruleset', expectedVersionId: review.expectedVersionId },
    };
    // A sync after the review: what was looked at is no longer what would be published.
    clock += 2 * MINUTE;
    github.commit(repository(bundle('v1.2.0')));
    await owner.post(`${GITHUB}/sync`, {}, 202);
    await drain();
    expect((await owner.post(`${PROJECT}/publish`, publish, 409)).error).toBe('project_changed');
    const fresh = await owner.post(`${PROJECT}/review`, { target: { kind: 'ruleset' } });
    const done = await owner.post(`${PROJECT}/publish`, { ...publish, snapshotId: fresh.snapshotId });
    expect(done).toMatchObject({ version: { versionTag: 'v1.2.0', publishedVia: 'github' }, project: { published: { hasUnpublishedChanges: false } } });
  });

  it('limits the syncs of one account without losing any', async () => {
    await linkedOrg();
    const link = linkRow();
    const insert = sqlite.prepare(
      `INSERT INTO github_sync_runs (id, link_id, purpose, source, status, started_at, created_at, updated_at, finished_at)
       VALUES (?, ?, 'draft', 'push', 'unchanged', ?, ?, ?, ?)`,
    );
    for (let i = 0; i < 60; i++) insert.run(`busy-${i}`, link.id, clock, clock, clock, clock);
    await deliver('push', push(github.commit(repository(bundle('v1.1.0')))));
    const [outcome] = await drain(1);
    expect(outcome).toMatchObject({ result: 'retry' });
    expect(runs().at(-1)).toMatchObject({ status: 'queued', attempts: 0 });
    clock += HOUR + 1;
    await drain();
    expect(runs().at(-1)).toMatchObject({ status: 'published' });
  });
});

// ---------------------------------------------------------------------------
// Changing the source: races, revocation and automatic publication
// ---------------------------------------------------------------------------

/** Runs `action` once, right before the first D1 batch that contains `pattern`: a request that wins the race. */
function beforeBatch(pattern: RegExp, action: () => Promise<unknown>) {
  const db = env.DB as unknown as { batch: (statements: Array<{ sql: string }>) => Promise<unknown> };
  const batch = db.batch;
  let armed = true;
  db.batch = async (statements) => {
    if (armed && statements.some((statement) => pattern.test(statement.sql))) {
      armed = false;
      await action();
    }
    return batch.call(db, statements);
  };
  return () => expect(armed, `no batch matched ${pattern}`).toBe(false);
}

/** Everything that can be handed out for a project: a preview link, a token, an OAuth grant and a code. */
async function handOut(client: Client, id = projectId()) {
  await client.post(`/api/projects/${id}/share`, {}, 201);
  const { mcpToken } = await client.post(`/api/projects/${id}/mcp-tokens`, { access: 'read', name: 'agent' }, 201);
  insertOAuth(client.userId, id);
  return mcpToken.id as string;
}

function insertOAuth(userId: string, id: string) {
  const key = randomUUID();
  sqlite
    .prepare(
      `INSERT OR IGNORE INTO oauth_clients (id, kind, client_name, redirect_uris_json, created_at) VALUES ('app', 'dcr', 'App', '[]', 1)`,
    )
    .run();
  sqlite
    .prepare(
      `INSERT INTO mcp_tokens (id, project_id, user_id, name, access, client_id, expires_at, created_at) VALUES (?, ?, ?, 'App', 'read', 'app', ?, ?)`,
    )
    .run(key, id, userId, clock + 24 * HOUR, clock);
  sqlite
    .prepare(`INSERT INTO mcp_oauth_tokens (token_hash, grant_id, kind, expires_at, created_at) VALUES (?, ?, 'refresh', ?, ?)`)
    .run(`refresh-${key}`, key, clock + 24 * HOUR, clock);
  sqlite
    .prepare(
      `INSERT INTO oauth_authorization_codes (code_hash, client_id, user_id, project_id, access, grant_days, redirect_uri,
         code_challenge, resource, expires_at, created_at) VALUES (?, 'app', ?, ?, 'read', 30, 'http://localhost/cb', 'x', 'x', ?, ?)`,
    )
    .run(`code-${key}`, userId, id, clock + 24 * HOUR, clock);
}

/** What still works of it, optionally of one person. */
function handedOut(id = projectId(), userId?: string) {
  const count = (sql: string, column: string) =>
    (sqlite
      .prepare(`SELECT COUNT(*) AS n FROM ${sql} AND (?2 IS NULL OR ${column} = ?2)`)
      .get(id, userId ?? null) as Json).n as number;
  return {
    shares: count('project_share_links WHERE project_id = ?1', 'created_by_user_id'),
    connections: count('mcp_tokens WHERE project_id = ?1 AND revoked_at IS NULL', 'user_id'),
    oauthTokens: count('mcp_oauth_tokens t JOIN mcp_tokens g ON g.id = t.grant_id WHERE g.project_id = ?1', 'g.user_id'),
    codes: count('oauth_authorization_codes WHERE project_id = ?1', 'user_id'),
  };
}
const ALL = { shares: 1, connections: 2, oauthTokens: 1, codes: 1 };
const NONE = { shares: 0, connections: 0, oauthTokens: 0, codes: 0 };

const audits = (action: string) =>
  (sqlite.prepare('SELECT COUNT(*) AS n FROM audit_logs WHERE action = ?').get(action) as Json).n as number;

describe('racing changes of the source', () => {
  it('leaves everything of the confirmation that won alone', async () => {
    const owner = await createOrg();
    await createProject(owner);
    const admin = await joinAs(owner, 'admin', 'ada');
    github.commit(repository(bundle('v1.0.0')));
    const winner = github.commit(repository(bundle('v1.1.0')), 'Other branch', 'next');
    await authorize(owner);
    await authorize(admin);
    const mine = await owner.post(`${GITHUB}/prepare`, SOURCE);
    const theirs = await admin.post(`${GITHUB}/prepare`, { ...SOURCE, branch: 'next' });

    // Both start from epoch 1; the other one reaches epoch 2 first, and people go on from there.
    const raced = beforeBatch(/INSERT INTO github_project_links/, async () => {
      await admin.post(`${GITHUB}/confirm`, { candidateId: theirs.candidate.id, confirm: true });
      await handOut(admin);
      await admin.post(`${GITHUB}/sync`, {}, 202);
      await admin.post(`${GITHUB}/prepare`, SOURCE);
    });
    const lost = await owner.post(`${GITHUB}/confirm`, { candidateId: mine.candidate.id, confirm: true }, 409);
    raced();
    expect(lost.error).toBe('project_changed');
    expect(sqlite.prepare('SELECT branch, responsible_user_id AS by, deleted_at FROM github_project_links').all()).toEqual([
      { branch: 'next', by: admin.userId, deleted_at: null },
    ]);
    expect((await owner.get(`/api/projects/${projectId()}`)).project).toMatchObject({ managementEpoch: 2, source: { label: winner } });
    expect(handedOut()).toEqual(ALL);
    expect(runs()).toMatchObject([{ status: 'queued' }]);
    expect(sqlite.prepare('SELECT user_id FROM github_link_candidates').all()).toEqual([{ user_id: admin.userId }]);
    expect(audits('project.management.github')).toBe(1);
  });

  it('leaves everything of the return to Ready by Daylight that won alone', async () => {
    const { owner } = await linkedOrg();
    const path = `/api/projects/${projectId()}`;
    const { managementEpoch: expectedEpoch } = (await owner.get(path)).project;
    const raced = beforeBatch(/management = 'rbd'/, async () => {
      await owner.post(`${path}/management/rbd`, { expectedEpoch });
      await handOut(owner);
    });
    expect((await owner.post(`${path}/management/rbd`, { expectedEpoch }, 409)).error).toBe('project_changed');
    raced();
    expect(handedOut()).toEqual(ALL);
    expect(audits('project.management.rbd')).toBe(1);
    expect((await owner.get(path)).project).toMatchObject({ management: 'rbd', managementEpoch: expectedEpoch + 1 });
  });
});

describe('preview links and MCP access of a changed source', () => {
  it('end with every change of the source, reading included, and survive syncs', async () => {
    const owner = await createOrg();
    await createProject(owner);
    const sha = github.commit(repository(bundle('v1.0.0')));
    github.commit(repository(bundle('v1.0.0')), 'Next', 'next');
    github.commit({ ...repository(bundle('v1.0.0')), ...Object.fromEntries(Object.entries(bundle('v1.0.0')).map(([k, v]) => [`other/${k}`, v])) }, 'Folder', 'next');
    await authorize(owner);
    const path = `/api/projects/${projectId()}`;

    await handOut(owner);
    expect(handedOut()).toEqual(ALL);
    expect((await owner.post(`${GITHUB}/prepare`, SOURCE)).endsAccess).toBe(true);
    expect(handedOut()).toEqual(ALL); // Looking changes nothing.
    await linkMain(owner, { publishMode: 'manual' });
    expect(handedOut()).toEqual(NONE);

    // A new authorization works, and pushes, manual syncs, pauses and mode changes keep it.
    await handOut(owner);
    await deliver('push', push(github.commit(repository(bundle('v1.1.0')))));
    await drain();
    github.commit(repository(bundle('v1.2.0')));
    await owner.post(`${GITHUB}/sync`, {}, 202);
    await drain();
    await owner.patch(GITHUB, { enabled: false });
    await owner.patch(GITHUB, { enabled: true });
    expect(handedOut()).toEqual(ALL);

    // Another branch, another folder; the same source again is no change.
    await linkMain(owner, { publishMode: 'manual' }, { branch: 'next' });
    expect(handedOut()).toEqual(NONE);
    await handOut(owner);
    await linkMain(owner, { publishMode: 'manual' }, { branch: 'next', directory: 'other' });
    expect(handedOut()).toEqual(NONE);
    await handOut(owner);
    await owner.call('DELETE', GITHUB);
    expect((await owner.post(`${GITHUB}/prepare`, { ...SOURCE, branch: 'next', directory: 'other' })).endsAccess).toBe(false);
    await linkMain(owner, { publishMode: 'manual' }, { branch: 'next', directory: 'other' });
    expect(handedOut()).toEqual(ALL);
    // Another repository counts too, even with the same branch and folder.
    sqlite.prepare('UPDATE github_project_links SET repository_id = ? WHERE deleted_at IS NULL').run(OTHER_REPO_ID);
    await linkMain(owner, { publishMode: 'manual' }, { branch: 'next', directory: 'other' });
    expect(handedOut()).toEqual(NONE);

    // Back to Ready by Daylight.
    await handOut(owner);
    const { project } = await owner.get(path);
    await owner.post(`${path}/management/rbd`, { expectedEpoch: project.managementEpoch });
    expect(handedOut()).toEqual(NONE);
    expect(sha).toBeTruthy();
  });

  it('cannot be issued by a request that began before the change', async () => {
    const { owner } = await linkedOrg();
    const path = `/api/projects/${projectId()}`;
    const back = async () => {
      const { project } = await owner.get(path);
      await owner.post(`${path}/management/rbd`, { expectedEpoch: project.managementEpoch });
    };
    const sharing = beforeBatch(/INSERT INTO project_share_links/, back);
    expect((await owner.post(`${path}/share`, {}, 409)).error).toBe('project_changed');
    sharing();
    const connecting = beforeBatch(/INSERT INTO mcp_tokens/, () => linkMain(owner, { publishMode: 'manual' }));
    expect((await owner.post(`${path}/mcp-tokens`, { access: 'read', name: 'late' }, 409)).error).toBe('project_changed');
    connecting();
    expect(handedOut()).toEqual(NONE);
    expect(audits('project.share.create') + audits('project.mcp_token.create')).toBe(0);
  });
});

describe('automatic publication when the source changes', () => {
  async function prepared(mode: 'push' | 'release' = 'push') {
    const owner = await createOrg();
    await createProject(owner);
    github.commit(repository(bundle('v1.0.0')));
    github.commit(repository(bundle('v1.1.0')), 'Next', 'next');
    await authorize(owner);
    const first = await owner.post(`${GITHUB}/prepare`, SOURCE);
    expect(first.autoPublish).toBeNull();
    await owner.post(`${GITHUB}/confirm`, { candidateId: first.candidate.id, confirm: true, publishMode: mode });
    const { candidate, autoPublish } = await owner.post(`${GITHUB}/prepare`, { ...SOURCE, branch: 'next' });
    expect(autoPublish).toEqual({ linkId: linkRow().id, publishMode: mode });
    return { owner, autoPublish, body: { candidateId: candidate.id, confirm: true } };
  }

  it('never goes on without its own decision, and changes nothing until then', async () => {
    const { owner, autoPublish, body } = await prepared();
    const before = linkRow();
    for (const attempt of [{}, { publishMode: 'push' }, { publishMode: 'manual' }]) {
      const refused = await owner.post(`${GITHUB}/confirm`, { ...body, ...attempt }, 409);
      expect(refused).toMatchObject({ error: 'auto_publish_confirmation_required', autoPublish });
    }
    // A decision that contradicts the mode, or about a setting that is not in force, is refused too.
    await owner.post(`${GITHUB}/confirm`, { ...body, publishMode: 'push', autoPublish: { ...autoPublish, decision: 'manual' } }, 400);
    await owner.post(`${GITHUB}/confirm`, { ...body, autoPublish: { ...autoPublish, decision: 'continue' } }, 400);
    for (const stale of [{ linkId: 'other' }, { publishMode: 'release' }]) {
      const refused = await owner.post(
        `${GITHUB}/confirm`,
        { ...body, publishMode: 'push', autoPublish: { ...autoPublish, decision: 'continue', ...stale } },
        409,
      );
      expect(refused.error).toBe('auto_publish_confirmation_required');
    }
    expect(linkRow()).toEqual(before);

    await owner.post(`${GITHUB}/confirm`, { ...body, publishMode: 'push', autoPublish: { ...autoPublish, decision: 'continue' } });
    expect(linkRow()).toMatchObject({ branch: 'next', publish_mode: 'push' });
  });

  it('can return to publishing by hand, which then holds', async () => {
    const { owner, autoPublish, body } = await prepared('release');
    await owner.post(`${GITHUB}/confirm`, { ...body, autoPublish: { ...autoPublish, decision: 'manual' } });
    expect(linkRow()).toMatchObject({ branch: 'next', publish_mode: 'manual' });
    await deliver('push', push(github.commit(repository(bundle('v1.2.0')), 'Rules', 'next'), undefined, 'next'));
    await drain();
    expect(versions()).toEqual([]);
  });

  it('is asked about again when the setting changes at the last moment', async () => {
    const { owner, autoPublish, body } = await prepared();
    const raced = beforeBatch(/INSERT INTO github_project_links/, () => owner.patch(GITHUB, { publishMode: 'manual' }));
    const confirm = { ...body, publishMode: 'push', autoPublish: { ...autoPublish, decision: 'continue' } };
    expect((await owner.post(`${GITHUB}/confirm`, confirm, 409)).error).toBe('project_changed');
    raced();
    expect(linkRow()).toMatchObject({ branch: 'main', publish_mode: 'manual' });
    // Nothing to continue any more: the old decision does not turn it on again.
    await owner.post(`${GITHUB}/confirm`, confirm, 409);
    expect(linkRow()).toMatchObject({ branch: 'main', publish_mode: 'manual' });
  });

  it('is off for a new connection, also after the old one was removed', async () => {
    const { owner, body } = await prepared();
    await owner.call('DELETE', GITHUB);
    const { project } = await owner.post(`${GITHUB}/confirm`, body);
    expect(project.management).toBe('github');
    expect(linkRow()).toMatchObject({ branch: 'next', publish_mode: 'manual' });
  });
});

describe('syncing by hand', () => {
  it('only updates the draft, and leaves publishing to the automation that was chosen', async () => {
    const { owner } = await linkedOrg();
    const ctx = serviceContext(env, deps);
    const sha = github.commit(repository(bundle('v1.1.0', { banned: ['lithe', 'dead_hard'] })));
    clock += 2 * MINUTE;
    await owner.post(`${GITHUB}/sync`, {}, 202);
    await drain();
    expect(runs().at(-1)).toMatchObject({ source: 'manual', status: 'drafted', commit_sha: sha });
    expect(versions()).toHaveLength(1);
    expect((await owner.get(`/api/projects/${projectId()}`)).project.published.hasUnpublishedChanges).toBe(true);
    // Again without changes: still nothing.
    clock += 2 * MINUTE;
    await owner.post(`${GITHUB}/sync`, {}, 202);
    await drain();
    expect(runs().at(-1)).toMatchObject({ source: 'manual', status: 'unchanged' });
    expect(versions()).toHaveLength(1);

    // The push whose webhook was lost is published by the recovery, once.
    clock += HOUR;
    expect(await recoverGitHubSync(ctx)).toMatchObject({ created: 1 });
    await drain();
    expect(runs().at(-1)).toMatchObject({ source: 'recovery', status: 'published' });
    expect(versions().map((v) => v.version_tag)).toEqual(['v1.0.0', 'v1.1.0']);
    clock += HOUR;
    expect(await recoverGitHubSync(ctx)).toMatchObject({ created: 0 });
  });

  it('is never merged with an automatic run, whichever comes first', async () => {
    const { owner } = await linkedOrg();
    const first = github.commit(repository(bundle('v1.1.0', { banned: ['lithe', 'dead_hard'] })));
    // The webhook waits in the queue; the request neither takes its place nor is answered by it.
    await deliver('push', push(first));
    const asked = await owner.post(`${GITHUB}/sync`, {}, 202);
    expect(asked.alreadyQueued).toBeUndefined();
    expect((await owner.post(`${GITHUB}/sync`, {}, 202)).alreadyQueued).toBe(true);
    queued.reverse(); // The manual run is processed first.
    await drain();
    expect(runs().slice(-2)).toMatchObject([
      { source: 'push', status: 'published' },
      { source: 'manual', status: 'drafted' },
    ]);
    expect(versions()).toHaveLength(2);
    expect(linkRow().publish_pending).toBe(0);
  });

  it('does not publish the state that was only connected, nor after publishing pushes was turned off', async () => {
    const owner = await createOrg();
    await createProject(owner);
    github.commit(repository(bundle('v1.0.0')));
    await authorize(owner);
    await linkMain(owner);
    const recover = async () => {
      clock += HOUR;
      await recoverGitHubSync(serviceContext(env, deps));
      await drain();
    };
    await owner.post(`${GITHUB}/sync`, {}, 202);
    await drain();
    await recover();
    expect(versions()).toEqual([]);

    github.commit(repository(bundle('v1.1.0')));
    await owner.post(`${GITHUB}/sync`, {}, 202);
    await drain();
    expect(linkRow().publish_pending).toBe(1);
    await authorize(owner);
    await owner.patch(GITHUB, { publishMode: 'manual' });
    await recover();
    await authorize(owner);
    await owner.patch(GITHUB, { publishMode: 'push' });
    await recover();
    expect(versions()).toEqual([]);
  });

  it('publishes the latest release only on a confirmed request, with the usual approvals', async () => {
    const owner = await createOrg();
    await createProject(owner);
    const old = github.commit(repository(bundle('v1.0.0')));
    github.release('season-0', old);
    await authorize(owner);
    await linkMain(owner, { publishMode: 'release' });
    await owner.post(`${GITHUB}/sync`, {}, 202);
    await drain();
    expect(versions()).toEqual([]);
    await owner.post(`${GITHUB}/publish-release`, { confirm: true }, 202);
    await drain();
    expect(versions().map((v) => v.version_tag)).toEqual(['season-0']);
    // A live hotfix stays in force and holds nothing up.
    await owner.post(`${MAIN}/hotfix`, { hotfix: { disabledKillers: ['the_oni'] } });
    clock += 2 * MINUTE;
    github.release('season-1', github.commit(repository(bundle('v1.1.0', { banned: ['lithe', 'dead_hard'] }))));
    await owner.post(`${GITHUB}/publish-release`, { confirm: true }, 202);
    await drain();
    expect(runs().at(-1)).toMatchObject({ purpose: 'release', source: 'manual', status: 'published' });
    expect(versions()).toHaveLength(3);
    expect(liveHotfix()).toEqual({ disabledKillers: ['the_oni'] });
    // A relaxation still waits for a person.
    clock += 2 * MINUTE;
    github.release('season-2', github.commit(repository(bundle('v1.2.0', { general: LIFT_LITHE }))));
    await owner.post(`${GITHUB}/publish-release`, { confirm: true }, 202);
    await drain();
    expect(runs().at(-1)).toMatchObject({ purpose: 'release', status: 'awaiting_approval' });
    expect(versions()).toHaveLength(3);
  });
});

describe('approvals of outdated drafts', () => {
  /** A pushed relaxation that waits for a person, and the body that approves it. */
  async function waiting() {
    const { owner } = await linkedOrg();
    const sha = github.commit(repository(bundle('v1.1.0', { general: LIFT_LITHE })));
    await deliver('push', push(sha));
    await drain();
    const run = runs().at(-1);
    expect(run.status).toBe('awaiting_approval');
    const { run: detail } = await owner.get(`${GITHUB}/runs/${run.id}`);
    const row = () => runs().find((r) => r.id === run.id);
    const approve = (status?: number) =>
      owner.post(`${GITHUB}/runs/${run.id}/approve`, { acknowledgeNewlyAllowed: detail.review.acknowledgement.token }, status);
    return { owner, sha, row, approve };
  }

  it.each([
    ['an older review without a fingerprint', null, 'new-fingerprint'],
    ['a review with one', 'old-fingerprint', 'new-fingerprint'],
  ])('never put %s back over a newer one', async (_name, was, now) => {
    const { row, approve } = await waiting();
    const review = JSON.parse(row().review_json);
    review.acknowledgement.token = 'ack-1-1111111111111111';
    sqlite.prepare('UPDATE github_sync_runs SET review_fingerprint = ? WHERE id = ?').run(was, row().id);
    // Another approver gets the newer review while this request reads the files.
    const { STORAGE } = env;
    env.STORAGE = new Proxy(STORAGE, {
      get: (target, key) => {
        const value = Reflect.get(target, key);
        if (key !== 'get') return typeof value === 'function' ? value.bind(target) : value;
        return (...args: unknown[]) => {
          sqlite
            .prepare("UPDATE github_sync_runs SET review_fingerprint = ?, review_json = ?, approval_reasons_json = '[]' WHERE id = ?")
            .run(now, JSON.stringify(review), row().id);
          return value.apply(target, args);
        };
      },
    });
    const refused = await approve(409);
    env.STORAGE = STORAGE;
    expect(refused).toMatchObject({ error: 'review_changed', approvalReasons: [], review: { acknowledgement: { token: 'ack-1-1111111111111111' } } });
    expect(row()).toMatchObject({ status: 'awaiting_approval', review_fingerprint: now, review_json: JSON.stringify(review) });
    expect(versions()).toHaveLength(1);
  });

  it('say that somebody else decided when the staged files are gone with that decision', async () => {
    const { owner, row, approve } = await waiting();
    const files = stored.get(row().staging_r2_key)!;
    stored.delete(row().staging_r2_key);
    expect((await approve(409)).error).toBe('staging_missing');
    stored.set(row().staging_r2_key, files);
    const race = beforeStorageReads(env, () => owner.post(`${GITHUB}/runs/${row().id}/reject`, {}), { prefix: 'github-staging/' });
    expect((await approve(409)).error).toBe('run_not_awaiting_approval');
    race.restore();
    expect(row().status).toBe('rejected');
    expect(versions()).toHaveLength(1);
  });

  const BROKEN = repository({ ...bundle('v1.2.0'), 'general.yaml': 'survivor: [' });
  const NO_MANIFEST = { 'README.md': 'x', 'balancing/general.yaml': 'survivor: {}\n' };

  it.each([
    ['does not compile', 'push', BROKEN],
    ['has no manifest', 'push', NO_MANIFEST],
    ['has no folder', 'push', { 'README.md': 'x' }],
    ['does not compile', 'manual', BROKEN],
    ['has no manifest', 'manual', NO_MANIFEST],
    ['does not compile', 'recovery', BROKEN],
    ['has no folder', 'recovery', { 'README.md': 'x' }],
    ['is fine', 'manual', repository(bundle('v1.2.0'))],
  ])('end when a newer state %s (%s)', async (_name, source, files) => {
    const { owner, row, approve } = await waiting();
    const newer = github.commit(files);
    if (source === 'push') await deliver('push', push(newer));
    else if (source === 'manual') await owner.post(`${GITHUB}/sync`, {}, 202);
    else {
      clock += HOUR;
      await recoverGitHubSync(serviceContext(env, deps));
    }
    await drain();
    expect(runs().at(-1).source).toBe(source);
    expect(row()).toMatchObject({ status: 'superseded', superseded_by_run_id: runs().at(-1).id });
    expect((await approve(409)).error).toBe('run_not_awaiting_approval');
    expect(versions()).toHaveLength(1);
  });

  it('end when the recovery finds the branch gone, and are asked for anew when it returns', async () => {
    const { sha, row } = await waiting();
    github.branches.delete('main');
    clock += HOUR;
    const ctx = serviceContext(env, deps);
    await recoverGitHubSync(ctx);
    expect(row().status).toBe('superseded');
    expect(linkRow().source_error_code).toBe('ref_not_found');
    github.branches.set('main', sha);
    clock += HOUR;
    await recoverGitHubSync(ctx);
    await drain();
    expect(runs().at(-1)).toMatchObject({ source: 'recovery', commit_sha: sha, status: 'awaiting_approval' });
    expect(linkRow().source_error_code).toBeNull();
  });

  it('stay when a manual sync finds the same draft, and can then be given', async () => {
    const { owner, row, approve } = await waiting();
    await owner.post(`${GITHUB}/sync`, {}, 202);
    await drain();
    expect(runs().at(-1)).toMatchObject({ source: 'manual', status: 'unchanged' });
    expect(row().status).toBe('awaiting_approval');
    await approve();
    expect(versions().map((v) => v.version_tag)).toEqual(['v1.0.0', 'v1.1.0']);
  });

  it('are checked against the draft when they are given', async () => {
    const { row, approve } = await waiting();
    // As if a sync had stored a newer draft, or found the source unusable, without ending the approval.
    sqlite.prepare("UPDATE github_project_links SET source_error_code = 'missing_manifest'").run();
    expect((await approve(409)).error).toBe('approval_outdated');
    expect(row().status).toBe('superseded');
    expect(versions()).toHaveLength(1);
  });

  it('do not publish an old version when a newer draft arrives at that very moment', async () => {
    const { row, approve } = await waiting();
    const raced = beforeBatch(/INSERT INTO ruleset_versions/, async () => {
      await deliver('push', push(github.commit(BROKEN)));
      await drain();
      expect(row().status).toBe('running');
    });
    expect((await approve(409)).error).toBe('approval_outdated');
    raced();
    expect(row()).toMatchObject({ status: 'superseded', finished_at: clock });
    expect(versions()).toHaveLength(1);
  });

  it('of releases do not depend on the draft', async () => {
    const owner = await createOrg();
    await owner.post(`${MAIN}/publish`, { files: bundle('v1.0.0') });
    const { organizations } = await owner.get('/api/projects');
    GITHUB = `/api/projects/${organizations[0].projects[0].id}/github`;
    github.commit(repository(bundle('v1.0.0')));
    await authorize(owner);
    await linkMain(owner, { publishMode: 'release' });
    clock += HOUR;
    github.release('season-1', github.commit(repository(bundle('v1.1.0', { general: LIFT_LITHE }))));
    await recoverGitHubSync(serviceContext(env, deps));
    await drain();
    const run = runs().find((r) => r.purpose === 'release');
    expect(run.status).toBe('awaiting_approval');
    for (const files of [BROKEN, NO_MANIFEST]) {
      await deliver('push', push(github.commit(files)));
      await drain();
    }
    const { run: detail } = await owner.get(`${GITHUB}/runs/${run.id}`);
    expect(detail.status).toBe('awaiting_approval');
    await owner.post(`${GITHUB}/runs/${run.id}/approve`, { acknowledgeNewlyAllowed: detail.review.acknowledgement.token });
    expect(versions().at(-1)).toMatchObject({ version_tag: 'season-1' });
  });
});

describe('removing a member', () => {
  const remove = (owner: Client, member: Client, status?: number) =>
    owner.call('DELETE', `/api/orgs/night-league/members/${member.userId}`, undefined, status);

  it('ends what they hold and handed out in this organization, for good, and nothing else', async () => {
    const { owner } = await linkedOrg();
    const id = projectId();
    await createProject(owner, { slug: 'second' });
    const second = projectId();
    GITHUB = `/api/projects/${id}/github`;
    let admin = await joinAs(owner, 'admin', 'ada');
    // Also eligible for a personal project.
    admin = await login('collaborator', 'ada', { accountAgeDays: 400, mfaEnabled: true });
    const { project: personal } = await admin.post('/api/projects', { name: 'Mine' }, 201);
    await handOut(admin, personal.id);
    // The other organization's rows are written directly: only their owner matters here.
    sqlite.exec(`
      INSERT INTO organizations (id, slug, name, owner_user_id, created_at, updated_at) VALUES ('o2', 'other', 'Other', '${owner.userId}', 1, 1);
      INSERT INTO org_members (org_id, user_id, role, joined_at) VALUES ('o2', '${admin.userId}', 'admin', 1);
      INSERT INTO projects (id, org_id, slug, name, source_snapshot_id, last_used_at, created_at, updated_at)
        VALUES ('p2', 'o2', 'main', 'Main', 's', 1, 1, 1);
      INSERT INTO project_share_links (project_id, token_hash, created_by_user_id, created_at, expires_at) VALUES ('p2', 'h', '${admin.userId}', 1, 9e15);
    `);
    insertOAuth(admin.userId, 'p2');
    const elsewhere = { shares: 1, connections: 1, oauthTokens: 1, codes: 1 };

    const adminToken = await handOut(admin, id);
    await handOut(owner, second);
    await owner.post(`/api/projects/${id}/mcp-tokens`, { access: 'read', name: 'mine' }, 201);
    await authorize(owner);
    await authorize(admin);
    await admin.post(`${GITHUB}/prepare`, SOURCE);
    await owner.post(`${GITHUB}/prepare`, SOURCE);
    await admin.patch(GITHUB, { syncMode: 'push' });
    await admin.post('/api/orgs/night-league/invites', { role: 'editor' }, 201);
    expect(handedOut(id, admin.userId)).toEqual(ALL);

    await remove(owner, admin);
    expect(handedOut(id, admin.userId)).toEqual(NONE);
    const holders = (table: string) => (sqlite.prepare(`SELECT user_id FROM ${table}`).all() as Json[]).map((r) => r.user_id);
    expect(holders('github_access_grants')).toEqual([owner.userId]);
    expect(holders('github_link_candidates')).toEqual([owner.userId]);
    expect(linkRow()).toMatchObject({ enabled: 0, paused_reason: 'responsible_removed' });
    expect(
      sqlite.prepare('SELECT COUNT(*) AS n FROM org_invites WHERE created_by_user_id = ? AND revoked_at IS NULL').get(admin.userId),
    ).toEqual({ n: 0 });
    // Other people, the personal project and the other organization keep theirs.
    expect(handedOut(id, owner.userId).connections).toBe(1);
    expect(handedOut(second)).toEqual(ALL);
    expect(handedOut(personal.id)).toEqual(ALL);
    expect(handedOut('p2')).toEqual(elsewhere);

    // Rejoining brings nothing back, and a second removal of a former member finds nobody.
    await joinAs(owner, 'admin', 'ada');
    expect(handedOut(id, admin.userId)).toEqual(NONE);
    expect(sqlite.prepare('SELECT revoked_at FROM mcp_tokens WHERE id = ?').get(adminToken)).toEqual({ revoked_at: clock });
    const again = await login('collaborator', 'ada', { accountAgeDays: 400, mfaEnabled: true });
    await again.post(`${GITHUB}/prepare`, SOURCE, 403);
    await remove(owner, admin);
    await remove(owner, admin, 404);
    expect(audits('org.member.remove')).toBe(2);
    expect((await admin.call('DELETE', `/api/orgs/night-league/members/${owner.userId}`, undefined, 403)).error).toBeTruthy();
    expect((await owner.call('DELETE', `/api/orgs/night-league/members/${owner.userId}`, undefined, 403)).error).toBe('cannot_remove_owner');
  });

  it('pauses the links of a manager who deletes their account, without keeping their GitHub name', async () => {
    const { owner } = await linkedOrg();
    const manager = await joinAs(owner, 'admin', 'leaving-manager');
    sqlite.prepare('UPDATE github_project_links SET responsible_user_id = ?').run(manager.userId);
    expect(linkRow().linked_github_login).not.toBe('');

    await manager.call('DELETE', '/api/auth/me', { username: 'leaving-manager' });
    expect(linkRow()).toMatchObject({
      enabled: 0,
      paused_reason: 'responsible_removed',
      responsible_user_id: null,
      linked_github_login: '',
    });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'github.link.pause'").get()).toEqual({ n: 1 });
  });

  it('also stops requests of theirs that are already running', async () => {
    const { owner } = await linkedOrg();
    const id = projectId();
    const attempt = async (pattern: RegExp, request: (member: Client) => Promise<unknown>) => {
      const admin = await joinAs(owner, 'admin', 'ada');
      await authorize(admin);
      const raced = beforeBatch(pattern, () => remove(owner, admin));
      await request(admin);
      raced();
      expect(handedOut(id, admin.userId)).toEqual(NONE);
      for (const table of ['github_access_grants', 'github_link_candidates']) {
        expect(sqlite.prepare(`SELECT 1 FROM ${table} WHERE user_id = ?`).all(admin.userId), table).toEqual([]);
      }
    };
    await attempt(/INSERT INTO project_share_links/, (m) => m.post(`/api/projects/${id}/share`, {}, 409));
    await attempt(/INSERT INTO mcp_tokens/, (m) => m.post(`/api/projects/${id}/mcp-tokens`, { access: 'read', name: 'x' }, 409));
    await attempt(/INSERT INTO github_link_candidates/, (m) => m.post(`${GITHUB}/prepare`, SOURCE, 409));
    await attempt(/INSERT INTO github_access_grants/, (m) => authorize(m));
    const before = linkRow();
    await attempt(/INSERT INTO github_project_links/, async (m) => {
      const { candidate, autoPublish } = await m.post(`${GITHUB}/prepare`, SOURCE);
      const body = { candidateId: candidate.id, confirm: true, autoPublish: { ...autoPublish, decision: 'manual' } };
      await m.post(`${GITHUB}/confirm`, body, 409);
    });
    expect(linkRow().id).toBe(before.id);
  });
});

describe('hourly recovery', () => {
  it('cleans only the selected batch of finished staging files', async () => {
    const { link } = await linkedOrg();
    const insert = sqlite.prepare(
      `INSERT INTO github_sync_runs (id, link_id, purpose, source, status, staging_r2_key, created_at, updated_at, finished_at)
       VALUES (?, ?, 'draft', 'push', ?, ?, ?, ?, ?)`,
    );
    for (let i = 0; i < 102; i++) {
      const done = i < 101;
      insert.run('test-' + i, link.id, done ? 'cancelled' : 'running',
        'staging-' + i, clock, clock, done ? clock : null);
    }
    const ctx = serviceContext(env, deps);
    await recoverGitHubSync(ctx);
    expect(runs().filter(r => r.staging_r2_key)).toHaveLength(2);
    await recoverGitHubSync(ctx);
    expect(runs().filter(r => r.staging_r2_key).map(r => r.status)).toEqual(['running']);
  });

  it('catches up on missed webhooks and resends lost queue messages', async () => {
    const { owner } = await linkedOrg();
    const ctx = serviceContext(env, deps);

    // A push whose webhook never arrived.
    github.commit(repository(bundle('v1.1.0', { banned: ['lithe', 'dead_hard'] })));
    await recoverGitHubSync(ctx);
    expect(queued).toEqual([]); // checked within the last hour
    clock += HOUR;
    expect(await recoverGitHubSync(ctx)).toMatchObject({ checked: 1, created: 1 });
    await drain();
    expect(runs().at(-1)).toMatchObject({ source: 'recovery', status: 'published' });
    clock += HOUR;
    expect(await recoverGitHubSync(ctx)).toMatchObject({ checked: 1, created: 0 });

    // A commit outside the directory is remembered without a run.
    clock += HOUR;
    const outside = github.commit(repository(bundle('v1.1.0', { banned: ['lithe', 'dead_hard'] }), { 'README.md': 'x' }));
    expect(await recoverGitHubSync(ctx)).toMatchObject({ created: 0 });
    expect(linkRow().last_synced_sha).toBe(outside);

    // A run whose queue message was lost is sent again.
    const sha = github.commit(repository(bundle('v1.2.0', { banned: ['lithe', 'dead_hard', 'sprint_burst'] })));
    await deliver('push', push(sha));
    queued.length = 0;
    clock += 31 * MINUTE;
    expect(await recoverGitHubSync(ctx)).toMatchObject({ requeued: 1 });
    await drain();
    expect(versions().map((v) => v.version_tag)).toEqual(['v1.0.0', 'v1.1.0', 'v1.2.0']);
    expect(owner.userId).toBeTruthy();
  });
});

describe('publication conflicts', () => {
  it('refuses a write when the link was paused after the worker started', async () => {
    const { owner, link } = await linkedOrg();
    const run = runs()[0];
    sqlite.prepare("UPDATE github_sync_runs SET status = 'running' WHERE id = ?").run(run.id);
    await owner.patch(GITHUB, { enabled: false });
    const org = sqlite.prepare('SELECT * FROM organizations').get() as unknown as OrgRow;
    await expect(publishVersion(serviceContext(env, deps), {
      files: bundle('v1.1.0', { banned: ['lithe', 'dead_hard'] }),
      org, rulesetSlug: 'main', actorUserId: owner.userId, via: 'github',
      guard: { sql: RUN_ACTIVE, params: [run.id] },
    })).rejects.toMatchObject({ code: 'publish_conflict' });
    expect(versions()).toHaveLength(1);
  });

  it('refuses to publish over a live version other than the one reviewed', async () => {
    const owner = await createOrg();
    await owner.post(`${MAIN}/publish`, { files: bundle('v1.0.0') });
    const org = sqlite.prepare('SELECT * FROM organizations').get() as unknown as OrgRow;
    const attempt = publishVersion(serviceContext(env, deps), {
      files: bundle('v1.1.0', { banned: ['lithe', 'dead_hard'] }),
      org,
      rulesetSlug: 'main',
      actorUserId: owner.userId,
      via: 'github',
      expectedLiveVersionId: 'some-older-version',
    });
    await expect(attempt).rejects.toBeInstanceOf(ApiError);
    await expect(attempt).rejects.toMatchObject({ code: 'publish_conflict', status: 409 });
    expect(versions()).toHaveLength(1);
  });
});

it('migration keeps the newest grant of each project and separates those for new ones', () => {
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const db = new DatabaseSync(':memory:');
  const migrate = (name: string) => db.exec(readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8'));
  for (const name of ['0001_initial', '0002_build_watch', '0003_build_gallery']) migrate(name);
  db.exec(`
    INSERT INTO users (id, discord_id, discord_username, created_at, updated_at) VALUES ('u1', '1', 'owner', 1, 1);
    INSERT INTO organizations (id, slug, name, owner_user_id, created_at, updated_at) VALUES ('o1', 'league', 'League', 'u1', 1, 1);
    INSERT INTO projects (id, org_id, slug, name, source_snapshot_id, last_used_at, created_at, updated_at)
      VALUES ('p1', 'o1', 'main', 'Main', 's', 1, 1, 1), ('p2', 'o1', 'other', 'Other', 's', 1, 1, 1);
    INSERT INTO github_access_grants (id, user_id, project_id, github_user_id, github_login, repositories_json, created_at, expires_at)
      VALUES ('new', 'u1', 'p1', 1, 'octo', '[]', 2, 9), ('old', 'u1', 'p1', 1, 'octo', '[]', 1, 9), ('p2', 'u1', 'p2', 1, 'octo', '[1]', 1, 9);
  `);
  migrate('0004_github_creation_grants');
  const ids = () => (db.prepare('SELECT id FROM github_access_grants ORDER BY id').all() as Json[]).map((row) => row.id);
  expect(ids()).toEqual(['new', 'p2']);
  expect(db.prepare("SELECT * FROM github_access_grants WHERE id = 'p2'").get()).toMatchObject({
    project_id: 'p2', org_id: null, github_login: 'octo', repositories_json: '[1]', created_at: 1, expires_at: 9,
  });
  const grant = (id: string, project: string | null, org: string | null) =>
    db.prepare(`INSERT INTO github_access_grants (id, user_id, project_id, org_id, github_user_id, github_login, repositories_json, created_at, expires_at)
      VALUES (?, 'u1', ?, ?, 1, 'octo', '[]', 3, 9)`).run(id, project, org);
  expect(() => grant('both', 'p1', 'o1')).toThrow(/CHECK/);
  grant('org', null, 'o1');
  grant('personal', null, null);
  for (const [project, org] of [['p1', null], [null, 'o1'], [null, null]] as const) {
    expect(() => grant('again', project, org)).toThrow(/UNIQUE/);
  }
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  db.exec("DELETE FROM organizations WHERE id = 'o1'");
  expect(ids()).toEqual(['personal']);
});

describe('initial publication schema', () => {
  it('accepts GitHub publications, rejects retired API keys and cascades deletions', () => {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const db = new DatabaseSync(':memory:');
    db.exec(readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8'));
    db.exec(`
      INSERT INTO users (id, discord_id, discord_username, created_at, updated_at) VALUES ('u1', '1', 'owner', 1, 1);
      INSERT INTO organizations (id, slug, name, owner_user_id, created_at, updated_at) VALUES ('o1', 'league', 'League', 'u1', 1, 1);
      INSERT INTO rulesets (id, org_id, slug, name_json, visibility_config_json, latest_version_id, created_at, updated_at)
        VALUES ('r1', 'o1', 'main', '"Main"', '{}', 'v2', 1, 1);
      INSERT INTO ruleset_versions (id, ruleset_id, version_tag, version_number, content_hash, source_hash, source_bundle_r2_key,
        compiled_ir_r2_key, published_by_user_id, published_via, created_at)
        VALUES ('v1', 'r1', 'v1.0.0', 1, 'h1', 'f1', 's1', 'c1', 'u1', 'web_upload', 1),
               ('v2', 'r1', 'v1.1.0', 2, 'h2', 'f2', 's2', 'c2', 'u1', 'github', 2);
    `);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(() =>
      db.exec(`INSERT INTO ruleset_versions (id, ruleset_id, version_tag, version_number, content_hash, source_hash,
        source_bundle_r2_key, compiled_ir_r2_key, published_via, created_at)
        VALUES ('v4', 'r1', 'v1.3.0', 4, 'h4', 'f4', 's4', 'c4', 'api_key', 4)`),
    ).toThrow(/CHECK/);
    db.exec("DELETE FROM rulesets WHERE id = 'r1'");
    expect(db.prepare('SELECT COUNT(*) AS n FROM ruleset_versions').get()).toEqual({ n: 0 });
  });
});
