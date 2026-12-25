import { getCatalog } from '@rbd/catalog';
import {
  type CompareTarget,
  type CompiledKiller,
  type CompiledRuleset,
  exclusiveGroupConflicts,
  type HotfixOverlay,
  MAX_COMPARE_TARGETS,
  POOL_CATEGORIES,
  RULE_CATEGORIES,
  type RuleCategory,
  type RuledCategory,
  type RuleLayer,
  type RulesetDiff,
  type RuleStatus,
  type StatusChange,
} from '@rbd/core';
import type { ChangeScope } from './draftChanges';
import type { CompareBase, ProjectDetail, SnapshotName } from './types';

// The state and derived data of the project preview, without any rendering.

/** The places of the author view, in the order of its menu: the overview, where rules are set, where they are checked. */
export const PREVIEW_TABS = ['overview', 'general', 'killers', 'groups', 'equipment', 'pool', 'health', 'changes', 'build', 'compare'] as const;
export type PreviewTab = (typeof PREVIEW_TABS)[number];

/** The menu of the author view by purpose. The overview stands above both groups. */
export const PLACE_GROUPS = [
  { id: 'edit', places: ['general', 'killers', 'groups', 'equipment', 'pool'] },
  { id: 'check', places: ['health', 'changes', 'build', 'compare'] },
] as const satisfies readonly { id: string; places: readonly PreviewTab[] }[];
export type PlaceGroup = (typeof PLACE_GROUPS)[number]['id'];

/** The place where an unsaved change is made. The game data version is set beside the pool. */
export const placeOfChange = ({ scope }: { scope: ChangeScope }): PreviewTab =>
  scope.kind === 'killer' ? 'killers' : scope.kind === 'group' ? 'groups' : scope.kind === 'general' ? 'general' : 'pool';

export const COMPARE_BASES: readonly CompareBase[] = ['previous_good', 'baseline', 'published'];
/**
 * Two that exist only in the browser, while editing. `saved`: the saved files a draft started from.
 * `start`: what somebody without an account started from (`/try`), where nothing is saved.
 */
export type PreviewBase = CompareBase | 'saved' | 'start';
export const PREVIEW_BASES: readonly PreviewBase[] = ['saved', ...COMPARE_BASES];
export const RULED_CATEGORIES: readonly RuledCategory[] = [...RULE_CATEGORIES, 'maps'];
/** What the Equipment tab looks up. A power add-on concerns a single killer, whose page has everything on it. */
export const LOOKUP_CATEGORIES: readonly RuledCategory[] = RULED_CATEGORIES.filter((category) => category !== 'killer_power_addons');

/** The parts of a killer's page. */
export const KILLER_SECTIONS = ['basics', 'killer', 'survivor', 'maps', 'limits'] as const;
export type KillerSection = (typeof KILLER_SECTIONS)[number];

/** Whose equipment a category is, which is also how the rules are arranged. */
export const SIDE_CATEGORIES = {
  killer: ['killer_perks', 'killer_power_addons', 'killer_offerings'],
  survivor: ['survivor_perks', 'survivor_items', 'survivor_item_addons', 'survivor_offerings'],
} as const satisfies Record<string, readonly RuleCategory[]>;
export type RuleSide = keyof typeof SIDE_CATEGORIES;
export const RULE_SIDES = ['killer', 'survivor'] as const satisfies readonly RuleSide[];

const SNAPSHOT_NAMES: readonly SnapshotName[] = ['source', 'good', 'previous_good', 'baseline'];

/**
 * What the preview shows, kept in the address: reloading the page or the data, going back, and a link
 * sent to another member of the project all lead to the same place.
 */
export interface PreviewSearch {
  /** Defaults to `good`. */
  snapshot?: SnapshotName;
  base?: PreviewBase;
  /** Set while the files are being edited. */
  edit?: 1;
  /** Defaults to the author view. */
  mode?: 'player';
  /** Defaults to `overview`. */
  tab?: PreviewTab;
  killer?: string;
  /** Defaults to `basics`. */
  section?: KillerSection;
  group?: string;
  category?: RuledCategory;
  entity?: string;
}

const oneOf = <T extends string>(values: readonly T[], value: unknown): T | undefined =>
  values.includes(value as T) ? (value as T) : undefined;
const slug = (value: unknown): string | undefined =>
  typeof value === 'string' && /^[a-z0-9_-]{1,64}$/.test(value) ? value : undefined;

/** Drops everything the page does not understand. */
export function parsePreviewSearch(search: Record<string, unknown>): PreviewSearch {
  // The build check was a part of the killer's page, and links to it are still around.
  const moved = search.tab === 'killers' && search.section === 'build';
  return {
    snapshot: oneOf(SNAPSHOT_NAMES, search.snapshot),
    base: oneOf(PREVIEW_BASES, search.base),
    edit: search.edit === 1 || search.edit === '1' || search.edit === true ? 1 : undefined,
    mode: search.mode === 'player' ? 'player' : undefined,
    tab: moved ? 'build' : oneOf(PREVIEW_TABS, search.tab),
    killer: slug(search.killer),
    section: oneOf(KILLER_SECTIONS, search.section),
    group: slug(search.group),
    category: oneOf(RULED_CATEGORIES, search.category),
    entity: slug(search.entity),
  };
}

/** Where everything about one entity is. */
export function entityPlace(category: RuledCategory, entity: string): Partial<PreviewSearch> {
  const owner = category === 'killer_power_addons' ? getCatalog().powerAddons[entity]?.killerSlug : undefined;
  return owner === undefined ? { tab: 'equipment', category, entity } : { tab: 'killers', killer: owner, section: 'killer' };
}

export interface TrySearch extends PreviewSearch {
  /** Set while the person is turning the draft into a project; survives the login. */
  save?: 1;
}

/** The same places in the editor for visitors, which has one version and is always editing. */
export function parseTrySearch(search: Record<string, unknown>): TrySearch {
  const { mode, tab, killer, section, group, category, entity } = parsePreviewSearch(search);
  return { mode, tab, killer, section, group, category, entity, save: search.save === 1 || search.save === '1' ? 1 : undefined };
}

/** The reference to compare with: the chosen one if there is one, else the version that is live. */
export function pickCompareBase<B extends PreviewBase>(chosen: PreviewBase | undefined, available: readonly B[]): B | null {
  const find = (wanted: PreviewBase | undefined) => available.find((base) => base === wanted);
  return find(chosen) ?? find('start') ?? find('saved') ?? find('published') ?? find('baseline') ?? find('previous_good') ?? null;
}

/** Hotfixes on what the project has published: its ruleset, or its events that have not ended. */
export const liveHotfixes = ({ published, events }: Pick<ProjectDetail, 'published' | 'events'>): HotfixOverlay[] =>
  [published?.version, ...events.filter(({ effectiveStatus }) => effectiveStatus !== 'archived')].flatMap((version) => version?.hotfix ?? []);

/**
 * Loads the preview together with its comparison, both of the same version. They are two requests, and
 * files may be synchronized in between: then the preview is loaded again. `null` when they never agree.
 */
export async function loadSameVersion<P extends { preview: Versioned | null }, C extends { data: Versioned | null }>(
  loadPreview: () => Promise<P>,
  loadComparison: (loaded: P) => Promise<C | null>,
  attempts = 3,
): Promise<{ loaded: P; comparison: C | null } | null> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const loaded = await loadPreview();
    const comparison = await loadComparison(loaded);
    if (isSameVersion(loaded.preview, comparison?.data)) return { loaded, comparison };
  }
  return null;
}

interface Versioned {
  snapshot: { id: string };
}

/** Whether a comparison is about the displayed version. Without one of them there is nothing to mix up. */
export const isSameVersion = (preview: Versioned | null | undefined, comparison: Versioned | null | undefined): boolean =>
  !preview || !comparison || preview.snapshot.id === comparison.snapshot.id;

// --- Membership --------------------------------------------------------------

/** Killers that belong to exactly the same groups. */
export interface MembershipPattern {
  groupSlugs: string[];
  killers: string[];
}

export interface MembershipMap {
  /** Playable killers in groups, by their combination of groups, in the order the groups are declared. */
  patterns: MembershipPattern[];
  /** Playable killers in no group. */
  unassigned: string[];
  banned: string[];
  outOfPool: string[];
}

export function membershipMap(ruleset: CompiledRuleset): MembershipMap {
  const order = new Map(ruleset.groups.map(({ slug: group }, index) => [group, index]));
  const patterns = new Map<string, MembershipPattern>();
  const map: MembershipMap = { patterns: [], unassigned: [], banned: [], outOfPool: [] };
  for (const { killerSlug, status, groupSlugs = [] } of Object.values(ruleset.killers)) {
    if (status === 'out_of_pool') map.outOfPool.push(killerSlug);
    else if (status === 'banned') map.banned.push(killerSlug);
    else if (groupSlugs.length === 0) map.unassigned.push(killerSlug);
    else {
      const key = groupSlugs.join('+');
      const pattern = patterns.get(key) ?? { groupSlugs, killers: [] };
      pattern.killers.push(killerSlug);
      patterns.set(key, pattern);
    }
  }
  const ranks = ({ groupSlugs }: MembershipPattern) => groupSlugs.map((group) => order.get(group) ?? 0);
  map.patterns = [...patterns.values()].sort((a, b) => {
    const [left, right] = [ranks(a), ranks(b)];
    for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
      const difference = (left[i] ?? -1) - (right[i] ?? -1);
      if (difference !== 0) return difference;
    }
    return 0;
  });
  return map;
}

// --- Where bans come from -------------------------------------------------------

export interface BanSource {
  layer: RuleLayer;
  file: string;
  slugs: string[];
}

/**
 * What files other than the killer's own ban against it, each entity once, under the first file that does.
 * Leaves out what the killer's own file bans as well.
 */
export function inheritedBans(killer: Pick<CompiledKiller, 'rules' | 'maps'>, category: RuledCategory): BanSource[] {
  const { banned, provenance } = category === 'maps' ? killer.maps : killer.rules[category];
  const sources = new Map<string, BanSource>();
  for (const entity of banned) {
    const bans = provenance?.[entity]?.checks?.filter(({ outcome }) => outcome === 'banned') ?? [];
    const [first] = bans;
    if (!first || bans.some(({ layer }) => layer === 'killer')) continue;
    const source = sources.get(first.file) ?? { layer: first.layer, file: first.file, slugs: [] };
    source.slugs.push(entity);
    sources.set(first.file, source);
  }
  return [...sources.values()];
}

// --- Comparing targets ---------------------------------------------------------

export interface CompareSelection {
  base: CompareTarget;
  targets: CompareTarget[];
}

export const targetKey = (target: CompareTarget): string =>
  target.kind === 'killer' ? `killer:${target.killerSlug}` : `groups:${[...target.groupSlugs].sort().join('+')}`;

export const GENERAL_ONLY: CompareTarget = { kind: 'groups', groupSlugs: [] };

/** Compares everything chosen so far with a new base. */
export const compareFromTarget = ({ targets }: CompareSelection, base: CompareTarget): CompareSelection => ({
  base,
  targets: targets.filter((other) => targetKey(other) !== targetKey(base)),
});

/** Adds a target unless it is there already or the comparison is full. */
export function addCompareTarget({ base, targets }: CompareSelection, target: CompareTarget): CompareSelection {
  const taken = [base, ...targets].map(targetKey);
  if (taken.includes(targetKey(target)) || targets.length >= MAX_COMPARE_TARGETS) return { base, targets };
  return { base, targets: [...targets, target] };
}

/** Makes a target the base; the old base takes its place. */
export function swapCompareBase({ base, targets }: CompareSelection, index: number): CompareSelection {
  const next = targets[index];
  return next ? { base: next, targets: targets.map((target, i) => (i === index ? base : target)) } : { base, targets };
}

/** Keeps only what the ruleset still has, after the files changed. */
export function pruneCompareSelection(ruleset: CompiledRuleset, { base, targets }: CompareSelection): CompareSelection {
  const groups = new Set(ruleset.groups.map((group) => group.slug));
  const exists = (target: CompareTarget) =>
    target.kind === 'killer'
      ? (ruleset.killers[target.killerSlug]?.status ?? 'out_of_pool') !== 'out_of_pool'
      : target.groupSlugs.every((group) => groups.has(group)) && exclusiveGroupConflicts(ruleset, target.groupSlugs).length === 0;
  const kept = targets.filter(exists);
  return exists(base) && kept.length === targets.length ? { base, targets } : { base: exists(base) ? base : GENERAL_ONLY, targets: kept };
}

/** Whether a playable killer belongs to exactly these groups. */
export function isExistingStack({ patterns, unassigned }: MembershipMap, groupSlugs: readonly string[]): boolean {
  if (groupSlugs.length === 0) return unassigned.length > 0;
  return patterns.some((pattern) => pattern.groupSlugs.length === groupSlugs.length && pattern.groupSlugs.every((group) => groupSlugs.includes(group)));
}

/** Groups that cannot join the given ones, because a set allows only one of them. */
export function blockedGroups(ruleset: CompiledRuleset, groupSlugs: readonly string[]): Set<string> {
  return new Set(
    ruleset.groups
      .map((group) => group.slug)
      .filter((group) => !groupSlugs.includes(group) && exclusiveGroupConflicts(ruleset, [...groupSlugs, group]).length > 0),
  );
}

// --- Changes -------------------------------------------------------------------

/** Per killer and category, the entities whose ruling changed, with their new one. */
export type ChangeIndex = ReadonlyMap<string, ReadonlyMap<string, RuleStatus>>;

const changeKey = (killerSlug: string, category: RuledCategory) => `${killerSlug}|${category}`;

export function indexChanges(diff: RulesetDiff | null | undefined): ChangeIndex {
  const index = new Map<string, Map<string, RuleStatus>>();
  const add = (killerSlug: string, category: RuledCategory, change: StatusChange | undefined) => {
    if (!change) return;
    index.set(
      changeKey(killerSlug, category),
      new Map<string, RuleStatus>([
        ...change.nowAllowed.map((entity) => [entity, 'allowed'] as const),
        ...change.nowBanned.map((entity) => [entity, 'banned'] as const),
        ...change.nowOutOfPool.map((entity) => [entity, 'out_of_pool'] as const),
      ]),
    );
  };
  for (const killer of diff?.killers ?? []) {
    for (const category of RULE_CATEGORIES) add(killer.killerSlug, category, killer.rules[category]);
    add(killer.killerSlug, 'maps', killer.maps);
  }
  return index;
}

export const changedStatus = (index: ChangeIndex, killerSlug: string, category: RuledCategory, entity: string): RuleStatus | undefined =>
  index.get(changeKey(killerSlug, category))?.get(entity);

/** How many rulings of a category changed against one killer. */
export const changedCount = (index: ChangeIndex, killerSlug: string, category: RuledCategory): number => index.get(changeKey(killerSlug, category))?.size ?? 0;

export interface ChangeSummary {
  killers: number;
  groups: number;
  pool: number;
  newlyAllowed: number;
  newlyProhibited: number;
}

/** The size of a comparison at a glance. */
export function summarizeChanges(diff: RulesetDiff, review: { newlyAllowed: unknown[]; newlyProhibited: unknown[] }): ChangeSummary {
  return {
    killers: diff.killers.length,
    groups: diff.groups.added.length + diff.groups.removed.length + diff.groups.changed.length,
    pool: POOL_CATEGORIES.reduce((sum, category) => {
      const change = diff.pool.outOfPool[category];
      return sum + (change ? change.added.length + change.removed.length : 0);
    }, 0),
    newlyAllowed: review.newlyAllowed.length,
    newlyProhibited: review.newlyProhibited.length,
  };
}
