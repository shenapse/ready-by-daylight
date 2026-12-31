/**
 * Goes through releases in a repository of its own, with the real scripts and merges like those on
 * GitHub, and a server that stands for the GitHub API and the npm registry.
 */
import { execFile, execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { addNpmNote, CLI, PRODUCT, ROOT, setCodeVersion, VERSION_FILE } from './lib';

interface Result {
  code: number;
  output: string;
  /** The `name=value` lines. */
  outputs: Record<string, string>;
}

let repo: string;
let server: Server;
let origin: string;
const npm = new Set<string>();
const releases = new Map<string, { body: string; make_latest: string }>();

const git = (...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: repo,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
const write = (file: string, text: string): void => {
  mkdirSync(dirname(join(repo, file)), { recursive: true });
  writeFileSync(join(repo, file), text);
};
const text = (file: string): string => readFileSync(join(repo, file), 'utf8');

function run(script: string, args: string[] = [], env: Record<string, string> = {}): Promise<Result> {
  return new Promise((done) =>
    execFile(
      process.execPath,
      [join(repo, 'scripts/release', script), ...args],
      {
        cwd: repo,
        env: { PATH: process.env.PATH, HOME: repo, GITHUB_API_URL: origin, GITHUB_REPOSITORY: 'o/r', npm_config_registry: origin, ...env },
      },
      (error, stdout, stderr) =>
        done({
          code: error ? 1 : 0,
          output: stdout + stderr,
          outputs: Object.fromEntries([...stdout.matchAll(/^(\w+)=(.*)$/gm)].map((match) => [match[1], match[2]])),
        }),
    ),
  );
}

const plan = (branch: string, requested = ''): Promise<Result> => {
  git('checkout', '-q', branch);
  return run('plan.ts', [], { RELEASE_BRANCH: branch, REQUESTED_VERSION: requested });
};

function commit(message: string): string {
  git('add', '-A');
  git('commit', '-qm', message);
  return git('rev-parse', 'HEAD');
}

/** A feature that was merged into main. */
function feature(name: string, changeset?: 'web' | 'npm'): void {
  git('checkout', '-q', 'main');
  write(`features/${name}.txt`, name);
  if (changeset) {
    write(`.changeset/${name}.md`, `---\n"${PRODUCT}": minor\n${changeset === 'npm' ? `"${CLI}": minor\n` : ''}---\n\nAdd ${name}.\n`);
  }
  commit(name);
}

/** What the Release PR does, merged into main. */
async function mergeReleasePr(): Promise<void> {
  git('checkout', '-q', 'main');
  const result = await run('version.ts');
  expect(result.output).toContain('✓');
  expect(result.code).toBe(0);
  commit('Release PR');
}

/** The pull request from main to production. */
function deploy(): string {
  git('checkout', '-q', 'production');
  git('merge', '-q', '--no-ff', '-m', 'Deploy', 'main');
  return git('rev-parse', 'HEAD');
}

/** The jobs after the plan, up to the one that fails. */
async function publish({ outputs }: Result, failAt?: 'npm' | 'github-release'): Promise<void> {
  expect(outputs.action).toBe('release');
  const { version, commit: sha } = outputs as { version: string; commit: string };
  const env = { GITHUB_REF: 'refs/heads/production' };
  expect(await run('github.ts', ['tag', version, sha], env)).toMatchObject({ code: 0 });
  if (failAt === 'npm') return;
  if (outputs.npm === 'true') npm.add(version);
  if (failAt === 'github-release') return;
  expect(await run('github.ts', ['release', version, sha], env)).toMatchObject({ code: 0 });
}

beforeEach(async () => {
  npm.clear();
  releases.clear();
  repo = mkdtempSync(join(tmpdir(), 'rbd-branches-'));
  for (const file of ['.changeset/README.md', '.changeset/config.json', 'package.json', 'pnpm-workspace.yaml', VERSION_FILE]) {
    write(file, readFileSync(join(ROOT, file), 'utf8'));
  }
  cpSync(join(ROOT, 'scripts/release'), join(repo, 'scripts/release'), { recursive: true });
  for (const parent of ['apps', 'packages']) {
    for (const name of readdirSync(join(ROOT, parent))) {
      const file = `${parent}/${name}/package.json`;
      if (existsSync(join(ROOT, file))) write(file, readFileSync(join(ROOT, file), 'utf8'));
    }
  }
  // The state before the first release, whatever this repository is at.
  for (const file of ['package.json', 'apps/cli/package.json']) {
    write(file, `${JSON.stringify({ ...(JSON.parse(text(file)) as object), version: '0.1.0' }, null, 2)}\n`);
  }
  write(VERSION_FILE, setCodeVersion(text(VERSION_FILE), '0.1.0'));
  write('release.json', '{ "version": "0.1.0", "npm": true }\n');
  write('CHANGELOG.md', addNpmNote('# Changelog\n\n## 0.1.0\n\nFirst.\n', { version: '0.1.0', npm: true }));
  write('apps/cli/CHANGELOG.md', `# ${CLI}\n\n## 0.1.0\n\nFirst.\n`);
  write('.gitignore', 'node_modules\n');
  symlinkSync(join(ROOT, 'node_modules'), join(repo, 'node_modules'));
  git('init', '-q', '-b', 'main');
  commit('Everything so far');
  git('branch', 'production');

  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const send = (status: number, body: object): void => void response.writeHead(status).end(JSON.stringify(body));
      const route = `${request.method} ${request.url!.replace('/repos/o/r/', '')}`;
      const body = chunks.length > 0 ? (JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, string>) : {};
      const [, tag] = /tags\/(v.+)$/.exec(route) ?? [];
      if (route.startsWith('GET releases/tags/')) return releases.has(tag!) ? send(200, { html_url: tag }) : send(404, {});
      if (route.startsWith('GET git/ref/tags/')) {
        return git('tag', '--list', tag!) === '' ? send(404, {}) : send(200, { object: { type: 'commit', sha: git('rev-parse', tag!) } });
      }
      if (route === 'POST git/refs') {
        git('tag', body.ref!.replace('refs/tags/', ''), body.sha!);
        return send(201, {});
      }
      if (route === 'POST releases') {
        releases.set(body.tag_name!, { body: body.body!, make_latest: body.make_latest! });
        return send(201, { html_url: body.tag_name });
      }
      if (npm.size === 0) return send(404, {});
      return send(200, { versions: Object.fromEntries([...npm].map((version) => [version, { dist: { tarball: 'x' } }])) });
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(() => {
  server.close();
  rmSync(repo, { recursive: true, force: true });
});

/** 0.1.0 as docs/releasing.md describes it. */
async function firstRelease(): Promise<void> {
  feature('tooling');
  deploy();
  await publish(await plan('production', '0.1.0'));
}

it('makes the first release only by hand and only on production', async () => {
  feature('tooling');
  expect((await plan('main')).outputs.action).toBe('none');
  const merge = deploy();
  expect((await plan('production')).outputs.action).toBe('none');
  expect(await plan('main', '0.1.0')).toMatchObject({ code: 1, output: expect.stringContaining('main publishes nothing') });
  expect(await run('plan.ts', [], { RELEASE_BRANCH: 'feature' })).toMatchObject({ code: 1 });
  for (const ref of ['refs/heads/main', 'refs/heads/feature']) {
    expect(await run('github.ts', ['tag', '0.1.0', merge], { GITHUB_REF: ref })).toMatchObject({ code: 1, output: expect.stringContaining('Only production') });
    expect(await run('github.ts', ['release', '0.1.0', merge], { GITHUB_REF: ref })).toMatchObject({ code: 1 });
  }
  expect(git('tag')).toBe('');

  const first = await plan('production', '0.1.0');
  expect(first.outputs).toMatchObject({ action: 'release', commit: merge, npm: 'true' });
  await publish(first, 'npm');
  // It failed at npm. The next push to production goes on, with the same commit.
  feature('docs');
  deploy();
  const again = await plan('production');
  expect(again.outputs).toMatchObject({ action: 'release', commit: merge });
  await publish(again, 'github-release');
  await publish(await plan('production', '0.1.0'));
  expect((await plan('production', '0.1.0')).outputs.action).toBe('none');
  expect(releases.get('v0.1.0')).toMatchObject({ make_latest: 'true' });
}, 60_000);

it('prepares on main and releases the merge into production', async () => {
  await firstRelease();
  feature('one', 'web');
  expect((await plan('main')).outputs).toMatchObject({ action: 'version-pr', title: 'Release v0.2.0 (website only, not npm)' });
  await mergeReleasePr();
  expect((await plan('main')).outputs.action).toBe('none');
  expect(git('tag')).toBe('v0.1.0');

  const merge = deploy();
  const release = await plan('production');
  expect(release.outputs).toMatchObject({ action: 'release', version: '0.2.0', commit: merge, npm: 'false' });
  await publish(release);
  expect(git('rev-parse', 'v0.2.0')).toBe(merge);
  expect([...npm]).toEqual(['0.1.0']);

  // The same version again, first without and then with changes that belong to the next one.
  feature('typo');
  deploy();
  expect((await plan('production')).outputs.action).toBe('none');
  feature('two', 'npm');
  deploy();
  expect(await plan('production')).toMatchObject({ code: 0, outputs: { action: 'none' }, output: expect.stringContaining('::warning') });
}, 60_000);

it('keeps the commit of a version that could not be tagged before more was merged', async () => {
  await firstRelease();
  feature('one', 'npm');
  await mergeReleasePr();
  const merge = deploy();
  feature('two', 'npm');
  deploy();
  expect((await plan('production')).outputs).toMatchObject({ action: 'release', version: '0.2.0', commit: merge });
}, 60_000);

it('refuses a version that comes with later changes, and releases both with the next one', async () => {
  await firstRelease();
  feature('one', 'npm');
  await mergeReleasePr();
  feature('two', 'web');
  deploy();
  expect(await plan('production')).toMatchObject({ code: 1, output: expect.stringContaining('Nothing was published') });
  expect(await plan('production', '0.2.0')).toMatchObject({ code: 1 });

  // No changeset of 0.3.0 names the CLI, but npm never got 0.2.0.
  expect((await plan('main')).outputs.title).toBe('Release v0.3.0 (website and npm)');
  await mergeReleasePr();
  const merge = deploy();
  const release = await plan('production');
  expect(release.outputs).toMatchObject({ action: 'release', version: '0.3.0', commit: merge, npm: 'true' });
  await publish(release);
  expect([...npm]).toEqual(['0.1.0', '0.3.0']);
  expect(releases.get('v0.3.0')!.body).toMatch(/Add two\.[\s\S]*## Also included: 0\.2\.0[\s\S]*Add one\./);
  expect(releases.get('v0.3.0')!.body).not.toContain('First.');
}, 60_000);

it('does not lose what npm missed when a publication failed, or go back to it later', async () => {
  await firstRelease();
  feature('one', 'npm');
  await mergeReleasePr();
  const old = deploy();
  await publish(await plan('production'), 'npm');
  feature('two', 'web');
  await mergeReleasePr();
  deploy();
  const release = await plan('production');
  expect(release.outputs).toMatchObject({ version: '0.3.0', npm: 'true' });
  await publish(release);

  // The run for 0.2.0 is repeated.
  git('checkout', '-q', old);
  expect(await run('plan.ts', [], { RELEASE_BRANCH: 'production' })).toMatchObject({ code: 1, output: expect.stringContaining('v0.3.0 exists') });
}, 60_000);

it('refuses a version for the website only while npm lacks an earlier one', async () => {
  await firstRelease();
  feature('one', 'npm');
  await mergeReleasePr();
  write('release.json', '{ "version": "0.2.0", "npm": false }\n');
  write('CHANGELOG.md', text('CHANGELOG.md').replace(`npm: \`${CLI}@0.2.0\``, 'npm: not published. This version is for the website only.'));
  commit('By hand');
  npm.clear();
  deploy();
  expect(await plan('production')).toMatchObject({ code: 1, output: expect.stringContaining('npm never got the changes of 0.1.0') });
}, 60_000);
