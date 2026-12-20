import {
  getCatalog,
  ITEM_TYPES,
  resolveEntityName,
  type EntityCategory,
  type ItemType,
} from '@rbd/catalog';
import { RULE_CATEGORIES, type ComboRule, type EffectiveScope, type RuleCategory } from '@rbd/core';
import {
  compareRarityDesc,
  groupByItemType,
  itemTypeRank,
  type ItemTypeGroup,
} from './entityOrder';
import { createSlugFilter } from './entitySearch';

export type AddonItemTypeFilter = ItemType | 'all';

/** Item types that actually have add-ons in the catalog (excludes firecrackers). */
export const ADDON_ITEM_TYPES: readonly ItemType[] = ITEM_TYPES.filter((type) =>
  Object.values(getCatalog().itemAddons).some((addon) => addon.itemType === type),
);

export function filterAddonSlugsByItemType(
  slugs: readonly string[],
  itemType: AddonItemTypeFilter,
): string[] {
  if (itemType === 'all') return [...slugs];
  const { itemAddons } = getCatalog();
  return slugs.filter((slug) => itemAddons[slug]?.itemType === itemType);
}

export const RULE_CATEGORY_INFO: Record<
  RuleCategory,
  { entityCategory: EntityCategory; role: 'killer' | 'survivor' }
> = {
  survivor_perks: { entityCategory: 'perk', role: 'survivor' },
  killer_perks: { entityCategory: 'perk', role: 'killer' },
  survivor_items: { entityCategory: 'item', role: 'survivor' },
  survivor_item_addons: { entityCategory: 'item_addon', role: 'survivor' },
  killer_power_addons: { entityCategory: 'power_addon', role: 'killer' },
  survivor_offerings: { entityCategory: 'offering', role: 'survivor' },
  killer_offerings: { entityCategory: 'offering', role: 'killer' },
};

/** Power add-ons belong to one killer, so they are only meaningful under Per-Killer Rules. */
export const GENERAL_RULE_CATEGORIES: readonly RuleCategory[] = RULE_CATEGORIES.filter(
  (category) => category !== 'killer_power_addons',
);

export interface ComboGroup {
  kind: 'survivorCombos' | 'survivorTeamCombos' | 'killerCombos';
  combos: ComboRule[];
}

/** Non-empty groups of banned combos that belong to a category. */
export function comboGroups(scope: EffectiveScope, category: RuleCategory): ComboGroup[] {
  const kinds: ComboGroup['kind'][] =
    category === 'survivor_perks'
      ? ['survivorCombos', 'survivorTeamCombos']
      : category === 'killer_perks'
        ? ['killerCombos']
        : [];
  return kinds
    .map((kind) => ({ kind, combos: scope[kind] }))
    .filter((group) => group.combos.length > 0);
}

export interface RuleMatches {
  slugs: string[];
  combos: ComboGroup[];
  /** Slugs and combos together. */
  count: number;
}

export interface RuleSearchResult {
  banned: RuleMatches;
  allowed: RuleMatches;
  outOfPool: string[];
}

/** Filters every list of a category at once. A combo matches when any of its perks does. */
export function searchRules(
  scope: EffectiveScope,
  category: RuleCategory,
  query: string,
  locale: string,
  options?: { itemType?: AddonItemTypeFilter },
): RuleSearchResult {
  const raw = scope.rules[category];
  const itemTypeFilter =
    category === 'survivor_item_addons' && options?.itemType ? options.itemType : 'all';
  const banned =
    itemTypeFilter === 'all' ? raw.banned : filterAddonSlugsByItemType(raw.banned, itemTypeFilter);
  const allowed =
    itemTypeFilter === 'all'
      ? raw.allowed
      : filterAddonSlugsByItemType(raw.allowed, itemTypeFilter);
  const outOfPool =
    itemTypeFilter === 'all'
      ? raw.outOfPool
      : filterAddonSlugsByItemType(raw.outOfPool, itemTypeFilter);
  const groups = comboGroups(scope, category);
  const listed = [
    ...banned,
    ...allowed,
    ...outOfPool,
    ...groups.flatMap((group) => group.combos.flatMap((combo) => combo.perks)),
  ];
  const matches =
    createSlugFilter(query, RULE_CATEGORY_INFO[category].entityCategory, listed, locale) ??
    (() => true);

  const bannedSlugs = sortRuleSlugs(category, banned.filter(matches), locale);
  const allowedSlugs = sortRuleSlugs(category, allowed.filter(matches), locale);
  const combos = groups
    .map(({ kind, combos }) => ({ kind, combos: combos.filter((c) => c.perks.some(matches)) }))
    .filter((group) => group.combos.length > 0);
  const comboCount = combos.reduce((sum, group) => sum + group.combos.length, 0);
  return {
    banned: { slugs: bannedSlugs, combos, count: bannedSlugs.length + comboCount },
    allowed: { slugs: allowedSlugs, combos: [], count: allowedSlugs.length },
    outOfPool: sortRuleSlugs(category, outOfPool.filter(matches), locale),
  };
}

/** Sorts items, add-ons and offerings by item type (if any), rarity (highest first) and name. */
export function sortRuleSlugs(
  category: RuleCategory,
  slugs: readonly string[],
  locale: string,
): string[] {
  if (category === 'survivor_perks' || category === 'killer_perks') {
    return [...slugs];
  }
  return [...slugs].sort((slugA, slugB) => {
    const entityA = resolveRuleEntity(category, slugA);
    const entityB = resolveRuleEntity(category, slugB);
    const typeA = entityA && 'itemType' in entityA ? entityA.itemType : undefined;
    const typeB = entityB && 'itemType' in entityB ? entityB.itemType : undefined;
    const rarityA = entityA && 'rarity' in entityA ? entityA.rarity : undefined;
    const rarityB = entityB && 'rarity' in entityB ? entityB.rarity : undefined;
    const nameA = entityA ? resolveEntityName(entityA, locale) : slugA;
    const nameB = entityB ? resolveEntityName(entityB, locale) : slugB;
    return (
      itemTypeRank(typeA) - itemTypeRank(typeB) ||
      compareRarityDesc(rarityA, rarityB) ||
      nameA.localeCompare(nameB) ||
      slugA.localeCompare(slugB)
    );
  });
}

/** Groups items and item add-ons by item type; returns null for other categories. */
export function groupRuleSlugsByItemType(
  category: RuleCategory,
  slugs: readonly string[],
): ItemTypeGroup<string>[] | null {
  if (category !== 'survivor_items' && category !== 'survivor_item_addons') {
    return null;
  }
  return groupByItemType(slugs, (slug) => {
    const entity = resolveRuleEntity(category, slug);
    return entity && 'itemType' in entity ? entity.itemType : undefined;
  });
}

export function resolveRuleEntity(category: RuleCategory, slug: string) {
  const catalog = getCatalog();
  switch (category) {
    case 'survivor_perks':
    case 'killer_perks':
      return catalog.perks[slug];
    case 'survivor_items':
      return catalog.items[slug];
    case 'survivor_item_addons':
      return catalog.itemAddons[slug];
    case 'killer_power_addons':
      return catalog.powerAddons[slug];
    case 'survivor_offerings':
    case 'killer_offerings':
      return catalog.offerings[slug];
  }
}
