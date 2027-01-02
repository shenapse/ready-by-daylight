import { getCatalog } from '@rbd/catalog';
import {
  classifyPath,
  type CompareTarget,
  type CompiledKiller,
  type CompiledRuleset,
  exclusiveGroupConflicts,
  type HealthEntry,
  type HealthItem,
  type HotfixOverlay,
  MAX_COMPARE_TARGETS,
  type MutationScope,
  POOL_CATEGORIES,
  type PoolCategory,
  RULE_CATEGORIES,
  type RuleCategory,
  type RuledCategory,
  type RuleLayer,
  type RulesetDiff,
  type RuleStatus,
  type StatusChange,
} from '@rbd/core';
import { type ChangeScope, type DraftChange, sameScope } from './draftChanges';
import { LOOKUP_FILTERS, type LookupFilter } from './lookup';
import { RULE_VIEWS, type RuleView, ruleViewOf } from './ruleViews';
import type { CompareBase, CompareRef, HistorySnapshot, ProjectDetail, SnapshotId, SnapshotName, SnapshotRef } from './types';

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

/** The page of one file. */
export type SectionPlace = Exclude<ChangeScope, { kind: 'project' }>;

/** The part of a page that shows a change of the draft; `undefined` for one that is elsewhere, or above the parts. */
export function sectionOfChange({ scope, subject, before, after }: DraftChange, place: SectionPlace): EditorSection | undefined {
  // Who is in a group is set for the killer, but shown on the group's page as well.
  if (place.kind === 'group' && subject.kind === 'groups' && before.is === 'groups' && after.is === 'groups') {
    return before.slugs.includes(place.groupSlug) !== after.slugs.includes(place.groupSlug) ? 'basics' : undefined;
  }
  if (!sameScope(scope, place)) return undefined;
  switch (subject.kind) {
    case 'group':
    case 'name':
    case 'color':
    case 'exclusive':
    case 'groups':
    case 'antiFacecamp':
      return 'basics';
    case 'notes':
      // A killer has them above the parts.
      return place.kind === 'killer' ? undefined : 'basics';
    case 'limit':
      return 'limits';
    case 'combo':
      return subject.combo === 'killerCombos' ? 'killer' : 'survivor';
    case 'poolEntry':
      return subject.category;
    case 'entry':
    case 'list':
    case 'rarity':
    case 'allowedRarity':
    case 'require':
      return subject.category === 'maps' ? 'maps' : ruleViewOf(subject.category);
    default:
      return undefined;
  }
}
export type EditorSection = GeneralSection | KillerSection | GroupSection | PoolCategory;

export const COMPARE_BASES: readonly CompareBase[] = ['previous_good', 'baseline', 'published'];
/**
 * Two that exist only in the browser, while editing. `saved`: the saved files a draft started from.
 * `start`: what somebody without an account started from (`/editor`), where nothing is saved.
 */
export type PreviewBase = CompareRef | 'saved' | 'start';
export const PREVIEW_BASES: readonly Exclude<PreviewBase, SnapshotId>[] = ['saved', ...COMPARE_BASES];
export const RULED_CATEGORIES: readonly RuledCategory[] = [...RULE_CATEGORIES, 'maps'];
/** What the Equipment tab looks up. A power add-on concerns a single killer, whose page has everything on it. */
export const LOOKUP_CATEGORIES: readonly RuledCategory[] = RULED_CATEGORIES.filter((category) => category !== 'killer_power_addons');

/** The parts of the pages where rules are set. Offerings belong to neither side: both have theirs in one part. */
export const GENERAL_SECTIONS = ['basics', ...RULE_VIEWS, 'limits'] as const;
export type GeneralSection = (typeof GENERAL_SECTIONS)[number];
export const KILLER_SECTIONS = ['basics', ...RULE_VIEWS, 'maps', 'limits'] as const;
export type KillerSection = (typeof KILLER_SECTIONS)[number];
export const GROUP_SECTIONS = ['basics', ...RULE_VIEWS, 'limits', 'exceptions', 'result'] as const;
export type GroupSection = (typeof GROUP_SECTIONS)[number];
export const POOL_SECTIONS: readonly PoolCategory[] = ['killers', 'perks', 'items', 'addons', 'offerings', 'maps'];

const SNAPSHOT_NAMES: readonly SnapshotName[] = ['source', 'good', 'previous_good', 'baseline'];
const SNAPSHOT_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export const isSnapshotId = (value: unknown): value is SnapshotId => typeof value === 'string' && SNAPSHOT_ID.test(value);
const snapshotId = (value: unknown): SnapshotId | undefined => (isSnapshotId(value) ? value : undefined);

/** What a version is called: by its role, or by its revision when it was chosen from the history. */
export function snapshotLabel(
  t: (key: string, params?: Record<string, string | number>) => string,
  ref: SnapshotRef | PreviewBase,
  history: readonly Pick<HistorySnapshot, 'id' | 'revision'>[] | null | undefined,
): string {
  if (!isSnapshotId(ref)) return t(`workspace.snapshot.${ref}`);
  const revision = history?.find(({ id }) => id === ref)?.revision;
  return revision === undefined ? t('workspace.history.version') : t('workspace.revision', { revision });
}

/**
 * What the preview shows, kept in the address: reloading the page or the data, going back, and a link
 * sent to another member of the project all lead to the same place.
 */
export interface PreviewSearch {
  /** Defaults to `good`. */
  snapshot?: SnapshotRef;
  base?: PreviewBase;
  /** Set while the files are being edited. */
  edit?: 1;
  /** Defaults to the author view. */
  mode?: 'player';
  /** Defaults to `overview`. */
  tab?: PreviewTab;
  killer?: string;
  /** The part of the killer's page. Defaults to `basics`. */
  section?: KillerSection;
  group?: string;
  /** The parts of the other pages. Each has its own, so that coming back to a page finds it as it was. */
  generalSection?: GeneralSection;
  groupSection?: GroupSection;
  /** Defaults to `killers`. */
  poolSection?: PoolCategory;
  /** What the lookup is narrowed to. See `lookupFilterOf`. */
  filter?: LookupFilter;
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
    snapshot: oneOf(SNAPSHOT_NAMES, search.snapshot) ?? snapshotId(search.snapshot),
    base: oneOf(PREVIEW_BASES, search.base) ?? snapshotId(search.base),
    edit: search.edit === 1 || search.edit === '1' || search.edit === true ? 1 : undefined,
    mode: search.mode === 'player' ? 'player' : undefined,
    tab: moved ? 'build' : oneOf(PREVIEW_TABS, search.tab),
    killer: slug(search.killer),
    section: oneOf(KILLER_SECTIONS, search.section),
    group: slug(search.group),
    generalSection: oneOf(GENERAL_SECTIONS, search.generalSection),
    groupSection: oneOf(GROUP_SECTIONS, search.groupSection),
    poolSection: oneOf(POOL_SECTIONS, search.poolSection),
    filter: oneOf(LOOKUP_FILTERS, search.filter),
    category: oneOf(RULED_CATEGORIES, search.category),
    entity: slug(search.entity),
  };
}

/**
 * Where the author is, as far as it has a scroll position of its own. What other places have selected
 * is left out: it may change while the author is away.
 */
export function authorPlace(search: PreviewSearch): string {
  const { tab = 'overview' } = search;
  const { selection, section } = placeParts(search);
  return [tab, selection, section].join('|');
}

/** What is open in a place, and which part of it. */
export function placeParts({ tab, killer, section, group, generalSection, groupSection, poolSection, category, entity }: PreviewSearch): { selection: string; section: string } {
  switch (tab) {
    case 'general':
      return { selection: '', section: generalSection ?? 'basics' };
    case 'killers':
      return { selection: killer ?? '', section: section ?? 'basics' };
    case 'groups':
      return { selection: group ?? '', section: groupSection ?? 'basics' };
    case 'pool':
      return { selection: '', section: poolSection ?? 'killers' };
    case 'equipment':
      return { selection: entity === undefined ? '' : `${category ?? ''}:${entity}`, section: '' };
    default:
      return { selection: '', section: '' };
  }
}

/** Where everything about one entity is. */
export function entityPlace(category: RuledCategory, entity: string): Partial<PreviewSearch> {
  const owner = category === 'killer_power_addons' ? getCatalog().powerAddons[entity]?.killerSlug : undefined;
  return owner === undefined ? { tab: 'equipment', category, entity } : { tab: 'killers', killer: owner, section: 'killer' };
}

// --- Links to what is edited ----------------------------------------------------

/** Names a file in a key or the value of an option. */
export const scopeId = (scope: MutationScope): string =>
  scope.kind === 'general' ? 'general' : scope.kind === 'group' ? `group:${scope.groupSlug}` : `killer:${scope.killerSlug}`;

/** Names the card of one category in one file, which can be folded and linked to. */
export const ruleCardId = (scope: MutationScope, category: RuledCategory): string => `${scopeId(scope)}:${category}`;

/** Names the card with the combination bans of one file for one side. */
export const comboCardId = (scope: MutationScope, side: 'killer' | 'survivor'): string =>
  `combo:${scopeId(scope)}:${side === 'killer' ? 'killerCombos' : 'survivorCombos'}`;

/** Names the head of a killer's page, with whether it can be played and its notes. */
export const killerHeadId = (killerSlug: string): string => `killer-head:${killerSlug}`;

/** The conditions of the pool, which stand above its parts. */
export const POOL_CONDITIONS_CARD = 'pool:conditions';

/**
 * Where a link leads, for `PreviewNavigation.open`. `search` names the whole place, with `undefined` for
 * what is its default: a card is only found in the place that was asked for.
 */
export interface PlaceTarget {
  search: Partial<PreviewSearch>;
  card?: string;
}

const target = (search: Partial<PreviewSearch>, card?: string): PlaceTarget => ({ search: { ...search, mode: undefined }, ...(card !== undefined && { card }) });

type RuleSectionOf = RuleView | 'maps' | 'limits' | undefined;

/** One part of the page of one file with rules. `null` for a file that the ruleset does not have (any more). */
function scopeTarget(scope: MutationScope, section: RuleSectionOf, card: string | undefined, ruleset: CompiledRuleset): PlaceTarget | null {
  // Only a killer has maps of its own.
  const shared = section === 'maps' ? undefined : section;
  switch (scope.kind) {
    case 'general':
      return target({ tab: 'general', generalSection: shared }, card);
    case 'group':
      return ruleset.groups.some(({ slug: group }) => group === scope.groupSlug) ? target({ tab: 'groups', group: scope.groupSlug, groupSection: shared }, card) : null;
    case 'killer':
      return Object.hasOwn(ruleset.killers, scope.killerSlug) ? target({ tab: 'killers', killer: scope.killerSlug, section }, card) : null;
  }
}

const sectionOfCategory = (category: RuledCategory): RuleView | 'maps' => (category === 'maps' ? 'maps' : ruleViewOf(category));
const poolTarget = (category?: PoolCategory, card?: string) => target({ tab: 'pool', poolSection: category === 'killers' ? undefined : category }, card);

/** Where a change of the draft is edited; `null` when nothing is left to edit there. */
export function changeTarget({ scope, subject, after }: DraftChange, ruleset: CompiledRuleset): PlaceTarget | null {
  if (scope.kind === 'project') return poolTarget(undefined, POOL_CONDITIONS_CARD);
  if (scope.kind === 'pool') {
    switch (subject.kind) {
      // The part starts with what is not saved in it, so there is no card to look for.
      case 'poolEntry':
        return poolTarget(subject.category);
      case 'entry':
      case 'list':
        return poolTarget('maps');
      default:
        return poolTarget(undefined, POOL_CONDITIONS_CARD);
    }
  }
  const to = (section?: RuleSectionOf, card?: string) => scopeTarget(scope, section, card, ruleset);
  switch (subject.kind) {
    case 'entry':
    case 'list':
    case 'rarity':
    case 'allowedRarity':
    case 'require':
      return to(sectionOfCategory(subject.category), ruleCardId(scope, subject.category));
    case 'combo': {
      const side = subject.combo === 'killerCombos' ? 'killer' : 'survivor';
      return to(side, comboCardId(scope, side));
    }
    case 'limit':
      return to('limits');
    case 'group':
      return after.is === 'state' && after.state === 'deleted' ? null : to();
    case 'status':
    case 'notes':
      return to(undefined, scope.kind === 'killer' ? killerHeadId(scope.killerSlug) : undefined);
    default:
      return to();
  }
}

const POOL_SECTION_OF: Record<RuleCategory, PoolCategory> = {
  killer_perks: 'perks',
  survivor_perks: 'perks',
  survivor_items: 'items',
  survivor_item_addons: 'addons',
  killer_power_addons: 'addons',
  killer_offerings: 'offerings',
  survivor_offerings: 'offerings',
};

/** Whether a finding is about the ruleset as a whole rather than a line of a file. */
export const isNotice = (code: HealthEntry['code']) => code === 'killer_without_rules' || code === 'no_maps_allowed' || code === 'category_empty';

/** Where a notice, which no single file causes, is seen for one of its killers. Cards exist only while `editing`. */
export function noticeKillerTarget(code: HealthEntry['code'], category: RuleCategory | undefined, killerSlug: string, ruleset: CompiledRuleset, editing: boolean): PlaceTarget | null {
  const scope: MutationScope = { kind: 'killer', killerSlug };
  const about = code === 'no_maps_allowed' ? 'maps' : code === 'category_empty' ? category : undefined;
  return scopeTarget(scope, about && sectionOfCategory(about), about && editing ? ruleCardId(scope, about) : undefined, ruleset);
}

/** Where a finding is dealt with; `null` when no place is about it, or a notice concerns several killers. */
export function healthTarget(code: HealthEntry['code'], { scope, category, file, killers }: HealthItem, ruleset: CompiledRuleset, editing: boolean): PlaceTarget | null {
  const [only] = killers.length === 1 ? killers : [];
  if (isNotice(code)) return only === undefined ? null : noticeKillerTarget(code, category, only, ruleset, editing);
  if (scope) {
    const owner: MutationScope = scope.kind === 'general' ? scope : scope.kind === 'group' ? { kind: 'group', groupSlug: scope.slug } : { kind: 'killer', killerSlug: scope.slug };
    return scopeTarget(owner, category && sectionOfCategory(category), category && editing ? ruleCardId(owner, category) : undefined, ruleset);
  }
  switch (file === undefined ? undefined : classifyPath(file).kind) {
    case 'pool':
      return poolTarget(category && POOL_SECTION_OF[category]);
    case 'manifest':
      return poolTarget(undefined, editing ? POOL_CONDITIONS_CARD : undefined);
    case 'assignment':
      return (
        (only === undefined ? null : scopeTarget({ kind: 'killer', killerSlug: only }, undefined, undefined, ruleset)) ??
        target({ tab: 'groups', group: undefined, groupSection: undefined })
      );
    default:
      return null;
  }
}

/** Whether a link would change nothing: it leads to where the author is, and asks for no card there. */
export const leadsNowhere = (search: PreviewSearch, to: PlaceTarget): boolean =>
  to.card === undefined && search.mode !== 'player' && authorPlace({ ...search, ...to.search }) === authorPlace(search);

export interface EditorSearch extends PreviewSearch {
  /** Set while the person is turning the draft into a project; survives the login. */
  save?: 1;
  /** The short guide is open. Links from the documentation set it. */
  guide?: 1;
}

/** The same places in the Web Editor, which has one version and is always editing. */
export function parseEditorSearch(search: Record<string, unknown>): EditorSearch {
  const { snapshot: _snapshot, base: _base, edit: _edit, ...places } = parsePreviewSearch(search);
  const flag = (value: unknown) => (value === 1 || value === '1' ? 1 : undefined);
  return { ...places, save: flag(search.save), guide: flag(search.guide) };
}

/**
 * The reference to compare with: the chosen one if there is one, else the version that is live. One from the
 * history is not looked up: the server knows whether it is still there.
 */
export function pickCompareBase<B extends PreviewBase>(chosen: PreviewBase | undefined, available: readonly B[]): B | SnapshotId | null {
  if (isSnapshotId(chosen)) return chosen;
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
