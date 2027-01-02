import {
  type AnyRuleset,
  type BuildLoadout,
  comboKey,
  type EffectiveRequirement,
  type RequirementDelta,
  type RuleCategory,
} from '@rbd/core';
import { effectiveMaxSurvivors, getScopeRuleStatus, resolveEffectiveScope } from './buildState';
import { getKiller, getRuleKillerSlug, getSlotKind, type SlotType } from './loadout';

type Translate = (key: string, params?: Record<string, string | number>) => string;

/**
 * How much a requirement leaves open. `strict`: nothing, every player has it. `counted`: who of the Survivors
 * has it. `any_of`: which of several candidates it is. `lifted`: a group waives it.
 */
export type RequiredTier = 'strict' | 'counted' | 'any_of' | 'lifted';

/** How a required entity is marked, wherever it is shown. */
export interface RequiredMarker {
  tier: RequiredTier;
  /** The candidates of one requirement share it. Only with several. */
  groupId?: string;
  count: number;
  /** What `count` counts: slots of the Killer, or Survivors who have it. */
  unit: 'equipped' | 'survivors';
  status: 'info' | 'lifted';
  /** Required, but banned or unavailable too. */
  conflict?: boolean;
}

export interface RequiredGroup {
  id: string;
  slugs: string[];
  marker: RequiredMarker;
  /** What the group on display changes about it. */
  change?: RequirementDelta;
}

const TIER_ORDER: Record<RequiredTier, number> = { strict: 0, counted: 1, any_of: 2, lifted: 3 };

/** The strongest requirement first. Equal ones keep the order of the ruleset, as sorting is stable. */
export function compareRequired(a: RequiredGroup, b: RequiredGroup): number {
  const { tier } = a.marker;
  const byTier = TIER_ORDER[tier] - TIER_ORDER[b.marker.tier];
  if (byTier !== 0 || tier === 'strict' || tier === 'lifted') return byTier;
  const byCount = b.marker.count - a.marker.count;
  return byCount !== 0 || tier === 'counted' ? byCount : a.slugs.length - b.slugs.length;
}

/** The requirements of a category by `compareRequired`, with those that a group lifts. */
export function requiredGroups(
  category: RuleCategory,
  requirements: readonly EffectiveRequirement[] = [],
  {
    maxSurvivors,
    deltas = [],
  }: {
    /** The size of a full team: see `effectiveMaxSurvivors`. */
    maxSurvivors: number;
    deltas?: readonly RequirementDelta[];
  },
): RequiredGroup[] {
  const changes = new Map(deltas.map((delta) => [comboKey(delta.slugs), delta]));
  const isSurvivor = category.startsWith('survivor_');
  const describe = (slugs: string[], count: number, isLifted: boolean): RequiredGroup => {
    const id = comboKey(slugs);
    const change = changes.get(id);
    const tier = isLifted ? 'lifted' : slugs.length > 1 ? 'any_of' : isSurvivor && count < maxSurvivors ? 'counted' : 'strict';
    return {
      id,
      slugs,
      marker: {
        tier,
        ...(slugs.length > 1 && { groupId: id }),
        count,
        unit: isSurvivor ? 'survivors' : 'equipped',
        status: isLifted ? 'lifted' : 'info',
      },
      ...(change && { change }),
    };
  };
  return [
    ...requirements.map(({ slugs, count }) => describe(slugs, count, false)),
    ...deltas.filter(({ after }) => after === 0).map(({ slugs, before }) => describe(slugs, before, true)),
  ].sort(compareRequired);
}

/** The marker of one entity in a requirement. What is waived cannot be in conflict with a ban. */
export function markerIn({ marker }: RequiredGroup, isRestricted: boolean): RequiredMarker {
  return isRestricted && marker.status !== 'lifted' ? { ...marker, conflict: true } : marker;
}

/**
 * The marker of every required entity, in the order to list them. An entity of several requirements has the marker
 * of the strongest.
 */
export function markersBySlug(
  groups: readonly RequiredGroup[],
  isRestricted: (slug: string) => boolean = () => false,
): Map<string, RequiredMarker> {
  const markers = new Map<string, RequiredMarker>();
  for (const group of [...groups].sort(compareRequired)) {
    for (const slug of group.slugs) {
      if (!markers.has(slug)) markers.set(slug, markerIn(group, isRestricted(slug)));
    }
  }
  return markers;
}

export interface PinnedRequirement<T> {
  group: RequiredGroup;
  items: T[];
  /** Further candidates, which a stronger requirement has listed already. */
  listedAbove: T[];
}

/** Splits off the required entries of a list, by requirement. Each entry is listed once. */
export function splitRequired<T extends { slug: string }>(
  items: readonly T[],
  groups: readonly RequiredGroup[] = [],
): { pinned: PinnedRequirement<T>[]; rest: T[] } {
  const bySlug = new Map(items.map((item) => [item.slug, item]));
  const listed = new Set<string>();
  const pinned = groups.flatMap((group) => {
    const candidates = group.slugs.flatMap((slug) => bySlug.get(slug) ?? []);
    const own = candidates.filter(({ slug }) => !listed.has(slug));
    const listedAbove = candidates.filter(({ slug }) => listed.has(slug));
    for (const { slug } of own) listed.add(slug);
    return own.length > 0 ? [{ group, items: own, listedAbove }] : [];
  });
  return { pinned, rest: items.filter(({ slug }) => !listed.has(slug)) };
}

// --- Wording ---------------------------------------------------------------

/** The short wording, for a pill beside the name or above the candidates. */
export function requiredLabel(t: Translate, { tier, count, unit }: RequiredMarker): string {
  switch (tier) {
    case 'lifted':
      return t('explorer.diff.notRequired');
    case 'strict':
      return t(unit === 'survivors' ? 'required.everyone' : 'explorer.constraints.requiredBadge');
    case 'counted':
      return t('explorer.constraints.requiredSurvivors', { count });
    case 'any_of':
      if (count === 1) return t('required.oneOfThese');
      return t(unit === 'survivors' ? 'explorer.constraints.requiredSurvivors' : 'required.someOfThese', { count });
  }
}

/** The whole meaning of a marker in words, for tooltips and screen readers. */
export function requiredDescription(t: Translate, { tier, count, unit }: RequiredMarker): string {
  switch (tier) {
    case 'lifted':
      return t('required.lifted');
    case 'strict':
      return t(unit === 'survivors' ? 'required.everyoneDescription' : 'explorer.constraints.requiredBadge');
    case 'counted':
      return t('required.survivors', { count });
    case 'any_of':
      return t(unit === 'survivors' ? 'required.survivorsAnyOf' : 'required.equippedAnyOf', { count });
  }
}

/** What the colors of a list stand for, the strongest first. */
export function requiredLegend(t: Translate, groups: readonly RequiredGroup[]): { tier: RequiredTier; label: string }[] {
  const tiers = [...new Set([...groups].sort(compareRequired).map(({ marker }) => marker.tier))];
  return tiers.map((tier) => {
    const markers = groups.filter(({ marker }) => marker.tier === tier).map(({ marker }) => marker);
    const label =
      tier === 'any_of'
        ? t('review.anyOf')
        : tier === 'counted' && new Set(markers.map(({ count }) => count)).size > 1
          ? t('required.legendCounted')
          : requiredLabel(t, markers[0]!);
    return { tier, label };
  });
}

// --- A build ---------------------------------------------------------------

export interface CategoryRequirements {
  /** In the order to list them. */
  groups: readonly RequiredGroup[];
  markers: ReadonlyMap<string, RequiredMarker>;
}

/** What the rules require of a build, for its own side only. It does not depend on what is equipped. */
export type BuildRequirements = Partial<Record<RuleCategory, CategoryRequirements>>;

const SLOT_TYPES: readonly SlotType[] = ['perk', 'item', 'addon', 'offering'];

/** Null without rules that are known for the build. */
export function getBuildRequirements(build: BuildLoadout, ruleset: AnyRuleset | null | undefined): BuildRequirements | null {
  const killerSlug = getRuleKillerSlug(build);
  const scope = resolveEffectiveScope(ruleset, killerSlug);
  if (!scope?.requirements) return null;

  const role = getKiller(build) ? 'killer' : 'survivor';
  const maxSurvivors = effectiveMaxSurvivors(ruleset, killerSlug);
  const result: BuildRequirements = {};
  for (const slotType of SLOT_TYPES) {
    const category = getSlotKind({ role, slotType }).ruleCategory;
    if (!category || category === 'killers' || !scope.requirements[category]?.length) continue;
    const groups = requiredGroups(category, scope.requirements[category], { maxSurvivors });
    const markers = markersBySlug(groups, (slug) => getScopeRuleStatus(scope, category, slug).status !== 'allowed');
    result[category] = { groups, markers };
  }
  return result;
}
