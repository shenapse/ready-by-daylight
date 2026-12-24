import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  ChapterEntity,
  KillerEntity,
  MapEntity,
  PerkEntity,
  PowerAddonEntity,
  Rarity,
} from '../types.js';
import { CHAPTERS } from '../data/chapters.js';
import { KILLERS } from '../data/killers.js';
import { MAPS } from '../data/maps.js';
import { PERKS } from '../data/perks.js';
import { POWER_ADDONS } from '../data/power-addons.js';
import { SURVIVORS } from '../data/survivors.js';
import { openDbdAssets, removeDbdAssets, type DbdAssetsCheckout } from './dbd-assets-source.js';
import { toAssetSlug } from './dbd-assets.js';
import {
  buildPerkFormerNames,
  buildPerkNames,
  PERK_FORMER_NAMES_FILE,
  PERK_NAMES_FILE,
  type PerkNames,
} from './perk-names-sync.js';
import { LOCALE_DICTIONARIES } from '../locales/index.js';

/**
 * Adds game data from https://github.com/shenapse/dbd-assets that the hand-written catalog does not
 * have yet, up to the catalog's date. Names come from that repository, in every language it has.
 * The result is `data/dbd-assets.generated.json`, which the catalog merges in. The names and aliases
 * of perks are recorded in `data/perk-names.json`, which is only ever added to, and their former names
 * by language in `data/perk-former-names.json`.
 */

export const GENERATED_FILE = fileURLToPath(new URL('../../data/dbd-assets.generated.json', import.meta.url));

export interface GeneratedData {
  source: { repository: string; commit: string; until: string };
  chapters: ChapterEntity[];
  killers: KillerEntity[];
  perks: PerkEntity[];
  powerAddons: PowerAddonEntity[];
  maps: MapEntity[];
}

/** dbd-assets chapter slugs the hand-written catalog spells differently. */
const CHAPTER_ALIASES: Record<string, string> = {
  'the-last-breath-chapter': 'chapter_1',
  'the-halloween-chapter': 'chapter_2',
};

/**
 * dbd-assets does not say which chapter a map came with, so the maps to add are listed here, with the
 * chapter of the realm's first map for Dead Sands. Other maps it has are not added until someone
 * confirms their chapter.
 */
const MAPS_TO_ADD: Record<string, string> = {
  'coal-tower-2': 'base-game',
  'dead-sands': 'portrait-of-a-murder',
};

/** dbd-assets realm slug -> the catalog's realm slug, where it is not just the underscored form. */
const REALM_SLUGS: Record<string, string> = { 'the-macmillan-estate': 'macmillan_estate' };

/** dbd-assets rarity numbers, in the order the game shows them. */
const RARITIES: Rarity[] = ['common', 'uncommon', 'rare', 'very_rare', 'ultra_rare'];

const snake = (slug: string): string => slug.replace(/-/g, '_');

type Names = Record<string, string>;
type Json = Record<string, any>;

export async function buildGeneratedData(checkout: DbdAssetsCheckout, until: string): Promise<GeneratedData> {
  const read = async (file: string): Promise<Json> =>
    JSON.parse(await fs.readFile(path.join(checkout.dir, 'data', file), 'utf8'));
  const locales = (await fs.readdir(path.join(checkout.dir, 'data/i18n'))).sort();

  const i18n: Record<string, Record<string, Json>> = {};
  for (const locale of locales) {
    i18n[locale] = {};
    for (const file of await fs.readdir(path.join(checkout.dir, 'data/i18n', locale))) {
      i18n[locale]![file.replace(/\.json$/, '')] = await read(`i18n/${locale}/${file}`);
    }
  }
  /** English name, then every translation dbd-assets has for it. */
  const namesOf = (section: string, slug: string, en: string): Names => {
    const names: Names = { en };
    for (const locale of locales) {
      const entry = i18n[locale]![section]?.[slug];
      const text = typeof entry === 'string' ? entry : entry?.name;
      if (typeof text === 'string' && text.trim()) names[locale] = text;
    }
    return names;
  };

  const chapterRecords = await read('entities/chapters.json');
  const killerRecords = await read('entities/killers.json');
  const survivorRecords = await read('entities/survivors.json');
  const realmRecords = await read('entities/realms.json');

  // Which hand-written chapter an dbd-assets chapter is, by slug or by name.
  const knownChapter = new Map<string, string>();
  for (const chapter of Object.values(CHAPTERS)) knownChapter.set(toAssetSlug(chapter.names.en!), chapter.slug);
  for (const [assetSlug, slug] of Object.entries(CHAPTER_ALIASES)) knownChapter.set(assetSlug, slug);

  const neededChapters = new Set<string>();
  const chapterFor = (assetChapter: string | undefined): string | undefined => {
    if (!assetChapter) return undefined;
    const record = chapterRecords[assetChapter];
    if (!record || record.release_date > until) return undefined;
    const existing = knownChapter.get(assetChapter);
    if (existing) return existing;
    neededChapters.add(assetChapter);
    return snake(assetChapter);
  };

  // --- Killers ---------------------------------------------------------------------------------
  const killers: KillerEntity[] = [];
  const killerSlugs = new Map<string, string>(); // dbd-assets slug -> catalog slug
  const knownKillers = new Map(Object.values(KILLERS).map((killer) => [toAssetSlug(killer.names.en!), killer.slug]));
  for (const [assetSlug, record] of Object.entries<Json>(killerRecords)) {
    const known = knownKillers.get(assetSlug);
    if (known) {
      killerSlugs.set(assetSlug, known);
      continue;
    }
    const chapterSlug = chapterFor(record.chapter);
    if (!chapterSlug) continue; // Released after the catalog's date
    const slug = snake(assetSlug);
    killerSlugs.set(assetSlug, slug);
    killers.push({
      slug,
      chapterSlug,
      releaseDate: chapterRecords[record.chapter].release_date,
      names: namesOf('killers', assetSlug, record.name),
      powerNames: namesOf('powers', assetSlug, record.power),
      iconKey: `killers/${slug}.webp`,
    });
  }

  // --- Perks -----------------------------------------------------------------------------------
  const perks: PerkEntity[] = [];
  const knownPerks = new Set(
    Object.values(PERKS).map((perk) => `${perk.role}/${toAssetSlug(perk.names.en!)}`),
  );
  const takenPerkSlugs = new Set(Object.keys(PERKS));
  for (const role of ['killer', 'survivor'] as const) {
    const records = await read(`entities/perks-${role}.json`);
    for (const [assetSlug, record] of Object.entries<Json>(records)) {
      if (knownPerks.has(`${role}/${assetSlug}`)) continue;
      const owner = role === 'killer' ? killerRecords[record.killer] : survivorRecords[record.survivor];
      // Perks without an owner are the base game's general perks.
      const ownerChapter: string | undefined = owner ? owner.chapter : 'base-game';
      const chapterSlug = chapterFor(ownerChapter);
      if (!chapterSlug) continue;
      const slug = snake(assetSlug);
      if (takenPerkSlugs.has(slug)) throw new Error(`Perk slug ${slug} is used twice (${role})`);
      takenPerkSlugs.add(slug);
      const ownerSlug =
        role === 'killer'
          ? killerSlugs.get(record.killer)
          : record.survivor && Object.keys(SURVIVORS).find((survivor) => survivor === snake(record.survivor));
      perks.push({
        slug,
        role,
        ...(ownerSlug ? { ownerSlug } : {}),
        chapterSlug,
        releaseDate: chapterRecords[ownerChapter!].release_date,
        names: namesOf(`perks-${role}`, assetSlug, record.name),
        iconKey: `perks/${role}/${slug}.webp`,
      });
    }
  }

  // --- Power add-ons ---------------------------------------------------------------------------
  const powerAddons: PowerAddonEntity[] = [];
  const addonRecords = await read('entities/addons-power.json');
  const knownAddons = new Set(
    Object.values(POWER_ADDONS).map((addon) => `${addon.killerSlug}/${toAssetSlug(addon.names.en!)}`),
  );
  const takenAddonSlugs = new Set(Object.keys(POWER_ADDONS));
  const allKillers: Record<string, { chapterSlug: string; releaseDate: string }> = {
    ...KILLERS,
    ...Object.fromEntries(killers.map((killer) => [killer.slug, killer])),
  };
  for (const [assetSlug, record] of Object.entries<Json>(addonRecords)) {
    const killerSlug = killerSlugs.get(record.killer);
    const killer = killerSlug ? allKillers[killerSlug] : undefined;
    if (!killerSlug || !killer) continue;
    const leaf = assetSlug.split('/')[1]!;
    if (knownAddons.has(`${killerSlug}/${leaf}`)) continue;
    const rarity = RARITIES[record.rarity as number];
    if (!rarity) throw new Error(`Add-on ${assetSlug} has an unknown rarity ${record.rarity}`);
    // Two killers can have an add-on of the same name. The first keeps the plain slug.
    let slug = snake(leaf);
    if (takenAddonSlugs.has(slug)) slug = `${slug}_${killerSlug.replace(/^the_/, '')}`;
    if (takenAddonSlugs.has(slug)) throw new Error(`Add-on slug ${slug} is used twice`);
    takenAddonSlugs.add(slug);
    powerAddons.push({
      slug,
      killerSlug,
      rarity,
      chapterSlug: killer.chapterSlug,
      releaseDate: killer.releaseDate,
      names: namesOf('addons-power', assetSlug, record.name),
      iconKey: `power_addons/${killerSlug}/${slug}.webp`,
    });
  }

  // --- Maps ------------------------------------------------------------------------------------
  const maps: MapEntity[] = [];
  const mapRecords = await read('entities/maps.json');
  const knownMaps = new Set(Object.values(MAPS).map((map) => toAssetSlug(map.names.en!)));
  for (const [assetSlug, assetChapter] of Object.entries(MAPS_TO_ADD)) {
    if (knownMaps.has(assetSlug)) continue;
    const record = mapRecords[assetSlug];
    if (!record) throw new Error(`dbd-assets has no map ${assetSlug}`);
    const chapterSlug = chapterFor(assetChapter);
    if (!chapterSlug) continue;
    const realmSlug = REALM_SLUGS[record.realm] ?? snake(record.realm);
    maps.push({
      slug: snake(assetSlug),
      realmSlug,
      realmNames: namesOf('realms', record.realm, realmRecords[record.realm].name),
      chapterSlug,
      releaseDate: chapterRecords[assetChapter].release_date,
      names: namesOf('maps', assetSlug, record.name),
    });
  }

  // --- Chapters the new entries need -----------------------------------------------------------
  let order = Math.max(...Object.values(CHAPTERS).map((chapter) => chapter.order));
  const chapters: ChapterEntity[] = [...neededChapters]
    .sort((a, b) => chapterRecords[a].release_date.localeCompare(chapterRecords[b].release_date))
    .map((assetSlug) => ({
      slug: snake(assetSlug),
      order: (order += 1),
      releaseDate: chapterRecords[assetSlug].release_date,
      names: namesOf('chapters', assetSlug, chapterRecords[assetSlug].name),
    }));

  const bySlug = <T extends { slug: string }>(list: T[]): T[] =>
    [...list].sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  return {
    source: { repository: `https://github.com/shenapse/dbd-assets`, commit: checkout.commit, until },
    chapters,
    killers: bySlug(killers),
    perks: bySlug(perks),
    powerAddons: bySlug(powerAddons),
    maps: bySlug(maps),
  };
}

async function runCli(argv: string[]): Promise<void> {
  const value = (flag: string): string | undefined => {
    const index = argv.findIndex((token) => token === flag || token.startsWith(`${flag}=`));
    if (index < 0) return undefined;
    return argv[index]!.includes('=') ? argv[index]!.slice(flag.length + 1) : argv[index + 1];
  };
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(
      [
        'Usage: tsx packages/catalog/src/scripts/sync-data.ts [options]',
        '',
        'Downloads shenapse/dbd-assets from GitHub and writes the game data the catalog lacks to',
        'packages/catalog/data/dbd-assets.generated.json, and adds perk names and aliases to',
        'packages/catalog/data/perk-names.json. Former perk names go to',
        'packages/catalog/data/perk-former-names.json.',
        '',
        'Options:',
        '  --until <date>      Leave out content released after this date (default: the catalog date)',
        '  --ref <ref>         Branch, tag or commit to download (default: main)',
        '  --from-dir <dir>    Use a local checkout instead of downloading',
        '  --dry-run           Print the summary without writing the file',
      ].join('\n'),
    );
    return;
  }

  const { CATALOG } = await import('../data/catalog.js');
  const until = value('--until') ?? CATALOG.updatedAt;
  const fromDir = value('--from-dir');
  const checkout = await openDbdAssets({ fromDir: fromDir ? path.resolve(fromDir) : undefined, ref: value('--ref') });
  try {
    const data = await buildGeneratedData(checkout, until);
    console.log(
      `dbd-assets@${checkout.commit} until ${until}: ${data.chapters.length} chapters, ${data.killers.length} killers, ` +
        `${data.perks.length} perks, ${data.powerAddons.length} power add-ons, ${data.maps.length} maps`,
    );
    const perks = [...Object.values(PERKS), ...data.perks].map((perk) => ({
      ...perk,
      names: { ...perk.names, en: LOCALE_DICTIONARIES.en?.perks?.[perk.slug] || perk.names.en! },
    }));
    const previous: PerkNames = JSON.parse(await fs.readFile(PERK_NAMES_FILE, 'utf8'));
    const perkNames = await buildPerkNames(checkout.dir, perks, previous);
    const formerNames = await buildPerkFormerNames(checkout.dir, perks);
    if (argv.includes('--dry-run')) return;
    await fs.writeFile(PERK_NAMES_FILE, JSON.stringify(perkNames, null, 2) + '\n', 'utf8');
    await fs.writeFile(PERK_FORMER_NAMES_FILE, JSON.stringify(formerNames, null, 2) + '\n', 'utf8');
    await fs.writeFile(GENERATED_FILE, JSON.stringify(data, null, 2) + '\n', 'utf8');
    console.log(`Wrote ${GENERATED_FILE}`);
  } finally {
    await removeDbdAssets(checkout, !fromDir);
  }
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  runCli(process.argv.slice(2)).catch((error) => {
    console.error('Catalog sync failed:', error);
    process.exitCode = 1;
  });
}
