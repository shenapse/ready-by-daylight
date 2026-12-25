export const SUPPORTED_GAME_LOCALES = [
  'en',
  'ja',
  'ko',
  'fr',
  'de',
  'es',
  'pt-BR',
  'ru',
  'pl',
  'zh-Hans',
  'zh-Hant',
  'it',
  'tr',
  'th',
] as const;

export type GameLocaleCode = (typeof SUPPORTED_GAME_LOCALES)[number];
export type LocaleCode = GameLocaleCode | (string & {});

/**
 * Organizer-authored text or multi-language dictionary.
 */
export type LocalizedText = string | Record<string, string>;

export type Role = 'survivor' | 'killer';
export type SharedRole = 'survivor' | 'killer' | 'shared';

export const RARITIES = [
  'common',
  'uncommon',
  'rare',
  'very_rare',
  'ultra_rare',
  'event',
] as const;
export type Rarity = (typeof RARITIES)[number];

export const ITEM_TYPES = [
  'med_kit',
  'toolbox',
  'flashlight',
  'key',
  'map',
  'firecracker',
] as const;
export type ItemType = (typeof ITEM_TYPES)[number];

export const OFFERING_CATEGORIES = [
  'map',
  'ward',
  'luck',
  'hook',
  'hatch',
  'mist',
  'chest',
  'mori',
  'bloodpoints',
  'other',
] as const;
export type OfferingCategory = (typeof OFFERING_CATEGORIES)[number];

export type EntityCategory =
  | 'chapter'
  | 'killer'
  | 'survivor'
  | 'perk'
  | 'item'
  | 'item_addon'
  | 'power_addon'
  | 'offering'
  | 'map';

export interface ChapterEntity {
  slug: string;
  /** Monotonic release order (0 = base game, 1 = The Last Breath, etc.) */
  order: number;
  releaseDate: string; // YYYY-MM-DD
  names: Record<string, string>;
  /** Catalog version that first contained this entry. Absent: present since the first version. */
  catalogSince?: string;
}

export interface KillerEntity {
  slug: string;
  /** Internal name of the killer, where the game data has one. */
  codeName?: string;
  chapterSlug: string;
  releaseDate: string;
  powerNames: Record<string, string>;
  names: Record<string, string>;
  legacyBbdName?: string;
  iconKey?: string;
  /** Catalog version that first contained this entry. Absent: present since the first version. */
  catalogSince?: string;
}

export interface SurvivorEntity {
  slug: string;
  chapterSlug: string;
  releaseDate: string;
  names: Record<string, string>;
  legacyBbdId?: string;
  iconKey?: string;
  /** Catalog version that first contained this entry. Absent: present since the first version. */
  catalogSince?: string;
}

export interface PerkEntity {
  slug: string;
  role: Role;
  ownerSlug?: string;
  chapterSlug: string;
  releaseDate: string;
  names: Record<string, string>;
  legacyBbdId?: string;
  iconKey?: string;
  /** Catalog version that first contained this entry. Absent: present since the first version. */
  catalogSince?: string;
}

export interface ItemEntity {
  slug: string;
  itemType: ItemType;
  rarity: Rarity;
  chapterSlug: string;
  releaseDate: string;
  names: Record<string, string>;
  legacyBbdId?: number;
  iconKey?: string;
  /** Catalog version that first contained this entry. Absent: present since the first version. */
  catalogSince?: string;
}

export interface ItemAddonEntity {
  slug: string;
  itemType: ItemType;
  rarity: Rarity;
  chapterSlug: string;
  releaseDate: string;
  names: Record<string, string>;
  legacyBbdId?: number;
  iconKey?: string;
  /** Catalog version that first contained this entry. Absent: present since the first version. */
  catalogSince?: string;
}

export interface PowerAddonEntity {
  slug: string;
  killerSlug: string;
  rarity: Rarity;
  chapterSlug: string;
  releaseDate: string;
  names: Record<string, string>;
  legacyBbdGlobalId?: number;
  iconKey?: string;
  /** Catalog version that first contained this entry. Absent: present since the first version. */
  catalogSince?: string;
}

export interface OfferingEntity {
  slug: string;
  role: SharedRole;
  rarity: Rarity;
  category: OfferingCategory;
  chapterSlug: string;
  releaseDate: string;
  names: Record<string, string>;
  legacyBbdId?: number;
  iconKey?: string;
  /** Catalog version that first contained this entry. Absent: present since the first version. */
  catalogSince?: string;
}

export interface MapEntity {
  slug: string;
  realmSlug: string;
  realmNames: Record<string, string>;
  chapterSlug: string;
  releaseDate: string;
  names: Record<string, string>;
  legacyBbdId?: string;
  /** Catalog version that first contained this entry. Absent: present since the first version. */
  catalogSince?: string;
}

export interface GameCatalog {
  version: string;
  /**
   * Every catalog version this data can reproduce, oldest first, ending with `version`. A ruleset
   * locked to an older version sees only the entries whose `catalogSince` is not newer than it.
   */
  versions?: string[];
  updatedAt: string;
  chapters: Record<string, ChapterEntity>;
  killers: Record<string, KillerEntity>;
  survivors: Record<string, SurvivorEntity>;
  perks: Record<string, PerkEntity>;
  items: Record<string, ItemEntity>;
  itemAddons: Record<string, ItemAddonEntity>;
  powerAddons: Record<string, PowerAddonEntity>;
  offerings: Record<string, OfferingEntity>;
  maps: Record<string, MapEntity>;
}

export interface CatalogSearchOptions {
  category?: EntityCategory | EntityCategory[];
  role?: Role;
  killerSlug?: string;
  itemType?: ItemType;
  /** Only perks that belong to this killer or survivor. */
  ownerSlug?: string;
  /** Only offerings of this category. */
  offeringCategory?: OfferingCategory;
  /** Only content released with this chapter. */
  chapterSlug?: string;
  /** Only maps of this realm. */
  realmSlug?: string;
  locale?: string;
  limit?: number;
  /** Searches this catalog, such as one locked to an older version, instead of the newest. */
  catalog?: GameCatalog;
}

export interface CatalogSearchResult {
  category: EntityCategory;
  slug: string;
  displayName: string;
  englishName: string;
  /** Language of the matching name, or `slug`, `alias` or `metadata` (its realm, power or owner). */
  matchedLocale: string;
  score: number;
  role?: SharedRole;
  rarity?: Rarity;
  killerSlug?: string;
  itemType?: ItemType;
  /** Everything but chapters. */
  chapterSlug?: string;
  releaseDate?: string;
  /** Chapters: release order, 0 for the base game. */
  order?: number;
  /** Perks: the killer or survivor they belong to. */
  ownerSlug?: string;
  offeringCategory?: OfferingCategory;
  /** Maps. The name is in the requested language. */
  realmSlug?: string;
  realmName?: string;
  /** Killers. In the requested language. */
  powerName?: string;
}

export interface IconRenderParams {
  category: EntityCategory;
  slug: string;
  rarity?: Rarity;
  role?: SharedRole;
  itemType?: ItemType;
  label?: string;
}
