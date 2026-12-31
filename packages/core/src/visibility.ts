import { type GameCatalog, getCatalog, type LocalizedText } from '@rbd/catalog';
import { composeGroupEffect } from './group-effects.js';
import { disabledKillerEntries, normalStatus, withoutDormantRulings } from './hotfix.js';
import type {
  ComboBan,
  ComboRule,
  CompiledKiller,
  CompiledRuleset,
  EffectiveRequirement,
  EffectiveRules,
  EffectiveScope,
  PublicRulesetProjection,
  RestrictionCheck,
  RuleCategory,
  RuleProvenance,
  ScopeRules,
  VisibilityPolicy,
} from './types.js';
import { comboKey, compareStrings } from './util.js';

const REDACTED = '[hidden]';

/** Applied when `manifest.yaml` omits a flag: hide groups and raw data unless opted in. */
export const DEFAULT_VISIBILITY: VisibilityPolicy = {
  showGeneralRules: true,
  showGroups: false,
  showKillerOverrides: true,
  showNotesInCrafter: true,
  allowTextExport: true,
  allowDataDownload: false,
};

/**
 * A policy with every flag. One stored before a flag existed takes its default. When it allows the source
 * data but not the text, the restriction wins.
 */
export function completeVisibility(policy: Partial<VisibilityPolicy>): VisibilityPolicy {
  const complete = { ...DEFAULT_VISIBILITY, ...policy };
  return { ...complete, allowDataDownload: complete.allowDataDownload && complete.allowTextExport };
}

/** What visitors may take with them, each level including the one before: nothing, the text, the source data. */
export const EXPORT_POLICIES = ['view', 'text', 'data'] as const;
export type ExportPolicy = (typeof EXPORT_POLICIES)[number];

type ExportFlags = Pick<VisibilityPolicy, 'allowTextExport' | 'allowDataDownload'>;

export function exportPolicyOf(policy: Partial<ExportFlags>): ExportPolicy {
  const { allowTextExport, allowDataDownload } = completeVisibility(policy);
  return allowDataDownload ? 'data' : allowTextExport ? 'text' : 'view';
}

export const exportFlags = (policy: ExportPolicy): ExportFlags => ({
  allowTextExport: policy !== 'view',
  allowDataDownload: policy === 'data',
});

/**
 * Builds the only ruleset payload that may leave the server for public visitors.
 *
 * Group data is included only when `showGroups` is on. Otherwise every trace of it is removed: group lists and slugs, provenance of organizer rules, per-file overrides,
 * authoring order, and mentions of group names in notes and changelogs. What remains is each killer's
 * flattened effective rules, which players need in order to check a build.
 */
export function projectPublicRuleset(
  source: CompiledRuleset,
  policyOverride: Partial<VisibilityPolicy> = {},
  catalog: GameCatalog = getCatalog(),
): PublicRulesetProjection {
  // A dormant ruling is not in force, so players do not see it, neither here nor in the rules of its killer.
  const compiled = withoutDormantRulings(source, catalog);
  const visibility = completeVisibility({ ...compiled.visibility, ...policyOverride });
  const { showGroups } = visibility;
  const showAllLayers =
    showGroups && visibility.showGeneralRules && visibility.showKillerOverrides;

  const text = showGroups ? <T>(value: T): T => value : createGroupRedactor(compiled);

  // Pool and hotfix verdicts are the same for every killer, so they reveal nothing about groups.
  // Any other layer is only named when no layer is hidden: a gap would itself identify the layer.
  // Reasons may quote private YAML comments, which belong to the raw source data.
  const check = (entry: RestrictionCheck): RestrictionCheck => {
    if (entry.layer === 'hotfix') return { ...entry, reason: text(entry.reason) };
    if (visibility.allowDataDownload) return entry;
    const { reason: _, exception, ...rest } = entry;
    if (!exception) return rest;
    const { reason: __, ...exceptionRest } = exception;
    return { ...rest, exception: exceptionRest };
  };
  const provenance = (entry: RuleProvenance | undefined): RuleProvenance | undefined => {
    if (!entry) return undefined;
    if (!showAllLayers && entry.layer !== 'pool' && entry.layer !== 'hotfix') return undefined;
    const { reason, checks, normal, ...rest } = entry;
    // What a temporary ruling replaced follows the same rules as any other provenance.
    const replaced = provenance(normal);
    // Where that hides a rule, its result stays: it is one of the effective rules that players are given.
    const result = normal && !replaced && { normalStatus: normalStatus(normal.status, normal) };
    // Every check names its rule's layer, so they are shown only when no layer is hidden.
    const visibleChecks = showAllLayers && checks ? { checks: checks.map(check) } : {};
    if (entry.layer === 'hotfix') return { ...rest, reason: text(reason), ...visibleChecks, ...(replaced && { normal: replaced }), ...result };
    return visibility.allowDataDownload ? { ...rest, reason, ...visibleChecks } : { ...rest, ...visibleChecks };
  };

  // Exceptions recorded for a group would name it.
  const withoutGroupExceptions = (rules: ScopeRules): ScopeRules => {
    if (showGroups) return rules;
    const combos = (list: ComboBan[]) =>
      list.map((combo) => ({ ...combo, except: combo.except.filter((e) => e.group === undefined) }));
    const tc = rules.teamConstraints;
    const filteredRepExceptions = tc?.perkRepetitionExceptions?.filter((e) => e.group === undefined);
    const teamConstraints =
      tc && {
        ...tc,
        perkRepetitionExceptions: undefined,
        ...(filteredRepExceptions?.length && { perkRepetitionExceptions: filteredRepExceptions }),
      };
    if (teamConstraints && !teamConstraints.perkRepetitionExceptions) {
      delete teamConstraints.perkRepetitionExceptions;
    }
    return {
      ...rules,
      ...(teamConstraints && { teamConstraints }),
      rules: Object.fromEntries(
        Object.entries(rules.rules).map(([category, block]) => [
          category,
          {
            ...block,
            blacklist: block.blacklist.map((entry) => ({
              ...entry,
              except: entry.except.filter((e) => e.group === undefined),
            })),
            whitelistExceptions: block.whitelistExceptions.filter((e) => e.group === undefined),
            banRarities: block.banRarities.map((ban) => ({
              ...ban,
              except: ban.except.filter((e) => e.group === undefined),
            })),
            require: (block.require ?? []).map((req) => ({
              ...req,
              except: req.except.filter((e) => e.group === undefined),
            })),
          },
        ]),
      ),
      survivorCombos: combos(rules.survivorCombos),
      survivorTeamCombos: combos(rules.survivorTeamCombos),
      killerCombos: combos(rules.killerCombos),
    };
  };

  const effectiveRules = (rules: EffectiveRules): EffectiveRules => ({
    allowed: rules.allowed,
    banned: rules.banned,
    outOfPool: rules.outOfPool,
    provenance: Object.fromEntries(
      Object.entries(rules.provenance ?? {}).flatMap(([slug, entry]) => {
        const visible = provenance(entry);
        return visible ? [[slug, visible]] : [];
      }),
    ),
  });

  const combos = (rules: ComboRule[]): ComboRule[] =>
    showAllLayers
      ? rules.map((rule) => ({ perks: rule.perks, provenance: provenance(rule.provenance) }))
      : rules
          .map((rule) => ({ perks: [...rule.perks].sort(compareStrings) }))
          .sort((a, b) => compareStrings(comboKey(a.perks), comboKey(b.perks)));

  const reqs = (rules: EffectiveRequirement[]): EffectiveRequirement[] =>
    showAllLayers
      ? rules.map((rule) => ({ slugs: rule.slugs, count: rule.count, provenance: provenance(rule.provenance) }))
      : rules
          .map((rule) => ({ slugs: rule.slugs.length > 1 ? [...rule.slugs].sort(compareStrings) : rule.slugs, count: rule.count }))
          .sort((a, b) => compareStrings(comboKey(a.slugs), comboKey(b.slugs)));

  const constraintProvenance = (sources: Record<string, { layer: RuleProvenance['layer']; file: string; reason?: string }> | undefined) =>
    showAllLayers && sources && Object.keys(sources).length > 0
      ? Object.fromEntries(
          Object.entries(sources).map(([key, { reason, ...rest }]) => [
            key,
            visibility.allowDataDownload ? { ...rest, reason } : rest,
          ]),
        )
      : undefined;

  const scope = (source: EffectiveScope): EffectiveScope => {
    const { provenance: constraintSources, ...constraints } = source.teamConstraints;
    const { provenance: killerSources, ...killerLimits } = source.killerConstraints ?? { maxPerks: 4, maxPowerAddons: 2 };
    const requirements =
      source.requirements &&
      (Object.fromEntries(
        Object.entries(source.requirements)
          .filter(([, list]) => list && list.length > 0)
          .map(([cat, list]) => [cat, reqs(list!)]),
      ) as Partial<Record<RuleCategory, EffectiveRequirement[]>>);
    const teamProv = constraintProvenance(constraintSources);
    const killerProv = constraintProvenance(killerSources);
    return {
      rules: Object.fromEntries(
        Object.entries(source.rules).map(([category, rules]) => [category, effectiveRules(rules)]),
      ) as EffectiveScope['rules'],
      ...(requirements && Object.keys(requirements).length > 0 && { requirements }),
      survivorCombos: combos(source.survivorCombos),
      survivorTeamCombos: combos(source.survivorTeamCombos),
      killerCombos: combos(source.killerCombos),
      teamConstraints: {
        ...constraints,
        maxSurvivors: constraints.maxSurvivors ?? 4,
        maxPerksPerSurvivor: constraints.maxPerksPerSurvivor ?? 4,
        maxTotalPerks: constraints.maxTotalPerks ?? 16,
        ...(teamProv && { provenance: teamProv }),
      },
      killerConstraints: {
        ...killerLimits,
        ...(killerProv && { provenance: killerProv }),
      },
    };
  };

  // Fields are copied one by one so that a new internal field is never published by accident.
  const killer = (source: CompiledKiller): CompiledKiller => ({
    ...scope(source),
    killerSlug: source.killerSlug,
    status: source.status,
    provenance: provenance(source.provenance),
    antiFacecampPermitted: source.antiFacecampPermitted,
    notes: text(source.notes),
    mapsRestricted: source.mapsRestricted,
    ...(visibility.showKillerOverrides && source.mapList && { mapList: source.mapList }),
    maps: effectiveRules(source.maps),
    ...(showGroups && { groupSlugs: source.groupSlugs }),
    ...(showGroups && visibility.showKillerOverrides && { overrides: source.overrides }),
  });

  // Each ruling shows in the rules of its killers anyway.
  const { hotfix } = compiled;
  const rulings = (hotfix?.rulings ?? [])
    .map(({ category, slug, killer: against, verdict, reason }) => ({
      category,
      slug,
      ...(against !== undefined && { killer: against }),
      verdict,
      ...(reason && { reason: text(reason) }),
    }));
  const killerBans = disabledKillerEntries(hotfix).map((entry) => ({ killer: entry.killer, ...(entry.reason && { reason: text(entry.reason) }) }));

  return {
    kind: 'public',
    schemaVersion: compiled.schemaVersion,
    catalogVersion: compiled.catalogVersion,
    slug: compiled.slug,
    name: compiled.name,
    description: compiled.description,
    version: compiled.version,
    visibility,
    pool: compiled.pool,
    ...(visibility.showGeneralRules && {
      general: { ...withoutGroupExceptions(compiled.general), notes: text(compiled.general.notes) },
      baseline: scope(compiled.baseline),
    }),
    ...(showGroups && { groups: compiled.groups }),
    // Composed from the General rules, so it would give them away where they are hidden.
    ...(showGroups &&
      visibility.showGeneralRules && {
        groupEffects: Object.fromEntries(compiled.groups.map(({ slug }) => [slug, composeGroupEffect(compiled, slug, catalog)])),
      }),
    killers: Object.fromEntries(
      Object.entries(compiled.killers)
        .sort(([a], [b]) => compareStrings(a, b))
        .map(([slug, source]) => [slug, killer(source)]),
    ),
    changelog: compiled.changelog.map((entry) => ({
      ...entry,
      title: text(entry.title),
      body: text(entry.body),
    })),
    ...(hotfix && {
      hotfix: {
        reason: text(hotfix.reason),
        notes: text(hotfix.globalNotesOverride),
        ...(rulings.length > 0 && { rulings }),
        ...(killerBans.length > 0 && { killerBans }),
      },
    }),
  };
}

/** Replaces group slugs and names (in every locale) inside organizer-written text. */
function createGroupRedactor(
  compiled: CompiledRuleset,
): <T extends LocalizedText | undefined>(text: T) => T {
  const labels = compiled.groups.flatMap(({ slug, name }) => [
    slug,
    ...(typeof name === 'string' ? [name] : Object.values(name)),
  ]);
  const patterns = [...new Set(labels.map((label) => label.trim()).filter(Boolean))]
    .sort((a, b) => b.length - a.length)
    .map((label) => {
      // "S Tier", "S-Tier" and "s_tier" are the same label.
      const words = label.split(/[\s_-]+/).filter(Boolean);
      const body = words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\s_-]*');
      // Very short labels such as "A" would match ordinary words if case were ignored.
      return new RegExp(`(?<![A-Za-z0-9])${body}(?![A-Za-z0-9])`, label.length < 3 ? 'g' : 'gi');
    });
  const redact = (value: string): string =>
    patterns.reduce((result, pattern) => result.replace(pattern, REDACTED), value);

  return <T extends LocalizedText | undefined>(text: T): T => {
    if (text === undefined) return text;
    if (typeof text === 'string') return redact(text) as T;
    return Object.fromEntries(
      Object.entries(text).map(([locale, value]) => [locale, redact(value)]),
    ) as T;
  };
}
