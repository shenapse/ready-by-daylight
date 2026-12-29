import { type GameCatalog, getCatalog, type LocalizedText } from '@rbd/catalog';
import {
  admittingRarity,
  COMBO_KINDS,
  type ComboBan,
  type ComboKind,
  type ComboRuleMutation,
  compareCatalogVersions,
  compiledPoolMapList,
  type CompiledRuleset,
  coversMatchup,
  entitiesOf,
  entityPool,
  knownCatalogVersions,
  type MapList,
  type MapListPatch,
  type Matchup,
  type MutationScope,
  type PoolEntriesPatch,
  POOL_CATEGORIES,
  type PoolCategory,
  type PoolList,
  type RarityAllowance,
  type RarityBan,
  type ReasonedEntry,
  type ReviewLimitKind,
  type RuleBlock,
  type RuleCategory,
  type RuleException,
  type RuleListKind,
  type ScopeRules,
  type TeamConstraintsPatch,
  type TeamConstraintValues,
} from '@rbd/core';
import type { DraftOperation } from './draftOperations';
import { resolveRuleEntity } from './ruleCategories';

// What the structured editor needs to know about the authored rules, without any rendering.

/** What one file says about one entity, whatever other files say. */
export interface AuthoredVerdict {
  /** The kind of list the file uses for the category. */
  list: RuleListKind | undefined;
  /** The file's list prohibits the entity. */
  banned: boolean;
  /** Who is exempt from that. */
  exceptions: RuleException[];
  /** What the whitelist lets the entity through by, whether or not it also names the entity. */
  allowedBy?: RarityAllowance;
  /** The ban of the entity's rarity, with the exceptions that cover the entity. */
  rarity?: RarityBan;
}

export function authoredVerdict(rules: ScopeRules | undefined, category: RuleCategory, slug: string): AuthoredVerdict {
  const block = rules?.rules[category];
  if (!block) return { list: undefined, banned: false, exceptions: [] };
  const entity = resolveRuleEntity(category, slug);
  const ban = entity && 'rarity' in entity ? block.banRarities.find(({ rarity }) => rarity === entity.rarity) : undefined;
  const rarity = ban && { rarity: ban.rarity, except: ban.except.filter((exception) => exception.slug === undefined || exception.slug === slug) };
  if (block.list === 'whitelist') {
    const allowedBy = block.whitelistRarities?.[admittingRarity(getCatalog(), category, slug, block.whitelistRarities)];
    return {
      list: 'whitelist',
      banned: !block.whitelist.includes(slug) && !allowedBy,
      ...(allowedBy && { allowedBy }),
      exceptions: block.whitelistExceptions.filter((exception) => exception.slug === slug),
      rarity,
    };
  }
  const entry = block.blacklist.find((candidate) => candidate.slug === slug);
  return { list: block.list, banned: entry !== undefined, exceptions: entry?.except ?? [], rarity };
}

export function rulesOfScope(ruleset: CompiledRuleset, scope: MutationScope): ScopeRules | undefined {
  switch (scope.kind) {
    case 'general':
      return ruleset.general;
    case 'group':
      return ruleset.groups.find(({ slug }) => slug === scope.groupSlug);
    case 'killer':
      return Object.hasOwn(ruleset.killers, scope.killerSlug) ? ruleset.killers[scope.killerSlug]!.overrides : undefined;
  }
}

/** Every group that shares an exclusive set with this one. */
export const exclusiveWithOf = (ruleset: Pick<CompiledRuleset, 'exclusiveGroups'>, groupSlug: string): string[] => [
  ...new Set((ruleset.exclusiveGroups ?? []).filter((set) => set.includes(groupSlug)).flat().filter((slug) => slug !== groupSlug)),
];

// --- Whole lists -----------------------------------------------------------------

/** The list one file uses for a category. `list: null` means that it has none, and `slugs` is empty. */
export interface RuleListState {
  list: RuleListKind | null;
  slugs: string[];
  /** The rarities a whitelist of add-ons lets through besides. Absent when there are none. */
  rarities?: RarityAllowance[];
}

export function ruleListState(block: RuleBlock | undefined): RuleListState {
  if (!block?.list) return { list: null, slugs: [] };
  if (block.list === 'blacklist') return { list: 'blacklist', slugs: block.blacklist.map(({ slug }) => slug) };
  return {
    list: 'whitelist',
    slugs: block.whitelist,
    ...(block.whitelistRarities && { rarities: block.whitelistRarities.map(({ index: _, ...allowance }) => allowance) }),
  };
}

/** Whether a list lets an add-on through by its rarity. */
export const letThroughByRarity = ({ rarities }: Pick<RuleListState, 'rarities'>, slug: string): boolean =>
  (['killer_power_addons', 'survivor_item_addons'] as const).some((category) => admittingRarity(getCatalog(), category, slug, rarities) >= 0);

const prohibits = ({ list, slugs, rarities }: RuleListState): ((slug: string) => boolean) => {
  if (list === null) return () => false;
  const listed = new Set(slugs);
  if (list === 'blacklist') return (slug) => listed.has(slug);
  return (slug) => !listed.has(slug) && !letThroughByRarity({ rarities }, slug);
};

const sameRarities = ({ rarities: a = [] }: RuleListState, { rarities: b = [] }: RuleListState): boolean => {
  const keys = (list: readonly RarityAllowance[]) => [...new Set(list.map(({ rarity, itemType }) => `${rarity}|${itemType ?? ''}`))].sort().join();
  return keys(a) === keys(b);
};

export const sameRuleList = (a: RuleListState, b: RuleListState): boolean =>
  a.list === b.list && sameRarities(a, b) && (a.list === null || (new Set([...a.slugs, ...b.slugs]).size === new Set(a.slugs).size && new Set(a.slugs).size === new Set(b.slugs).size));

/** Everything a list of this scope could decide on: what the pool has, for the scope's killer only. */
export function listableSlugs({ pool }: Pick<CompiledRuleset, 'pool'>, catalog: GameCatalog, scope: MutationScope, category: RuleCategory): string[] {
  const entries = new Set(pool.outOfPool[entityPool(category)!]);
  const killers = new Set(pool.outOfPool.killers);
  return entitiesOf(catalog, category, { killerSlug: scope.kind === 'killer' ? scope.killerSlug : undefined })
    .map(({ slug }) => slug)
    .filter((slug) => !entries.has(slug) && (category !== 'killer_power_addons' || scope.kind === 'killer' || !killers.has(catalog.powerAddons[slug]!.killerSlug)));
}

/** The same rule written as another kind of list. Without any list, everything stays allowed. */
export function convertRuleList(current: RuleListState, list: RuleListKind | null, universe: readonly string[]): RuleListState {
  if (list === current.list) return current;
  if (list === null) return { list, slugs: [] };
  const banned = prohibits(current);
  return { list, slugs: universe.filter((slug) => banned(slug) === (list === 'blacklist')) };
}

export interface RuleListPreview {
  /** What the file prohibits only after the change, and only before it. */
  banned: string[];
  lifted: string[];
  /** Exceptions that stay in force, and those whose entry is no longer prohibited. */
  keptExceptions: number;
  endedExceptions: number;
}

export function previewRuleList(block: RuleBlock | undefined, next: RuleListState, universe: readonly string[], current = ruleListState(block)): RuleListPreview {
  const [before, after] = [prohibits(current), prohibits(next)];
  const slugs = [...new Set([...universe, ...current.slugs, ...next.slugs])];
  const excepted = [
    ...(block?.blacklist ?? []).flatMap(({ slug, except }) => except.map(() => slug)),
    ...(block?.whitelistExceptions ?? []).map(({ slug }) => slug!),
  ];
  const keptExceptions = excepted.filter(after).length;
  return {
    banned: slugs.filter((slug) => !before(slug) && after(slug)),
    lifted: slugs.filter((slug) => before(slug) && !after(slug)),
    keptExceptions,
    endedExceptions: excepted.length - keptExceptions,
  };
}

/** From this many entries on, a changed list is asked about once more. */
const MANY = 10;

/** Whether a changed list deserves a question of its own before it is written. */
export const isFarReaching = (current: RuleListState, next: RuleListState, { banned, lifted }: Pick<RuleListPreview, 'banned' | 'lifted'>): boolean =>
  current.list !== next.list || banned.length + lifted.length >= MANY || (next.list === 'whitelist' && next.slugs.length === 0 && !next.rarities?.length);

/** What an edited list decides differently, while its kind stays. */
const listChanges = (before: RuleListState, after: RuleListState) => {
  const added = after.slugs.filter((slug) => !before.slugs.includes(slug));
  const removed = before.slugs.filter((slug) => !after.slugs.includes(slug));
  return after.list === 'whitelist' ? { allowed: added, banned: removed } : { allowed: removed, banned: added };
};

/**
 * Writes an edited list. While the kind stays, only the entries that differ are written, so that the
 * edit can be applied again to a list that somebody else extended. Another kind replaces the list
 * that was on display, and is refused when the file holds a different one by then.
 */
export function ruleListEdit(scope: MutationScope, category: RuleCategory, before: RuleListState, after: RuleListState): DraftOperation[] {
  const { allowed, banned } = listChanges(before, after);
  // An entry whose rarity stays allowed can be taken off the list, but that bans nothing.
  if (before.list !== after.list || !sameRarities(before, after) || banned.some((slug) => letThroughByRarity(after, slug))) {
    return [{ op: 'ruleList', args: { scope, category, ...after, ...(after.list === 'whitelist' && before.rarities && { rarities: after.rarities ?? [] }), replaces: before } }];
  }
  return ([['unban', allowed], ['ban', banned]] as const)
    .filter(([, slugs]) => slugs.length > 0)
    .map(([action, slugs]) => ({ op: 'entityRule', args: { scope, category, action, slugs } }));
}

// --- Lists of maps -----------------------------------------------------------------

export const mapListState = (mapList: MapList | undefined): RuleListState => ({ list: mapList?.list ?? null, slugs: mapList?.slugs ?? [] });

export const poolMapListState = ({ pool }: Pick<CompiledRuleset, 'pool'>): RuleListState => mapListState(compiledPoolMapList(pool));

/** The maps a list can decide on: for the pool, all that no cutoff leaves out; for a killer, those of the pool. */
export function listableMaps(ruleset: Pick<CompiledRuleset, 'pool'>, catalog: GameCatalog, owner: 'pool' | 'killer'): string[] {
  return Object.keys(catalog.maps).filter((slug) =>
    owner === 'pool' ? poolState(ruleset, 'maps', slug) !== 'cutoff' : !ruleset.pool.outOfPool.maps.includes(slug),
  );
}

const mapListPatch = ({ list, slugs }: RuleListState): MapListPatch | null => (list === null ? null : { [list]: slugs });

/** Writes the edited list of maps of a killer, entry by entry while its kind stays: see {@link ruleListEdit}. */
export function killerMapListEdit(killerSlug: string, before: RuleListState, after: RuleListState): DraftOperation[] {
  const emptied = after.list === 'whitelist' && after.slugs.length === 0;
  if (before.list !== after.list || emptied) return [{ op: 'killerSettings', args: { killerSlug, maps: mapListPatch(after), replacesMaps: before } }];
  const { allowed, banned } = listChanges(before, after);
  return [{ op: 'killerSettings', args: { killerSlug, addMaps: allowed, removeMaps: banned } }];
}

/** The same for the pool. A map that the list leaves out can no longer be adopted individually. */
export function poolMapListEdit(before: RuleListState, after: RuleListState, catalog: GameCatalog = getCatalog()): DraftOperation[] {
  if (before.list !== after.list) {
    return [
      { op: 'poolCutoff', args: { maps: mapListPatch(after), replacesMaps: before } },
      { op: 'poolEntries', args: { remove: { includeMaps: Object.keys(catalog.maps).filter(prohibits(after)) } } },
    ];
  }
  const { allowed, banned } = listChanges(before, after);
  return [{ op: 'poolEntries', args: { add: { disabledMaps: banned }, remove: { disabledMaps: allowed, includeMaps: banned } } }];
}

// --- Combinations ------------------------------------------------------------------

/** How `mutateComboRule` names each kind of combination ban. */
export const COMBO_TARGETS: Record<ComboKind, Pick<ComboRuleMutation, 'role' | 'teamWide'>> = {
  survivorCombos: { role: 'survivor' },
  survivorTeamCombos: { role: 'survivor', teamWide: true },
  killerCombos: { role: 'killer' },
};

/** Perks in one build: a larger combination can only occur across a team. */
export const maxComboPerks = (kind: ComboKind): number => (kind === 'survivorTeamCombos' ? Infinity : 4);

export type AuthoredCombo = ComboBan & { kind: ComboKind };

/** The combination bans one file sets, or only those with a given perk. */
export const authoredCombos = (rules: ScopeRules | undefined, perk?: string): AuthoredCombo[] =>
  COMBO_KINDS.flatMap((kind) => (rules?.[kind] ?? []).map((combo) => ({ kind, ...combo }))).filter(({ perks }) => perk === undefined || perks.includes(perk));

export const hasCombo = (rules: ScopeRules | undefined, kind: ComboKind, perks: readonly string[]): boolean =>
  (rules?.[kind] ?? []).some((combo) => new Set([...combo.perks, ...perks]).size === new Set(perks).size && new Set(combo.perks).size === new Set(perks).size);

// --- Team & Killer limits ----------------------------------------------------------

/** One limit for the Survivor team or Killer; `key` is a perk or an item type. */
export interface TeamLimit {
  limit: ReviewLimitKind;
  key?: string;
}

const ownValue = (record: Record<string, number | undefined> | undefined, key: string): number | undefined =>
  record && Object.hasOwn(record, key) ? record[key] : undefined;

type LimitSource = Pick<ScopeRules, 'teamConstraints' | 'killerConstraints'> | TeamConstraintValues | undefined;

function splitLimitSource(source: LimitSource): {
  team: TeamConstraintValues | undefined;
  killer: ScopeRules['killerConstraints'];
} {
  if (!source) return { team: undefined, killer: undefined };
  if ('teamConstraints' in source || 'killerConstraints' in source || 'rules' in source) {
    const scope = source as Pick<ScopeRules, 'teamConstraints' | 'killerConstraints'>;
    return { team: scope.teamConstraints, killer: scope.killerConstraints };
  }
  return { team: source as TeamConstraintValues, killer: undefined };
}

/** What one file says about a limit, if anything. */
export function authoredLimit(source: LimitSource, { limit, key = '' }: TeamLimit): number | undefined {
  const { team, killer } = splitLimitSource(source);
  switch (limit) {
    case 'max_survivors':
      return team?.maxSurvivors;
    case 'max_perks_per_survivor':
      return team?.maxPerksPerSurvivor;
    case 'max_total_perks':
      return team?.maxTotalPerks;
    case 'max_perk_repetition':
      return team?.maxPerkRepetition;
    case 'perk_repetition':
      return ownValue(team?.perkRepetitionOverrides, key);
    case 'item_type_cap':
      return ownValue(team?.itemTypeCaps, key);
    case 'killer_max_perks':
      return killer?.maxPerks;
    case 'killer_max_power_addons':
      return killer?.maxPowerAddons;
  }
}

export interface BroaderLimit {
  value: number;
  scope: MutationScope;
}

/**
 * The perk-repetition cap one file sets for a matchup: its base (the perk's own override, or else the
 * file's `max_perk_repetition`), raised by any targeted exception that covers the matchup. Within one
 * file the strictest answer is the base and the most generous covering exception, i.e. their maximum —
 * an exception can only relax the cap, never tighten it, and one at or below the base has no effect.
 */
function perkRepetitionCapFor(scopeRules: ScopeRules | undefined, key: string, matchup: Matchup): number | undefined {
  const team = scopeRules?.teamConstraints;
  const base = ownValue(team?.perkRepetitionOverrides, key) ?? team?.maxPerkRepetition;
  if (base === undefined) return undefined;
  return (team?.perkRepetitionExceptions ?? [])
    .filter((ex) => ex.slug === key && coversMatchup(ex, matchup))
    .reduce((best, ex) => Math.max(best, ex.limit), base);
}

/**
 * The strictest value that broader files already set: the General rules for a group, and also the
 * killer's groups for a killer. As limits only tighten, a looser value has no effect. A perk without
 * a limit of its own follows the general number of copies of its file. For a per-perk repetition cap,
 * a broader file's targeted exceptions that cover this killer or one of its groups raise that file's
 * cap, so the figure shown is what actually binds this scope — not the untargeted base.
 */
export function broaderLimit(ruleset: CompiledRuleset, scope: MutationScope, limit: TeamLimit): BroaderLimit | undefined {
  if (scope.kind === 'general') return undefined;
  const groups = scope.kind === 'killer' && Object.hasOwn(ruleset.killers, scope.killerSlug) ? (ruleset.killers[scope.killerSlug]!.groupSlugs ?? []) : [];
  const broader: MutationScope[] = [{ kind: 'general' }, ...groups.map((groupSlug): MutationScope => ({ kind: 'group', groupSlug }))];
  // The matchup the edited scope stands for, so broader files' targeted exceptions apply to it.
  const matchup: Matchup = scope.kind === 'killer' ? { killer: scope.killerSlug, groups } : { groups: [scope.groupSlug] };
  let strictest: BroaderLimit | undefined;
  for (const other of broader) {
    const scopeRules = rulesOfScope(ruleset, other);
    const value =
      limit.limit === 'perk_repetition' ? perkRepetitionCapFor(scopeRules, limit.key ?? '', matchup) : authoredLimit(scopeRules, limit);
    if (value !== undefined && (!strictest || value < strictest.value)) strictest = { value, scope: other };
  }
  return strictest;
}

export function limitPatch({ limit, key = '' }: TeamLimit, value: number | null): TeamConstraintsPatch {
  switch (limit) {
    case 'max_survivors':
      return { maxSurvivors: value };
    case 'max_perks_per_survivor':
      return { maxPerksPerSurvivor: value };
    case 'max_total_perks':
      return { maxTotalPerks: value };
    case 'max_perk_repetition':
      return { maxPerkRepetition: value };
    case 'perk_repetition':
      return { perkRepetitionOverrides: { [key]: value } };
    case 'item_type_cap':
      return { itemTypeCaps: { [key]: value } };
    case 'killer_max_perks':
    case 'killer_max_power_addons':
      return {};
  }
}

export function limitOperation(scope: MutationScope, limit: TeamLimit, value: number | null): DraftOperation {
  if (limit.limit === 'killer_max_perks') {
    return { op: 'killerConstraints', args: { scope, patch: { maxPerks: value } } };
  }
  if (limit.limit === 'killer_max_power_addons') {
    return { op: 'killerConstraints', args: { scope, patch: { maxPowerAddons: value } } };
  }
  return { op: 'teamConstraints', args: { scope, patch: limitPatch(limit, value) } };
}

// --- Catalog -----------------------------------------------------------------------

/**
 * The catalog versions a ruleset can be locked to, newest first. The catalog must not be older than
 * the one the pool was selected from.
 */
export const catalogChoices = (catalog: GameCatalog, { pool }: Pick<CompiledRuleset, 'pool'>): { version: string; available: boolean }[] =>
  [...knownCatalogVersions(catalog)]
    .sort((a, b) => compareCatalogVersions(b, a))
    .map((version) => ({ version, available: compareCatalogVersions(version, pool.selectedFromCatalog) >= 0 }));

// --- Pool ----------------------------------------------------------------------

export const POOL_LIST_OF: Record<PoolCategory, { disabled: PoolList; included: PoolList }> = {
  killers: { disabled: 'disabledKillers', included: 'includeKillers' },
  perks: { disabled: 'disabledPerks', included: 'includePerks' },
  items: { disabled: 'disabledItems', included: 'includeItems' },
  addons: { disabled: 'disabledAddons', included: 'includeAddons' },
  offerings: { disabled: 'disabledOfferings', included: 'includeOfferings' },
  maps: { disabled: 'disabledMaps', included: 'includeMaps' },
};

/** One entry of the pool's lists, as its reason is addressed. */
export function poolListed(category: PoolCategory, kind: 'disabled' | 'included', slug: string): ReasonedEntry {
  const list = POOL_LIST_OF[category][kind];
  return list === 'disabledMaps' ? { kind: 'entry', category: 'maps', slug } : { kind: 'pool', list, slug };
}

/** The entry of the pool's lists that puts an entity in the state it has; `null` when none names it. */
export function poolReasoned(ruleset: Pick<CompiledRuleset, 'pool'>, category: PoolCategory, slug: string): ReasonedEntry | null {
  const state = poolState(ruleset, category, slug);
  if (state === 'disabled' || state === 'included') return poolListed(category, state, slug);
  const { mapList } = ruleset.pool;
  return category === 'maps' && mapList?.list === 'whitelist' && mapList.slugs.includes(slug) ? { kind: 'entry', category, slug } : null;
}

/** `cutoff`: a chapter, date or catalog limit leaves it out. `unlisted`: it is not on the whitelist of maps. */
export type PoolState = 'disabled' | 'included' | 'unlisted' | 'cutoff' | 'in';

export function poolState({ pool }: Pick<CompiledRuleset, 'pool'>, category: PoolCategory, slug: string): PoolState {
  if (pool.disabled[category].includes(slug)) return 'disabled';
  if (pool.included[category].includes(slug)) return 'included';
  if (!pool.outOfPool[category].includes(slug)) return 'in';
  return category === 'maps' && pool.mapList?.list === 'whitelist' && !pool.mapList.slugs.includes(slug) ? 'unlisted' : 'cutoff';
}

export type PoolAction = 'disable' | 'enable' | 'adopt' | 'withdraw';

/** What an edit moves out of the pool and into it, by category. */
export interface PoolShift {
  category: PoolCategory;
  left: string[];
  joined: string[];
}

export function poolShifts(before: Pick<CompiledRuleset, 'pool'>, after: Pick<CompiledRuleset, 'pool'>): PoolShift[] {
  return POOL_CATEGORIES.flatMap((category) => {
    const [out, next] = [new Set(before.pool.outOfPool[category]), new Set(after.pool.outOfPool[category])];
    const left = [...next].filter((slug) => !out.has(slug));
    const joined = [...out].filter((slug) => !next.has(slug));
    return left.length + joined.length > 0 ? [{ category, left, joined }] : [];
  });
}

/** Next to a whitelist of maps, disabling a map takes it off that list and enabling puts it there. */
export function poolPatch(category: PoolCategory, slug: string, action: PoolAction): PoolEntriesPatch {
  const { disabled, included } = POOL_LIST_OF[category];
  switch (action) {
    case 'disable':
      return { add: { [disabled]: [slug] }, remove: { [included]: [slug] } };
    case 'enable':
      return { remove: { [disabled]: [slug] } };
    case 'adopt':
      return { add: { [included]: [slug] } };
    case 'withdraw':
      return { remove: { [included]: [slug] } };
  }
}

/** Several entries at once, each with the action that fits its state. */
export function poolPatches(category: PoolCategory, entries: readonly { slug: string; action: PoolAction }[]): PoolEntriesPatch {
  const merged: Required<PoolEntriesPatch> = { add: {}, remove: {} };
  for (const { slug, action } of entries) {
    const patch = poolPatch(category, slug, action);
    for (const side of ['add', 'remove'] as const) {
      for (const [list, slugs] of Object.entries(patch[side] ?? {}) as [PoolList, string[]][]) merged[side][list] = [...(merged[side][list] ?? []), ...slugs];
    }
  }
  return merged;
}

/** What brings an entry into the pool from where it is. */
export const poolEntry = (state: PoolState): PoolAction => (state === 'cutoff' ? 'adopt' : 'enable');

export const isInPool = (state: PoolState): boolean => state === 'in' || state === 'included';

// --- Text ------------------------------------------------------------------------

/** Drops empty languages; `null` when nothing is left. */
export function cleanText(text: LocalizedText | undefined): LocalizedText | null {
  if (text === undefined) return null;
  if (typeof text === 'string') return text.trim() ? text : null;
  const entries = Object.entries(text).filter(([, value]) => value.trim());
  return entries.length > 0 ? Object.fromEntries(entries) : null;
}

export const sameText = (a: LocalizedText | undefined, b: LocalizedText | undefined): boolean =>
  JSON.stringify(cleanText(a)) === JSON.stringify(cleanText(b));
