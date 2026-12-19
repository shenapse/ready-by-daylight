import type { LocalizedText } from '@rbd/catalog';
import type {
  ComboRule,
  CompiledKiller,
  CompiledRuleset,
  EffectiveRules,
  EffectiveScope,
  PublicRulesetProjection,
  RuleProvenance,
  VisibilityPolicy,
} from './types.js';
import { comboKey, compareStrings } from './util.js';

const REDACTED = '[hidden]';

/**
 * Builds the only ruleset payload that may leave the server for public visitors.
 *
 * Tier data is included only when both `showTiers` and `showTierAssignments` are on. Otherwise every
 * trace of it is removed: tier lists and slugs, provenance of organizer rules, per-file overrides,
 * authoring order, and mentions of tier names in notes and changelogs. What remains is each killer's
 * flattened effective rules, which players need in order to check a build.
 */
export function projectPublicRuleset(
  compiled: CompiledRuleset,
  policyOverride: Partial<VisibilityPolicy> = {},
): PublicRulesetProjection {
  const visibility: VisibilityPolicy = { ...compiled.visibility, ...policyOverride };
  const showTiers = visibility.showTiers && visibility.showTierAssignments;
  const showAllLayers =
    showTiers && visibility.showGeneralRules && visibility.showKillerOverrides;

  const text = showTiers ? <T>(value: T): T => value : createTierRedactor(compiled);

  // Pool and hotfix verdicts are the same for every killer, so they reveal nothing about tiers.
  // Any other layer is only named when no layer is hidden: a gap would itself identify the layer.
  const provenance = (entry: RuleProvenance | undefined): RuleProvenance | undefined => {
    if (!entry) return undefined;
    if (!showAllLayers && entry.layer !== 'pool' && entry.layer !== 'hotfix') return undefined;
    const { reason, ...rest } = entry;
    if (entry.layer === 'hotfix') return { ...rest, reason: text(reason) };
    // Reasons may quote private YAML comments, which belong to the raw source data.
    return visibility.allowDataDownload ? entry : rest;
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

  const scope = (source: EffectiveScope): EffectiveScope => {
    const { provenance: constraintSources, ...constraints } = source.teamConstraints;
    return {
      rules: Object.fromEntries(
        Object.entries(source.rules).map(([category, rules]) => [category, effectiveRules(rules)]),
      ) as EffectiveScope['rules'],
      survivorCombos: combos(source.survivorCombos),
      survivorTeamCombos: combos(source.survivorTeamCombos),
      killerCombos: combos(source.killerCombos),
      teamConstraints: {
        ...constraints,
        ...(showAllLayers && {
          provenance: Object.fromEntries(
            Object.entries(constraintSources ?? {}).map(([key, { reason, ...rest }]) => [
              key,
              visibility.allowDataDownload ? { ...rest, reason } : rest,
            ]),
          ),
        }),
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
    maps: effectiveRules(source.maps),
    ...(showTiers && { tierSlug: source.tierSlug }),
    ...(showTiers && visibility.showKillerOverrides && { overrides: source.overrides }),
  });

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
      general: { ...compiled.general, notes: text(compiled.general.notes) },
      baseline: scope(compiled.baseline),
    }),
    ...(showTiers && { tiers: compiled.tiers }),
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
    ...(compiled.hotfix && {
      hotfix: {
        reason: text(compiled.hotfix.reason),
        notes: text(compiled.hotfix.globalNotesOverride),
      },
    }),
  };
}

/** Replaces tier slugs and names (in every locale) inside organizer-written text. */
function createTierRedactor(
  compiled: CompiledRuleset,
): <T extends LocalizedText | undefined>(text: T) => T {
  const labels = compiled.tiers.flatMap(({ slug, name }) => [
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
