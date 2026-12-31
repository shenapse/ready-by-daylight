import { execFile } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readdir, realpath, rename, rm, rmdir, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { buildIconManifest, getCatalog, type IconManifestCategory, type IconManifestEntry } from '@rbd/catalog';
import { needsDbdAsset } from '@rbd/catalog/assets';
import { hasCode, inBatches, isWebp, readRegularFile } from './icon-files.js';
import { type IconPackPlan, type ImportFormat, planIconPack, renderIcon, requireConverter } from './icon-pack.js';
import { relativeInside } from './workspace.js';

/*
 * Game icons on the user's own machine. The package ships none: `rbd assets import` copies them from
 * a local icon pack into the user's data folder, and `rbd serve` reads them from one folder. Whatever
 * that folder lacks, the web app replaces with a generated emblem.
 */

const run = promisify(execFile);

/** Written into the managed folder. It lists every file the imports created, and nothing else is ever removed. */
const RECORD_FILE = 'rbd-assets.json';
const RECORD_FORMAT = 'rbd-managed-assets';

const MANIFEST = buildIconManifest();
/** The only paths ever read from an icon folder. */
const KNOWN_PATHS: ReadonlySet<string> = new Set(MANIFEST.entries.map((entry) => entry.iconPath));
/** What `status` counts: maps, survivors and event-only entries are never shown with an image. */
const WANTED: readonly IconManifestEntry[] = MANIFEST.entries.filter((entry) => needsDbdAsset(entry, getCatalog()));

type Env = Record<string, string | undefined>;

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/**
 * One icon of `root`, by its path in the icon manifest. Anything else is refused: other names, links
 * (of the file or of a folder on the way), and files that are not WebP images. So the server cannot
 * be made to hand out other files, whatever the folder contains.
 */
export async function readIcon(root: string, iconPath: string, limit?: number): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!KNOWN_PATHS.has(iconPath)) return null;
  try {
    const target = join(await realpath(root), ...iconPath.split('/'));
    if ((await realpath(target)) !== target) return null;
    const bytes = await readRegularFile(target, limit);
    return bytes && isWebp(bytes) ? bytes : null;
  } catch {
    return null;
  }
}

export interface IconCoverage {
  found: number;
  total: number;
  byCategory: Partial<Record<IconManifestCategory, { found: number; total: number }>>;
  missing: { category: IconManifestCategory; slug: string; name: string; path: string }[];
}

/** Which of the icons that the app shows are in `root`. */
export async function measureCoverage(root: string): Promise<IconCoverage> {
  const present = await inBatches(WANTED, async ({ iconPath }) => (await readIcon(root, iconPath, 16)) !== null);
  const coverage: IconCoverage = { found: 0, total: WANTED.length, byCategory: {}, missing: [] };
  WANTED.forEach(({ category, slug, name, iconPath }, index) => {
    const counts = (coverage.byCategory[category] ??= { found: 0, total: 0 });
    counts.total += 1;
    if (present[index]) {
      counts.found += 1;
      coverage.found += 1;
    } else {
      coverage.missing.push({ category, slug, name, path: iconPath });
    }
  });
  return coverage;
}

// ---------------------------------------------------------------------------
// Managed folder
// ---------------------------------------------------------------------------

/** One run of `rbd assets import`. */
export interface AssetsOrigin {
  importedAt: string;
  /** The folder or file the icons were copied from. */
  source: string;
  kind: IconPackPlan['kind'];
  /** If the source was a Git checkout. */
  commit: string | null;
  catalogVersion: string;
}

export interface AssetsFile {
  /** Index in `imports`. */
  import: number;
  /** The file in the source. Unknown for icons imported before version 2. */
  from?: string;
  /** A portrait in place of a Killer's square icon. A later import with either replaces it. */
  standIn?: true;
}

/** Version 1 was of a single import, with its fields at the top and `files` as a list. It is still read. */
export interface AssetsRecord {
  format: typeof RECORD_FORMAT;
  version: 2;
  imports: AssetsOrigin[];
  /** By path relative to the managed folder. */
  files: Record<string, AssetsFile>;
}

/** Where `rbd assets import` keeps the icons. */
export function managedAssetsDir(env: Env = process.env, platform: NodeJS.Platform = process.platform): string {
  const home = env.HOME || homedir();
  const absolute = (path: string | undefined): string | undefined => (path && isAbsolute(path) ? path : undefined);
  const data =
    platform === 'win32'
      ? (absolute(env.LOCALAPPDATA) ?? join(homedir(), 'AppData', 'Local'))
      : platform === 'darwin'
        ? join(home, 'Library', 'Application Support')
        : (absolute(env.XDG_DATA_HOME) ?? join(home, '.local', 'share'));
  return join(data, 'ready-by-daylight', 'game-icons');
}

/** Paths the import could have written, so that an edited record cannot name files elsewhere. */
const isManagedPath = (path: unknown): path is string =>
  typeof path === 'string' && /^[a-z0-9_]+(?:\/[a-z0-9_]+)+\.webp$/i.test(path);

async function lstatOrNull(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (hasCode(error, 'ENOENT', 'ENOTDIR')) return null;
    throw error;
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function parseRecord(json: unknown): AssetsRecord | null {
  if (!isObject(json) || json.format !== RECORD_FORMAT) return null;
  const { version, files } = json;
  const isOrigin = (value: unknown): value is Record<string, unknown> & { importedAt: string; source: string } =>
    isObject(value) && typeof value.importedAt === 'string' && typeof value.source === 'string';
  const toOrigin = (value: { importedAt: string; source: string } & Record<string, unknown>): AssetsOrigin => ({
    importedAt: value.importedAt,
    source: value.source,
    kind: value.kind === 'icon-pack' ? 'icon-pack' : 'dbd-assets',
    commit: typeof value.commit === 'string' ? value.commit : null,
    catalogVersion: typeof value.catalogVersion === 'string' ? value.catalogVersion : '',
  });

  if (version === 1) {
    if (!isOrigin(json) || !Array.isArray(files) || !files.every(isManagedPath)) return null;
    return {
      format: RECORD_FORMAT,
      version: 2,
      imports: [toOrigin(json)],
      files: Object.fromEntries(files.map((path) => [path, { import: 0 }])),
    };
  }
  const { imports } = json;
  if (version !== 2 || !Array.isArray(imports) || !imports.every(isOrigin) || !isObject(files)) return null;
  const entries = Object.entries(files);
  const isFile = (file: unknown): file is AssetsFile =>
    isObject(file) && Number.isInteger(file.import) && imports[file.import as number] !== undefined;
  if (!entries.every(([path, file]) => isManagedPath(path) && isFile(file))) return null;
  return {
    format: RECORD_FORMAT,
    version: 2,
    imports: imports.map(toOrigin),
    files: files as Record<string, AssetsFile>,
  };
}

/** Null when nothing was imported. Throws when the folder is there but is not one that rbd manages. */
export async function readAssetsRecord(dir: string): Promise<AssetsRecord | null> {
  const info = await lstatOrNull(dir);
  if (!info) return null;
  if (!info.isDirectory()) throw new Error(`${dir} is not a folder that rbd created (it is a link or a file)`);
  if ((await readdir(dir)).length === 0) return null;
  const bytes = await readRegularFile(join(dir, RECORD_FILE));
  let record: AssetsRecord | null = null;
  try {
    record = bytes && parseRecord(JSON.parse(Buffer.from(bytes).toString('utf8')));
  } catch {
    // Reported below.
  }
  if (!record) {
    throw new Error(`${dir} has no valid ${RECORD_FILE}, so rbd leaves its files alone. Move the folder away to continue`);
  }
  return record;
}

/** Files and links in `dir` that the import did not create, as relative paths. */
async function findForeignFiles(dir: string, record: AssetsRecord): Promise<string[]> {
  const own = new Set([RECORD_FILE, ...Object.keys(record.files)]);
  const foreign: string[] = [];
  const visit = async (folder: string, prefix: string): Promise<void> => {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const path = prefix + entry.name;
      if (entry.isDirectory()) await visit(join(folder, entry.name), `${path}/`);
      else if (!entry.isFile() || !own.has(path)) foreign.push(path);
    }
  };
  await visit(dir, '');
  return foreign.sort();
}

/** Deletes what the record lists and the folders that leaves empty. Never goes through a link. */
async function deleteManagedFiles(dir: string, record: AssetsRecord): Promise<{ removed: number; kept: string[] }> {
  const root = await realpath(dir);
  const folders = new Set<string>();
  let removed = 0;
  for (const path of Object.keys(record.files)) {
    const target = join(root, ...path.split('/'));
    const parent = dirname(target);
    const realParent = await realpath(parent).catch(() => null);
    if (realParent !== parent) continue;
    for (let folder = parent; folder !== root; folder = dirname(folder)) folders.add(folder);
    if (!(await lstatOrNull(target))?.isFile()) continue;
    await unlink(target);
    removed += 1;
  }
  const deepestFirst = [...folders].sort((a, b) => b.split(sep).length - a.split(sep).length);
  for (const folder of deepestFirst) await removeIfEmpty(folder);
  const kept = await findForeignFiles(root, record);
  // Last, so that an interrupted removal can be repeated.
  await rm(join(root, RECORD_FILE), { force: true });
  await removeIfEmpty(dir);
  return { removed, kept };
}

async function removeIfEmpty(folder: string): Promise<void> {
  try {
    await rmdir(folder);
  } catch (error) {
    if (!hasCode(error, 'ENOTEMPTY', 'EEXIST', 'ENOENT')) throw error;
  }
}

/** Null when nothing was imported. `kept` are files that rbd did not create. */
export async function removeImportedAssets(dir = managedAssetsDir()): Promise<{ removed: number; kept: string[] } | null> {
  const record = await readAssetsRecord(dir);
  return record && (await deleteManagedFiles(dir, record));
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

/** The checkout's own commit, if it is a Git checkout and not merely a folder inside another one. */
async function checkoutCommit(checkout: string): Promise<string | null> {
  try {
    const { stdout } = await run('git', ['-C', checkout, 'rev-parse', '--show-toplevel', 'HEAD']);
    const [top, commit] = stdout.trim().split('\n');
    return top && commit && (await realpath(top)) === checkout ? commit : null;
  } catch {
    return null;
  }
}

export interface ImportOptions {
  dir?: string;
  format?: ImportFormat;
  /** Drops the icons of earlier imports. Otherwise they stay unless this one has the same icon. */
  replace?: boolean;
  /** Reads and converts everything, and writes nothing. */
  dryRun?: boolean;
}

export interface ImportResult extends Pick<
  IconPackPlan,
  'source' | 'kind' | 'conflicts' | 'superseded' | 'ambiguous' | 'unrecognized' | 'rejected'
> {
  dir: string;
  dryRun: boolean;
  /** Icons by what the import does to the managed folder, as paths in it. */
  added: string[];
  overwritten: string[];
  /** Already there with the same content. */
  unchanged: string[];
  /** Icons that only a portrait could stand in for, and that an earlier import has. */
  kept: string[];
  /** Only with `replace`. */
  removed: string[];
  /** All icons in the folder afterwards. */
  total: number;
  /** Null for a dry run. */
  coverage: IconCoverage | null;
}

/** Copies the icons of a local icon pack: a folder or a single image. Uses no network and never changes the source. */
export async function importAssets(source: string, options: ImportOptions = {}): Promise<ImportResult> {
  const { dir = managedAssetsDir(), format = 'auto', replace = false, dryRun = false } = options;
  if (/^[a-z][a-z0-9+.-]+:\/\//i.test(source) || source.startsWith('git@')) {
    throw new Error('rbd does not download images. Download the icon pack yourself and pass its folder');
  }
  const plan = await planIconPack(source, format);
  const realDir = await realpath(dir).catch(() => dir);
  if (relativeInside(realDir, plan.path) !== null || relativeInside(plan.path, realDir) !== null) {
    throw new Error(`${plan.source} and the folder of the imported icons, ${dir}, must not contain each other`);
  }

  // Checked before the slow part. Nothing is replaced that rbd did not write.
  const previous = await readAssetsRecord(dir);
  if (previous) {
    const foreign = await findForeignFiles(dir, previous);
    if (foreign.length > 0) {
      throw new Error(`${dir} contains files that rbd did not create. Move them away first: ${foreign.slice(0, 5).join(', ')}`);
    }
  }

  const { conflicts, superseded, ambiguous, unrecognized, rejected } = plan;
  if (!dryRun && conflicts.length > 0) throw new IconConflictError(plan.source, conflicts);
  if (!dryRun && plan.icons.length === 0) {
    throw new Error(`${plan.source} has no image that this version of rbd knows. See why with --dry-run`);
  }
  await requireConverter(plan);

  const result: ImportResult = {
    source: plan.source,
    kind: plan.kind,
    dir,
    dryRun,
    conflicts,
    superseded,
    ambiguous,
    unrecognized,
    rejected,
    added: [],
    overwritten: [],
    unchanged: [],
    kept: [],
    removed: [],
    total: 0,
    coverage: null,
  };
  const files: AssetsRecord['files'] = {};
  const current: AssetsOrigin = {
    importedAt: new Date().toISOString(),
    source: plan.source,
    kind: plan.kind,
    commit: await checkoutCommit(plan.root),
    catalogVersion: MANIFEST.catalogVersion,
  };
  const imports = [...(replace ? [] : (previous?.imports ?? [])), current];

  /** `staging` is null for a dry run. */
  const fill = async (staging: string | null): Promise<void> => {
    const write = async (path: string, bytes: Uint8Array): Promise<void> => {
      if (staging === null) return;
      const target = join(staging, ...path.split('/'));
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes, { flag: 'wx' });
    };
    await inBatches(plan.icons, async (icon) => {
      const path = icon.entry.iconPath;
      const before = previous?.files[path] && (await readIcon(dir, path));
      if (before && !replace && icon.standIn && !previous!.files[path]!.standIn) {
        result.kept.push(path);
        return;
      }
      let bytes: Uint8Array;
      try {
        bytes = await renderIcon(plan, icon);
      } catch {
        rejected.push({ file: icon.from, reason: 'cannot be decoded' });
        return;
      }
      await write(path, bytes);
      files[path] = { import: imports.length - 1, from: icon.from, ...(icon.standIn && { standIn: true }) };
      (before ? (Buffer.compare(before, bytes) === 0 ? result.unchanged : result.overwritten) : result.added).push(path);
    });
    await inBatches(Object.keys(previous?.files ?? {}), async (path) => {
      if (Object.hasOwn(files, path)) return;
      const bytes = await readRegularFile(join(dir, ...path.split('/')));
      if (!bytes) return;
      if (replace) {
        result.removed.push(path);
        return;
      }
      await write(path, bytes);
      files[path] = previous!.files[path]!;
    });
    for (const list of [result.added, result.overwritten, result.unchanged, result.kept, result.removed]) list.sort();
    rejected.sort((a, b) => (a.file < b.file ? -1 : 1));
    result.total = Object.keys(files).length;
  };

  if (dryRun) {
    await fill(null);
    return result;
  }

  const parent = dirname(dir);
  await mkdir(parent, { recursive: true });
  const staging = await mkdtemp(join(parent, '.game-icons-import-'));
  try {
    await fill(staging);
    if (!Object.values(files).some((file) => file.import === imports.length - 1) && result.kept.length === 0) {
      throw new Error(`${plan.source} has no usable image`);
    }
    await writeFile(join(staging, RECORD_FILE), `${JSON.stringify(compactRecord(imports, files), null, 2)}\n`);
    result.coverage = await measureCoverage(staging);
    // What was read above must still be what gets replaced.
    if (JSON.stringify(await readAssetsRecord(dir)) !== JSON.stringify(previous)) {
      throw new Error('Another import finished in the meantime. Run this one again');
    }
    await replaceManagedFolder(dir, staging, previous);
    return result;
  } finally {
    // Ours alone: made above under a random name. Gone already after a successful import.
    await rm(staging, { recursive: true, force: true });
  }
}

/** Leaves out imports that no file is from any more. */
function compactRecord(imports: AssetsOrigin[], files: AssetsRecord['files']): AssetsRecord {
  const used = [...new Set(Object.values(files).map((file) => file.import))].sort((a, b) => a - b);
  return {
    format: RECORD_FORMAT,
    version: 2,
    imports: used.map((index) => imports[index]!),
    files: Object.fromEntries(
      Object.keys(files)
        .sort()
        .map((path) => [path, { ...files[path]!, import: used.indexOf(files[path]!.import) }]),
    ),
  };
}

/** Thrown before anything is written. */
export class IconConflictError extends Error {
  constructor(
    source: string,
    readonly conflicts: IconPackPlan['conflicts'],
  ) {
    super(
      [
        `${source} has different pictures for the same icon. Nothing was imported. Remove all but one of each, or import a subfolder:`,
        ...conflicts.map(({ path, files }) => `  ${path}\n${files.map((file) => `    ${file}`).join('\n')}`),
      ].join('\n'),
    );
  }
}

/** Moves the finished import into place, and the previous one back if that fails. */
async function replaceManagedFolder(dir: string, staging: string, previous: AssetsRecord | null): Promise<void> {
  if (!previous) {
    // Only ever an empty folder: `readAssetsRecord` refuses others.
    await removeIfEmpty(dir);
    await rename(staging, dir);
    return;
  }
  const old = `${staging}-old`;
  await rename(dir, old);
  try {
    await rename(staging, dir);
  } catch (error) {
    await rename(old, dir);
    throw error;
  }
  await deleteManagedFiles(old, previous);
}

// ---------------------------------------------------------------------------
// Choosing the folder
// ---------------------------------------------------------------------------

export interface AssetSource {
  kind: 'flag' | 'env' | 'managed';
  dir: string;
}

/** Fails with the reason, since a folder that someone named must not silently show nothing. */
async function requireIconFolder(path: string, name: string): Promise<string> {
  const dir = resolve(path);
  const fail = (reason: string): never => {
    throw new Error(`${name}: ${dir} ${reason}`);
  };
  const info = await stat(dir).catch(() => null);
  if (!info) return fail('does not exist');
  if (!info.isDirectory()) return fail('is not a folder');
  const hits = await inBatches(MANIFEST.entries, async ({ iconPath }) => (await readIcon(dir, iconPath, 16)) !== null);
  if (hits.includes(true)) return dir;
  return fail(
    `has no icon in the layout of the imported ones (such as perks/killer/<slug>.webp). Import icon packs first: rbd assets import ${path}`,
  );
}

/**
 * The one folder icons come from: `--assets-dir`, then `RBD_ASSETS_DIR`, then the imported ones.
 * Folders are never combined: what the chosen one lacks is shown as an emblem.
 */
export async function resolveAssetSource(
  flag?: string,
  env: Env = process.env,
  /** Nobody asked for the imported icons in this command, so a problem with them does not stop it. */
  warn: (message: string) => void = () => {},
): Promise<AssetSource | null> {
  if (flag !== undefined) {
    if (flag === '') throw new Error('--assets-dir needs a folder');
    return { kind: 'flag', dir: await requireIconFolder(flag, '--assets-dir') };
  }
  if (env.RBD_ASSETS_DIR) return { kind: 'env', dir: await requireIconFolder(env.RBD_ASSETS_DIR, 'RBD_ASSETS_DIR') };
  const dir = managedAssetsDir(env);
  try {
    return (await readAssetsRecord(dir)) ? { kind: 'managed', dir } : null;
  } catch (error) {
    warn((error as Error).message);
    return null;
  }
}
