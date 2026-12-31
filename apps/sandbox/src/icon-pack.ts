import { createHash } from 'node:crypto';
import { readdir, realpath, stat } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';
import { buildIconManifest, getCatalog, type IconManifestCategory, type IconManifestEntry } from '@rbd/catalog';
import {
  createIconMatcher,
  ICON_STANDING,
  type IconMatcher,
  type IconPackFormat,
  type IconStanding,
  planDbdAssetCopy,
  renderDbdAsset,
} from '@rbd/catalog/assets';
import { imageProblem, imageType, inBatches, readRegularFile } from './icon-files.js';
import { relativeInside } from './workspace.js';

/*
 * Finds the icons in a folder or file on the user's machine. Changes nothing, uses no network and
 * follows no links. Most packs are read by their file names alone (`@rbd/catalog/assets`). One layout
 * has an adapter of its own: a checkout of shenapse/dbd-assets, whose files need its metadata to be
 * found, and its pictures some processing. Other packs are taken as they are.
 */

export const IMPORT_FORMATS = ['auto', 'game', 'rbd', 'dbd-assets'] as const;
export type ImportFormat = (typeof IMPORT_FORMATS)[number];

const DBD_ASSETS_FILES = ['images', 'data/entities/perks-killer.json', 'data/entities/perks-survivor.json'];

/** Far more than any pack has. Stops at once if somebody passes their whole disk. */
const MAX_ENTRIES = 50_000;
const MAX_DEPTH = 24;
/** Bounds the memory that decoding one PNG takes. */
const MAX_PIXELS = 64_000_000;

export interface PlannedIcon {
  entry: IconManifestEntry;
  file: string;
  /** `file` relative to the pack, with `/`. */
  from: string;
  /** A Killer's portrait where the pack has no square icon. */
  standIn: boolean;
}

export interface IconConflict {
  category: IconManifestCategory;
  name: string;
  path: string;
  files: string[];
}

export interface IconPackPlan {
  /** As the user gave it, but absolute. */
  source: string;
  /** The same without links. */
  path: string;
  /** The folder: `path`, or the one that the single image is in. */
  root: string;
  kind: 'icon-pack' | 'dbd-assets';
  icons: PlannedIcon[];
  /** Different pictures for one icon, with nothing to tell which is meant. */
  conflicts: IconConflict[];
  /** Files that a better one of the same pack replaces, such as one with an earlier name of the perk. */
  superseded: { file: string; path: string; usedInstead: string }[];
  ambiguous: { file: string; candidates: string[] }[];
  unrecognized: { file: string; reason: string }[];
  rejected: { file: string; reason: string }[];
}

export async function planIconPack(source: string, format: ImportFormat = 'auto'): Promise<IconPackPlan> {
  const requested = resolve(source);
  const real = await realpath(requested).catch(() => null);
  const info = real && (await stat(real).catch(() => null));
  if (!real || !info) throw new Error(`${requested} does not exist`);
  if (!info.isDirectory() && !/\.(?:png|webp)$/i.test(real)) {
    throw new Error(`${requested} is neither a folder nor a PNG or WebP image. Unpack an archive first`);
  }

  if (info.isDirectory() && (format === 'dbd-assets' || format === 'auto')) {
    const missing = await firstMissing(real, DBD_ASSETS_FILES);
    if (missing === undefined) return planDbdAssets(requested, real);
    if (format === 'dbd-assets') throw new Error(`${requested} is not a checkout of dbd-assets: ${missing} is missing`);
  } else if (format === 'dbd-assets') {
    throw new Error(`${requested} is not a checkout of dbd-assets, which is a folder`);
  }
  return planByName(requested, real, info.isDirectory(), format === 'auto' ? ['game', 'rbd'] : [format as IconPackFormat]);
}

async function firstMissing(root: string, paths: readonly string[]): Promise<string | undefined> {
  for (const path of paths) if (!(await stat(join(root, path)).catch(() => null))) return path;
  return undefined;
}

// ---------------------------------------------------------------------------
// Packs read by file name
// ---------------------------------------------------------------------------

let matcher: IconMatcher | undefined;

interface Candidate {
  file: string;
  from: string;
  standing: IconStanding;
}

async function planByName(
  source: string,
  real: string,
  isFolder: boolean,
  formats: readonly IconPackFormat[],
): Promise<IconPackPlan> {
  matcher ??= createIconMatcher(getCatalog());
  const root = isFolder ? real : dirname(real);
  const plan: IconPackPlan = {
    source,
    path: real,
    root,
    kind: 'icon-pack',
    icons: [],
    conflicts: [],
    superseded: [],
    ambiguous: [],
    unrecognized: [],
    rejected: [],
  };
  const files = isFolder ? await listImages(root, plan.rejected) : [basename(real)];
  // So that `rbd assets import ./perks` or `./perks/dead_hard.png` works as with the folder above it.
  const above = resolve(isFolder ? source : dirname(source)).split(sep).filter(Boolean).slice(-2);
  const pathOf = (file: string): string => [...above, file].join('/');
  const withChapters = new Set(files.flatMap((file) => /^(.*\/itemaddons)\/[^/]+\//i.exec(pathOf(file))?.[1] ?? []));

  const byIcon = new Map<IconManifestEntry, Candidate[]>();
  await inBatches(files, async (from) => {
    const path = pathOf(from);
    const match = matcher!(path, formats, { hasChapterFolders: withChapters.has(dirname(path)) });
    if (match.kind === 'unknown') plan.unrecognized.push({ file: from, reason: 'not named like an icon' });
    else if (match.kind === 'not-in-catalog') plan.unrecognized.push({ file: from, reason: 'not in the catalog' });
    else if (match.kind === 'ambiguous') {
      plan.ambiguous.push({ file: from, candidates: match.candidates.map(({ iconPath }) => iconPath) });
    } else {
      const file = join(root, ...from.split('/'));
      const problem = imageProblem(await readRegularFile(file), extname(file));
      if (problem) plan.rejected.push({ file: from, reason: problem });
      else {
        for (const { entry, standing } of match.targets) {
          const candidates = byIcon.get(entry);
          if (candidates) candidates.push({ file, from, standing });
          else byIcon.set(entry, [{ file, from, standing }]);
        }
      }
    }
  });

  for (const [entry, all] of byIcon) {
    all.sort((a, b) => a.standing - b.standing || compare(a.from, b.from));
    const [chosen] = all as [Candidate, ...Candidate[]];
    const best = all.filter(({ standing }) => standing === chosen.standing);
    const standIn = chosen.standing >= ICON_STANDING.standIn;
    if (best.length > 1 && new Set(await Promise.all(best.map(({ file }) => hashFile(file)))).size > 1) {
      // The conflict between the portraits themselves is reported already.
      if (!standIn) {
        const { category, name, iconPath } = entry;
        plan.conflicts.push({ category, name, path: iconPath, files: best.map(({ from }) => from) });
      }
      continue;
    }
    plan.icons.push({ entry, file: chosen.file, from: chosen.from, standIn });
    for (const { from, standing } of all) {
      // That a portrait does not stand in for an icon the pack has is nothing to report.
      if (standing > chosen.standing && (standIn || standing < ICON_STANDING.standIn)) {
        plan.superseded.push({ file: from, path: entry.iconPath, usedInstead: chosen.from });
      }
    }
  }
  return sorted(plan);
}

/** Images below `root`, relative to it. Links are reported instead of followed. */
async function listImages(root: string, rejected: IconPackPlan['rejected']): Promise<string[]> {
  const files: string[] = [];
  let seen = 0;
  const visit = async (folder: string, prefix: string, depth: number): Promise<void> => {
    if (depth > MAX_DEPTH) throw new Error(`${folder} is nested too deeply for an icon pack`);
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (++seen > MAX_ENTRIES) throw new Error(`${root} has more than ${MAX_ENTRIES} files, too many for an icon pack`);
      if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === '__MACOSX') continue;
      const path = prefix + entry.name;
      if (entry.isSymbolicLink()) rejected.push({ file: path, reason: 'is a link' });
      else if (entry.isDirectory()) await visit(join(folder, entry.name), `${path}/`, depth + 1);
      else if (/\.(?:png|webp)$/i.test(entry.name)) {
        if (entry.isFile()) files.push(path);
        else rejected.push({ file: path, reason: 'is not a regular file' });
      }
    }
  };
  await visit(root, '', 0);
  return files;
}

const hashFile = async (file: string): Promise<string> =>
  createHash('sha256').update((await readRegularFile(file)) ?? '').digest('hex');

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function sorted(plan: IconPackPlan): IconPackPlan {
  plan.icons.sort((a, b) => compare(a.entry.iconPath, b.entry.iconPath));
  plan.conflicts.sort((a, b) => compare(a.path, b.path));
  for (const list of [plan.superseded, plan.ambiguous, plan.unrecognized, plan.rejected]) {
    list.sort((a, b) => compare(a.file, b.file));
  }
  return plan;
}

// ---------------------------------------------------------------------------
// Checkouts of shenapse/dbd-assets
// ---------------------------------------------------------------------------

async function planDbdAssets(source: string, root: string): Promise<IconPackPlan> {
  const images = await realpath(join(root, 'images'));
  const { found } = await planDbdAssetCopy(root, buildIconManifest().entries, getCatalog());
  const plan: IconPackPlan = {
    source,
    path: root,
    root,
    kind: 'dbd-assets',
    icons: [],
    conflicts: [],
    superseded: [],
    ambiguous: [],
    unrecognized: [],
    rejected: [],
  };
  await inBatches(found, async ({ entry, source: file }) => {
    const from = file.slice(root.length + 1).split(sep).join('/');
    const real = await realpath(file).catch(() => null);
    const reason =
      !real || relativeInside(images, real) === null || relativeInside(root, images) === null
        ? 'is a link out of the checkout'
        : imageProblem(await readRegularFile(real), extname(file));
    if (!real || reason) plan.rejected.push({ file: from, reason: reason ?? 'cannot be read' });
    else plan.icons.push({ entry, file: real, from, standIn: false });
  });
  return sorted(plan);
}

// ---------------------------------------------------------------------------
// Images
// ---------------------------------------------------------------------------

const isProcessed = (plan: IconPackPlan, { entry }: PlannedIcon): boolean =>
  plan.kind === 'dbd-assets' && entry.category === 'killer_portrait';

/** WebP files are copied and need no converter. */
export async function requireConverter(plan: IconPackPlan): Promise<void> {
  if (!plan.icons.some((icon) => /\.png$/i.test(icon.file) || isProcessed(plan, icon))) return;
  await import('sharp').catch(() => {
    throw new Error(
      'The image converter "sharp", which PNG files need, is not installed or does not support this system. Reinstall with: npm install -g --include=optional @ready-by-daylight/cli',
    );
  });
}

/** The WebP image to store. Throws if the file cannot be decoded. */
export async function renderIcon(plan: IconPackPlan, icon: PlannedIcon): Promise<Uint8Array> {
  const bytes = await readRegularFile(icon.file);
  // Again, as the file may have changed since the plan was made.
  const problem = imageProblem(bytes, extname(icon.file));
  if (!bytes || problem) throw new Error(problem ?? 'cannot be read');
  const isPng = imageType(bytes) === 'png';
  if (plan.kind === 'dbd-assets') return renderDbdAsset(bytes, { isPng, category: icon.entry.category });
  if (!isPng) return bytes;
  const { default: sharp } = await import('sharp');
  // `exact` keeps the colors of transparent pixels as well.
  return sharp(bytes, { limitInputPixels: MAX_PIXELS }).webp({ lossless: true, exact: true }).toBuffer();
}
