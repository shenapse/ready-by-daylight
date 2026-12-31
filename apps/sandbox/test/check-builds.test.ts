import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type BuildLoadout, compileRuleset, projectPublicRuleset, runtimeEnvironment } from '@rbd/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createPngChunk,
  embedBuildMetadataInPng,
  serializePngChunks,
  type BuildSheetBalancingContext,
} from '../../../packages/sheet/src/png-codec.js';
import { checkBuilds, checkBuildsExitCode } from '../src/check-builds.js';
import { runCli } from '../src/cli.js';
import { readWorkspaceFromDisk } from '../src/workspace.js';

const SAMPLE = fileURLToPath(new URL('../../../examples/sample-league', import.meta.url));

const VALID: BuildLoadout = {
  mode: 'solo_killer',
  killer: { killerSlug: 'the_nurse', perks: [], addons: [] },
};
const INVALID: BuildLoadout = {
  mode: 'solo_survivor',
  againstKillerSlug: 'the_nurse',
  survivor: { perks: ['borrowed_time'], addons: [] },
};

const blankPng = serializePngChunks([
  createPngChunk('IHDR', new Uint8Array(13)),
  createPngChunk('IEND', new Uint8Array()),
]);

const sheet = (build: BuildLoadout, balancing: BuildSheetBalancingContext | null = null) =>
  embedBuildMetadataInPng(blankPng, {
    schemaVersion: 1,
    createdAt: '2026-01-01T00:00:00Z',
    locale: 'en',
    title: 'From a sheet',
    build,
    balancing,
    compliance: { status: 'unrestricted', violationCount: 0 },
  });

let temp: string;
beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), 'rbd-check-builds-'));
});
afterEach(() => rm(temp, { recursive: true, force: true }));

async function write(path: string, content: string | Uint8Array): Promise<string> {
  const full = join(temp, path);
  await mkdir(join(full, '..'), { recursive: true });
  await writeFile(full, content);
  return full;
}

async function run(args: string[], fetcher?: typeof fetch) {
  let stdout = '';
  let stderr = '';
  const code = await runCli(['check-builds', ...args], {
    stdout: (text) => void (stdout += text),
    stderr: (text) => void (stderr += text),
    fetch: fetcher,
  });
  return { code, stdout, stderr };
}

async function projection() {
  const { ruleset } = compileRuleset(await readWorkspaceFromDisk(SAMPLE));
  return projectPublicRuleset(ruleset!);
}

const respond = (body: unknown, status = 200) =>
  vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body), { status }));

describe('rbd check-builds with a local workspace', () => {
  it('checks sheets, JSON and YAML, single and collected, in a folder', async () => {
    await write('sheet.png', sheet(INVALID));
    await write('other.png', blankPng);
    await write('a/bare.json', JSON.stringify(VALID));
    await write('a/list.json', JSON.stringify([VALID, { externalId: 'x-2', build: INVALID }]));
    await write(
      'a/collection.yml',
      'builds:\n  - title: Nurse\n    build:\n      mode: solo_killer\n      killer: { killerSlug: the_nurse }\n',
    );
    await write('a/single.yaml', 'mode: solo_killer\nkiller:\n  killerSlug: the_nurse\n');
    await write('.hidden/broken.json', '{');

    const { code, stdout } = await run([temp, '--dir', SAMPLE, '--format', 'json']);
    const report = JSON.parse(stdout);
    expect(code).toBe(1);
    expect(report.summary).toEqual({ total: 6, valid: 4, invalid: 2, errors: 0 });
    expect(report.warnings).toEqual([expect.stringContaining('other.png: skipped')]);
    const listed = report.builds.find((build: { externalId?: string }) => build.externalId === 'x-2');
    expect(listed).toMatchObject({ status: 'invalid', source: `${join(temp, 'a/list.json')}#2` });
    expect(listed.ruleset.version).toBeTruthy();
    // The rules' catalog, and what judged the builds.
    expect(listed.ruleset.catalogVersion).toBe('2026.9.30');
    expect(report.environment).toEqual(runtimeEnvironment());
    expect(listed.violations[0]).toMatchObject({ code: 'perk_banned', slot: 'Survivor 1 perk 1' });
  });

  it('exits with 0 when all builds are valid and can ignore violations', async () => {
    const valid = await write('valid.json', JSON.stringify(VALID));
    const invalid = await write('invalid.json', JSON.stringify(INVALID));
    expect((await run([valid, '--rules', SAMPLE])).code).toBe(0);
    expect((await run([invalid, '--dir', SAMPLE, '--no-fail-on-invalid'])).code).toBe(0);
  });

  it('writes localized text and Markdown', async () => {
    const file = await write('b.json', JSON.stringify({ title: 'A *bold*\ntitle', build: INVALID }));
    const text = await run([file, '--dir', SAMPLE]);
    expect(text.code).toBe(1);
    expect(text.stdout).toContain('INVALID ');
    expect(text.stdout).toContain('A *bold* title');
    expect(text.stdout).toContain('1 builds: 0 valid, 1 invalid, 0 errors');

    const markdown = await run([file, '--dir', SAMPLE, '--format', 'markdown', '--locale', 'ja']);
    expect(markdown.stdout).toContain('# Build check');
    expect(markdown.stdout).toContain('A \\*bold\\* title');
    expect(markdown.stdout).toContain('は禁止パークです。');
  });

  it('reports each malformed file or entry, checks the rest and exits with 2', async () => {
    await write('bad.json', '{');
    await write('bad.yaml', 'a: [');
    await write('typo.json', JSON.stringify([VALID, { mode: 'solo_killer', killr: {} }]));
    const { code, stdout } = await run([temp, '--dir', SAMPLE, '--format', 'json']);
    const report = JSON.parse(stdout);
    expect(code).toBe(2);
    expect(report.summary).toEqual({ total: 1, valid: 1, invalid: 0, errors: 3 });
    expect(report.errors.at(-1)).toMatchObject({ source: `${join(temp, 'typo.json')}#2` });
  });

  it('rejects a squad build with an empty survivors array', async () => {
    await write('squad.json', JSON.stringify({ mode: 'survivor_squad', survivors: [] }));
    const { code, stdout } = await run([temp, '--dir', SAMPLE, '--format', 'json']);
    const report = JSON.parse(stdout);
    expect(code).toBe(2);
    expect(report.summary).toEqual({ total: 0, valid: 0, invalid: 0, errors: 1 });
    expect(report.errors[0].message).toContain('Provide at least one survivor.');
  });

  it('rejects a build that holds both sides', async () => {
    const build = { mode: 'full_squad', killer: { killerSlug: 'the_nurse' }, survivors: [{ perks: ['kindred'] }] };
    const file = await write('full.json', JSON.stringify(build));
    const { code, stdout } = await run([file, '--dir', SAMPLE, '--format', 'json']);
    const report = JSON.parse(stdout);
    expect(code).toBe(2);
    expect(report.summary).toEqual({ total: 0, valid: 0, invalid: 0, errors: 1 });
    expect(report.errors[0].message).toMatch(/^Invalid build: .*mode/);
  });

  it.each([
    [['--dir', SAMPLE], 'Missing <inputs...>'],
    [['x.json'], 'No target ruleset'],
    [['x.json', '--dir', SAMPLE, '--event', 'e'], 'Too many targets'],
    [['x.json', '--dir', SAMPLE, '--version', '1'], '--version only applies'],
    [['x.json', '--ruleset', 'only-org'], '<org>/<slug>'],
    [['x.json', '--dir', SAMPLE, '--format', 'xml'], 'Unknown format'],
    [['does-not-exist.json', '--dir', SAMPLE], 'Cannot read'],
  ])('exits with 2 for %j', async (args, message) => {
    const { code, stderr } = await run(args);
    expect(code).toBe(2);
    expect(stderr).toContain(message);
  });
});

describe('rbd check-builds with a published ruleset', () => {
  it('fetches a ruleset, its version, and an event', async () => {
    const file = await write('b.json', JSON.stringify(INVALID));
    const fetcher = respond({ projection: await projection() });
    const base = ['--api-url', 'https://rbd.test/'];

    expect((await run([file, '--ruleset', 'org/league', ...base], fetcher)).code).toBe(1);
    await run([file, '--ruleset', 'org/league', '--version', '1.0.0', ...base], fetcher);
    await run([file, '--event', 'Ev_1', ...base], fetcher);
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      'https://rbd.test/api/public/rulesets/org/league',
      'https://rbd.test/api/public/rulesets/org/league/versions/1.0.0',
      'https://rbd.test/api/public/events/Ev_1',
    ]);
  });

  it('uses the target each sheet names, once, only with --from-sheet', async () => {
    const balancing = { orgSlug: 'org', rulesetSlug: 'league', versionTag: '0.1' };
    await write('1.png', sheet(VALID, balancing));
    await write('2.png', sheet(VALID, balancing));
    await write('3.png', sheet(VALID, { rulesetSlug: 'x', eventId: '../admin' }));
    await write('4.png', sheet(VALID));
    const fetcher = respond({ projection: await projection() });

    const report = await checkBuilds({
      inputs: [temp],
      target: { kind: 'from-sheet' },
      fetch: fetcher,
    });
    expect(report.summary).toEqual({ total: 2, valid: 2, invalid: 0, errors: 2 });
    expect(checkBuildsExitCode(report)).toBe(2);
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      'https://ready-by-daylight.shena47.workers.dev/api/public/rulesets/org/league',
    ]);
  });

  it('exits with 2 when the ruleset cannot be fetched', async () => {
    const file = await write('b.json', JSON.stringify(VALID));
    const missing = respond({ message: 'Ruleset not found' }, 404);
    const result = await run([file, '--ruleset', 'org/none'], missing);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('HTTP 404): Ruleset not found');

    const offline = vi.fn<typeof fetch>(async () => {
      throw new Error('offline');
    });
    expect((await run([file, '--event', 'e'], offline)).stderr).toContain('offline');
    expect((await run([file, '--event', 'e'], respond({}))).code).toBe(2);
  });
});
