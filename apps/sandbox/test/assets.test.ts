import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createSandboxApp,
  importAssets,
  managedAssetsDir,
  measureCoverage,
  readIcon,
  removeImportedAssets,
  resolveAssetSource,
  SandboxWorkspaceManager,
} from '../src/index.js';
import { runCli } from '../src/cli.js';

const LEAGUE = fileURLToPath(new URL('./league', import.meta.url));
const ADRENALINE = 'perks/survivor/adrenaline.webp';
const NURSE = 'killers/portrait/the_nurse.webp';
const TOOLBOX = 'items/toolbox.webp';

let temp: string;
let checkout: string;
let managed: string;
let webp: Buffer;

const put = async (path: string, content: string | Uint8Array): Promise<void> => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
};
const listFiles = async (dir: string): Promise<string[]> =>
  (await readdir(dir, { recursive: true, withFileTypes: true }))
    .filter((entry) => !entry.isDirectory())
    .map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1))
    .sort();

beforeEach(async () => {
  temp = await realpath(await mkdtemp(join(tmpdir(), 'rbd-assets-')));
  vi.stubEnv('HOME', join(temp, 'home'));
  vi.stubEnv('LOCALAPPDATA', join(temp, 'home'));
  vi.stubEnv('XDG_DATA_HOME', join(temp, 'home/data'));
  vi.stubEnv('RBD_ASSETS_DIR', '');
  managed = managedAssetsDir();

  const picture = sharp({ create: { width: 8, height: 8, channels: 4, background: '#336699' } });
  webp = await picture.clone().webp().toBuffer();
  checkout = join(temp, 'dbd-assets');
  for (const role of ['killer', 'survivor']) await put(join(checkout, `data/entities/perks-${role}.json`), '{}');
  await put(join(checkout, 'images', ADRENALINE), webp);
  await put(join(checkout, 'images/killers/portrait/the-nurse.webp'), webp);
  await put(join(checkout, 'images/items/toolbox/icon.png'), await picture.clone().png().toBuffer());
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(temp, { recursive: true, force: true });
});

async function cli(...args: string[]) {
  const out = { code: 0, stdout: '', stderr: '' };
  out.code = await runCli(args, { stdout: (text) => (out.stdout += text), stderr: (text) => (out.stderr += text) });
  return out;
}

describe('managedAssetsDir', () => {
  it('uses the data folder of each system and ignores relative paths', () => {
    expect(managedAssetsDir({ HOME: '/h' }, 'linux')).toBe('/h/.local/share/ready-by-daylight/game-icons');
    expect(managedAssetsDir({ HOME: '/h', XDG_DATA_HOME: '/d' }, 'linux')).toBe('/d/ready-by-daylight/game-icons');
    expect(managedAssetsDir({ HOME: '/h', XDG_DATA_HOME: 'd' }, 'linux')).toBe('/h/.local/share/ready-by-daylight/game-icons');
    expect(managedAssetsDir({ HOME: '/h' }, 'darwin')).toBe('/h/Library/Application Support/ready-by-daylight/game-icons');
  });
});

describe('rbd assets', () => {
  it('imports, reports and removes the icons without touching the checkout', async () => {
    const before = await listFiles(checkout);
    const imported = await cli('assets', 'import', checkout);
    expect(imported).toMatchObject({ code: 0, stderr: '' });
    expect(imported.stdout).toContain('Imported 3 icons');
    expect(await listFiles(managed)).toEqual([TOOLBOX, NURSE, ADRENALINE, 'rbd-assets.json'].sort());
    expect((await sharp(join(managed, TOOLBOX)).metadata()).format).toBe('webp');

    const status = JSON.parse((await cli('assets', 'status', '--json')).stdout);
    expect(status.active).toEqual({ kind: 'managed', dir: managed });
    expect(status.imported).toMatchObject({
      files: 3,
      imports: [{ source: checkout, kind: 'dbd-assets', commit: null, files: 3 }],
    });
    expect(Date.parse(status.imported.imports[0].importedAt)).toBeGreaterThan(Date.now() - 60_000);
    expect(status.coverage.found).toBe(3);
    expect(status.coverage.total).toBe(3 + status.coverage.missing.length);
    expect(status.coverage.missing).toContainEqual(
      expect.objectContaining({ category: 'perk', slug: 'dead_hard', path: 'perks/survivor/dead_hard.webp' }),
    );
    const text = (await cli('assets', 'status')).stdout;
    expect(text).toContain(`3/${status.coverage.total}`);
    expect(text).toMatch(/Missing, shown as abbreviations/);

    expect((await cli('assets', 'remove')).stdout).toContain('Removed 3');
    expect(await listFiles(dirname(managed))).toEqual([]);
    expect(await listFiles(checkout)).toEqual(before);
    expect((await cli('assets', 'remove')).stdout).toContain('Nothing to remove');
    expect((await cli('assets', 'status')).stdout).toContain('In use:   none');
  });

  it('drops earlier imports only when told to', async () => {
    await importAssets(checkout);
    await rm(join(checkout, 'images', ADRENALINE));
    expect(await importAssets(checkout)).toMatchObject({ unchanged: [TOOLBOX, NURSE], removed: [], total: 3 });
    expect(await listFiles(managed)).toContain(ADRENALINE);
    expect(await importAssets(checkout, { replace: true })).toMatchObject({ removed: [ADRENALINE], total: 2 });
    expect(await listFiles(managed)).toEqual([TOOLBOX, NURSE, 'rbd-assets.json'].sort());
    expect(await readdir(dirname(managed))).toEqual(['game-icons']);
  });

  it('keeps the earlier import when a new one fails', async () => {
    await importAssets(checkout);
    const empty = join(temp, 'empty');
    await cp(join(checkout, 'data'), join(empty, 'data'), { recursive: true });
    await mkdir(join(empty, 'images'));
    await expect(importAssets(empty)).rejects.toThrow('no image that this version of rbd knows');
    await expect(importAssets(join(temp, 'nowhere'))).rejects.toThrow('does not exist');
    await expect(importAssets(LEAGUE)).rejects.toThrow('no image that this version of rbd knows');
    await expect(importAssets(LEAGUE, { format: 'dbd-assets' })).rejects.toThrow('images is missing');
    await expect(importAssets('https://github.com/shenapse/dbd-assets')).rejects.toThrow('does not download');
    expect((await measureCoverage(managed)).found).toBe(3);
    expect(await readdir(dirname(managed))).toEqual(['game-icons']);
  });

  it('copies no file from outside the checkout and nothing that is not an image', async () => {
    const secret = join(temp, 'secret.webp');
    await writeFile(secret, webp);
    await symlink(secret, join(checkout, 'images/perks/survivor/dead-hard.webp'));
    await put(join(checkout, 'images/perks/survivor/unbreakable.webp'), 'password');
    await put(join(checkout, 'images/perks/survivor/deliverance.webp'), await sharp(webp).png().toBuffer());
    await put(join(checkout, 'data/entities/perks-survivor.json'), '{"lithe":{"image_slug":"../../../../secret"}}');
    const { added, rejected } = await importAssets(checkout);
    expect(added).toEqual([TOOLBOX, NURSE, ADRENALINE].sort());
    expect(rejected).toHaveLength(4);
  });

  it('removes only what it imported', async () => {
    await importAssets(checkout);
    await writeFile(join(managed, 'perks/survivor/mine.webp'), 'mine');
    await expect(importAssets(checkout)).rejects.toThrow('perks/survivor/mine.webp');
    expect(await removeImportedAssets()).toEqual({ removed: 3, kept: ['perks/survivor/mine.webp'] });
    expect(await listFiles(managed)).toEqual(['perks/survivor/mine.webp']);
    // Without its record, the folder is not one that rbd manages.
    await expect(removeImportedAssets()).rejects.toThrow('leaves its files alone');
    await expect(importAssets(checkout)).rejects.toThrow('leaves its files alone');
  });

  it('never deletes through links or an edited record', async () => {
    await importAssets(checkout);
    const outside = join(temp, 'outside');
    await put(join(outside, 'adrenaline.webp'), webp);
    await rm(join(managed, 'perks/survivor'), { recursive: true });
    await symlink(outside, join(managed, 'perks/survivor'));
    await removeImportedAssets();
    expect(await listFiles(outside)).toEqual(['adrenaline.webp']);

    await rm(managed, { recursive: true });
    await importAssets(checkout);
    const recordFile = join(managed, 'rbd-assets.json');
    const record = JSON.parse(await readFile(recordFile, 'utf8'));
    await writeFile(recordFile, JSON.stringify({ ...record, files: { '../../../../outside/adrenaline.webp': { import: 0 } } }));
    await expect(removeImportedAssets()).rejects.toThrow('leaves its files alone');
    expect(await listFiles(outside)).toEqual(['adrenaline.webp']);

    await rm(managed, { recursive: true });
    await symlink(outside, managed);
    await expect(removeImportedAssets()).rejects.toThrow('is not a folder that rbd created');
    await expect(importAssets(checkout)).rejects.toThrow('is not a folder that rbd created');
    expect(await listFiles(outside)).toEqual(['adrenaline.webp']);
  });

  it('explains wrong commands', async () => {
    expect(await cli('assets')).toMatchObject({ code: 2, stderr: expect.stringContaining('Missing action') });
    expect(await cli('assets', 'download')).toMatchObject({ code: 2 });
    expect(await cli('assets', 'import')).toMatchObject({ code: 2, stderr: expect.stringContaining('<folder|image>') });
  });
});

describe('importing icon packs', () => {
  const DEAD_HARD = 'perks/survivor/dead_hard.webp';
  const TWINS = 'killers/portrait/the_twins.webp';
  const TWINS_ICON = 'killers/the_twins.webp';
  let pack: string;

  const paint = (background: string, format: 'png' | 'webp' = 'png', size = 8): Promise<Buffer> =>
    sharp({ create: { width: size, height: size, channels: 4, background } }).toFormat(format).toBuffer();
  const add = async (path: string, color = '#ff0000'): Promise<void> =>
    put(join(pack, path), await paint(color, path.toLowerCase().endsWith('.webp') ? 'webp' : 'png'));
  const readRecord = async () => JSON.parse(await readFile(join(managed, 'rbd-assets.json'), 'utf8'));

  beforeEach(() => {
    pack = join(temp, 'pack');
  });

  it("takes files with the game's names from any folders", async () => {
    await add('UI/Icons/Perks/Kate/iconPerks_DeadHard.png');
    await add('ICONADDON_COLDDIRT.PNG');
    await add('whatever/iconItems_toolbox.webp');
    await add('x/y/z/iconFavors_petrifiedOak.png');
    await add('K22_charSelect_portrait.png');
    await add('Powers/iconPowers_huntingHatchets.png');
    await add('iconPerks_DeadHarder.png');
    await add('iconAddon_mirrorShards.png');
    const result = await importAssets(pack);
    expect(result.kind).toBe('icon-pack');
    expect(result.added).toEqual(
      [DEAD_HARD, 'power_addons/the_legion/bffs.webp', TOOLBOX, 'offerings/petrified_oak.webp', TWINS, TWINS_ICON].sort(),
    );
    expect(result.unrecognized).toEqual([
      { file: 'Powers/iconPowers_huntingHatchets.png', reason: 'not named like an icon' },
      { file: 'iconPerks_DeadHarder.png', reason: 'not in the catalog' },
    ]);
    expect(result.ambiguous).toEqual([{ file: 'iconAddon_mirrorShards.png', candidates: expect.any(Array) }]);
    expect(result.ambiguous[0]!.candidates).toHaveLength(2);
    expect((await readRecord()).files[DEAD_HARD]).toEqual({ import: 0, from: 'UI/Icons/Perks/Kate/iconPerks_DeadHard.png' });
    expect((await readRecord()).files[TWINS_ICON]).toMatchObject({ standIn: true });
    expect(await measureCoverage(managed)).toMatchObject({ found: 6 });
  });

  it('takes category and slug, and single images', async () => {
    await add('perks/dead_hard.png');
    await add('killers/trapper.png');
    await add('perks/survivor/lithe.webp');
    expect((await importAssets(join(pack, 'perks/dead_hard.png'))).added).toEqual([DEAD_HARD]);
    expect((await importAssets(join(pack, 'perks'))).added).toEqual(['perks/survivor/lithe.webp']);
    expect(await importAssets(pack)).toMatchObject({ added: ['killers/the_trapper.webp'], total: 3 });
    await writeFile(join(temp, 'pack.zip'), 'PK');
    await expect(importAssets(join(temp, 'pack.zip'))).rejects.toThrow('Unpack an archive first');
  });

  it('looks only for the names of --format', async () => {
    await add('iconPerks_DeadHard.png');
    await add('perks/lithe.png');
    expect((await importAssets(pack, { format: 'game', dryRun: true })).added).toEqual([DEAD_HARD]);
    expect((await importAssets(pack, { format: 'rbd', dryRun: true })).added).toEqual(['perks/survivor/lithe.webp']);
    expect(await cli('assets', 'import', pack, '--format', 'zip')).toMatchObject({ code: 2 });
  });

  it('changes no pixel, also of portraits on a white background', async () => {
    const pixels = Buffer.alloc(16 * 16 * 4, 255);
    for (let i = 0; i < 60; i += 1) pixels[400 + i] = i * 4;
    // A transparent pixel keeps its color.
    pixels.set([10, 20, 30, 0], 0);
    const png = await sharp(pixels, { raw: { width: 16, height: 16, channels: 4 } }).png().toBuffer();
    await put(join(pack, 'K22_charSelect_portrait.png'), png);
    const lossy = await sharp(png).webp({ quality: 20 }).toBuffer();
    await put(join(pack, 'killers/portrait/the_nurse.webp'), lossy);
    await importAssets(pack);
    const { data, info } = await sharp(join(managed, TWINS)).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([16, 16]);
    expect(data.equals(pixels)).toBe(true);
    expect((await readFile(join(managed, NURSE))).equals(lossy)).toBe(true);
  });

  it('merges imports and remembers where each icon is from', async () => {
    await importAssets(checkout);
    await add('iconPerks_DeadHard.png');
    await add('iconPerks_adrenaline.png');
    const result = await importAssets(pack);
    expect(result).toMatchObject({ added: [DEAD_HARD], overwritten: [ADRENALINE], total: 4 });
    const { imports, files } = await readRecord();
    expect(imports.map(({ source, kind }: Record<string, string>) => [source, kind])).toEqual([
      [checkout, 'dbd-assets'],
      [pack, 'icon-pack'],
    ]);
    expect(files[ADRENALINE]).toEqual({ import: 1, from: 'iconPerks_adrenaline.png' });
    expect(files[NURSE]).toMatchObject({ import: 0 });
    const status = (await cli('assets', 'status')).stdout;
    expect(status).toContain(`2 from ${checkout}`);
    expect(status).toContain(`2 from ${pack}`);

    // The first import is forgotten once nothing is from it.
    await importAssets(pack, { replace: true });
    expect((await readRecord()).imports).toHaveLength(1);
    expect(await removeImportedAssets()).toEqual({ removed: 2, kept: [] });
  });

  it('adds to an import of the first version of the record', async () => {
    await importAssets(checkout);
    const { imports, files } = await readRecord();
    const { importedAt, source, commit, catalogVersion } = imports[0];
    await writeFile(
      join(managed, 'rbd-assets.json'),
      JSON.stringify({ format: 'rbd-managed-assets', version: 1, importedAt, source, commit, catalogVersion, files: Object.keys(files) }),
    );
    expect(JSON.parse((await cli('assets', 'status', '--json')).stdout).imported).toMatchObject({ files: 3, imports: [{ source }] });
    await add('perks/dead_hard.png');
    expect(await importAssets(pack)).toMatchObject({ added: [DEAD_HARD], total: 4 });
    expect(await readRecord()).toMatchObject({ version: 2, imports: [{ source, importedAt }, { source: pack }] });
    expect(await removeImportedAssets()).toEqual({ removed: 4, kept: [] });
  });

  it('shows with --dry-run what would happen and writes nothing', async () => {
    await add('iconPerks_DeadHard.png');
    await add('iconPerks_adrenaline.png');
    await add('iconPerks_DeadHarder.png');
    expect(await cli('assets', 'import', pack, '--dry-run')).toMatchObject({ code: 0, stderr: '' });
    expect(await listFiles(temp)).not.toContainEqual(expect.stringContaining('game-icons'));
    await expect(readdir(join(temp, 'home'))).rejects.toThrow('ENOENT');

    await importAssets(checkout);
    const before = await readRecord();
    const { stdout } = await cli('assets', 'import', pack, '--dry-run', '--replace');
    expect(stdout).toContain('Would import 2 icons');
    expect(stdout).toMatch(/New:\n {2}perks\/survivor\/dead_hard\.webp\n/);
    expect(stdout).toMatch(/Overwritten:\n {2}perks\/survivor\/adrenaline\.webp\n/);
    expect(stdout).toMatch(/Removed:\n {2}items\/toolbox\.webp\n/);
    expect(stdout).toMatch(/no such entry in the catalog:\n {2}iconPerks_DeadHarder\.png\n/);
    expect(await readRecord()).toEqual(before);
    expect(await listFiles(managed)).toHaveLength(4);
    const json = JSON.parse((await cli('assets', 'import', pack, '--dry-run', '--json')).stdout);
    expect(json).toMatchObject({ dryRun: true, added: [DEAD_HARD], overwritten: [ADRENALINE], removed: [], total: 4 });
  });

  it('stops before writing when pictures for one icon differ', async () => {
    await add('a/iconPerks_DeadHard.png', '#ff0000');
    await add('perks/dead_hard.png', '#00ff00');
    await add('iconPerks_lithe.png');
    const failed = await cli('assets', 'import', pack);
    expect(failed.code).toBe(1);
    expect(failed.stderr).toMatch(/dead_hard\.webp\n\s+a\/iconPerks_DeadHard\.png\n\s+perks\/dead_hard\.png/);
    await expect(readdir(join(temp, 'home'))).rejects.toThrow('ENOENT');
    const dry = await cli('assets', 'import', pack, '--dry-run');
    expect(dry.code).toBe(1);
    expect(dry.stdout).toContain('perks/survivor/dead_hard.webp: a/iconPerks_DeadHard.png, perks/dead_hard.png');

    await cp(join(pack, 'a/iconPerks_DeadHard.png'), join(pack, 'perks/dead_hard.png'));
    expect((await importAssets(pack)).added).toHaveLength(2);
  });

  it('prefers the current file to an earlier one', async () => {
    await add('Perks/iconPerks_fireUp.png', '#ff0000');
    await add('Perks/NoLicense/iconPerks_fireUp.png', '#00ff00');
    const result = await importAssets(pack);
    expect(result.superseded).toEqual([
      { file: 'Perks/NoLicense/iconPerks_fireUp.png', path: 'perks/killer/fire_up.webp', usedInstead: 'Perks/iconPerks_fireUp.png' },
    ]);
  });

  it('never puts a portrait in place of an icon that is there', async () => {
    await add('killers/the_twins.png', '#00ff00');
    await importAssets(pack);
    const icon = await readFile(join(managed, TWINS_ICON));
    await rm(pack, { recursive: true });
    await add('K22_charSelect_portrait.png', '#ff0000');
    expect(await importAssets(pack)).toMatchObject({ added: [TWINS], kept: [TWINS_ICON], overwritten: [] });
    expect((await readFile(join(managed, TWINS_ICON))).equals(icon)).toBe(true);

    // The other way round, the icon replaces the portrait.
    await importAssets(pack, { replace: true });
    await add('killers/the_twins.png', '#00ff00');
    expect(await importAssets(pack)).toMatchObject({ overwritten: [TWINS_ICON], unchanged: [TWINS] });
    expect((await readRecord()).files[TWINS_ICON]).not.toHaveProperty('standIn');
  });

  it('leaves out links and files that are not what they are called', async () => {
    await add('iconPerks_DeadHard.png');
    const secret = join(temp, 'secret.png');
    await writeFile(secret, await paint('#0000ff'));
    await symlink(secret, join(pack, 'iconPerks_lithe.png'));
    await mkdir(join(temp, 'secrets'));
    await writeFile(join(temp, 'secrets/iconPerks_unbreakable.png'), await paint('#0000ff'));
    await symlink(join(temp, 'secrets'), join(pack, 'folder'));
    await put(join(pack, 'iconPerks_deliverance.png'), 'password');
    await put(join(pack, 'iconPerks_kindred.png'), webp);
    await put(join(pack, 'iconPerks_bond.webp'), webp.subarray(0, webp.length - 4));
    const whole = await paint('#123456', 'png', 64);
    await put(join(pack, 'iconPerks_leader.png'), whole.subarray(0, 60));
    const result = await importAssets(pack);
    expect(result.added).toEqual([DEAD_HARD]);
    expect(Object.fromEntries(result.rejected.map(({ file, reason }) => [file, reason]))).toEqual({
      folder: 'is a link',
      'iconPerks_lithe.png': 'is a link',
      'iconPerks_deliverance.png': 'is not a PNG or WebP image',
      'iconPerks_kindred.png': 'is a WebP image with the wrong extension',
      'iconPerks_bond.webp': 'is a damaged WebP image',
      'iconPerks_leader.png': 'cannot be decoded',
    });
  });

  it('does not import the folder of the imported icons, or one around it', async () => {
    await importAssets(checkout);
    for (const source of [managed, join(managed, 'perks'), dirname(managed), join(temp, 'home')]) {
      await expect(importAssets(source), source).rejects.toThrow('must not contain each other');
    }
    expect((await measureCoverage(managed)).found).toBe(3);
  });

  it('needs no image converter for WebP files', async () => {
    vi.doMock('sharp', () => {
      throw new Error('not installed');
    });
    try {
      await add('perks/dead_hard.webp');
      expect((await importAssets(pack)).added).toEqual([DEAD_HARD]);
      await add('perks/lithe.png');
      await expect(importAssets(pack)).rejects.toThrow('image converter "sharp"');
      expect(await listFiles(managed)).toEqual([DEAD_HARD, 'rbd-assets.json']);
    } finally {
      vi.doUnmock('sharp');
    }
  });
});

describe('resolveAssetSource', () => {
  it('prefers the option, then the variable, then the imported icons', async () => {
    const [flag, env] = [join(temp, 'flag'), join(temp, 'env')];
    for (const dir of [flag, env]) await put(join(dir, ADRENALINE), webp);
    expect(await resolveAssetSource()).toBeNull();
    await importAssets(checkout);
    expect(await resolveAssetSource()).toEqual({ kind: 'managed', dir: managed });
    vi.stubEnv('RBD_ASSETS_DIR', env);
    expect(await resolveAssetSource()).toEqual({ kind: 'env', dir: env });
    expect(await resolveAssetSource(flag)).toEqual({ kind: 'flag', dir: flag });
  });

  it('fails with the reason for a named folder that cannot be used', async () => {
    await importAssets(checkout);
    await mkdir(join(temp, 'none'));
    await writeFile(join(temp, 'file'), '');
    await expect(resolveAssetSource(join(temp, 'nowhere'))).rejects.toThrow('does not exist');
    await expect(resolveAssetSource(join(temp, 'file'))).rejects.toThrow('is not a folder');
    await expect(resolveAssetSource(join(temp, 'none'))).rejects.toThrow('no icon in the layout of the imported ones');
    await expect(resolveAssetSource('')).rejects.toThrow('needs a folder');
    vi.stubEnv('RBD_ASSETS_DIR', join(temp, 'nowhere'));
    await expect(resolveAssetSource()).rejects.toThrow('RBD_ASSETS_DIR');
    expect(await cli('serve', LEAGUE, '--port', '0')).toMatchObject({ code: 1, stderr: expect.stringContaining('does not exist') });
    expect(await cli('assets', 'status')).toMatchObject({ code: 1 });
  });

  it('says that a pack has to be imported', async () => {
    await rm(join(checkout, 'images', ADRENALINE));
    await expect(resolveAssetSource(checkout)).rejects.toThrow(`rbd assets import ${checkout}`);
  });

  it('goes on without imported icons that are damaged', async () => {
    await put(join(managed, 'x.webp'), 'x');
    const warn = vi.fn();
    expect(await resolveAssetSource(undefined, process.env, warn)).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('leaves its files alone'));
  });
});

describe('serving icons', () => {
  async function open(assetsDir: string | undefined, webDistDir = join(temp, 'web')) {
    await put(join(webDistDir, 'index.html'), '<div id="root"></div>');
    const manager = await SandboxWorkspaceManager.open(LEAGUE);
    const sandbox = createSandboxApp(manager, { webDistDir, assetsDir });
    return (path: string) => sandbox.app.request(`http://localhost${path}`);
  }

  it('serves only known icons that are images', async () => {
    const icons = join(temp, 'icons');
    await put(join(icons, ADRENALINE), webp);
    await put(join(icons, 'secret.txt'), 'secret');
    await put(join(icons, 'perks/survivor/other.webp'), webp);
    await put(join(icons, 'perks/survivor/unbreakable.webp'), 'secret');
    await put(join(temp, 'outside/lithe.webp'), webp);
    await symlink(join(temp, 'outside/lithe.webp'), join(icons, 'perks/survivor/lithe.webp'));
    await symlink(join(temp, 'outside'), join(icons, 'offerings'));
    await put(join(temp, 'outside/petrified_oak.webp'), webp);

    const get = await open(icons);
    const icon = await get(`/game-icons/${ADRENALINE}`);
    expect(icon.status).toBe(200);
    expect(icon.headers.get('Content-Type')).toBe('image/webp');
    expect(Buffer.from(await icon.arrayBuffer()).equals(webp)).toBe(true);
    for (const path of [
      'secret.txt',
      'perks/survivor/other.webp',
      'perks/survivor/unbreakable.webp',
      'perks/survivor/lithe.webp',
      'offerings/petrified_oak.webp',
      'perks/survivor/dead_hard.webp',
      '..%2Foutside%2Flithe.webp',
      'perks%2F..%2Fsecret.txt',
      '',
    ]) {
      expect((await get(`/game-icons/${path}`)).status, path).toBe(404);
    }
    expect(await readIcon(icons, 'offerings/petrified_oak.webp')).toBeNull();
  });

  it('never fills gaps from another folder', async () => {
    const icons = join(temp, 'icons');
    const web = join(temp, 'web');
    await put(join(icons, ADRENALINE), webp);
    await put(join(web, 'game-icons', NURSE), webp);
    const get = await open(icons, web);
    expect((await get(`/game-icons/${NURSE}`)).status).toBe(404);
    expect((await get(`/game%2Dicons/${NURSE}`)).status).toBe(404);
    // A web app built in a source checkout may bring its own icons, used when no folder is chosen.
    expect((await (await open(undefined, web))(`/game-icons/${NURSE}`)).status).toBe(200);
  });
});
