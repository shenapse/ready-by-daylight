import fs from 'node:fs/promises';
import path from 'node:path';
import sharp, { type Sharp } from 'sharp';
import type { IconManifestEntry } from '../manifest.js';
import type { GameCatalog } from '../types.js';

/**
 * Maps catalog entries to files in a checkout of https://github.com/shenapse/dbd-assets.
 * That repository names files after the English display name (see its `docs/naming.md`).
 */

/** Entities whose name or slug is spelled differently there. Keys are `<category>:<catalog slug>`. */
const ASSET_SLUG_OVERRIDES: Record<string, string> = {
  'perk:hex_blood_favour': 'hex-blood-favor',
  'perk:barbecue_and_chili': 'barbecue-chili',
  'perk:hex_haunted_ground': 'hex-haunted-grounds',
  'perk:knock_out': 'knockout',
};

/** Current perk slug -> slug its image is still filed under, per role. */
export type RenamedPerks = Record<'killer' | 'survivor', Record<string, string>>;

export function toAssetSlug(name: string): string {
  return name
    .replace(/[™®©]/g, '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

const kebab = (slug: string): string => slug.replace(/_/g, '-');

/** Survivor and map pictures and event-only entities are not used as icons. */
export function needsDbdAsset(entry: IconManifestEntry, catalog: GameCatalog): boolean {
  switch (entry.category) {
    case 'survivor':
    case 'map':
      return false;
    case 'item':
      return catalog.items[entry.slug]!.rarity !== 'event';
    case 'item_addon':
      return catalog.itemAddons[entry.slug]!.rarity !== 'event';
    case 'power_addon':
      return catalog.powerAddons[entry.slug]!.rarity !== 'event';
    case 'offering':
      return catalog.offerings[entry.slug]!.rarity !== 'event';
    default:
      return true;
  }
}

/**
 * Paths to try in order, relative to the checkout's `images/` directory.
 * Some items, add-ons and offerings have a PNG with the same basename instead.
 */
export function dbdAssetCandidates(
  entry: IconManifestEntry,
  catalog: GameCatalog,
  renamed: RenamedPerks = { killer: {}, survivor: {} },
): string[] {
  const override = ASSET_SLUG_OVERRIDES[`${entry.category}:${entry.slug}`];
  const slugs = override ? [override] : [...new Set([toAssetSlug(entry.name), kebab(entry.slug)])];

  return slugs.flatMap((slug) => {
    switch (entry.category) {
      case 'killer':
        return [`killers/icon/${slug}.webp`];
      case 'killer_portrait':
        return [`killers/portrait/${slug}.webp`];
      case 'perk': {
        const role = catalog.perks[entry.slug]!.role;
        return [`perks/${role}/${renamed[role][slug] ?? slug}.webp`];
      }
      case 'item': {
        const type = kebab(catalog.items[entry.slug]!.itemType);
        return [slug === type ? `items/${type}/icon.webp` : `items/${type}/variants/${slug}.webp`];
      }
      case 'item_addon':
        return [`items/${kebab(catalog.itemAddons[entry.slug]!.itemType)}/addons/${slug}.webp`];
      case 'power_addon':
        return [`powers/${kebab(catalog.powerAddons[entry.slug]!.killerSlug)}/addons/${slug}.webp`];
      case 'offering':
        return [`offerings/${slug}.webp`];
      default:
        return [];
    }
  });
}

async function readRenamedPerks(checkout: string): Promise<RenamedPerks> {
  const read = async (role: 'killer' | 'survivor'): Promise<Record<string, string>> => {
    const file = path.join(checkout, 'data/entities', `perks-${role}.json`);
    const perks = JSON.parse(await fs.readFile(file, 'utf8')) as Record<
      string,
      { renamed_from?: { slug: string } }
    >;
    return Object.fromEntries(
      Object.entries(perks).flatMap(([slug, perk]) =>
        perk.renamed_from ? [[slug, perk.renamed_from.slug]] : [],
      ),
    );
  };
  return { killer: await read('killer'), survivor: await read('survivor') };
}

export interface DbdAssetPlan {
  found: { entry: IconManifestEntry; source: string }[];
  missing: IconManifestEntry[];
}

/** The PNG icons are flattened onto this gray (see `docs/item-offering-sources.json` there). */
const PNG_BACKGROUND = 0x10;
const PNG_BACKGROUND_TOLERANCE = 3;

/** Makes the background around the icon's frame transparent, starting from the image's edges. */
async function cutOutPngIcon(source: string): Promise<Sharp> {
  const { data, info } = await sharp(source)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width, height } = info;

  const stack: number[] = [];
  for (let x = 0; x < width; x += 1) stack.push(x, (height - 1) * width + x);
  for (let y = 0; y < height; y += 1) stack.push(y * width, y * width + width - 1);

  while (stack.length > 0) {
    const pixel = stack.pop()!;
    const offset = pixel * 4;
    const isBackground =
      data[offset + 3] !== 0 &&
      [0, 1, 2].every(
        (c) => Math.abs(data[offset + c]! - PNG_BACKGROUND) <= PNG_BACKGROUND_TOLERANCE,
      );
    if (!isBackground) continue;
    data[offset + 3] = 0;
    const x = pixel % width;
    if (x > 0) stack.push(pixel - 1);
    if (x < width - 1) stack.push(pixel + 1);
    if (pixel >= width) stack.push(pixel - width);
    if (pixel < width * (height - 1)) stack.push(pixel + width);
  }
  return sharp(data, { raw: { width, height, channels: 4 } });
}

/** Pixels at most this opaque count as the empty margin around a portrait. */
const PORTRAIT_MARGIN_ALPHA = 8;

/**
 * Crops the transparent margins of a portrait. Build Sheets scale portraits to a column's width and
 * draw them from the top, so a figure set low in its picture (such as The Good Guy) would be cut off.
 */
async function trimPortrait(source: string): Promise<Sharp> {
  const { data, info } = await sharp(source).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  let top = height;
  let bottom = -1;
  let left = width;
  let right = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (data[(y * width + x) * 4 + 3]! <= PORTRAIT_MARGIN_ALPHA) continue;
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      left = Math.min(left, x);
      right = Math.max(right, x);
    }
  }
  const image = sharp(data, { raw: { width, height, channels: 4 } });
  return bottom < 0
    ? image
    : image.extract({ left, top, width: right - left + 1, height: bottom - top + 1 });
}

/**
 * Catalog icon paths are always WebP, so PNG sources are cut out and converted losslessly.
 * Portraits lose their transparent margins.
 */
export async function copyDbdAsset(
  source: string,
  target: string,
  category?: IconManifestEntry['category'],
): Promise<void> {
  await fs.mkdir(path.dirname(target), { recursive: true });
  if (category === 'killer_portrait') {
    await (await trimPortrait(source)).webp({ quality: 90, alphaQuality: 100 }).toFile(target);
  } else if (path.extname(source) === '.png') {
    await (await cutOutPngIcon(source)).webp({ lossless: true }).toFile(target);
  } else {
    await fs.copyFile(source, target);
  }
}

export async function planDbdAssetCopy(
  checkout: string,
  entries: IconManifestEntry[],
  catalog: GameCatalog,
): Promise<DbdAssetPlan> {
  const renamed = await readRenamedPerks(checkout);
  const plan: DbdAssetPlan = { found: [], missing: [] };

  for (const entry of entries) {
    if (!needsDbdAsset(entry, catalog)) continue;
    let source: string | undefined;
    const candidates = dbdAssetCandidates(entry, catalog, renamed).flatMap((webp) => [
      webp,
      webp.replace(/\.webp$/, '.png'),
    ]);
    for (const candidate of candidates) {
      const file = path.join(checkout, 'images', candidate);
      const isFile = await fs.stat(file).then((s) => s.isFile(), () => false);
      if (isFile) {
        source = file;
        break;
      }
    }
    if (source) plan.found.push({ entry, source });
    else plan.missing.push(entry);
  }
  return plan;
}
