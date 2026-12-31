/**
 * What the release scripts have in common. They run with `node` alone, without `pnpm install`, so that
 * the jobs that may publish load no code from npm. See docs/releasing.md.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const PRODUCT = 'ready-by-daylight';
export const CLI = '@ready-by-daylight/cli';
export const VERSION_FILE = 'packages/core/src/version.ts';

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const VERSION_LINE = /^export const RBD_VERSION = '([^']*)';$/m;

/** Above 0 if `a` is the newer version. */
export function compareVersions(a: string, b: string): number {
  const [left, right] = [a, b].map((version) => version.split('.').map(Number)) as [number[], number[]];
  return left[0]! - right[0]! || left[1]! - right[1]! || left[2]! - right[2]!;
}

/** The versions that have a tag here, newest first. Other tags that start with "v" do not count. */
export const taggedVersions = (root?: string): string[] =>
  git(['tag', '--list', 'v*'], root)
    .split('\n')
    .map((tag) => tag.slice(1))
    .filter((version) => SEMVER.test(version))
    .sort((a, b) => compareVersions(b, a));

/** The jobs that publish call this as well, in case the conditions in the workflow are ever wrong. */
export function requireProduction(): void {
  const { GITHUB_REF: ref } = process.env;
  if (ref !== undefined && ref !== 'refs/heads/production') throw new Error(`Only production publishes, not ${ref}`);
}

export interface ReleaseRecord {
  version: string;
  /** Whether this version of the CLI goes to npm. */
  npm: boolean;
}

export const read = (file: string, root: string = ROOT): string => fs.readFileSync(path.join(root, file), 'utf8');
export const git = (args: string[], root: string = ROOT): string =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

export const productVersion = (root?: string): string =>
  (JSON.parse(read('package.json', root)) as { version: string }).version;

export function parseReleaseRecord(text: string): ReleaseRecord {
  const { version, npm } = JSON.parse(text) as Partial<ReleaseRecord>;
  if (typeof version !== 'string' || !SEMVER.test(version) || typeof npm !== 'boolean') {
    throw new Error('release.json needs a "version" such as "1.2.3" and "npm": true or false');
  }
  return { version, npm };
}

export function setCodeVersion(source: string, version: string): string {
  if (!VERSION_LINE.test(source)) throw new Error(`${VERSION_FILE} has no RBD_VERSION line`);
  return source.replace(VERSION_LINE, `export const RBD_VERSION = '${version}';`);
}

// ---------------------------------------------------------------------------
// Changesets
// ---------------------------------------------------------------------------

export type Bump = 'patch' | 'minor' | 'major';
const BUMPS: readonly Bump[] = ['patch', 'minor', 'major'];

export interface Changeset {
  file: string;
  releases: Map<string, string>;
  summary: string;
}

export function parseChangeset(file: string, text: string): Changeset {
  const match = /^---\r?\n([\s\S]*?)(?:\r?\n)?---[ \t]*(?:\r?\n([\s\S]*))?$/.exec(text);
  if (!match) throw new Error(`${file} does not start with a "---" block`);
  const releases = new Map<string, string>();
  for (const line of match[1]!.split(/\r?\n/)) {
    if (line.trim() === '') continue;
    const entry = /^(["']?)([^"':]+)\1\s*:\s*(["']?)(\w+)\3\s*$/.exec(line);
    if (!entry) throw new Error(`${file}: cannot read "${line}"`);
    releases.set(entry[2]!.trim(), entry[4]!);
  }
  return { file, releases, summary: (match[2] ?? '').trim() };
}

export function readChangesets(root: string = ROOT): Changeset[] {
  const dir = path.join(root, '.changeset');
  return fs
    .readdirSync(dir)
    .filter((file) => file.endsWith('.md') && file !== 'README.md')
    .sort()
    .map((file) => parseChangeset(`.changeset/${file}`, fs.readFileSync(path.join(dir, file), 'utf8')));
}

/** Whether a pending change says that it reaches the CLI. */
export const wantsNpm = (changesets: Changeset[]): boolean => changesets.some(({ releases }) => releases.has(CLI));

/** The version that the changesets lead to. */
export function nextVersion(version: string, changesets: Changeset[]): string {
  const [major, minor, patch] = version.split('.').map(Number) as [number, number, number];
  const level = Math.max(...changesets.flatMap(({ releases }) => [...releases.values()].map((bump) => BUMPS.indexOf(bump as Bump))));
  if (level === 2) return `${major + 1}.0.0`;
  return level === 1 ? `${major}.${minor + 1}.0` : `${major}.${minor}.${patch + 1}`;
}

/** Breaches of the version policy in docs/releasing.md. */
export function changesetProblems(changesets: Changeset[], version: string): string[] {
  const problems: string[] = [];
  const beforeStable = version.startsWith('0.');
  for (const { file, releases, summary } of changesets) {
    const report = (problem: string): void => void problems.push(`${file}: ${problem}`);
    for (const [name, bump] of releases) {
      if (name !== PRODUCT && name !== CLI) report(`names ${name}. Only ${PRODUCT} and ${CLI} have versions`);
      if (!BUMPS.includes(bump as Bump)) report(`"${bump}" is not patch, minor or major`);
    }
    const bump = releases.get(PRODUCT);
    if (bump === undefined) {
      report(`does not name ${PRODUCT}, so the change would be missing from CHANGELOG.md`);
      continue;
    }
    if (releases.has(CLI) && releases.get(CLI) !== bump) report(`has different bumps for ${PRODUCT} and ${CLI}`);
    if (summary === '') report('has no text');
    if (/^#{1,6}\s/m.test(summary)) report('has a heading, which would break up CHANGELOG.md');
    const breaking = /^\**breaking\b/i.test(summary);
    if (beforeStable) {
      if (bump === 'major' && !summary.startsWith('1.0.0:')) {
        report('uses major before 1.0.0. Breaking changes are minor. To release 1.0.0, start the text with "1.0.0:"');
      }
      if (breaking && bump === 'patch') report('is a breaking change, which is minor before 1.0.0');
    } else if (breaking && bump !== 'major') {
      report('is a breaking change, which is major from 1.0.0 on');
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------
// The changelog
// ---------------------------------------------------------------------------

/** The text under `## <version>`, or `undefined`. */
export function changelogEntry(changelog: string, version: string): string | undefined {
  const lines = changelog.split(/\r?\n/);
  const start = lines.indexOf(`## ${version}`);
  if (start < 0) return undefined;
  const length = lines.slice(start + 1).findIndex((line) => /^## /.test(line));
  return lines.slice(start + 1, length < 0 ? undefined : start + 1 + length).join('\n').trim();
}

export const npmNote = ({ version, npm }: ReleaseRecord): string =>
  npm ? `npm: \`${CLI}@${version}\`` : 'npm: not published. This version is for the website only.';

/**
 * The text of a GitHub Release. Production can get several versions at once and only the last one is
 * released, so the ones before it that have no release of their own are included.
 */
export async function releaseNotes(
  changelog: string,
  version: string,
  isReleased: (version: string) => Promise<boolean>,
): Promise<string | undefined> {
  const own = changelogEntry(changelog, version);
  if (!own) return undefined;
  const parts = [own];
  const versions = [...changelog.matchAll(/^## (\S+)$/gm)].map((match) => match[1]!).filter((other) => SEMVER.test(other));
  for (const other of versions.filter((candidate) => compareVersions(candidate, version) < 0)) {
    if (await isReleased(other)) break;
    // What it says about npm is not true of a version that was passed over.
    parts.push(`## Also included: ${other}\n\n${changelogEntry(changelog, other)!.replace(/^npm: .*\n*/, '')}`);
  }
  return parts.join('\n\n').trim();
}

/** Says under the version's heading whether npm gets it. */
export function addNpmNote(changelog: string, record: ReleaseRecord): string {
  const heading = `## ${record.version}\n`;
  if (!changelog.includes(`\n${heading}`)) throw new Error(`The changelog has no "${heading.trim()}"`);
  return changelog.replace(`\n${heading}`, `\n${heading}\n${npmNote(record)}\n`);
}

// ---------------------------------------------------------------------------
// One version everywhere
// ---------------------------------------------------------------------------

export function consistencyProblems(root: string = ROOT): string[] {
  const problems: string[] = [];
  const version = productVersion(root);
  if (!SEMVER.test(version)) problems.push(`package.json: "${version}" is not a version such as 1.2.3`);
  const expect = (file: string, actual: string | undefined): void => {
    if (actual !== version) problems.push(`${file} has ${actual ?? 'no version'}, but package.json has ${version}`);
  };
  expect('apps/cli/package.json', (JSON.parse(read('apps/cli/package.json', root)) as { version: string }).version);
  expect(VERSION_FILE, VERSION_LINE.exec(read(VERSION_FILE, root))?.[1]);
  const record = parseReleaseRecord(read('release.json', root));
  expect('release.json', record.version);
  const changelog = read('CHANGELOG.md', root);
  expect('The first entry of CHANGELOG.md', /^## (.+)$/m.exec(changelog)?.[1]);
  if (!changelogEntry(changelog, version)?.includes(npmNote(record))) {
    problems.push(`CHANGELOG.md and release.json disagree about npm. ${version} needs the line: ${npmNote(record)}`);
  }
  for (const parent of ['apps', 'packages']) {
    for (const name of fs.readdirSync(path.join(root, parent))) {
      const file = `${parent}/${name}/package.json`;
      if (!fs.existsSync(path.join(root, file))) continue;
      const manifest = JSON.parse(read(file, root)) as { name: string; version?: string; private?: boolean };
      if (manifest.name === CLI) {
        if (manifest.private) problems.push(`${file} is private, so it cannot be published`);
        continue;
      }
      if (!manifest.private) problems.push(`${file} must be private: only ${CLI} is published`);
      if (manifest.version !== undefined) problems.push(`${file} must have no version of its own`);
    }
  }
  return problems;
}

export function failOn(problems: string[], title: string): void {
  if (problems.length === 0) return;
  console.error(`${title}\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// GitHub
// ---------------------------------------------------------------------------

/** One request to this repository's API. A 404 is an answer, every other failure an error. */
export async function github<T>(method: 'GET' | 'POST', route: string, body?: object): Promise<T | undefined> {
  const { GITHUB_API_URL: api = 'https://api.github.com', GITHUB_REPOSITORY: repository, GITHUB_TOKEN: token } = process.env;
  if (!repository) throw new Error('GITHUB_REPOSITORY is not set');
  const response = await fetch(`${api}/repos/${repository}/${route}`, {
    method,
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'rbd-release',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(body && { 'Content-Type': 'application/json' }),
    },
    ...(body && { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status === 404 && method === 'GET') return undefined;
  if (!response.ok) throw new Error(`${method} ${route}: HTTP ${response.status} ${await response.text()}`);
  return (await response.json()) as T;
}

/** The published GitHub Release, which is the last step of a release. */
export const findRelease = (tag: string): Promise<{ html_url: string } | undefined> =>
  github('GET', `releases/tags/${tag}`);

// ---------------------------------------------------------------------------
// npm
// ---------------------------------------------------------------------------

export const npmFetch = (url: string): Promise<Response> =>
  fetch(url, { headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(60_000) });

/** The versions on npm and where their archives are. Only a clear answer counts as "not published". */
export async function npmVersions(): Promise<Map<string, string>> {
  const registry = (process.env.npm_config_registry ?? 'https://registry.npmjs.org').replace(/\/+$/, '');
  const response = await npmFetch(`${registry}/${CLI.replace('/', '%2f')}`);
  if (response.status === 404) return new Map();
  if (!response.ok) throw new Error(`Cannot tell what npm has: HTTP ${response.status}`);
  const { versions } = (await response.json()) as { versions?: Record<string, { dist: { tarball: string } }> };
  if (!versions) throw new Error('Cannot tell what npm has: the answer lists no versions');
  return new Map(Object.entries(versions).map(([version, { dist }]) => [version, dist.tarball]));
}

/**
 * The newest version in the changelog that was meant for npm, if npm does not have it. The version
 * after it must then go to npm, whatever its own changesets say, or npm would miss those changes.
 */
export async function missingFromNpm(changelog: string): Promise<string | undefined> {
  const newest = changelog
    .split(/\r?\n/)
    .map((line) => (line.startsWith(`npm: \`${CLI}@`) ? line.slice(`npm: \`${CLI}@`.length, -1) : undefined))
    .find((version) => version !== undefined);
  return newest !== undefined && !(await npmVersions()).has(newest) ? newest : undefined;
}
