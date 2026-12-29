import { type GameCatalog, getCatalog } from '@rbd/catalog';
import { entityName } from './entities.js';
import {
  type ComboRule,
  type CompiledKiller,
  type CompiledRuleset,
  type EffectiveKillerConstraints,
  type EffectiveRules,
  type EffectiveTeamConstraints,
  RULE_CATEGORIES,
  type RuleCategory,
  type RuleStatus,
} from './types.js';
import { comboKey, compareStrings } from './util.js';

/** What one killer's matches come down to: the slugs allowed in each category, and the limits. */
export interface EffectiveKillerRules extends Record<RuleCategory, string[]> {
  maps: string[];
  teamConstraints: Omit<EffectiveTeamConstraints, 'provenance'>;
  killerConstraints: Omit<EffectiveKillerConstraints, 'provenance'>;
  /** Equipment that a build must have. Only categories with requirements are listed. */
  requirements: Partial<Record<RuleCategory, { slugs: string[]; count: number }[]>>;
  /** Combinations of allowed perks that are banned together. */
  survivorCombos: string[][];
  survivorTeamCombos: string[][];
  killerCombos: string[][];
  antiFacecampPermitted: boolean;
}

/** The effective rules of every playable killer, without who decided them. */
export interface EffectiveRulesExport {
  slug: string;
  catalogVersion: string;
  version?: string;
  /** Killers that cannot be played. */
  excluded: Record<string, Exclude<RuleStatus, 'allowed'>>;
  killers: Record<string, EffectiveKillerRules>;
}

const COLUMNS = [...RULE_CATEGORIES, 'maps'] as const;
type Column = (typeof COLUMNS)[number];

const rulesOf = (killer: CompiledKiller, column: Column): EffectiveRules =>
  column === 'maps' ? killer.maps : killer.rules[column];

const playable = (ruleset: CompiledRuleset): CompiledKiller[] =>
  Object.values(ruleset.killers)
    .filter(({ status }) => status === 'allowed')
    .sort((a, b) => compareStrings(a.killerSlug, b.killerSlug));

const sorted = (slugs: readonly string[]): string[] => [...slugs].sort(compareStrings);

/** Everything is sorted, so that two exports can be compared line by line. */
export function exportEffectiveRules(ruleset: CompiledRuleset): EffectiveRulesExport {
  const combos = (rules: ComboRule[]) =>
    rules.map(({ perks }) => sorted(perks)).sort((a, b) => compareStrings(comboKey(a), comboKey(b)));
  return {
    slug: ruleset.slug,
    catalogVersion: ruleset.catalogVersion,
    ...(ruleset.version !== undefined && { version: ruleset.version }),
    excluded: Object.fromEntries(
      Object.values(ruleset.killers)
        .flatMap(({ killerSlug, status }) => (status === 'allowed' ? [] : [[killerSlug, status] as const]))
        .sort(([a], [b]) => compareStrings(a, b)),
    ),
    killers: Object.fromEntries(
      playable(ruleset).map((killer) => {
        const { provenance: _team, ...teamConstraints } = killer.teamConstraints;
        const { provenance: _killer, ...killerConstraints } = killer.killerConstraints;
        const allowed = Object.fromEntries(COLUMNS.map((column) => [column, sorted(rulesOf(killer, column).allowed)]));
        const rules: EffectiveKillerRules = {
          ...(allowed as Record<Column, string[]>),
          teamConstraints,
          killerConstraints,
          requirements: Object.fromEntries(
            Object.entries(killer.requirements ?? {}).flatMap(([category, list]) =>
              list.length > 0 ? [[category, list.map(({ slugs, count }) => ({ slugs: sorted(slugs), count }))]] : [],
            ),
          ),
          survivorCombos: combos(killer.survivorCombos),
          survivorTeamCombos: combos(killer.survivorTeamCombos),
          killerCombos: combos(killer.killerCombos),
          antiFacecampPermitted: killer.antiFacecampPermitted,
        };
        return [killer.killerSlug, rules];
      }),
    ),
  };
}

/**
 * A table for a spreadsheet: one column per playable killer, one row per entry with `allowed`,
 * `banned` or `out_of_pool`, then one row per limit. A cell is empty where an entry cannot be used
 * against that killer, such as another killer's add-on, or where a limit is not set.
 *
 * Combinations and requirements have no place in such a table; {@link hasRulesBeyondCsv} tells
 * whether there are any.
 */
export function exportEffectiveCsv(
  ruleset: CompiledRuleset,
  { locale = 'en', catalog = getCatalog() }: { locale?: string; catalog?: GameCatalog } = {},
): string {
  const killers = playable(ruleset);
  const rows: (string | number)[][] = [['category', 'slug', 'name', ...killers.map(({ killerSlug }) => killerSlug)]];
  for (const column of COLUMNS) {
    const verdicts = killers.map((killer) => {
      const { allowed, banned, outOfPool } = rulesOf(killer, column);
      return new Map<string, RuleStatus>([
        ...allowed.map((slug) => [slug, 'allowed'] as const),
        ...banned.map((slug) => [slug, 'banned'] as const),
        ...outOfPool.map((slug) => [slug, 'out_of_pool'] as const),
      ]);
    });
    for (const slug of sorted([...new Set(verdicts.flatMap((verdict) => [...verdict.keys()]))])) {
      rows.push([column, slug, entityName(catalog, column === 'maps' ? 'map' : column, slug, locale), ...verdicts.map((verdict) => verdict.get(slug) ?? '')]);
    }
  }
  const limits = killers.map(limitsOf);
  for (const limit of new Set(limits.flatMap((values) => Object.keys(values)))) {
    rows.push(['limits', limit, '', ...limits.map((values) => values[limit] ?? '')]);
  }
  return rows.map((row) => `${row.map(cell).join(',')}\n`).join('');
}

/** Whether a CSV export leaves out combination bans or equipment requirements. */
export const hasRulesBeyondCsv = (ruleset: CompiledRuleset): boolean =>
  playable(ruleset).some(
    ({ survivorCombos, survivorTeamCombos, killerCombos, requirements }) =>
      survivorCombos.length + survivorTeamCombos.length + killerCombos.length > 0 ||
      Object.values(requirements ?? {}).some((list) => list.length > 0),
  );

/** Named by their YAML keys. */
function limitsOf({ teamConstraints: team, killerConstraints: killer }: CompiledKiller): Record<string, number | undefined> {
  const keyed = (prefix: string, values: Record<string, number | undefined>) =>
    Object.fromEntries(Object.entries(values).sort(([a], [b]) => compareStrings(a, b)).map(([key, value]) => [`${prefix}.${key}`, value]));
  return {
    max_survivors: team.maxSurvivors,
    max_perks_per_survivor: team.maxPerksPerSurvivor,
    max_total_perks: team.maxTotalPerks,
    max_perk_repetition: team.maxPerkRepetition,
    ...keyed('perk_repetition_overrides', team.perkRepetitionOverrides),
    ...keyed('item_type_caps', team.itemTypeCaps),
    'killer.max_perks': killer.maxPerks,
    'killer.max_power_addons': killer.maxPowerAddons,
  };
}

const cell = (value: string | number): string => {
  const text = String(value);
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};
