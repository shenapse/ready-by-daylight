import type { EntityCategory } from '@rbd/catalog';
import type {
  ComboChange,
  KillerDiff,
  ListChange,
  RequirementChange,
  RuleCategory,
  RulesetDiff,
  ScopeDiff,
  StatusChange,
} from '@rbd/core';
import { createSlugFilter, type SlugFilter } from './entitySearch';

const DIFF_ENTITY_CATEGORIES: EntityCategory[] = [
  'chapter',
  'killer',
  'perk',
  'item',
  'item_addon',
  'power_addon',
  'offering',
  'map',
];

function filterList(change: ListChange, matches: SlugFilter): ListChange | undefined {
  const added = change.added.filter(matches);
  const removed = change.removed.filter(matches);
  return added.length + removed.length > 0 ? { added, removed } : undefined;
}

function filterStatus(change: StatusChange, matches: SlugFilter): StatusChange | undefined {
  const next: StatusChange = {
    nowAllowed: change.nowAllowed.filter(matches),
    nowBanned: change.nowBanned.filter(matches),
    nowOutOfPool: change.nowOutOfPool.filter(matches),
  };
  return Object.values(next).some((slugs) => slugs.length > 0) ? next : undefined;
}

function filterCombos(
  change: ComboChange | undefined,
  matches: SlugFilter,
): ComboChange | undefined {
  if (!change) return undefined;
  const added = change.added.filter((perks) => perks.some(matches));
  const removed = change.removed.filter((perks) => perks.some(matches));
  return added.length + removed.length > 0 ? { added, removed } : undefined;
}

function filterEntries<K extends string, V>(
  record: Partial<Record<K, V>>,
  filter: (value: V) => V | undefined,
): Partial<Record<K, V>> {
  const entries = (Object.entries(record) as [K, V][]).flatMap(([key, value]) => {
    const next = filter(value);
    return next === undefined ? [] : [[key, next] as const];
  });
  return Object.fromEntries(entries) as Partial<Record<K, V>>;
}

function filterRequirements(
  change: RequirementChange,
  matches: SlugFilter,
): RequirementChange | undefined {
  const added = change.added.filter((req) => req.slugs.some(matches));
  const removed = change.removed.filter((req) => req.slugs.some(matches));
  const changed = change.changed.filter((req) => req.slugs.some(matches));
  return added.length + removed.length + changed.length > 0 ? { added, removed, changed } : undefined;
}

function filterScope(scope: ScopeDiff, matches: SlugFilter): ScopeDiff {
  const requirements = scope.requirements
    ? filterEntries<RuleCategory, RequirementChange>(scope.requirements, (change) => filterRequirements(change, matches))
    : undefined;
  return {
    rules: filterEntries<RuleCategory, StatusChange>(scope.rules, (c) => filterStatus(c, matches)),
    ...(requirements && Object.keys(requirements).length > 0 ? { requirements } : {}),
    survivorCombos: filterCombos(scope.survivorCombos, matches),
    survivorTeamCombos: filterCombos(scope.survivorTeamCombos, matches),
    killerCombos: filterCombos(scope.killerCombos, matches),
    // Only `perk_repetition_overrides.<perk>` ends in an entity.
    constraints: scope.constraints.filter(
      ({ key }) =>
        key.startsWith('perk_repetition_overrides.') && matches(key.slice(key.indexOf('.') + 1)),
    ),
  };
}

function scopeHasChanges(scope: ScopeDiff): boolean {
  return (
    Object.keys(scope.rules).length > 0 ||
    Object.keys(scope.requirements ?? {}).length > 0 ||
    scope.constraints.length > 0 ||
    Boolean(scope.survivorCombos ?? scope.survivorTeamCombos ?? scope.killerCombos)
  );
}

function diffSlugs(diff: RulesetDiff): Set<string> {
  const slugs = new Set<string>();
  // Runs the filter with a predicate that only records what it is asked about.
  applyFilter(diff, (slug) => {
    slugs.add(slug);
    return false;
  });
  return slugs;
}

function applyFilter(diff: RulesetDiff, matches: SlugFilter, matchesGroup: SlugFilter = () => false): RulesetDiff {
  const { excludeChapters, outOfPool } = diff.pool;
  const pool: RulesetDiff['pool'] = {
    excludeChapters: excludeChapters && filterList(excludeChapters, matches),
    outOfPool: filterEntries(outOfPool, (change: ListChange) => filterList(change, matches)),
  };
  const general = filterScope(diff.general, matches);
  const groups = {
    added: diff.groups.added.filter(matchesGroup),
    removed: diff.groups.removed.filter(matchesGroup),
    changed: diff.groups.changed.filter(({ slug }) => matchesGroup(slug)),
  };
  const groupChanges = diff.groupChanges.filter((change) =>
    matches(change.killerSlug) || change.added.some(matchesGroup) || change.removed.some(matchesGroup),
  );
  const availabilityChanges = diff.availabilityChanges.filter((c) => matches(c.killerSlug));
  const killers = diff.killers.flatMap((killer): KillerDiff[] => {
    // Someone looking up a killer wants everything that changed for that killer.
    if (matches(killer.killerSlug)) return [killer];
    const scope = filterScope(killer, matches);
    const maps = killer.maps && filterStatus(killer.maps, matches);
    if (!maps && !scopeHasChanges(scope)) return [];
    const { killerSlug, killerName } = killer;
    return [{ killerSlug, killerName, ...scope, maps }];
  });
  return {
    ...diff,
    hasChanges:
      Boolean(pool.excludeChapters) ||
      Object.keys(pool.outOfPool).length > 0 ||
      scopeHasChanges(general) ||
      groups.added.length + groups.removed.length + groups.changed.length > 0 ||
      groupChanges.length + availabilityChanges.length + killers.length > 0,
    pool,
    general,
    groups,
    groupChanges,
    availabilityChanges,
    killers,
  };
}

/** Keeps the changes that mention a matching entity. A blank query returns the diff unchanged. */
export function searchDiff(diff: RulesetDiff, query: string, locale: string): RulesetDiff {
  if (!query.trim()) return diff;
  const matches = createSlugFilter(query, DIFF_ENTITY_CATEGORIES, diffSlugs(diff), locale);
  if (!matches) return diff;

  // Group names are organizer-defined and cannot be looked up in the game catalog.
  const needle = query.trim().toLowerCase();
  const includesQuery = (text: string) => text.toLowerCase().includes(needle);
  const namedGroups = new Set<string>();
  for (const { slug, name } of diff.groups.changed) {
    if (!name) continue;
    for (const text of [name.before, name.after]) {
      if (typeof text === 'string' ? includesQuery(text) : Object.values(text ?? {}).some(includesQuery)) {
        namedGroups.add(slug);
      }
    }
  }
  return applyFilter(diff, matches, (slug) => includesQuery(slug) || namedGroups.has(slug));
}
