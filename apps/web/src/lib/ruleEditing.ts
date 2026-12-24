import { type GameCatalog, getCatalog, type LocalizedText } from '@rbd/catalog';
import {
  COMBO_KINDS,
  type ComboBan,
  type ComboKind,
  type ComboRuleMutation,
  compareCatalogVersions,
  type CompiledRuleset,
  entitiesOf,
  entityPool,
  knownCatalogVersions,
  type MutationScope,
  mutateEntityRule,
  mutateRuleList,
  type PoolEntriesPatch,
  type PoolCategory,
  type PoolList,
  type RarityBan,
  type ReviewLimitKind,
  type RuleBlock,
  type RuleCategory,
  type RuleException,
  type RuleListKind,
  type ScopeRules,
  type TeamConstraintsPatch,
  type TeamConstraintValues,
} from '@rbd/core';
import type { FileMutation } from './projectDraft';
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
    return {
      list: 'whitelist',
      banned: !block.whitelist.includes(slug),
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
}

export function ruleListState(block: RuleBlock | undefined): RuleListState {
  if (!block?.list) return { list: null, slugs: [] };
  return { list: block.list, slugs: block.list === 'whitelist' ? block.whitelist : block.blacklist.map(({ slug }) => slug) };
}

const prohibits = ({ list, slugs }: RuleListState): ((slug: string) => boolean) => {
  if (list === null) return () => false;
  const listed = new Set(slugs);
  return (slug) => listed.has(slug) === (list === 'blacklist');
};

export const sameRuleList = (a: RuleListState, b: RuleListState): boolean =>
  a.list === b.list && (a.list === null || (new Set([...a.slugs, ...b.slugs]).size === new Set(a.slugs).size && new Set(a.slugs).size === new Set(b.slugs).size));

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

export function previewRuleList(block: RuleBlock | undefined, next: RuleListState, universe: readonly string[]): RuleListPreview {
  const current = ruleListState(block);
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

/**
 * Writes an edited list. While the kind stays, only the entries that differ are written, so that the
 * edit can be applied again to a list that somebody else extended. Another kind replaces the list
 * that was on display, and is refused when the file holds a different one by then.
 */
export const ruleListEdit =
  (scope: MutationScope, category: RuleCategory, before: RuleListState, after: RuleListState, catalog: GameCatalog = getCatalog()): FileMutation =>
  (files) => {
    if (before.list !== after.list) return mutateRuleList(files, { scope, category, ...after, replaces: before }, catalog);
    const added = after.slugs.filter((slug) => !before.slugs.includes(slug));
    const removed = before.slugs.filter((slug) => !after.slugs.includes(slug));
    const [ban, unban] = after.list === 'whitelist' ? [removed, added] : [added, removed];
    let next = files;
    if (unban.length > 0) next = mutateEntityRule(next, { scope, category, action: 'unban', slugs: unban }, catalog);
    if (ban.length > 0) next = mutateEntityRule(next, { scope, category, action: 'ban', slugs: ban }, catalog);
    return next;
  };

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

// --- Team limits -------------------------------------------------------------------

/** One limit for the Survivor team; `key` is a perk or an item type. */
export interface TeamLimit {
  limit: ReviewLimitKind;
  key?: string;
}

const ownValue = (record: Record<string, number | undefined> | undefined, key: string): number | undefined =>
  record && Object.hasOwn(record, key) ? record[key] : undefined;

/** What one file says about a limit, if anything. */
export function authoredLimit(values: TeamConstraintValues | undefined, { limit, key = '' }: TeamLimit): number | undefined {
  switch (limit) {
    case 'max_perk_repetition':
      return values?.maxPerkRepetition;
    case 'perk_repetition':
      return ownValue(values?.perkRepetitionOverrides, key);
    case 'item_type_cap':
      return ownValue(values?.itemTypeCaps, key);
  }
}

export interface BroaderLimit {
  value: number;
  scope: MutationScope;
}

/**
 * The strictest value that broader files already set: the General rules for a group, and also the
 * killer's groups for a killer. As limits only tighten, a looser value has no effect. A perk without
 * a limit of its own follows the general number of copies of its file.
 */
export function broaderLimit(ruleset: CompiledRuleset, scope: MutationScope, limit: TeamLimit): BroaderLimit | undefined {
  if (scope.kind === 'general') return undefined;
  const groups = scope.kind === 'killer' && Object.hasOwn(ruleset.killers, scope.killerSlug) ? (ruleset.killers[scope.killerSlug]!.groupSlugs ?? []) : [];
  const broader: MutationScope[] = [{ kind: 'general' }, ...groups.map((groupSlug): MutationScope => ({ kind: 'group', groupSlug }))];
  let strictest: BroaderLimit | undefined;
  for (const other of broader) {
    const values = rulesOfScope(ruleset, other)?.teamConstraints;
    const value = authoredLimit(values, limit) ?? (limit.limit === 'perk_repetition' ? values?.maxPerkRepetition : undefined);
    if (value !== undefined && (!strictest || value < strictest.value)) strictest = { value, scope: other };
  }
  return strictest;
}

export function limitPatch({ limit, key = '' }: TeamLimit, value: number | null): TeamConstraintsPatch {
  switch (limit) {
    case 'max_perk_repetition':
      return { maxPerkRepetition: value };
    case 'perk_repetition':
      return { perkRepetitionOverrides: { [key]: value } };
    case 'item_type_cap':
      return { itemTypeCaps: { [key]: value } };
  }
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

/** `cutoff`: a chapter, date or catalog limit leaves it out. */
export type PoolState = 'disabled' | 'included' | 'cutoff' | 'in';

export function poolState({ pool }: Pick<CompiledRuleset, 'pool'>, category: PoolCategory, slug: string): PoolState {
  if (pool.disabled[category].includes(slug)) return 'disabled';
  if (pool.included[category].includes(slug)) return 'included';
  return pool.outOfPool[category].includes(slug) ? 'cutoff' : 'in';
}

export type PoolAction = 'disable' | 'enable' | 'adopt' | 'withdraw';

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
