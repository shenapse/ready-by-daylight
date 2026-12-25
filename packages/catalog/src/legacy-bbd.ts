import type { EntityCategory, GameCatalog, ItemType, Role } from './types.js';
import { CATALOG } from './data/catalog.js';
import { CATEGORY_SECTIONS, ENTITY_CATEGORIES, LOCALE_ALIASES } from './locales/index.js';

/**
 * Normalize a string for canonical / legacy lookup:
 * lowercase, strip diacritics, collapse punctuation & whitespace to single underscores.
 */
export function normalizeLookupKey(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’`"“”]/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/**
 * Compact alphanumeric key (removes all separators) for resilient punctuation-insensitive matching.
 */
export function compactLookupKey(input: string): string {
  return normalizeLookupKey(input).replace(/_/g, '');
}

/**
 * Legacy Balanced-by-Daylight numeric killer IDs (from Killers.json).
 */
const LEGACY_BBD_KILLER_IDS: Record<number, string> = {
  0: 'the_trapper',
  1: 'the_wraith',
  2: 'the_hillbilly',
  3: 'the_nurse',
  4: 'the_shape',
  5: 'the_hag',
  6: 'the_doctor',
  7: 'the_huntress',
  8: 'the_cannibal',
  9: 'the_nightmare',
  10: 'the_pig',
  11: 'the_clown',
  12: 'the_spirit',
  13: 'the_legion',
  14: 'the_plague',
  15: 'the_ghost_face',
  16: 'the_demogorgon',
  17: 'the_oni',
  18: 'the_deathslinger',
  19: 'the_executioner',
  20: 'the_blight',
  21: 'the_twins',
  22: 'the_trickster',
  23: 'the_nemesis',
  24: 'the_cenobite',
  25: 'the_artist',
  26: 'the_onryo',
  27: 'the_dredge',
  28: 'the_mastermind',
  29: 'the_knight',
  30: 'the_skull_merchant',
  31: 'the_singularity',
  32: 'the_xenomorph',
  33: 'the_good_guy',
  34: 'the_unknown',
  35: 'the_lich',
  36: 'the_dark_lord',
  37: 'the_houndmaster',
  38: 'the_ghoul',
};

/**
 * Legacy BBD variant map IDs (e.g., Coal Tower II -> coal_tower_2, Badham II..V -> badham_preschool).
 */
const LEGACY_BBD_MAP_VARIANT_IDS: Record<string, string> = {
  '24': 'badham_preschool',
  '25': 'badham_preschool',
  '26': 'badham_preschool',
  '27': 'badham_preschool',
  '42': 'coal_tower_2',
  '43': 'groaning_storehouse',
  '44': 'ironworks_of_misery',
  '45': 'shelter_woods',
  '46': 'suffocation_pit',
  '50': 'family_residence',
  '51': 'sanctum_of_wrath',
  '52': 'mount_ormond_resort',
  '53': 'mount_ormond_resort',
};

/**
 * Legacy BBD offering IDs split by Survivor / Killer lists in Offerings.json.
 */
const LEGACY_BBD_SURVIVOR_OFFERING_IDS: Record<number, string> = {
  0: 'bloodied_blueprint',
  1: 'torn_blueprint',
  2: 'annotated_blueprint',
  3: 'vigo_s_blueprint',
  4: 'shroud_of_binding',
  5: 'vigo_s_shroud',
  6: 'shroud_of_separation',
  7: 'chalk_pouch',
  12: 'vigo_s_jar_of_salty_lips',
  13: 'petrified_oak',
  17: 'murky_reagent',
  18: 'shiny_coin',
};

const LEGACY_BBD_KILLER_OFFERING_IDS: Record<number, string> = {
  0: 'bloodied_blueprint',
  1: 'torn_blueprint',
  2: 'annotated_blueprint',
  3: 'vigo_s_blueprint',
  5: 'cut_coin',
  8: 'putrid_oak',
  9: 'shroud_of_vanishing',
  13: 'murky_reagent',
  14: 'cypress_memento_mori',
  15: 'ivory_memento_mori',
  16: 'ebony_memento_mori',
};

/**
 * English community & historical rename aliases per category, as alias -> slug. Derived from
 * `data/aliases/en.json`; use `getAllEntityAliases` for the aliases of every language.
 * Keys are normalized with `normalizeLookupKey`.
 */
export const ENTITY_ALIASES: Record<EntityCategory, Record<string, string>> = Object.fromEntries(
  ENTITY_CATEGORIES.map((category) => [
    category,
    Object.fromEntries(
      Object.entries(LOCALE_ALIASES.en?.[category] ?? {}).flatMap(([slug, aliases]) =>
        aliases.map((alias) => [normalizeLookupKey(alias), slug]),
      ),
    ),
  ]),
) as Record<EntityCategory, Record<string, string>>;

function getCategoryMap(
  catalog: GameCatalog,
  category: EntityCategory,
): Record<string, { slug: string; names: Record<string, string> }> {
  return catalog[CATEGORY_SECTIONS[category]];
}

export function resolveLegacyBbdSlug(
  category: EntityCategory,
  legacyIdOrName: string | number,
  context?: { killerSlug?: string; itemType?: ItemType; role?: Role },
): string | undefined {
  const rawString = String(legacyIdOrName).trim();
  if (!rawString) return undefined;

  const isNumeric = typeof legacyIdOrName === 'number' || /^\d+$/.test(rawString);
  const numericId = isNumeric ? Number(rawString) : undefined;
  const entities = getCategoryMap(CATALOG, category);

  // 1. Exact or case-insensitive canonical slug match
  if (rawString in entities) return rawString;
  const lower = rawString.toLowerCase();
  if (lower in entities) return lower;

  // 2. Category-specific legacy BBD numeric/string ID resolution
  if (numericId !== undefined && Number.isInteger(numericId)) {
    switch (category) {
      case 'killer': {
        const mapped = LEGACY_BBD_KILLER_IDS[numericId];
        if (mapped && mapped in CATALOG.killers) return mapped;
        break;
      }
      case 'perk': {
        for (const perk of Object.values(CATALOG.perks)) {
          if (perk.legacyBbdId === rawString) {
            if (!context?.role || perk.role === context.role) return perk.slug;
          }
        }
        break;
      }
      case 'item': {
        for (const item of Object.values(CATALOG.items)) {
          if (item.legacyBbdId === numericId) {
            if (!context?.itemType || item.itemType === context.itemType) return item.slug;
          }
        }
        break;
      }
      case 'item_addon': {
        for (const addon of Object.values(CATALOG.itemAddons)) {
          if (addon.legacyBbdId === numericId) {
            if (!context?.itemType || addon.itemType === context.itemType) return addon.slug;
          }
        }
        break;
      }
      case 'power_addon': {
        for (const addon of Object.values(CATALOG.powerAddons)) {
          if (addon.legacyBbdGlobalId === numericId) {
            if (!context?.killerSlug || addon.killerSlug === context.killerSlug) return addon.slug;
          }
        }
        break;
      }
      case 'offering': {
        if (context?.role === 'killer') {
          const slug = LEGACY_BBD_KILLER_OFFERING_IDS[numericId];
          if (slug && slug in CATALOG.offerings) return slug;
        } else if (context?.role === 'survivor') {
          const slug = LEGACY_BBD_SURVIVOR_OFFERING_IDS[numericId];
          if (slug && slug in CATALOG.offerings) return slug;
        }
        for (const offering of Object.values(CATALOG.offerings)) {
          if (offering.legacyBbdId === numericId) {
            if (
              !context?.role ||
              offering.role === 'shared' ||
              offering.role === context.role
            ) {
              return offering.slug;
            }
          }
        }
        break;
      }
      case 'map': {
        const variant = LEGACY_BBD_MAP_VARIANT_IDS[rawString];
        if (variant && variant in CATALOG.maps) return variant;
        for (const map of Object.values(CATALOG.maps)) {
          if (map.legacyBbdId === rawString) return map.slug;
        }
        break;
      }
      default:
        break;
    }
  }

  // 3. Normalized slug & alias table match
  const norm = normalizeLookupKey(rawString);
  if (norm in entities) return norm;

  const aliasHit = ENTITY_ALIASES[category][norm];
  if (aliasHit && aliasHit in entities) return aliasHit;

  // 4. Killer legacyBbdName match
  if (category === 'killer') {
    for (const killer of Object.values(CATALOG.killers)) {
      if (killer.legacyBbdName && normalizeLookupKey(killer.legacyBbdName) === norm) {
        return killer.slug;
      }
    }
  }

  // 5. Fallback: match normalized English or any localized display name
  const compact = compactLookupKey(rawString);

  // Respect context filters if provided
  const candidateEntries = Object.values(entities).filter((entity) => {
    if (category === 'perk' && context?.role) {
      return CATALOG.perks[entity.slug]?.role === context.role;
    }
    if (category === 'item' && context?.itemType) {
      return CATALOG.items[entity.slug]?.itemType === context.itemType;
    }
    if (category === 'item_addon' && context?.itemType) {
      return CATALOG.itemAddons[entity.slug]?.itemType === context.itemType;
    }
    if (category === 'power_addon' && context?.killerSlug) {
      return CATALOG.powerAddons[entity.slug]?.killerSlug === context.killerSlug;
    }
    if (category === 'offering' && context?.role) {
      const off = CATALOG.offerings[entity.slug];
      return off ? off.role === 'shared' || off.role === context.role : false;
    }
    return true;
  });

  for (const entity of candidateEntries) {
    if (compactLookupKey(entity.slug) === compact) return entity.slug;
    for (const name of Object.values(entity.names)) {
      if (normalizeLookupKey(name) === norm || compactLookupKey(name) === compact) {
        return entity.slug;
      }
    }
  }

  return undefined;
}
