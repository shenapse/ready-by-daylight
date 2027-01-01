import {
  compareNames,
  getCatalog,
  ITEM_TYPES,
  resolveEntityName,
  type EntityCategory,
  type ItemType,
} from '@rbd/catalog';
import { RULE_CATEGORIES, type ComboRule, type EffectiveScope, type PoolCategory, type RuleCategory, type RuledCategory } from '@rbd/core';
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

export const entityCategoryOf = (category: RuledCategory): EntityCategory =>
  category === 'maps' ? 'map' : RULE_CATEGORY_INFO[category].entityCategory;

/** What a page opens with: the first category, so the first tab is the selected one. */
export const DEFAULT_RULE_CATEGORY: RuleCategory = RULE_CATEGORIES[0];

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
  options?: {
    itemType?: AddonItemTypeFilter;
    /** Combinations that are banned elsewhere but not in this scope, listed as allowed. */
    liftedCombos?: readonly ComboGroup[];
  },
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
  const lifted = options?.liftedCombos ?? [];
  const listed = [
    ...banned,
    ...allowed,
    ...outOfPool,
    ...[...groups, ...lifted].flatMap((group) => group.combos.flatMap((combo) => combo.perks)),
  ];
  const matches =
    createSlugFilter(query, RULE_CATEGORY_INFO[category].entityCategory, listed, locale) ??
    (() => true);

  const bannedSlugs = sortRuleSlugs(category, banned.filter(matches), locale);
  const allowedSlugs = sortRuleSlugs(category, allowed.filter(matches), locale);
  const matching = (among: readonly ComboGroup[]): ComboGroup[] =>
    among
      .map(({ kind, combos }) => ({
        kind,
        combos: sortCombos(category, combos.filter((combo) => combo.perks.some(matches)), locale),
      }))
      .filter((group) => group.combos.length > 0);
  const result = (slugs: string[], combos: ComboGroup[]): RuleMatches => ({
    slugs,
    combos,
    count: slugs.length + combos.reduce((sum, group) => sum + group.combos.length, 0),
  });
  return {
    banned: result(bannedSlugs, matching(groups)),
    allowed: result(allowedSlugs, matching(lifted)),
    outOfPool: sortRuleSlugs(category, outOfPool.filter(matches), locale),
  };
}

/** Sorts by item type and rarity (highest first), as far as the category has them, then by name in `locale`. */
export function sortRuleSlugs(
  category: RuleCategory,
  slugs: readonly string[],
  locale: string,
): string[] {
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
      compareNames(nameA, nameB, locale) ||
      slugA.localeCompare(slugB)
    );
  });
}

/** Sorts the perks of each combo, then the combos by their first perk. */
function sortCombos(category: RuleCategory, combos: readonly ComboRule[], locale: string): ComboRule[] {
  const name = (slug: string) => {
    const entity = resolveRuleEntity(category, slug);
    return entity ? resolveEntityName(entity, locale) : slug;
  };
  return combos
    .map((combo) => ({ ...combo, perks: sortRuleSlugs(category, combo.perks, locale) }))
    .sort((a, b) => {
      for (const [i, slug] of a.perks.entries()) {
        const other = b.perks[i];
        const order = other === undefined ? 1 : compareNames(name(slug), name(other), locale);
        if (order !== 0) return order;
      }
      return a.perks.length - b.perks.length;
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

/** The rules a pooled entity falls under; `undefined` for killers. */
export function pooledRuleCategory(category: PoolCategory, slug: string): RuledCategory | undefined {
  const catalog = getCatalog();
  switch (category) {
    case 'killers':
      return undefined;
    case 'maps':
      return 'maps';
    case 'items':
      return 'survivor_items';
    case 'addons':
      return Object.hasOwn(catalog.powerAddons, slug) ? 'killer_power_addons' : 'survivor_item_addons';
    case 'perks':
      return catalog.perks[slug]?.role === 'killer' ? 'killer_perks' : 'survivor_perks';
    case 'offerings':
      return catalog.offerings[slug]?.role === 'killer' ? 'killer_offerings' : 'survivor_offerings';
  }
}
