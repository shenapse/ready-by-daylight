import { getCatalog, type EntityCategory } from '@rbd/catalog';
import { RULE_CATEGORIES, type ComboRule, type EffectiveScope, type RuleCategory } from '@rbd/core';
import { createSlugFilter } from './entitySearch';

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
): RuleSearchResult {
  const { banned, allowed, outOfPool } = scope.rules[category];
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

  const bannedSlugs = banned.filter(matches);
  const allowedSlugs = allowed.filter(matches);
  const combos = groups
    .map(({ kind, combos }) => ({ kind, combos: combos.filter((c) => c.perks.some(matches)) }))
    .filter((group) => group.combos.length > 0);
  const comboCount = combos.reduce((sum, group) => sum + group.combos.length, 0);
  return {
    banned: { slugs: bannedSlugs, combos, count: bannedSlugs.length + comboCount },
    allowed: { slugs: allowedSlugs, combos: [], count: allowedSlugs.length },
    outOfPool: outOfPool.filter(matches),
  };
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
