import type { RuleCategory } from '@rbd/core';

/** A way to read the rules of one scope: a side, or the offerings of both. */
export const RULE_VIEWS = ['killer', 'survivor', 'offerings'] as const;
export type RuleView = (typeof RULE_VIEWS)[number];

export interface RuleSection {
  key: string;
  /** Shown together under one heading. */
  categories: readonly RuleCategory[];
}

/** Every category appears in exactly one view. Offerings are settled for both sides at once. */
export const RULE_VIEW_SECTIONS: Record<RuleView, readonly RuleSection[]> = {
  killer: [
    { key: 'killer_perks', categories: ['killer_perks'] },
    { key: 'killer_power_addons', categories: ['killer_power_addons'] },
  ],
  survivor: [
    { key: 'survivor_perks', categories: ['survivor_perks'] },
    // An add-on only matters with its item, so they are read together.
    { key: 'survivor_equipment', categories: ['survivor_items', 'survivor_item_addons'] },
  ],
  offerings: [
    { key: 'killer_offerings', categories: ['killer_offerings'] },
    { key: 'survivor_offerings', categories: ['survivor_offerings'] },
  ],
};

/** The categories of each view, one after the other. */
export const VIEW_CATEGORIES: Record<RuleView, readonly RuleCategory[]> = {
  killer: RULE_VIEW_SECTIONS.killer.flatMap(({ categories }) => categories),
  survivor: RULE_VIEW_SECTIONS.survivor.flatMap(({ categories }) => categories),
  offerings: RULE_VIEW_SECTIONS.offerings.flatMap(({ categories }) => categories),
};

export function ruleViewOf(category: RuleCategory): RuleView {
  return RULE_VIEWS.find((view) =>
    RULE_VIEW_SECTIONS[view].some((section) => section.categories.includes(category)),
  )!;
}

export type RuleListMode = 'banned' | 'allowed';

const LIST_MODE_KEY = 'rbd:explorer:listMode:v1';

/** Which list a reader looked at last: neither is the one everybody is after. */
export function loadRuleListMode(): RuleListMode {
  try {
    return window.localStorage.getItem(LIST_MODE_KEY) === 'allowed' ? 'allowed' : 'banned';
  } catch {
    return 'banned';
  }
}

export function saveRuleListMode(mode: RuleListMode): void {
  try {
    window.localStorage.setItem(LIST_MODE_KEY, mode);
  } catch {
    // Without storage, the choice lasts for the visit.
  }
}

const CHANGES_ONLY_KEY = 'rbd:explorer:groupChangesOnly:v1';

/** Whether the rules of a group leave out what it shares with the General rules. */
export function loadChangesOnly(): boolean {
  try {
    return window.localStorage.getItem(CHANGES_ONLY_KEY) === 'true';
  } catch {
    return false;
  }
}

export function saveChangesOnly(changesOnly: boolean): void {
  try {
    window.localStorage.setItem(CHANGES_ONLY_KEY, String(changesOnly));
  } catch {
    // Without storage, the choice lasts for the visit.
  }
}

/** Whose rules are on display. A killer of `null` is the one the ruleset opens with. */
export type ExplorerScope =
  | { kind: 'general' }
  | { kind: 'group'; slug: string }
  | { kind: 'killer'; slug: string | null };

const GENERAL_PARAM = 'general';
const GROUP_PREFIX = 'group:';

/** The `scope` of a link to the rules. Absent for the killer the ruleset opens with. */
export function formatScopeParam(scope: ExplorerScope): string | undefined {
  if (scope.kind === 'general') return GENERAL_PARAM;
  if (scope.kind === 'group') return `${GROUP_PREFIX}${scope.slug}`;
  return scope.slug ?? undefined;
}

export function parseScopeParam(value: string | null | undefined): ExplorerScope {
  const param = value?.trim();
  if (!param) return { kind: 'killer', slug: null };
  if (param === GENERAL_PARAM) return { kind: 'general' };
  if (param.startsWith(GROUP_PREFIX)) return { kind: 'group', slug: param.slice(GROUP_PREFIX.length) };
  return { kind: 'killer', slug: param };
}
