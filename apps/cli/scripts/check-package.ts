/**
 * Packs the package as `npm publish` would, checks what is really in the archive, installs it with
 * `npm install -g` into an empty folder and uses it there, far from the repository.
 *
 *   pnpm --filter @ready-by-daylight/cli check:package [--keep <dir>]    # --keep saves the archive
 */
import assert from 'node:assert/strict';
import { type ChildProcess, execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import sharp from 'sharp';
import { auditPackage } from './audit.js';
import { packageDir, readBrandFiles, repoRoot } from './paths.js';

const keep = process.argv[2] === '--keep' ? path.resolve(process.argv[3] ?? '.') : undefined;
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'rbd-package-'));
const windows = process.platform === 'win32';
const step = (text: string): void => console.log(`✓ ${text}`);

/** npm is a script on Windows, which only a shell can start. */
const npm = (args: string[], cwd: string): string =>
  execFileSync('npm', args, { cwd, encoding: 'utf8', shell: windows, stdio: ['ignore', 'pipe', 'inherit'] });

/** Regular files of a tar archive as npm writes it. Anything else, such as a link, is refused. */
function readTar(tar: Buffer): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  const text = (start: number, length: number): string =>
    tar.subarray(start, start + length).toString('utf8').replace(/\0.*$/s, '');
  for (let offset = 0; offset < tar.length && tar[offset] !== 0; ) {
    const size = Number.parseInt(text(offset + 124, 12).trim() || '0', 8);
    const type = text(offset + 156, 1) || '0';
    const prefix = text(offset + 345, 155);
    const name = `${prefix ? `${prefix}/` : ''}${text(offset, 100)}`;
    assert.equal(type, '0', `${name} is not a regular file`);
    assert.match(name, /^package\//);
    files.set(name.slice('package/'.length), new Uint8Array(tar.subarray(offset + 512, offset + 512 + size)));
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

async function until<T>(what: string, attempt: () => T | undefined): Promise<T> {
  for (let i = 0; i < 200; i += 1) {
    const result = attempt();
    if (result !== undefined) return result;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const running: ChildProcess[] = [];

async function main(): Promise<void> {
  // --- The archive -----------------------------------------------------------

  // Runs `prepack`, which builds.
  npm(['pack', '--pack-destination', work], packageDir);
  const archive = fs.readdirSync(work).find((name) => name.endsWith('.tgz'));
  assert(archive, 'npm pack made no archive');
  const tarball = path.join(work, archive);
  const files = readTar(gunzipSync(fs.readFileSync(tarball)));
  assert.deepEqual(auditPackage(files, readBrandFiles()), []);
  const cli = Buffer.from(files.get('dist/cli.mjs')!).toString('utf8');
  assert(!cli.includes('api.github.com'), 'The command must not be able to download the images');
  assert(!cli.includes(repoRoot), 'The command names a folder of the machine that built it');
  step(`${archive}: ${files.size} files, ${Math.round(fs.statSync(tarball).size / 1024)} KiB`);
  for (const name of [...files.keys()].sort()) console.log(`    ${name}`);

  // --- Installation ----------------------------------------------------------

  const prefix = path.join(work, 'global');
  const home = path.join(work, 'home');
  const cwd = path.join(work, 'elsewhere');
  for (const dir of [prefix, home, cwd]) fs.mkdirSync(dir);
  npm(['install', '--global', '--prefix', prefix, '--no-audit', '--no-fund', tarball], cwd);

  const env: NodeJS.ProcessEnv = {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('RBD_') && name !== 'PORT')),
    HOME: home,
    USERPROFILE: home,
    LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
    XDG_DATA_HOME: path.join(home, 'data'),
  };
  const command = windows ? path.join(prefix, 'rbd.cmd') : path.join(prefix, 'bin', 'rbd');
  const rbd = (args: string[], input?: string) =>
    spawnSync(command, args, { cwd, env, input, encoding: 'utf8', shell: windows });
  const ok = (...args: string[]): string => {
    const result = rbd(args);
    assert.equal(result.status, 0, `rbd ${args.join(' ')}: ${result.stderr}`);
    return result.stdout;
  };

  const { version } = JSON.parse(fs.readFileSync(path.join(packageDir, 'package.json'), 'utf8')) as { version: string };
  assert.equal(ok('--version').trim(), version);
  assert.match(ok('--help'), /rbd assets import/);
  ok('init', 'league', '--slug', 'league');
  assert.match(ok('validate', 'league'), /^0 errors/m);
  ok('export', 'league', '--out', 'league.zip');
  assert(fs.existsSync(path.join(cwd, 'league.zip')));
  step('npm install -g, --version, init, validate and export');

  // --- MCP over stdio --------------------------------------------------------

  const rpc = (id: number, method: string, params: object = {}) => ({ jsonrpc: '2.0', id, method, params });
  const requests = [
    rpc(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'check', version: '1' } }),
    rpc(2, 'tools/list'),
    rpc(3, 'tools/call', { name: 'workspace_status', arguments: {} }),
  ];
  const stdio = rbd(['mcp', 'league'], requests.map((request) => `${JSON.stringify(request)}\n`).join(''));
  const replies = stdio.stdout.trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(replies[0].result.serverInfo.name, 'rbd-sandbox');
  assert(replies[1].result.tools.length > 20);
  assert(!replies[2].result.isError);
  step(`rbd mcp: ${replies[1].result.tools.length} tools`);

  // --- The Studio ------------------------------------------------------------

  const serve = async (...args: string[]): Promise<{ url: string; output: string; stop: () => Promise<void> }> => {
    const child = spawn(command, ['serve', 'league', '--port', '0', ...args], { cwd, env, shell: windows });
    running.push(child);
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    const url = await until('rbd serve', () => {
      assert.equal(child.exitCode, null, output);
      return /Icons:/.test(output) ? /Sandbox: (\S+)/.exec(output)?.[1] : undefined;
    });
    const stop = async (): Promise<void> => {
      if (windows) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F']);
      else child.kill('SIGTERM');
      await until('rbd serve to stop', () => child.exitCode ?? child.signalCode ?? undefined);
    };
    return { url, output, stop };
  };
  const ICON = '/game-icons/perks/survivor/adrenaline.webp';
  const PORTRAIT = '/game-icons/killers/portrait/the_nurse.webp';

  const plain = await serve();
  for (const page of ['/', '/sandbox']) {
    const response = await fetch(plain.url + page);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /<div id="root">/);
    for (const [, asset] of html.matchAll(/(?:src|href)="(\/[^"]+)"/g)) {
      assert.equal((await fetch(plain.url + asset)).status, 200, asset);
    }
  }
  const state = (await (await fetch(`${plain.url}/api/sandbox/state`)).json()) as { ok: boolean; ruleset: { slug: string } };
  assert(state.ok);
  assert.equal(state.ruleset.slug, 'league');
  const http = await fetch(`${plain.url}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(requests[1]),
  });
  assert.equal(((await http.json()) as typeof replies[1]).result.tools.length, replies[1].result.tools.length);
  assert.equal((await fetch(plain.url + ICON)).status, 404);
  await plain.stop();
  step('rbd serve without icons: pages, scripts, API and HTTP MCP');

  // --- Importing icons -------------------------------------------------------

  // Made up. The first pack is named like the game's files, the second by category and slug. PNG
  // files need the native image converter.
  const packs = { game: path.join(work, 'game pack'), rbd: path.join(work, 'rbd-pack') };
  const paint = async (file: string, background: string): Promise<void> => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const picture = sharp({ create: { width: 8, height: 8, channels: 4, background } });
    await picture.toFormat(file.endsWith('.png') ? 'png' : 'webp').toFile(file);
  };
  await paint(path.join(packs.game, 'Icons/Perks/iconPerks_Adrenaline.png'), '#336699');
  await paint(path.join(packs.game, 'K04_TheNurse_Portrait.png'), '#336699');
  await paint(path.join(packs.game, 'iconPowers_spencersLastBreath.png'), '#336699');
  await paint(path.join(packs.rbd, 'killers/nurse.webp'), '#996633');
  await paint(path.join(packs.rbd, 'different/iconPerks_adrenaline.png'), '#ff0000');
  await paint(path.join(packs.rbd, 'different/perks/adrenaline.png'), '#00ff00');

  assert.match(ok('assets', 'import', packs.game, '--dry-run'), /Would import 3 icons/);
  assert.match(ok('assets', 'status'), /Imported: nothing/);
  assert.match(ok('assets', 'import', packs.game), /Imported 3 icons/);
  const conflict = rbd(['assets', 'import', packs.rbd]);
  assert.equal(conflict.status, 1);
  assert.match(conflict.stderr, /different\/iconPerks_adrenaline\.png/);
  assert.match(ok('assets', 'import', path.join(packs.rbd, 'killers')), /0 new, 1 overwritten/);
  assert.match(ok('assets', 'status'), /Icons: +3\/\d+/);
  const withIcons = await serve();
  for (const icon of [ICON, PORTRAIT]) {
    const response = await fetch(withIcons.url + icon);
    assert.equal(response.status, 200, icon);
    assert.equal(response.headers.get('Content-Type'), 'image/webp');
  }
  assert.equal((await fetch(`${withIcons.url}/game-icons/rbd-assets.json`)).status, 404);
  assert.equal((await fetch(`${withIcons.url}/game-icons/perks/survivor/dead_hard.webp`)).status, 404);
  await withIcons.stop();
  assert.match(ok('assets', 'remove'), /Removed 3/);
  assert(fs.existsSync(path.join(packs.game, 'Icons/Perks/iconPerks_Adrenaline.png')));
  assert.notEqual(rbd(['serve', 'league', '--port', '0', '--assets-dir', 'missing']).status, 0);
  step('rbd assets import, status and remove, and rbd serve with icons');

  if (keep) {
    fs.mkdirSync(keep, { recursive: true });
    fs.copyFileSync(tarball, path.join(keep, archive));
    step(`Saved ${path.join(keep, archive)}`);
  }
}

try {
  await main();
} finally {
  for (const child of running) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  fs.rmSync(work, { recursive: true, force: true });
}
