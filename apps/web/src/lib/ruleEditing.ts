import { getCatalog, type Rarity } from '@rbd/catalog';
import {
  type BalancingFileMap,
  type ComboBan,
  type ComboRuleMutation,
  type CompiledKiller,
  type CompiledRuleset,
  type CompileResult,
  compileRuleset,
  isRealDate,
  type EntityRuleMutation,
  type ExceptionMutation,
  type ExceptionTarget,
  type MutationScope,
  mutateCatalogVersion,
  mutateComboRule,
  mutateEntityRule,
  mutatePoolCutoff,
  mutateRuleException,
  type PoolCategory,
  type PoolPatch,
  type PublicationReview,
  type RestrictionCheck,
  reviewPublication,
  type RuleCategory,
  type RuleException,
  type RuleProvenance,
  type ScopeRules,
  type ValidationDiagnostic,
} from '@rbd/core';

/*
 * Editing rules from a killer's point of view. Every action changes the restriction it concerns: a
 * lifted General ban becomes an exception on that General entry, not a rule in the killer's file.
 */

/** One edit, in the form the local sandbox accepts at POST /api/sandbox/mutate. */
export type RuleEdit =
  | { type: 'entity_rule'; input: EntityRuleMutation }
  | { type: 'rule_exception'; input: ExceptionMutation }
  | { type: 'pool'; input: PoolPatch }
  | { type: 'combo_rule'; input: ComboRuleMutation }
  | { type: 'catalog_version'; input: { version: string } };

export type RuleActionKind =
  | 'liftKiller'
  | 'liftTier'
  | 'removeException'
  | 'unbanHere'
  | 'banKiller'
  | 'banTier'
  | 'banGeneral'
  | 'include';

export interface RuleAction {
  kind: RuleActionKind;
  /** Placeholders for the action's label. */
  params: Record<string, string>;
  edit: RuleEdit;
  /** The restriction the action works on, when it concerns one. */
  check?: RestrictionCheck;
}

export function applyRuleEdit(files: BalancingFileMap, edit: RuleEdit): BalancingFileMap {
  switch (edit.type) {
    case 'entity_rule':
      return mutateEntityRule(files, edit.input);
    case 'rule_exception':
      return mutateRuleException(files, edit.input);
    case 'pool':
      return mutatePoolCutoff(files, edit.input);
    case 'combo_rule':
      return mutateComboRule(files, edit.input);
    case 'catalog_version':
      return mutateCatalogVersion(files, edit.input.version);
  }
}

/** The scope a rule file belongs to, from its path. */
export function scopeOfFile(file: string): MutationScope | null {
  if (file === 'general.yaml') return { kind: 'general' };
  const tier = /^tiers\/([^/]+)\.yaml$/.exec(file);
  if (tier && tier[1] !== 'assignment') return { kind: 'tier', tierSlug: tier[1]! };
  const killer = /^killers\/([^/]+)\.yaml$/.exec(file);
  if (killer) return { kind: 'killer', killerSlug: killer[1]! };
  return null;
}

function restrictionOf(check: RestrictionCheck, slug: string): ExceptionMutation['restriction'] | null {
  switch (check.kind) {
    case 'blacklist':
      return { kind: 'blacklist', slug };
    case 'whitelist':
      return { kind: 'whitelist', slug };
    case 'rarity':
      return check.rarity ? { kind: 'rarity', rarity: check.rarity as Rarity, slug } : null;
    default:
      return null;
  }
}

export const POOL_PATCH_KEYS: Record<PoolCategory, keyof PoolPatch> = {
  killers: 'includeKillers',
  perks: 'includePerks',
  items: 'includeItems',
  addons: 'includeAddons',
  offerings: 'includeOfferings',
  maps: 'includeMaps',
};

export const POOL_DISABLED_KEYS: Record<PoolCategory, keyof PoolPatch> = {
  killers: 'disabledKillers',
  perks: 'disabledPerks',
  items: 'disabledItems',
  addons: 'disabledAddons',
  offerings: 'disabledOfferings',
  maps: 'disabledMaps',
};

/** Adds or removes one pool inclusion (`include`) or removal (`disable`), keeping the rest of the list. */
export function poolListEdit(
  ruleset: CompiledRuleset,
  list: 'include' | 'disable',
  category: PoolCategory,
  slug: string,
  action: 'add' | 'remove',
): RuleEdit {
  const current = (list === 'include' ? ruleset.pool.included : ruleset.pool.disabled)[category] ?? [];
  const next = action === 'add' ? [...new Set([...current, slug])] : current.filter((entry) => entry !== slug);
  const key = (list === 'include' ? POOL_PATCH_KEYS : POOL_DISABLED_KEYS)[category];
  return { type: 'pool', input: { [key]: next } };
}

export function poolCategoryOf(category: RuleCategory): PoolCategory {
  if (category.endsWith('perks')) return 'perks';
  if (category.endsWith('addons')) return 'addons';
  if (category.endsWith('offerings')) return 'offerings';
  return 'items';
}

/** What an organizer can do about one entity in one killer's matchup. */
export function ruleActions(
  ruleset: CompiledRuleset,
  killer: CompiledKiller,
  category: RuleCategory,
  slug: string,
): RuleAction[] {
  const rules = killer.rules[category];
  const provenance: RuleProvenance | undefined = rules.provenance?.[slug];
  const killerSlug = killer.killerSlug;
  const tierSlug = killer.tierSlug;
  const actions: RuleAction[] = [];

  if (rules.outOfPool.includes(slug)) {
    const pool = poolCategoryOf(category);
    if (!ruleset.pool.disabled[pool].includes(slug)) {
      const included = ruleset.pool.included?.[pool] ?? [];
      actions.push({
        kind: 'include',
        params: {},
        edit: { type: 'pool', input: { [POOL_PATCH_KEYS[pool]]: [...included, slug] } },
      });
    }
    return actions;
  }

  for (const check of provenance?.checks ?? []) {
    const scope = scopeOfFile(check.file);
    const restriction = restrictionOf(check, slug);
    if (!scope || !restriction) continue;
    if (check.outcome === 'exempt' && check.exception) {
      const { killer: exceptKiller, tier: exceptTier } = check.exception;
      const target: ExceptionTarget | undefined = exceptKiller
        ? { killer: exceptKiller }
        : exceptTier
          ? { tier: exceptTier }
          : undefined;
      actions.push({
        kind: 'removeException',
        params: {},
        check,
        edit: { type: 'rule_exception', input: { scope, category, restriction, target, action: 'remove' } },
      });
    } else if (check.outcome === 'banned') {
      if (scope.kind === 'killer') {
        actions.push({
          kind: 'unbanHere',
          params: {},
          check,
          edit: { type: 'entity_rule', input: { scope, category, action: 'unban', slugs: [slug] } },
        });
        continue;
      }
      const lift = (target: ExceptionTarget): RuleEdit => ({
        type: 'rule_exception',
        input: { scope, category, restriction, target, action: 'add' },
      });
      actions.push({ kind: 'liftKiller', params: { killer: killerSlug }, check, edit: lift({ killer: killerSlug }) });
      if (scope.kind === 'general' && tierSlug) {
        actions.push({ kind: 'liftTier', params: { tier: tierSlug }, check, edit: lift({ tier: tierSlug }) });
      }
    }
  }

  if (rules.allowed.includes(slug)) {
    const ban = (scope: MutationScope): RuleEdit => ({
      type: 'entity_rule',
      input: { scope, category, action: 'ban', slugs: [slug] },
    });
    actions.push({ kind: 'banKiller', params: { killer: killerSlug }, edit: ban({ kind: 'killer', killerSlug }) });
    if (tierSlug) actions.push({ kind: 'banTier', params: { tier: tierSlug }, edit: ban({ kind: 'tier', tierSlug }) });
    if (category !== 'killer_power_addons') {
      actions.push({ kind: 'banGeneral', params: {}, edit: ban({ kind: 'general' }) });
    }
  }
  return actions;
}

export type ComboKind = 'survivor' | 'survivor_team' | 'killer';

const COMBO_FIELDS = {
  survivor: 'survivorCombos',
  survivor_team: 'survivorTeamCombos',
  killer: 'killerCombos',
} as const satisfies Record<ComboKind, keyof Pick<ScopeRules, 'survivorCombos' | 'survivorTeamCombos' | 'killerCombos'>>;

export const COMBO_KINDS: ComboKind[] = ['survivor', 'survivor_team', 'killer'];

export const comboKeyOf = (perks: readonly string[]): string => [...new Set(perks)].sort().join('+');

export type ComboActionKind = 'liftKiller' | 'liftTier' | 'removeException' | 'removeHere';

export interface ComboAction {
  kind: ComboActionKind;
  params: Record<string, string>;
  edit: RuleEdit;
}

/** One combination ban authored in a scope that applies to the killer's matchup. */
export interface ComboEntry {
  kind: ComboKind;
  file: string;
  perks: string[];
  key: string;
  exceptions: RuleException[];
  /** The exception that lifts this entry for the killer, if any. */
  exemptBy?: RuleException;
  /** Whether the combination is banned in the killer's matchup, by this entry or an identical one. */
  inForce: boolean;
  actions: ComboAction[];
}

const coversMatchup = (exception: RuleException, killer: string, tier: string | undefined): boolean =>
  exception.killer !== undefined ? exception.killer === killer : exception.tier !== undefined ? exception.tier === tier : false;

/** Every combination ban of the General, Tier and Killer rules that concerns the killer's matchup. */
export function comboEntries(ruleset: CompiledRuleset, killer: CompiledKiller): ComboEntry[] {
  const killerSlug = killer.killerSlug;
  const tierSlug = killer.tierSlug;
  const scopes: [string, MutationScope, ScopeRules | undefined][] = [
    ['general.yaml', { kind: 'general' }, ruleset.general],
    ...(tierSlug
      ? [[`tiers/${tierSlug}.yaml`, { kind: 'tier', tierSlug }, ruleset.tiers.find((tier) => tier.slug === tierSlug)] as [string, MutationScope, ScopeRules | undefined]]
      : []),
    [`killers/${killerSlug}.yaml`, { kind: 'killer', killerSlug }, killer.overrides],
  ];
  const entries: ComboEntry[] = [];
  for (const kind of COMBO_KINDS) {
    const field = COMBO_FIELDS[kind];
    const effective = new Set(killer[field].map((combo) => comboKeyOf(combo.perks)));
    for (const [file, scope, rules] of scopes) {
      for (const combo of (rules?.[field] ?? []) as ComboBan[]) {
        if (combo.perks.length < 2) continue;
        const perks = [...new Set(combo.perks)];
        const key = comboKeyOf(perks);
        const exemptBy = combo.except.find((exception) => coversMatchup(exception, killerSlug, tierSlug));
        const base = {
          scope,
          role: kind === 'killer' ? ('killer' as const) : ('survivor' as const),
          ...(kind === 'survivor_team' && { teamWide: true }),
          combo: perks as unknown as ComboRuleMutation['combo'],
        };
        const actions: ComboAction[] = [];
        if (scope.kind === 'killer') {
          actions.push({ kind: 'removeHere', params: {}, edit: { type: 'combo_rule', input: { ...base, action: 'remove' } } });
        } else if (exemptBy) {
          const target = exemptBy.killer !== undefined ? { killer: exemptBy.killer } : { tier: exemptBy.tier! };
          actions.push({ kind: 'removeException', params: {}, edit: { type: 'combo_rule', input: { ...base, action: 'remove_exception', target } } });
        } else {
          actions.push({
            kind: 'liftKiller',
            params: { killer: killerSlug },
            edit: { type: 'combo_rule', input: { ...base, action: 'add_exception', target: { killer: killerSlug } } },
          });
          if (scope.kind === 'general' && tierSlug) {
            actions.push({
              kind: 'liftTier',
              params: { tier: tierSlug },
              edit: { type: 'combo_rule', input: { ...base, action: 'add_exception', target: { tier: tierSlug } } },
            });
          }
        }
        entries.push({ kind, file, perks, key, exceptions: combo.except, ...(exemptBy && { exemptBy }), inForce: effective.has(key), actions });
      }
    }
  }
  return entries;
}

/** Whether a combination is banned in a killer's matchup, and by which files. */
export function comboStatus(ruleset: CompiledRuleset | undefined, killerSlug: string, kind: ComboKind, key: string): { banned: boolean; files: string[] } {
  const killer = ruleset?.killers[killerSlug];
  if (!killer) return { banned: false, files: [] };
  const entries = comboEntries(ruleset, killer).filter((entry) => entry.kind === kind && entry.key === key && !entry.exemptBy);
  return { banned: entries.length > 0, files: entries.map((entry) => entry.file) };
}

/** Perks in one survivor's or the killer's build: a larger individual combination could never occur. */
export const MAX_BUILD_PERKS = 4;

export type ComboBanProblem = 'tooFew' | 'tooMany' | 'wrongRole' | 'duplicateInScope';

export interface ComboBanCheck {
  /** Problems that block the edit. */
  problems: ComboBanProblem[];
  /** Files that already ban the same combination in the killer's matchup: adding it changes nothing there. */
  alreadyBannedBy: string[];
  edit: RuleEdit;
  key: string;
}

/** Validates a new combination ban for a scope, and builds the edit that adds it. */
export function checkComboBan(
  ruleset: CompiledRuleset,
  killer: CompiledKiller | undefined,
  scope: MutationScope,
  kind: ComboKind,
  perks: readonly string[],
  catalog = getCatalog(),
): ComboBanCheck {
  const unique = [...new Set(perks)];
  const key = comboKeyOf(unique);
  const role = kind === 'killer' ? 'killer' : 'survivor';
  const problems: ComboBanProblem[] = [];
  if (unique.length < 2) problems.push('tooFew');
  if (kind !== 'survivor_team' && unique.length > MAX_BUILD_PERKS) problems.push('tooMany');
  if (unique.some((slug) => catalog.perks[slug]?.role !== role)) problems.push('wrongRole');
  const rules: ScopeRules | undefined =
    scope.kind === 'general'
      ? ruleset.general
      : scope.kind === 'tier'
        ? ruleset.tiers.find((tier) => tier.slug === scope.tierSlug)
        : ruleset.killers[scope.killerSlug]?.overrides;
  const field = COMBO_FIELDS[kind];
  if (((rules?.[field] ?? []) as ComboBan[]).some((combo) => comboKeyOf(combo.perks) === key)) {
    problems.push('duplicateInScope');
  }
  const alreadyBannedBy = killer && unique.length >= 2 ? comboStatus(ruleset, killer.killerSlug, kind, key).files : [];
  return {
    problems,
    alreadyBannedBy,
    key,
    edit: {
      type: 'combo_rule',
      input: {
        scope,
        role,
        ...(kind === 'survivor_team' && { teamWide: true }),
        action: 'add',
        combo: unique as unknown as ComboRuleMutation['combo'],
      },
    },
  };
}

export type PoolCutoffProblem = 'invalidDate' | 'unknownChapter';

/**
 * The edit that sets or clears the pool's chapter and date cutoffs; `null` clears one. Only the
 * cutoffs that change are written, so inclusions, removals and the catalog lock are untouched.
 */
export function poolCutoffEdit(
  ruleset: CompiledRuleset,
  wanted: { untilChapter: string | null; untilDate: string | null },
  catalog = getCatalog(),
): { edit: RuleEdit | null; problems: PoolCutoffProblem[] } {
  const problems: PoolCutoffProblem[] = [];
  if (wanted.untilDate !== null && !isRealDate(wanted.untilDate)) problems.push('invalidDate');
  if (wanted.untilChapter !== null && !Object.hasOwn(catalog.chapters, wanted.untilChapter)) problems.push('unknownChapter');
  const input: PoolPatch = {};
  if (wanted.untilChapter !== (ruleset.pool.untilChapter ?? null)) input.untilChapter = wanted.untilChapter;
  if (wanted.untilDate !== (ruleset.pool.untilDate ?? null)) input.untilDate = wanted.untilDate;
  return { problems, edit: problems.length > 0 || Object.keys(input).length === 0 ? null : { type: 'pool', input } };
}

export interface RuleEditPreview {
  files: BalancingFileMap;
  changedFiles: string[];
  /** Files the edit would create. */
  newFiles: string[];
  result: CompileResult;
  /** The entity's ruling in the edited killer's matchup afterwards. */
  after?: RuleProvenance & { status: RuleProvenance['status'] };
  /** Bans that still apply to the entity in that matchup. */
  remainingBans: RestrictionCheck[];
  /** Compared with the current workspace: what the edit newly allows or prohibits anywhere. */
  review: PublicationReview | null;
  /** Diagnostics the edit introduces. */
  newDiagnostics: ValidationDiagnostic[];
}

const diagnosticKey = (d: ValidationDiagnostic) => `${d.severity}|${d.code}|${d.file}|${d.message}`;

/** Applies an edit to a copy of the files and compiles it, to show its consequences first. */
export function previewRuleEdit(
  files: BalancingFileMap,
  current: { ruleset: CompiledRuleset; diagnostics: readonly ValidationDiagnostic[] },
  edit: RuleEdit,
  focus?: { killerSlug: string; category: RuleCategory; slug: string },
): RuleEditPreview {
  const next = applyRuleEdit(files, edit);
  const changedFiles = Object.keys(next).filter((path) => next[path] !== files[path]);
  const result = compileRuleset(next);
  const killer = focus && result.ruleset?.killers[focus.killerSlug];
  const after = focus && killer ? killer.rules[focus.category].provenance?.[focus.slug] : undefined;
  const known = new Set(current.diagnostics.map(diagnosticKey));
  return {
    files: next,
    changedFiles,
    newFiles: changedFiles.filter((path) => files[path] === undefined),
    result,
    after,
    remainingBans: (after?.checks ?? []).filter((check) => check.outcome === 'banned'),
    review: result.ruleset
      ? reviewPublication(current.ruleset, result.ruleset, { diagnostics: result.diagnostics })
      : null,
    newDiagnostics: result.diagnostics.filter((d) => !known.has(diagnosticKey(d))),
  };
}
