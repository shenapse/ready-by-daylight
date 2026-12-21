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
  serviceContext,
} from '../src/github/sync.js';
import { ApiError } from '../src/http.js';
import { publishVersion } from '../src/rulesets.js';
import type { AppDeps, Env, GitHubSyncMessage, OrgRow } from '../src/types.js';
import { createD1, createR2 } from './mocks.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const APP_ID = '12345';
const CLIENT_ID = 'Iv1.testclient';
const WEBHOOK_SECRET = 'webhook-secret';
const INSTALLATION = 77;
const REPO_ID = 555;
const OTHER_REPO_ID = 556;
const MAIN = '/api/orgs/night-league/rulesets/main';
const GITHUB = '/api/orgs/night-league/github';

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
let queued: Array<{ runId: string; delaySeconds?: number }>;

beforeEach(() => {
  clock = Date.UTC(2026, 0, 1);
  const d1 = createD1();
  sqlite = d1.sqlite;
  github = new FakeGitHub();
  queued = [];
  const queue = {
    async send(body: GitHubSyncMessage, options?: { delaySeconds?: number }) {
      queued.push({ runId: body.runId, delaySeconds: options?.delaySeconds });
    },
  };
  env = {
    DB: d1.DB,
    STORAGE: createR2().STORAGE,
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
        ...(body !== undefined && { body: JSON.stringify(body) }),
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

async function authorize(client: Client, org = 'night-league'): Promise<string> {
  const start = await client.raw('GET', `/api/github/connect?org=${org}`);
  expect(start.status).toBe(302);
  const location = new URL(start.headers.get('Location')!, 'http://localhost');
  if (location.pathname === '/organizer') return location.search;
  expect(location.origin + location.pathname).toBe('https://github.com/login/oauth/authorize');
  expect(location.searchParams.get('client_id')).toBe(CLIENT_ID);
  const state = location.searchParams.get('state')!;
  const done = await client.raw('GET', `/api/github/callback?code=good-code&state=${encodeURIComponent(state)}`);
  expect(done.status).toBe(302);
  return new URL(done.headers.get('Location')!, 'http://localhost').search;
}

async function linkMain(client: Client, overrides: Record<string, unknown> = {}) {
  const { link } = await client.post(
    `${GITHUB}/links`,
    {
      rulesetSlug: 'main',
      installationId: INSTALLATION,
      repositoryId: REPO_ID,
      branch: 'main',
      directory: 'balancing',
      trigger: 'push',
      ...overrides,
    },
    201,
  );
  return link;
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
const linkRow = () => sqlite.prepare('SELECT * FROM github_ruleset_links').get() as Json;

/** Owner with an organization, an authorized grant and a push link on `main`, published once. */
async function linkedOrg() {
  const owner = await createOrg();
  github.commit(repository(bundle('v1.0.0')));
  expect(await authorize(owner)).toContain('github=authorized');
  const link = await linkMain(owner);
  await owner.post(`${GITHUB}/links/${link.id}/sync`, undefined, 202);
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
    expect(await owner.get(GITHUB)).toMatchObject({ configured: false, links: [] });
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

    // Editors cannot start the authorization; a forged state is refused.
    expect(await authorize(editor)).toContain('github=forbidden');
    const start = await owner.raw('GET', '/api/github/connect?org=night-league');
    expect((await owner.raw('GET', '/api/github/callback?code=good-code&state=forged')).headers.get('Location')).toContain(
      'github=state_mismatch',
    );
    // The state cookie is single use.
    const state = new URL(start.headers.get('Location')!).searchParams.get('state')!;
    expect((await owner.raw('GET', `/api/github/callback?code=good-code&state=${state}`)).headers.get('Location')).toContain(
      'github=state_mismatch',
    );
    const install = await owner.raw('GET', '/api/github/connect?org=night-league&install=1');
    expect(install.headers.get('Location')).toMatch(/^https:\/\/github\.com\/apps\/rbd-sync\/installations\/new\?state=/);

    // Linking needs a fresh grant first.
    const linkBody = {
      rulesetSlug: 'main',
      installationId: INSTALLATION,
      repositoryId: REPO_ID,
      branch: 'main',
      directory: 'balancing',
      trigger: 'push',
    };
    expect((await owner.post(`${GITHUB}/links`, linkBody, 403)).error).toBe('github_access_unproven');

    expect(await authorize(owner)).toBe('?org=night-league&github=authorized');
    expect(github.revokedUserTokens).toEqual(['user-token']);
    const status = await owner.get(GITHUB);
    expect(status).toMatchObject({
      configured: true,
      canInstall: true,
      canManage: true,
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

    await owner.post(`${GITHUB}/links`, { ...linkBody, repositoryId: 999 }, 403);
    await owner.post(`${GITHUB}/links`, { ...linkBody, branch: '../main' }, 400);
    await owner.post(`${GITHUB}/links`, { ...linkBody, directory: '../secrets' }, 400);
    await owner.post(`${GITHUB}/links`, { ...linkBody, rulesetSlug: 'Bad Slug' }, 400);
    await editor.post(`${GITHUB}/links`, linkBody, 403);
    const link = await linkMain(owner);
    expect(link).toMatchObject({
      rulesetSlug: 'main',
      repositoryFullName: 'night/rules',
      enabled: true,
      responsibleUserId: owner.userId,
      linkedGithubLogin: 'octo',
    });
    expect((await owner.post(`${GITHUB}/links`, linkBody, 409)).error).toBe('link_exists');

    // Editors see the status but no grant.
    const seenByEditor = await editor.get(GITHUB);
    expect(seenByEditor).toMatchObject({ canManage: false, grant: null, links: [{ id: link.id }] });

    // The grant expires after 30 minutes.
    clock += 31 * MINUTE;
    await owner.post(`${GITHUB}/links`, { ...linkBody, rulesetSlug: 'second' }, 403);

    const dump = JSON.stringify(sqlite.prepare('SELECT * FROM github_access_grants').all()) +
      JSON.stringify(sqlite.prepare('SELECT * FROM github_ruleset_links').all()) +
      JSON.stringify(sqlite.prepare('SELECT * FROM audit_logs').all());
    expect(dump).not.toMatch(/user-token|inst-token|client-secret|BEGIN RSA/);
    const actions = (sqlite.prepare('SELECT action FROM audit_logs').all() as Json[]).map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(['github.grant', 'github.link.create']));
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
    expect((await owner.get(GITHUB)).links[0].latestRun).toMatchObject({ status: 'published', versionTag: 'v1.1.0' });
  });
});

describe('sync processing', () => {
  it('publishes the pinned commit through the normal pipeline with a repository-scoped read token', async () => {
    const { owner, link } = await linkedOrg();
    expect(versions()).toEqual([{ version_tag: 'v1.0.0', published_via: 'github', published_by_user_id: owner.userId }]);
    const [run] = runs();
    expect(run).toMatchObject({ source: 'manual', status: 'published', version_tag: 'v1.0.0', attempts: 1 });
    expect(run.commit_sha).toBe(github.branches.get('main'));
    expect(run.commit_message).toBe('Update rules');

    // Only the balancing files were downloaded: no README, workflow, hidden or text files.
    const blobPaths = github.calls(/git\/blobs/).length;
    expect(blobPaths).toBe(Object.keys(bundle('v1.0.0')).length);
    expect(github.calls(/access_tokens/)).toHaveLength(1);

    const detail = await owner.get(`/api/orgs/night-league/rulesets/main/versions`);
    expect(detail.versions[0]).toMatchObject({ versionTag: 'v1.0.0', publishedVia: 'github' });
    const audit = sqlite.prepare("SELECT metadata_json FROM audit_logs WHERE action = 'ruleset.publish'").get() as Json;
    expect(JSON.parse(audit.metadata_json)).toMatchObject({
      via: 'github',
      github: { linkId: link.id, repository: 'night/rules', repositoryId: REPO_ID, commitSha: run.commit_sha },
    });
    expect(linkRow()).toMatchObject({ last_synced_sha: run.commit_sha, last_version_id: expect.any(String) });

    // A manual sync without changes finishes as unchanged, and is rate limited.
    await owner.post(`${GITHUB}/links/${link.id}/sync`, undefined, 429);
    clock += 2 * MINUTE;
    await owner.post(`${GITHUB}/links/${link.id}/sync`, undefined, 202);
    await drain();
    expect(runs().at(-1)).toMatchObject({ status: 'unchanged' });
    expect(versions()).toHaveLength(1);

    // A commit that only touches files outside the bundle changes nothing either.
    clock += 2 * MINUTE;
    github.commit(repository(bundle('v1.0.0'), { 'README.md': '# Updated\n' }));
    await owner.post(`${GITHUB}/links/${link.id}/sync`, undefined, 202);
    await drain();
    expect(runs().at(-1)).toMatchObject({ status: 'unchanged' });
    expect(versions()).toHaveLength(1);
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

    const { links } = await owner.get(GITHUB);
    expect(links[0]).toMatchObject({ pendingApprovals: 1, latestRun: { status: 'awaiting_approval', approvalReasons: ['review_acknowledgement'] } });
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

    // Someone publishes from the web meanwhile.
    await owner.post(`${MAIN}/publish`, { files: bundle('v1.1.0', { banned: ['lithe', 'dead_hard'] }), versionTag: 'web-1' });
    const { run: detail } = await owner.get(`${GITHUB}/runs/${run.id}`);
    const changed = await owner.post(
      `${GITHUB}/runs/${run.id}/approve`,
      { acknowledgeNewlyAllowed: detail.review.acknowledgement.token },
      409,
    );
    expect(changed.error).toBe('review_changed');
    expect(changed.review.newlyAllowed.map((e: Json) => e.slug).sort()).toEqual(['dead_hard', 'lithe']);

    await owner.post(`${GITHUB}/runs/${run.id}/reject`, { reason: 'Not this season' });
    expect(runs().at(-1)).toMatchObject({ status: 'rejected', decided_by_user_id: owner.userId, staging_r2_key: null });
    // The cron does not bring a rejected commit back.
    clock += HOUR;
    await recoverGitHubSync(serviceContext(env, deps));
    expect(queued).toEqual([]);
  });

  it('stops for a live Web hotfix until a person overrides it', async () => {
    const { owner } = await linkedOrg();
    await owner.post(`${MAIN}/hotfix`, { hotfix: { disabledKillers: ['the_oni'] } });
    const sha = github.commit(repository(bundle('v1.1.0', { banned: ['lithe', 'dead_hard'] })));
    await deliver('push', push(sha));
    await drain();
    const run = runs().at(-1);
    expect(run.status).toBe('awaiting_approval');
    expect(JSON.parse(run.approval_reasons_json)).toEqual(['review_acknowledgement', 'hotfix_conflict']);
    const { run: detail } = await owner.get(`${GITHUB}/runs/${run.id}`);
    const token = detail.review.acknowledgement.token;
    expect((await owner.post(`${GITHUB}/runs/${run.id}/approve`, { acknowledgeNewlyAllowed: token }, 409)).error).toBe(
      'hotfix_override_required',
    );
    await owner.post(`${GITHUB}/runs/${run.id}/approve`, { acknowledgeNewlyAllowed: token, overrideHotfix: true });
    expect(versions().map((v) => v.published_via)).toEqual(['github', 'hotfix', 'github']);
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
    github.commit(repository(bundle('v1.2.0', { banned: ['lithe', 'dead_hard', 'sprint_burst'] })));
    github.failNext(/access_tokens/, 429, 1);
    clock += 2 * MINUTE;
    await owner.post(`${GITHUB}/links/${link.id}/sync`, undefined, 202);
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
    await owner.patch(`${GITHUB}/links/${link.id}`, { enabled: true }, 403);
    const fresh = await login('applicant');
    const resumed = await fresh.patch(`${GITHUB}/links/${link.id}`, { enabled: true });
    expect(resumed.link).toMatchObject({ enabled: true, pausedReason: null, responsibleUserId: fresh.userId });
    clock += 2 * MINUTE;
    await fresh.post(`${GITHUB}/links/${link.id}/sync`, undefined, 202);
    await drain();
    expect(versions().map((v) => v.version_tag)).toEqual(['v1.0.0', 'v1.1.0']);

    // A manager who is demoted stops being responsible.
    const admin = await joinAs(fresh, 'admin', 'ada');
    await admin.patch(`${GITHUB}/links/${link.id}`, { branch: 'main' }, 403);
    await authorize(admin);
    await admin.patch(`${GITHUB}/links/${link.id}`, { branch: 'main' });
    expect(linkRow().responsible_user_id).toBe(admin.userId);
    await fresh.patch(`/api/orgs/night-league/members/${admin.userId}/role`, { role: 'editor' });
    expect(linkRow()).toMatchObject({ enabled: 0, paused_reason: 'responsible_demoted' });

    // Suspending the organization pauses links and cancels queued runs.
    await fresh.patch(`${GITHUB}/links/${link.id}`, { enabled: true });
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

  it('pauses links when the App loses the installation or the repository', async () => {
    const { owner, link } = await linkedOrg();
    await deliver('installation_repositories', {
      action: 'removed',
      installation: { id: INSTALLATION },
      repositories_removed: [{ id: REPO_ID }],
    });
    expect(linkRow()).toMatchObject({ enabled: 0, paused_reason: 'repository_removed' });
    await owner.patch(`${GITHUB}/links/${link.id}`, { enabled: true });
    await deliver('installation', { action: 'suspend', installation: { id: INSTALLATION, account: { login: 'night' } } });
    expect(linkRow()).toMatchObject({ enabled: 0, paused_reason: 'installation_suspended' });
    expect((await owner.patch(`${GITHUB}/links/${link.id}`, { enabled: true }, 409)).error).toBe('installation_unavailable');
    await deliver('installation', { action: 'unsuspend', installation: { id: INSTALLATION, account: { login: 'night' } } });
    await owner.patch(`${GITHUB}/links/${link.id}`, { enabled: true });

    // Removing a link keeps its history.
    await owner.call('DELETE', `${GITHUB}/links/${link.id}`);
    expect((await owner.get(GITHUB)).links).toEqual([]);
    expect(runs().length).toBeGreaterThan(0);
    await owner.call('DELETE', `${GITHUB}/links/${link.id}`, undefined, 404);
  });

  it('filters other branches on manual release sync and recovery too', async () => {
    const owner = await createOrg();
    const sha = github.commit(repository(bundle('v1.0.0')));
    await authorize(owner);
    const link = await linkMain(owner, { trigger: 'release' });
    github.release('other', sha, { target_commitish: 'dev' });
    expect(await recoverGitHubSync(serviceContext(env, deps))).toMatchObject({ checked: 1, created: 0 });
    await owner.post(`${GITHUB}/links/${link.id}/sync`, undefined, 202);
    await drain();
    expect(runs().at(-1)).toMatchObject({ error_code: 'release_branch_mismatch' });
    expect(versions()).toHaveLength(0);
  });

  it('invalidates old approvals on a revert and cancels stale runs on a source change', async () => {
    const { owner, link } = await linkedOrg();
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
    await owner.patch(`${GITHUB}/links/${link.id}`, { branch: 'new' });
    await drain();
    expect(runs().slice(-2).map(r => r.status)).toEqual(['cancelled', 'cancelled']);
    expect(linkRow().last_synced_sha).toBeNull();
    expect(versions()).toHaveLength(1);
  });

  it('follows published releases only', async () => {
    const owner = await createOrg();
    const first = github.commit(repository(bundle('v1.0.0')));
    await authorize(owner);
    const link = await linkMain(owner, { trigger: 'release' });
    expect((await deliver('push', push(first))).runs).toEqual([]);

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
    expect(link.trigger).toBe('release');
  });
});

describe('hourly recovery', () => {
  it('cleans only the selected batch of finished staging files', async () => {
    const { link } = await linkedOrg();
    const insert = sqlite.prepare(
      `INSERT INTO github_sync_runs (id, link_id, org_id, source, status, staging_r2_key, created_at, updated_at, finished_at)
       VALUES (?, ?, ?, 'push', ?, ?, ?, ?, ?)`,
    );
    for (let i = 0; i < 102; i++) {
      const done = i < 101;
      insert.run('test-' + i, link.id, linkRow().org_id, done ? 'cancelled' : 'running',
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
    await owner.patch(`${GITHUB}/links/${link.id}`, { enabled: false });
    const org = sqlite.prepare('SELECT * FROM organizations').get() as unknown as OrgRow;
    await expect(publishVersion(serviceContext(env, deps), {
      files: bundle('v1.1.0', { banned: ['lithe', 'dead_hard'] }),
      org, rulesetSlug: 'main', actorUserId: owner.userId, via: 'github', githubRunId: run.id,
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

describe('migration 0002', () => {
  it('retires active API keys and keeps every existing version', () => {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const db = new DatabaseSync(':memory:');
    const migration = (name: string) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), 'utf8');
    db.exec(migration('0001_initial.sql'));
    db.exec(`
      INSERT INTO users (id, discord_id, discord_username, created_at, updated_at) VALUES ('u1', '1', 'owner', 1, 1);
      INSERT INTO organizations (id, slug, name, owner_user_id, created_at, updated_at) VALUES ('o1', 'league', 'League', 'u1', 1, 1);
      INSERT INTO rulesets (id, org_id, slug, name_json, visibility_config_json, latest_version_id, created_at, updated_at)
        VALUES ('r1', 'o1', 'main', '"Main"', '{}', 'v2', 1, 1);
      INSERT INTO ruleset_versions (id, ruleset_id, version_tag, version_number, content_hash, source_bundle_r2_key,
        compiled_ir_r2_key, published_by_user_id, published_via, created_at)
        VALUES ('v1', 'r1', 'v1.0.0', 1, 'h1', 's1', 'c1', 'u1', 'web_upload', 1),
               ('v2', 'r1', 'v1.1.0', 2, 'h2', 's2', 'c2', 'u1', 'api_key', 2);
      INSERT INTO org_api_keys (id, org_id, name, key_prefix, key_hash, created_by_user_id, expires_at, created_at, revoked_at)
        VALUES ('k1', 'o1', 'active', 'rbd_live_a', 'hash1', 'u1', 9999999999999, 1, NULL),
               ('k2', 'o1', 'old', 'rbd_live_b', 'hash2', 'u1', 9999999999999, 1, 5);
    `);
    const before = db.prepare('SELECT * FROM ruleset_versions ORDER BY id').all();
    db.exec(migration('0002_github_app_sync.sql'));

    expect(db.prepare('SELECT * FROM ruleset_versions ORDER BY id').all()).toEqual(before);
    const keys = db.prepare('SELECT id, revoked_at FROM org_api_keys ORDER BY id').all() as Json[];
    expect(keys[0].revoked_at).toBeGreaterThan(1_700_000_000_000);
    expect(keys[1].revoked_at).toBe(5);
    const audit = db.prepare('SELECT action, target_id, metadata_json FROM audit_logs').all() as Json[];
    expect(audit).toMatchObject([{ action: 'org.api_keys.retire', target_id: 'o1' }]);
    expect(JSON.parse(audit[0].metadata_json)).toMatchObject({ revokedCount: 1 });
    db.exec(`INSERT INTO ruleset_versions (id, ruleset_id, version_tag, version_number, content_hash,
      source_bundle_r2_key, compiled_ir_r2_key, published_via, created_at)
      VALUES ('v3', 'r1', 'v1.2.0', 3, 'h3', 's3', 'c3', 'github', 3)`);
    expect(() =>
      db.exec(`INSERT INTO ruleset_versions (id, ruleset_id, version_tag, version_number, content_hash,
        source_bundle_r2_key, compiled_ir_r2_key, published_via, created_at)
        VALUES ('v4', 'r1', 'v1.3.0', 4, 'h4', 's4', 'c4', 'nonsense', 4)`),
    ).toThrow(/CHECK/);
    // Cascades from rulesets still work after the rebuild.
    db.exec("DELETE FROM rulesets WHERE id = 'r1'");
    expect(db.prepare('SELECT COUNT(*) AS n FROM ruleset_versions').get()).toEqual({ n: 0 });
  });
});
