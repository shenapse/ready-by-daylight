import { type GameCatalog, getCatalog, type LocalizedText, resolveEntityName } from '@rbd/catalog';
import {
  type ComboRule,
  type CompiledKiller,
  type CompiledRuleset,
  type CompiledGroup,
  type EffectiveKillerConstraints,
  type EffectiveRequirement,
  type EffectiveRules,
  type EffectiveScope,
  POOL_CATEGORIES,
  type PoolCategory,
  RULE_CATEGORIES,
  type RuleCategory,
  type RuleStatus,
  type TeamConstraintValues,
  type VisibilityPolicy,
} from './types.js';
import { comboKey, compareStrings, lookup } from './util.js';
import { completeVisibility } from './visibility.js';

export interface ValueChange<T> {
  before: T | undefined;
  after: T | undefined;
}

export interface ListChange {
  added: string[];
  removed: string[];
}

/** Slugs grouped by the status they moved *to*. */
export interface StatusChange {
  nowAllowed: string[];
  nowBanned: string[];
  nowOutOfPool: string[];
}

export interface ComboChange {
  added: string[][];
  removed: string[][];
}

export interface RequirementDiffEntry {
  slugs: string[];
  count: number;
}

export interface RequirementChange {
  added: RequirementDiffEntry[];
  removed: RequirementDiffEntry[];
  changed: { slugs: string[]; before: number; after: number }[];
}

export interface ConstraintChange extends ValueChange<number> {
  /** YAML path inside `team_constraints` or `killer`, e.g. `item_type_caps.med_kit` or `killer.max_perks`. */
  key: string;
}

export interface ScopeDiff {
  rules: Partial<Record<RuleCategory, StatusChange>>;
  requirements?: Partial<Record<RuleCategory, RequirementChange>>;
  survivorCombos?: ComboChange;
  survivorTeamCombos?: ComboChange;
  killerCombos?: ComboChange;
  /**
   * `undefined` on either side means "no limit". A perk without an override of its own reports the
   * `max_perk_repetition` it follows.
   */
  constraints: ConstraintChange[];
}

export interface PoolDiff {
  untilChapter?: ValueChange<string>;
  untilDate?: ValueChange<string>;
  excludeChapters?: ListChange;
  /** Entities that left (`added`) or re-entered (`removed`) the out-of-pool set. */
  outOfPool: Partial<Record<PoolCategory, ListChange>>;
}

/** Groups a killer joined (`added`) and left (`removed`). */
export interface GroupChange extends ListChange {
  killerSlug: string;
}

export interface AvailabilityChange {
  killerSlug: string;
  from: RuleStatus;
  to: RuleStatus;
}

export interface GroupDefinitionChange {
  slug: string;
  name?: ValueChange<LocalizedText>;
  color?: ValueChange<string>;
  notes?: ValueChange<LocalizedText>;
}

export interface KillerDiff extends ScopeDiff {
  killerSlug: string;
  killerName: string;
  groups?: ListChange;
  availability?: Omit<AvailabilityChange, 'killerSlug'>;
  antiFacecampPermitted?: ValueChange<boolean>;
  notes?: ValueChange<LocalizedText>;
  maps?: StatusChange;
}

export interface RulesetDiff {
  hasChanges: boolean;
  metadata: {
    name?: ValueChange<LocalizedText>;
    description?: ValueChange<LocalizedText>;
    version?: ValueChange<string>;
    visibility?: ValueChange<VisibilityPolicy>;
  };
  pool: PoolDiff;
  /** Changes to the pool + general baseline that every killer inherits. */
  general: ScopeDiff & { notes?: ValueChange<LocalizedText> };
  groups: { added: string[]; removed: string[]; changed: GroupDefinitionChange[] };
  groupChanges: GroupChange[];
  availabilityChanges: AvailabilityChange[];
  /** Killers whose effective rules changed in any way. */
  killers: KillerDiff[];
}

/** Compares the effective outcome of two compiled rulesets. */
export function diffCompiledRulesets(
  before: CompiledRuleset,
  after: CompiledRuleset,
  catalog: GameCatalog = getCatalog(),
): RulesetDiff {
  const killerSlugs = [
    ...new Set([...Object.keys(before.killers), ...Object.keys(after.killers)]),
  ].sort(compareStrings);
  const killers = killerSlugs
    .map((slug) => diffKiller(slug, before.killers[slug], after.killers[slug], catalog))
    .filter((killer) => killer !== undefined);

  const diff: Omit<RulesetDiff, 'hasChanges'> = {
    metadata: defined({
      name: changed(before.name, after.name),
      description: changed(before.description, after.description),
      version: changed(before.version, after.version),
      // A ruleset compiled before a flag existed has its default, which is no change.
      visibility: changed(completeVisibility(before.visibility), completeVisibility(after.visibility)),
    }),
    pool: diffPool(before, after),
    general: {
      ...defined({ notes: changed(before.general.notes, after.general.notes) }),
      ...diffScope(before.baseline, after.baseline),
    },
    groups: diffGroups(before.groups, after.groups),
    groupChanges: killers.flatMap(({ killerSlug, groups }) => (groups ? [{ killerSlug, ...groups }] : [])),
    availabilityChanges: killers.flatMap(({ killerSlug, availability }) =>
      availability ? [{ killerSlug, ...availability }] : [],
    ),
    killers,
  };
  return { hasChanges: !isEmpty(diff), ...diff };
}

/** "-s-tier, +a-tier": the groups a killer left and joined. */
export const groupChangeLabel = ({ added, removed }: ListChange): string =>
  [...removed.map((slug) => `-${slug}`), ...added.map((slug) => `+${slug}`)].join(', ');

function diffKiller(
  killerSlug: string,
  before: CompiledKiller | undefined,
  after: CompiledKiller | undefined,
  catalog: GameCatalog,
): KillerDiff | undefined {
  const entity = lookup(catalog.killers, killerSlug);
  const from = before?.status ?? 'out_of_pool';
  const to = after?.status ?? 'out_of_pool';
  const changes = {
    ...defined({
      groups: diffLists(before?.groupSlugs ?? [], after?.groupSlugs ?? []),
      availability: from !== to ? { from, to } : undefined,
      antiFacecampPermitted: changed(before?.antiFacecampPermitted, after?.antiFacecampPermitted),
      notes: changed(before?.notes, after?.notes),
      maps: diffStatuses(before?.maps, after?.maps),
    }),
    ...diffScope(before, after),
  };
  if (isEmpty(changes)) return undefined;
  return {
    killerSlug,
    killerName: entity ? resolveEntityName(entity) : killerSlug,
    ...changes,
  };
}

function diffScope(
  before: EffectiveScope | undefined,
  after: EffectiveScope | undefined,
): ScopeDiff {
  const rules: ScopeDiff['rules'] = {};
  const requirements: Partial<Record<RuleCategory, RequirementChange>> = {};
  for (const category of RULE_CATEGORIES) {
    const change = diffStatuses(before?.rules[category], after?.rules[category]);
    if (change) rules[category] = change;
    const reqChange = diffRequirements(before?.requirements?.[category], after?.requirements?.[category]);
    if (reqChange) requirements[category] = reqChange;
  }
  return {
    rules,
    ...defined({
      requirements: isEmpty(requirements) ? undefined : requirements,
      survivorCombos: diffCombos(before?.survivorCombos, after?.survivorCombos),
      survivorTeamCombos: diffCombos(before?.survivorTeamCombos, after?.survivorTeamCombos),
      killerCombos: diffCombos(before?.killerCombos, after?.killerCombos),
    }),
    constraints: diffConstraints(
      before?.teamConstraints,
      after?.teamConstraints,
      before?.killerConstraints,
      after?.killerConstraints,
    ),
  };
}

function diffRequirements(
  before: EffectiveRequirement[] = [],
  after: EffectiveRequirement[] = [],
): RequirementChange | undefined {
  const was = new Map(before.map((r) => [comboKey(r.slugs), r]));
  const now = new Map(after.map((r) => [comboKey(r.slugs), r]));
  const added: RequirementDiffEntry[] = [];
  const removed: RequirementDiffEntry[] = [];
  const changedCounts: RequirementChange['changed'] = [];
  for (const [key, req] of now) {
    const prev = was.get(key);
    if (!prev) added.push({ slugs: req.slugs, count: req.count });
    else if (prev.count !== req.count) changedCounts.push({ slugs: req.slugs, before: prev.count, after: req.count });
  }
  for (const [key, req] of was) {
    if (!now.has(key)) removed.push({ slugs: req.slugs, count: req.count });
  }
  const result: RequirementChange = { added, removed, changed: changedCounts };
  return isEmpty(result) ? undefined : result;
}

function diffStatuses(
  before: EffectiveRules | undefined,
  after: EffectiveRules | undefined,
): StatusChange | undefined {
  const entered = (key: 'allowed' | 'banned' | 'outOfPool') => {
    const previous = new Set(before?.[key]);
    return (after?.[key] ?? []).filter((slug) => !previous.has(slug));
  };
  const change: StatusChange = {
    nowAllowed: entered('allowed'),
    nowBanned: entered('banned'),
    nowOutOfPool: entered('outOfPool'),
  };
  return isEmpty(change) ? undefined : change;
}

function diffCombos(before: ComboRule[] = [], after: ComboRule[] = []): ComboChange | undefined {
  const missingFrom = (others: ComboRule[]) => {
    const keys = new Set(others.map((combo) => comboKey(combo.perks)));
    return (combo: ComboRule) => !keys.has(comboKey(combo.perks));
  };
  const change: ComboChange = {
    added: after.filter(missingFrom(before)).map((combo) => combo.perks),
    removed: before.filter(missingFrom(after)).map((combo) => combo.perks),
  };
  return isEmpty(change) ? undefined : change;
}

/** Every limit in effect by YAML path, with the effective repetition limit of each of `perks`. */
function flattenConstraints(
  constraints: TeamConstraintValues | undefined,
  perks: Iterable<string>,
  killerConstraints?: EffectiveKillerConstraints,
): Map<string, number> {
  const flat = new Map<string, number>();
  if (constraints) {
    if (constraints.maxSurvivors !== undefined) flat.set('max_survivors', constraints.maxSurvivors);
    if (constraints.maxPerksPerSurvivor !== undefined) flat.set('max_perks_per_survivor', constraints.maxPerksPerSurvivor);
    if (constraints.maxTotalPerks !== undefined) flat.set('max_total_perks', constraints.maxTotalPerks);
    if (constraints.maxPerkRepetition !== undefined) {
      flat.set('max_perk_repetition', constraints.maxPerkRepetition);
    }
    for (const perk of perks) {
      // The compiler drops overrides equal to the maximum, so a missing one is not a missing limit.
      const limit = lookup(constraints.perkRepetitionOverrides, perk) ?? constraints.maxPerkRepetition;
      if (limit !== undefined) flat.set(`perk_repetition_overrides.${perk}`, limit);
    }
    for (const [type, limit] of Object.entries(constraints.itemTypeCaps)) {
      flat.set(`item_type_caps.${type}`, limit);
    }
  }
  if (killerConstraints) {
    flat.set('killer.max_perks', killerConstraints.maxPerks);
    flat.set('killer.max_power_addons', killerConstraints.maxPowerAddons);
  }
  return flat;
}

function diffConstraints(
  before: TeamConstraintValues | undefined,
  after: TeamConstraintValues | undefined,
  beforeKiller?: EffectiveKillerConstraints,
  afterKiller?: EffectiveKillerConstraints,
): ConstraintChange[] {
  const perks = new Set([
    ...Object.keys(before?.perkRepetitionOverrides ?? {}),
    ...Object.keys(after?.perkRepetitionOverrides ?? {}),
  ]);
  const hasKiller = Boolean(beforeKiller || afterKiller);
  const left = flattenConstraints(
    before,
    perks,
    hasKiller ? (beforeKiller ?? { maxPerks: 4, maxPowerAddons: 2 }) : undefined,
  );
  const right = flattenConstraints(
    after,
    perks,
    hasKiller ? (afterKiller ?? { maxPerks: 4, maxPowerAddons: 2 }) : undefined,
  );
  return [...new Set([...left.keys(), ...right.keys()])]
    .filter((key) => left.get(key) !== right.get(key))
    .sort(compareStrings)
    .map((key) => ({ key, before: left.get(key), after: right.get(key) }));
}

function diffLists(before: readonly string[], after: readonly string[]): ListChange | undefined {
  const change: ListChange = {
    added: after.filter((value) => !before.includes(value)),
    removed: before.filter((value) => !after.includes(value)),
  };
  return isEmpty(change) ? undefined : change;
}

function diffPool({ pool: before }: CompiledRuleset, { pool: after }: CompiledRuleset): PoolDiff {
  const outOfPool: PoolDiff['outOfPool'] = {};
  for (const category of POOL_CATEGORIES) {
    const change = diffLists(before.outOfPool[category], after.outOfPool[category]);
    if (change) outOfPool[category] = change;
  }
  return {
    ...defined({
      untilChapter: changed(before.untilChapter, after.untilChapter),
      untilDate: changed(before.untilDate, after.untilDate),
      excludeChapters: diffLists(before.excludeChapters, after.excludeChapters),
    }),
    outOfPool,
  };
}

function diffGroups(before: CompiledGroup[], after: CompiledGroup[]): RulesetDiff['groups'] {
  const slugs = (groups: CompiledGroup[]) => groups.map((group) => group.slug);
  return {
    added: slugs(after).filter((slug) => !slugs(before).includes(slug)),
    removed: slugs(before).filter((slug) => !slugs(after).includes(slug)),
    changed: after.flatMap((group) => {
      const previous = before.find(({ slug }) => slug === group.slug);
      if (!previous) return [];
      const change = defined({
        name: changed(previous.name, group.name),
        color: changed(previous.color, group.color),
        notes: changed(previous.notes, group.notes),
      });
      return isEmpty(change) ? [] : [{ slug: group.slug, ...change }];
    }),
  };
}

// --- Helpers ---------------------------------------------------------------

function isSame(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  const [left, right] = [a as Record<string, unknown>, b as Record<string, unknown>];
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  return [...keys].every((key) => isSame(left[key], right[key]));
}

function changed<T>(before: T | undefined, after: T | undefined): ValueChange<T> | undefined {
  return isSame(before, after) ? undefined : { before, after };
}

/** Drops keys whose value is `undefined`. */
function defined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

/** True when a diff node contains no change records, however deeply nested. */
function isEmpty(value: unknown): boolean {
  if (value === undefined) return true;
  if (typeof value !== 'object' || value === null) return false;
  return Object.values(value).every(isEmpty);
}
