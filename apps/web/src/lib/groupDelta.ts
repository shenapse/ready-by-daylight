import { COMBO_CATEGORIES, COMBO_KINDS, comboKey, isEmptyDelta, type LimitChange, type RuleCategory, type ScopeDelta } from '@rbd/core';
import type { ComboGroup, RuleMatches, RuleSearchResult } from './ruleCategories';
import { RULE_VIEWS, type RuleListMode, type RuleView, ruleViewOf, VIEW_CATEGORIES } from './ruleViews';

/** The group behind a scope, and what it changes about the General rules. */
export interface GroupComparison {
  name: string;
  color?: string;
  delta: ScopeDelta;
}

export type DeltaItemKind = 'banned' | 'allowed' | 'combos' | 'combosLifted' | 'limits' | 'required' | 'requiredLifted';

/** One count of the summary, and where its entries are. */
export interface DeltaItem {
  kind: DeltaItemKind;
  count: number;
  view: RuleView;
  /** The list that shows them. Limits and requirements stand above both. */
  mode?: RuleListMode;
}

export interface DeltaRow {
  key: RuleView | 'other';
  items: DeltaItem[];
}

/** The category whose section shows a limit. */
export function limitCategory(key: string): RuleCategory {
  if (key.startsWith('item_type_caps.')) return 'survivor_items';
  if (key === 'killer.max_perks') return 'killer_perks';
  if (key === 'killer.max_power_addons') return 'killer_power_addons';
  return 'survivor_perks';
}

/** The differences in counts: a row per side, then everything that is not a single entry. */
export function summarizeDelta({ rules, requirements, combos, limits }: ScopeDelta): DeltaRow[] {
  const total = (values: number[]) => values.reduce((sum, value) => sum + value, 0);
  const sides = RULE_VIEWS.map((view): DeltaRow => {
    const count = (mode: RuleListMode) => total(VIEW_CATEGORIES[view].map((category) => rules[category]?.[mode].length ?? 0));
    return {
      key: view,
      items: [
        { kind: 'banned', count: count('banned'), view, mode: 'banned' },
        { kind: 'allowed', count: count('allowed'), view, mode: 'allowed' },
      ],
    };
  });
  const other = RULE_VIEWS.flatMap((view): DeltaItem[] => {
    const kinds = COMBO_KINDS.filter((kind) => ruleViewOf(COMBO_CATEGORIES[kind]) === view);
    const required = VIEW_CATEGORIES[view].flatMap((category) => requirements[category] ?? []);
    return [
      { kind: 'combos', count: total(kinds.map((kind) => combos[kind]?.added.length ?? 0)), view, mode: 'banned' },
      { kind: 'combosLifted', count: total(kinds.map((kind) => combos[kind]?.lifted.length ?? 0)), view, mode: 'allowed' },
      { kind: 'limits', count: limits.filter(({ key }) => ruleViewOf(limitCategory(key)) === view).length, view },
      { kind: 'required', count: required.filter(({ after }) => after > 0).length, view },
      { kind: 'requiredLifted', count: required.filter(({ after }) => after === 0).length, view },
    ];
  });
  return [...sides, { key: 'other' as const, items: other }]
    .map(({ key, items }) => ({ key, items: items.filter(({ count }) => count > 0) }))
    .filter(({ items }) => items.length > 0);
}

/** A delta ready for the questions of the rule lists. */
export interface DeltaIndex {
  empty: boolean;
  hasEntry: (mode: RuleListMode, category: RuleCategory, slug: string) => boolean;
  /** Whether a combination ban in force comes from the group. */
  hasCombo: (kind: ComboGroup['kind'], perks: readonly string[]) => boolean;
  /** General's combination bans that do not apply here. */
  liftedCombos: (category: RuleCategory) => ComboGroup[];
  limits: ReadonlyMap<string, LimitChange>;
  touches: (category: RuleCategory) => boolean;
}

export function indexDelta(delta: ScopeDelta): DeltaIndex {
  const entries = new Set(
    Object.entries(delta.rules).flatMap(([category, { banned, allowed }]) => [
      ...banned.map((slug) => `banned|${category}|${slug}`),
      ...allowed.map((slug) => `allowed|${category}|${slug}`),
    ]),
  );
  const added = new Set(COMBO_KINDS.flatMap((kind) => (delta.combos[kind]?.added ?? []).map((perks) => `${kind}|${comboKey(perks)}`)));
  const touched = new Set<RuleCategory>([
    ...(Object.keys(delta.rules) as RuleCategory[]),
    ...(Object.keys(delta.requirements) as RuleCategory[]),
    ...COMBO_KINDS.filter((kind) => delta.combos[kind]).map((kind) => COMBO_CATEGORIES[kind]),
    ...delta.limits.map(({ key }) => limitCategory(key)),
  ]);
  return {
    empty: isEmptyDelta(delta),
    hasEntry: (mode, category, slug) => entries.has(`${mode}|${category}|${slug}`),
    hasCombo: (kind, perks) => added.has(`${kind}|${comboKey(perks)}`),
    liftedCombos: (category) =>
      COMBO_KINDS.filter((kind) => COMBO_CATEGORIES[kind] === category).flatMap((kind) => {
        const lifted = delta.combos[kind]?.lifted ?? [];
        return lifted.length > 0 ? [{ kind, combos: lifted.map((perks) => ({ perks })) }] : [];
      }),
    limits: new Map(delta.limits.map((change) => [change.key, change])),
    touches: (category) => touched.has(category),
  };
}

/** Puts what the group changes first, or keeps nothing else. Both parts stay in their order. */
export function arrangeByDelta(result: RuleSearchResult, category: RuleCategory, index: DeltaIndex, changesOnly: boolean): RuleSearchResult {
  const arrange = <T>(list: readonly T[], changed: (entry: T) => boolean): T[] => {
    const first = list.filter(changed);
    return changesOnly ? first : [...first, ...list.filter((entry) => !changed(entry))];
  };
  const matches = (mode: RuleListMode): RuleMatches => {
    const slugs = arrange(result[mode].slugs, (slug) => index.hasEntry(mode, category, slug));
    const combos = result[mode].combos
      // Those among the allowed are all lifted by the group.
      .map(({ kind, combos }) => ({ kind, combos: arrange(combos, ({ perks }) => mode === 'allowed' || index.hasCombo(kind, perks)) }))
      .filter((group) => group.combos.length > 0);
    return { slugs, combos, count: slugs.length + combos.reduce((sum, group) => sum + group.combos.length, 0) };
  };
  return { banned: matches('banned'), allowed: matches('allowed'), outOfPool: result.outOfPool };
}
