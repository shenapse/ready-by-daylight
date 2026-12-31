import { buildIconManifest, type IconManifestCategory, type IconManifestEntry } from '../manifest.js';
import type { GameCatalog } from '../types.js';
import {
  ADDON_ICON_NAMES,
  AMBIGUOUS_PORTRAIT_CODES,
  BASE_GAME,
  type GameIconNames,
  ITEM_ICON_NAMES,
  OFFERING_ICON_NAMES,
  PERK_ICON_NAMES,
  PORTRAIT_CODES,
  PORTRAIT_NAMES,
  SPARE_ICON_FOLDERS,
} from './game-icon-names.js';

/*
 * Which icon of the catalog a file of an icon pack shows, by its path alone. Two ways to name files:
 *
 * - `game`: like the game's own files, such as `iconPerks_DeadHard.png`, in any folder.
 * - `rbd`: a category folder and a slug, such as `perks/dead_hard.png`, or the paths of the icon manifest.
 *
 * A name either is in a table or is not matched. Nothing is guessed from similar names.
 */

export type IconPackFormat = 'game' | 'rbd';

/** Which of several files for one icon is used. Files of the same standing must have the same content. */
export const ICON_STANDING = {
  /** The icon itself. */
  own: 0,
  /** An earlier name or a second version of the picture. */
  spare: 1,
  /** A portrait in place of a Killer's square icon, which the game has no file for. */
  standIn: 2,
  /** The same with a portrait under its earlier name. */
  spareStandIn: 3,
} as const;
export type IconStanding = (typeof ICON_STANDING)[keyof typeof ICON_STANDING];

export type IconMatch =
  | { kind: 'match'; format: IconPackFormat; targets: { entry: IconManifestEntry; standing: IconStanding }[] }
  /** The name can mean several things. */
  | { kind: 'ambiguous'; candidates: IconManifestEntry[] }
  /** Named like an icon that could be imported, but the catalog has nothing by that name. */
  | { kind: 'not-in-catalog' }
  | { kind: 'unknown' };

export interface IconMatchContext {
  /** Whether other files in the same category folder are sorted into chapter folders. */
  hasChapterFolders?: boolean;
}

export type IconMatcher = (path: string, formats?: readonly IconPackFormat[], context?: IconMatchContext) => IconMatch;

/** Ignores case, accents, spaces and punctuation. */
const keyOf = (text: string): string =>
  text
    .replace(/[™®©]/g, '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]/g, '');

const GAME_FILE = /^(?:T_)?(?:UI_)?iconi?s?_?(perks|items|addons?|favors)_(.+)$/i;
const NAMED_PORTRAIT = /^(?:T_)?(?:UI_)?([KS])\d{2}_(.+)_portrait$/i;
const CODED_PORTRAIT = /^(?:T_)?(?:UI_)?(?:([KS]\d{2})(?:_charSelect)?|([A-Z]{2}|MS2)_charSelect)_portrait$/i;

const FOLDERS: Readonly<Record<string, IconManifestCategory>> = {
  killers: 'killer',
  survivors: 'survivor',
  perks: 'perk',
  items: 'item',
  itemaddons: 'item_addon',
  poweraddons: 'power_addon',
  offerings: 'offering',
  maps: 'map',
};

type Index = Map<string, IconManifestEntry[]>;

const add = (index: Index, key: string, entry: IconManifestEntry): void => {
  const entries = index.get(key);
  if (!entries) index.set(key, [entry]);
  else if (!entries.includes(entry)) entries.push(entry);
};

interface GameNames {
  names: Index;
  current: Index;
  former: Index;
  byFolder: Map<string, Map<string, IconManifestEntry | null>>;
}

export function createIconMatcher(catalog: GameCatalog): IconMatcher {
  const { entries } = buildIconManifest(catalog);
  const bySlug = new Map(entries.map((entry) => [`${entry.category}/${entry.slug}`, entry]));
  const byPath = new Map(entries.map((entry) => [entry.iconPath, entry]));
  const inCategories = (...categories: IconManifestCategory[]) =>
    entries.filter((entry) => categories.includes(entry.category));

  /** Slugs of add-ons are unique across items and powers. */
  const find = (categories: IconManifestCategory[], slug: string): IconManifestEntry => {
    const found = categories.flatMap((category) => bySlug.get(`${category}/${slug}`) ?? []);
    if (found.length !== 1) throw new Error(`Icon names: ${slug} is not one ${categories.join(' or ')}`);
    return found[0]!;
  };

  const gameNames = (tables: GameIconNames, ...categories: IconManifestCategory[]): GameNames => {
    const indexOf = (names: GameIconNames['current'] = {}): Index => {
      const index: Index = new Map();
      for (const [name, slugs] of Object.entries(names)) {
        for (const slug of [slugs].flat()) add(index, keyOf(name), find(categories, slug));
      }
      return index;
    };
    // By name, as a few slugs in the catalog are those of another entry. A slug counts if no name says otherwise.
    const names: Index = new Map();
    const slugs: Index = new Map();
    for (const entry of inCategories(...categories)) {
      add(names, keyOf(entry.name), entry);
      add(slugs, keyOf(entry.slug), entry);
    }
    for (const [key, found] of slugs) if (!names.has(key)) names.set(key, found);
    return {
      names,
      current: indexOf(tables.current),
      former: indexOf(tables.former),
      byFolder: new Map(
        Object.entries(tables.byFolder ?? {}).map(([name, folders]) => [
          keyOf(name),
          new Map(
            Object.entries(folders).map(([folder, slug]) => [keyOf(folder), slug === null ? null : find(categories, slug)]),
          ),
        ]),
      ),
    };
  };

  const game: Record<string, GameNames> = {
    perks: gameNames(PERK_ICON_NAMES, 'perk'),
    items: gameNames(ITEM_ICON_NAMES, 'item'),
    addon: gameNames(ADDON_ICON_NAMES, 'item_addon', 'power_addon'),
    favors: gameNames(OFFERING_ICON_NAMES, 'offering'),
  };

  const characters = { K: new Map<string, string>(), S: new Map<string, string>() };
  for (const { category, slug, name } of inCategories('killer', 'survivor')) {
    const names = characters[category === 'killer' ? 'K' : 'S'];
    for (const text of [slug, name]) {
      names.set(keyOf(text), slug);
      names.set(keyOf(text).replace(/^the/, ''), slug);
    }
  }
  for (const [role, letter] of [['killer', 'K'], ['survivor', 'S']] as const) {
    for (const [name, slug] of Object.entries(PORTRAIT_NAMES[role])) characters[letter].set(keyOf(name), slug);
  }

  /** Folder and slug, for `perks/dead_hard`. */
  const slugIndex = new Map<IconManifestCategory, Index>();
  for (const entry of entries) {
    let index = slugIndex.get(entry.category);
    if (!index) slugIndex.set(entry.category, (index = new Map()));
    for (const name of [entry.slug, entry.name]) {
      add(index, keyOf(name), entry);
      if (entry.category === 'killer' || entry.category === 'killer_portrait') add(index, keyOf(name).replace(/^the/, ''), entry);
    }
  }

  const own = (format: IconPackFormat, entry: IconManifestEntry): IconMatch => ({
    kind: 'match',
    format,
    targets: [{ entry, standing: ICON_STANDING.own }],
  });

  /** The game named portraits `K01_TheTrapper_Portrait` after `TR_charSelect_portrait`. */
  const portrait = (slug: string, role: 'killer' | 'survivor', isFormer: boolean): IconMatch => {
    const standing = isFormer ? ICON_STANDING.spare : ICON_STANDING.own;
    if (role === 'survivor') return { kind: 'match', format: 'game', targets: [{ entry: find(['survivor'], slug), standing }] };
    return {
      kind: 'match',
      format: 'game',
      targets: [
        { entry: find(['killer_portrait'], slug), standing },
        { entry: find(['killer'], slug), standing: isFormer ? ICON_STANDING.spareStandIn : ICON_STANDING.standIn },
      ],
    };
  };

  const matchPortrait = (stem: string): IconMatch | null => {
    const coded = CODED_PORTRAIT.exec(stem);
    if (coded) {
      const code = (coded[1] ?? coded[2])!.toUpperCase();
      for (const role of ['killer', 'survivor'] as const) {
        const slug = PORTRAIT_CODES[role][code];
        if (slug) return portrait(slug, role, true);
      }
      const candidates = AMBIGUOUS_PORTRAIT_CODES[code];
      if (!candidates) return { kind: 'not-in-catalog' };
      const role = code.startsWith('K') ? 'killer_portrait' : 'survivor';
      return { kind: 'ambiguous', candidates: candidates.map((slug) => find([role], slug)) };
    }
    const named = NAMED_PORTRAIT.exec(stem);
    if (!named) return null;
    // The name decides. The number is not used in its place, as it may be of a newer character.
    const letter = named[1]!.toUpperCase() as 'K' | 'S';
    const slug = characters[letter].get(keyOf(named[2]!));
    return slug ? portrait(slug, letter === 'K' ? 'killer' : 'survivor', false) : { kind: 'not-in-catalog' };
  };

  const matchGame = (folders: readonly string[], stem: string, context: IconMatchContext): IconMatch | null => {
    const file = GAME_FILE.exec(stem);
    if (!file) return matchPortrait(stem);
    const { names, current, former, byFolder } = game[file[1]!.toLowerCase().replace('addons', 'addon')]!;
    const unlicensed = /_?no_?license$/i;
    const key = keyOf(file[2]!.replace(unlicensed, ''));
    const folder = keyOf(folders.at(-1) ?? '');

    const special = byFolder.get(key);
    const isBaseGame = folder === 'itemaddons' && context.hasChapterFolders;
    // A file in no folder at all says nothing about its chapter.
    const inFolder = isBaseGame ? special?.get(BASE_GAME) : folder ? special?.get(folder) : undefined;
    if (inFolder === null) return { kind: 'not-in-catalog' };
    if (inFolder) return own('game', inFolder);

    const possible = [...(special?.values() ?? [])].filter((entry) => entry !== null);
    if (possible.length > 1) return { kind: 'ambiguous', candidates: possible };
    const isFormer = !current.has(key) && !names.has(key);
    const found = current.get(key) ?? names.get(key) ?? former.get(key);
    if (!found) return { kind: 'not-in-catalog' };
    // Several entries of one line in the table share the picture. Several of one name do not.
    if (found.length > 1 && !current.has(key)) return { kind: 'ambiguous', candidates: found };
    const spare = isFormer || SPARE_ICON_FOLDERS.has(folder) || unlicensed.test(file[2]!);
    return {
      kind: 'match',
      format: 'game',
      targets: found.map((entry) => ({ entry, standing: spare ? ICON_STANDING.spare : ICON_STANDING.own })),
    };
  };

  const matchSlug = (folders: readonly string[], stem: string): IconMatch | null => {
    const path = [...folders.slice(-2), stem].map((part) => part.toLowerCase().replace(/-/g, '_'));
    for (const length of [3, 2]) {
      const exact = byPath.get(`${path.slice(-length).join('/')}.webp`);
      // Without the Killer's folder, an add-on could still be another Killer's of the same name.
      if (exact) {
        const twins = slugIndex.get(exact.category)!.get(keyOf(stem)) ?? [];
        if (length === 3 || twins.length <= 1) return own('rbd', exact);
      }
    }
    const [outer, inner] = [keyOf(folders.at(-2) ?? ''), keyOf(folders.at(-1) ?? '')];
    let category = Object.hasOwn(FOLDERS, inner) ? FOLDERS[inner] : undefined;
    let accepts = (_entry: IconManifestEntry): boolean => true;
    if (outer === 'killers' && (inner === 'portrait' || inner === 'portraits')) category = 'killer_portrait';
    else if (outer === 'perks' && (inner === 'killer' || inner === 'survivor')) {
      category = 'perk';
      accepts = ({ slug }) => catalog.perks[slug]!.role === inner;
    } else if (outer === 'poweraddons') {
      const killers = slugIndex.get('killer')!.get(inner);
      if (killers) {
        category = 'power_addon';
        accepts = ({ slug }) => catalog.powerAddons[slug]!.killerSlug === killers[0]!.slug;
      }
    }
    if (!category) return null;
    const found = (slugIndex.get(category)?.get(keyOf(stem)) ?? []).filter(accepts);
    if (found.length === 0) return { kind: 'not-in-catalog' };
    return found.length === 1 ? own('rbd', found[0]!) : { kind: 'ambiguous', candidates: found };
  };

  return (path, formats = ['game', 'rbd'], context = {}) => {
    const folders = path.split('/');
    const stem = folders.pop()!.replace(/\.[^.]*$/, '');
    return (
      (formats.includes('game') ? matchGame(folders, stem, context) : null) ??
      (formats.includes('rbd') ? matchSlug(folders, stem) : null) ?? { kind: 'unknown' }
    );
  };
}
