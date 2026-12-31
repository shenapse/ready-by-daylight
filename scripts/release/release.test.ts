import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BRAND_FILES } from '../../apps/cli/scripts/audit';
import { decideMain, decideProduction, type ProductionState } from './decide';
import {
  addNpmNote,
  changelogEntry,
  changesetProblems,
  CLI,
  consistencyProblems,
  nextVersion,
  parseChangeset,
  parseReleaseRecord,
  PRODUCT,
  releaseNotes,
  ROOT,
  setCodeVersion,
  wantsNpm,
} from './lib';

const changeset = (releases: Record<string, string>, text = 'A change.') =>
  parseChangeset(
    'x.md',
    `---\n${Object.entries(releases).map(([name, bump]) => `"${name}": ${bump}\n`).join('')}---\n\n${text}\n`,
  );

describe('versions', () => {
  it('are the same everywhere in this repository', () => {
    expect(consistencyProblems()).toEqual([]);
  });

  it('follow the highest bump, and go to npm only if a changeset names the CLI', () => {
    const web = changeset({ [PRODUCT]: 'patch' });
    const cli = changeset({ [PRODUCT]: 'minor', [CLI]: 'minor' });
    expect([nextVersion('0.1.4', [web]), wantsNpm([web])]).toEqual(['0.1.5', false]);
    expect([nextVersion('0.1.4', [web, cli]), wantsNpm([web, cli])]).toEqual(['0.2.0', true]);
    expect(nextVersion('0.9.1', [changeset({ [PRODUCT]: 'major' })])).toBe('1.0.0');
  });

  it('are written into the code', () => {
    expect(setCodeVersion("a\nexport const RBD_VERSION = '0.1.0';\nb", '0.2.0')).toBe("a\nexport const RBD_VERSION = '0.2.0';\nb");
    expect(() => setCodeVersion('nothing', '0.2.0')).toThrow('RBD_VERSION');
    expect(() => parseReleaseRecord('{"version":"0.1.0"}')).toThrow('release.json');
  });
});

describe('changeset policy', () => {
  it.each([
    ['0.1.0', { [PRODUCT]: 'minor' }, '**Breaking:** renamed.', []],
    ['0.1.0', { [PRODUCT]: 'patch' }, '**Breaking:** renamed.', ['minor before 1.0.0']],
    ['0.1.0', { [PRODUCT]: 'major' }, 'Big.', ['major before 1.0.0']],
    ['0.1.0', { [PRODUCT]: 'major' }, '1.0.0: Stable.', []],
    ['1.2.0', { [PRODUCT]: 'minor' }, 'Breaking: renamed.', ['major from 1.0.0']],
    ['0.1.0', { [CLI]: 'minor' }, 'CLI only.', ['does not name ready-by-daylight']],
    ['0.1.0', { [PRODUCT]: 'patch', [CLI]: 'minor' }, 'Uneven.', ['different bumps']],
    ['0.1.0', { [PRODUCT]: 'patch', '@rbd/core': 'patch' }, 'Core.', ['names @rbd/core']],
    ['0.1.0', { [PRODUCT]: 'patch' }, '', ['no text']],
    ['0.1.0', { [PRODUCT]: 'patch' }, 'A\n\n## B', ['heading']],
  ])('%s %j %s', (version, releases, text, expected) => {
    const problems = changesetProblems([changeset(releases as Record<string, string>, text)], version);
    expect(problems).toEqual(expected.map((part) => expect.stringContaining(part)));
  });
});

describe('changelog', () => {
  const log = '# Changelog\n\n## 0.2.0\n\n### Minor Changes\n\n- New.\n\n## 0.1.0\n\nFirst.\n';

  it('gives the text of one version and says whether npm has it', () => {
    expect(changelogEntry(log, '0.1.0')).toBe('First.');
    expect(changelogEntry(log, '0.2')).toBeUndefined();
    const web = changelogEntry(addNpmNote(log, { version: '0.2.0', npm: false }), '0.2.0');
    expect(web).toMatch(/^npm: not published\..*\n\n### Minor Changes\n\n- New\.$/);
    expect(addNpmNote(log, { version: '0.2.0', npm: true })).toContain(`## 0.2.0\n\nnpm: \`${CLI}@0.2.0\`\n\n### Minor`);
  });

  it('includes the versions that were passed over in the text of a release', async () => {
    const three = `# Changelog\n\n## 0.3.0\n\nThird.\n\n${addNpmNote(log, { version: '0.2.0', npm: true }).slice('# Changelog\n\n'.length)}`;
    const since = (released: string[]) => releaseNotes(three, '0.3.0', async (version) => released.includes(version));
    expect(await since(['0.1.0'])).toBe('Third.\n\n## Also included: 0.2.0\n\n### Minor Changes\n\n- New.');
    expect(await since(['0.2.0', '0.1.0'])).toBe('Third.');
    expect(await releaseNotes(three, '0.4.0', async () => false)).toBeUndefined();
  });
});

describe('a push to main', () => {
  it('only ever leads to the Release PR, and not before the first release', () => {
    expect(decideMain({ version: '0.1.0', tagged: [], changesets: 2 }).action).toBe('none');
    expect(decideMain({ version: '0.1.0', tagged: ['0.1.0'], changesets: 2 }).action).toBe('version-pr');
    expect(decideMain({ version: '0.2.0', tagged: ['0.1.0'], changesets: 0 }).action).toBe('none');
    // 0.2.0 has not reached production yet, which does not hold up 0.3.0.
    expect(decideMain({ version: '0.2.0', tagged: ['0.1.0'], changesets: 1 }).action).toBe('version-pr');
  });
});

describe('a push to production', () => {
  const state: ProductionState = { version: '0.1.0', tagged: [], released: false, head: 'head', cleanCommit: 'merge', changesets: 0 };

  it('never makes the first release by itself', () => {
    expect(decideProduction(state).action).toBe('none');
    expect(decideProduction({ ...state, changesets: 2 }).action).toBe('none');
    expect(decideProduction({ ...state, requested: '0.1.0' })).toMatchObject({ action: 'release', commit: 'head' });
    expect(() => decideProduction({ ...state, requested: '0.2.0' })).toThrow('has version 0.1.0');
    expect(() => decideProduction({ ...state, requested: '0.1.0', changesets: 1 })).toThrow('has no changesets');
  });

  it('continues a release from its tag, whatever was merged since', () => {
    const halfway = { ...state, tagged: ['0.1.0'], tagCommit: 'tagged', changesets: 3 };
    expect(decideProduction(halfway)).toMatchObject({ action: 'release', commit: 'tagged' });
    expect(decideProduction({ ...halfway, requested: '0.1.0' })).toMatchObject({ action: 'release', commit: 'tagged' });
  });

  it('does nothing for a version that is released, but mentions unreleased changes', () => {
    const done = { ...state, tagged: ['0.1.0'], tagCommit: 'tagged', released: true };
    expect(decideProduction(done)).toEqual({ action: 'none', reason: expect.any(String) });
    expect(decideProduction({ ...done, changesets: 1 })).toMatchObject({ action: 'none', warning: expect.stringContaining('1 changesets') });
    expect(() => decideProduction({ ...done, tagCommit: undefined })).toThrow('no tag');
  });

  it('releases the merge that brought the version, not a later one', () => {
    const merged = { ...state, version: '0.2.0', tagged: ['0.1.0'] };
    expect(decideProduction(merged)).toMatchObject({ action: 'release', commit: 'merge' });
    expect(decideProduction({ ...merged, changesets: 1 })).toMatchObject({ commit: 'merge' });
    // Unless a person asks for it and nothing in it belongs to the next version.
    expect(decideProduction({ ...merged, requested: '0.2.0' })).toMatchObject({ commit: 'head' });
    expect(decideProduction({ ...merged, requested: '0.2.0', changesets: 1 })).toMatchObject({ commit: 'merge' });
  });

  it('refuses a version that came with changes of a later one, and a version that was passed over', () => {
    const mixed = { ...state, version: '0.2.0', tagged: ['0.1.0'], cleanCommit: undefined, changesets: 1 };
    expect(() => decideProduction(mixed)).toThrow('Nothing was published');
    expect(() => decideProduction({ ...state, version: '0.2.0', tagged: ['0.10.0', '0.1.0'] })).toThrow('v0.10.0 exists');
  });
});

// ---------------------------------------------------------------------------
// npm, with a registry of our own
// ---------------------------------------------------------------------------

const COMMIT = 'c'.repeat(40);

/** A tar archive as npm makes it. */
function pack(files: Record<string, string | Uint8Array>): Buffer {
  const blocks: Buffer[] = [];
  for (const [name, content] of Object.entries(files)) {
    const body = Buffer.from(content);
    const header = Buffer.alloc(512);
    header.write(`package/${name}`, 0);
    header.write('0000644\0', 100);
    header.write('0000000\0', 108);
    header.write('0000000\0', 116);
    header.write(`${body.length.toString(8).padStart(11, '0')}\0`, 124);
    header.write('00000000000\0', 136);
    header.write('        0', 148);
    header.write('ustar\0', 257);
    header.write('00', 263);
    header.write(`${[...header].reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0')}\0 `, 148, 'latin1');
    blocks.push(header, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}

const contents = (version: string, commit = COMMIT, extra = '') => ({
  'package.json': JSON.stringify({ name: CLI, version }),
  'README.md': `readme${extra}`,
  LICENSE: 'MIT',
  'THIRD_PARTY_NOTICES.txt': 'none',
  'dist/cli.mjs': `"${commit}"`,
  'dist/studio/index.html': '<html></html>',
  'dist/studio/assets/index.js': '1',
  ...Object.fromEntries(BRAND_FILES.map((file) => [`dist/studio/${file}`, readFileSync(join(ROOT, 'apps/web/public', file))])),
});

describe('publishing to npm', () => {
  let server: Server;
  let origin: string;
  let dir: string;
  const versions = new Map<string, Buffer>();
  let puts = 0;
  let mode: 'normal' | 'down' | 'refuse' | 'accept-but-fail' = 'normal';

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'rbd-release-'));
    server = createServer((request, response) => {
      const send = (status: number, body: object | Buffer): void => {
        response.writeHead(status, { 'Content-Type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json' });
        response.end(Buffer.isBuffer(body) ? body : JSON.stringify(body));
      };
      if (mode === 'down') return send(503, {});
      if (request.method === 'PUT') {
        const chunks: Buffer[] = [];
        request.on('data', (chunk: Buffer) => chunks.push(chunk));
        request.on('end', () => {
          puts += 1;
          if (mode === 'refuse') return send(403, { error: 'no' });
          const document = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
            versions: Record<string, object>;
            _attachments: Record<string, { data: string }>;
          };
          versions.set(Object.keys(document.versions)[0]!, Buffer.from(Object.values(document._attachments)[0]!.data, 'base64'));
          return mode === 'accept-but-fail' ? send(403, { error: 'lost' }) : send(201, { ok: true });
        });
        return;
      }
      const tarball = /\/tarball\/(.+)$/.exec(request.url ?? '')?.[1];
      if (tarball) return send(200, versions.get(tarball)!);
      if (versions.size === 0) return send(404, { error: 'not_found' });
      return send(200, {
        name: CLI,
        'dist-tags': {},
        versions: Object.fromEntries([...versions.keys()].map((version) => [version, { name: CLI, version, dist: { tarball: `${origin}/tarball/${version}` } }])),
      });
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    writeFileSync(join(dir, 'npmrc'), `${origin.slice(5)}/:_authToken=test\nupdate-notifier=false\nfetch-retries=0\n`);
  });
  afterAll(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    versions.clear();
    puts = 0;
    mode = 'normal';
  });

  async function publish(archive: Buffer, version = '0.1.0'): Promise<{ code: number; output: string }> {
    const file = join(dir, 'package.tgz');
    writeFileSync(file, archive);
    return new Promise((done) =>
      execFile(
        process.execPath,
        [join(ROOT, 'scripts/release/publish-npm.ts'), file, version, COMMIT],
        {
          cwd: dir,
          env: {
            PATH: process.env.PATH,
            HOME: dir,
            npm_config_registry: origin,
            npm_config_userconfig: join(dir, 'npmrc'),
            npm_config_cache: join(dir, 'cache'),
            RBD_REGISTRY_WAIT_MS: '10',
          },
        },
        (error, stdout, stderr) => done({ code: error ? 1 : 0, output: stdout + stderr }),
      ),
    );
  }

  it('publishes once, and accepts the same version again without publishing', async () => {
    const first = await publish(pack(contents('0.1.0')));
    expect(first.output).toContain('npm has @ready-by-daylight/cli@0.1.0');
    expect(first.code).toBe(0);
    const again = await publish(pack(contents('0.1.0')));
    expect(again).toMatchObject({ code: 0, output: expect.stringContaining('already has') });
    expect(puts).toBe(1);
  }, 60_000);

  it('stops if npm has the version with other contents', async () => {
    versions.set('0.1.0', pack(contents('0.1.0', COMMIT, ' changed')));
    expect(await publish(pack(contents('0.1.0')))).toMatchObject({ code: 1, output: expect.stringContaining('other contents') });
    expect(puts).toBe(0);
  });

  it('does not take a registry failure for "not published"', async () => {
    mode = 'down';
    expect(await publish(pack(contents('0.1.0')))).toMatchObject({ code: 1, output: expect.stringContaining('HTTP 503') });
    expect(puts).toBe(0);
  });

  it('fails if npm refuses, but not if npm took the package and only the answer was lost', async () => {
    mode = 'refuse';
    expect(await publish(pack(contents('0.1.0')))).toMatchObject({ code: 1, output: expect.stringContaining('npm publish failed') });
    mode = 'accept-but-fail';
    expect(await publish(pack(contents('0.1.0')))).toMatchObject({ code: 0 });
  }, 60_000);

  it('does not publish a version older than the newest one', async () => {
    versions.set('0.10.0', pack(contents('0.10.0')));
    expect(await publish(pack(contents('0.2.0')), '0.2.0')).toMatchObject({ code: 1, output: expect.stringContaining('newer 0.10.0') });
    expect(puts).toBe(0);
  });

  it('refuses game images, another version and another commit', async () => {
    const image = { ...contents('0.1.0'), 'dist/studio/assets/a.webp': 'RIFF\0\0\0\0WEBP' };
    expect((await publish(pack(image))).output).toContain('a.webp is not on the list');
    expect((await publish(pack(contents('0.2.0')))).output).toContain('not @ready-by-daylight/cli@0.1.0');
    expect((await publish(pack(contents('0.1.0', `${COMMIT}-dirty`)))).output).toContain('unchanged');
    expect(puts).toBe(0);
  });
});
