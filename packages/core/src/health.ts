import { isDerived } from './compiler.js';
import { classifyPath } from './paths.js';
import {
  type CompiledRuleset,
  type DiagnosticCode,
  RULE_CATEGORIES,
  type RuleCategory,
  type ValidationDiagnostic,
} from './types.js';
import { compareStrings } from './util.js';

/*
 * What needs an organizer's attention, by cause: the compiler's diagnostics, and rulesets that are
 * valid but probably unfinished.
 */

/** Not problems by themselves: states an organizer may want to know about. */
export type HealthNoticeCode =
  /** In no group and without rules of its own: only the General rules apply. */
  | 'killer_without_rules'
  /** No map is left to play on. */
  | 'no_maps_allowed'
  /** Nothing of a category is left to choose from. */
  | 'category_empty';

export type HealthSeverity = 'error' | 'warning' | 'notice';

export interface HealthItem {
  /** Where it is recorded; absent for the notices found here, which no single line causes. */
  file?: string;
  line?: number;
  column?: number;
  /** The compiler's English message; absent for the notices found here. */
  message?: string;
  suggestions?: string[];
  /** Whose rules the file holds. */
  scope?: { kind: 'general' } | { kind: 'group' | 'killer'; slug: string };
  /** Every killer concerned, whether named or covered by the file. */
  killers: string[];
  entities: string[];
  category?: RuleCategory;
  /** The rules that decide instead. */
  blockedBy: string[];
}

/** Everything found of one kind. */
export interface HealthEntry {
  severity: HealthSeverity;
  code: DiagnosticCode | HealthNoticeCode;
  items: HealthItem[];
  /** All killers of `items`. */
  killers: string[];
}

export interface HealthReport {
  errors: number;
  warnings: number;
  notices: number;
  /** Errors, then warnings, then notices; the most frequent first. */
  entries: HealthEntry[];
}

const SEVERITIES: HealthSeverity[] = ['error', 'warning', 'notice'];

/** `ruleset` is `null` when the workspace does not compile: then only its diagnostics are reported. */
export function buildHealthReport(
  ruleset: CompiledRuleset | null,
  diagnostics: readonly ValidationDiagnostic[],
): HealthReport {
  const entries = new Map<string, HealthEntry>();
  const add = (severity: HealthSeverity, code: HealthEntry['code'], item: HealthItem) => {
    const key = `${severity}|${code}`;
    const entry = entries.get(key) ?? { severity, code, items: [], killers: [] };
    entry.items.push(item);
    entries.set(key, entry);
  };
  for (const diagnostic of diagnostics) {
    add(diagnostic.severity === 'info' ? 'notice' : diagnostic.severity, diagnostic.code, diagnosticItem(ruleset, diagnostic));
  }
  if (ruleset) for (const { code, ...item } of notices(ruleset, diagnostics)) add('notice', code, item);

  const list = [...entries.values()].map((entry) => ({
    ...entry,
    killers: [...new Set(entry.items.flatMap(({ killers }) => killers))].sort(compareStrings),
  }));
  const count = (severity: HealthSeverity) =>
    list.filter((entry) => entry.severity === severity).reduce((sum, { items }) => sum + items.length, 0);
  return {
    errors: count('error'),
    warnings: count('warning'),
    notices: count('notice'),
    entries: list.sort(
      (a, b) =>
        SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) ||
        b.items.length - a.items.length ||
        compareStrings(a.code, b.code),
    ),
  };
}

function diagnosticItem(ruleset: CompiledRuleset | null, diagnostic: ValidationDiagnostic): HealthItem {
  const { file, line, column, message, suggestions, affected } = diagnostic;
  const scope = scopeOf(file);
  return {
    file,
    ...(line !== undefined && { line }),
    ...(column !== undefined && { column }),
    message,
    ...(suggestions && { suggestions }),
    ...(scope && { scope }),
    killers: affected?.killers ?? killersOf(ruleset, scope),
    entities: affected?.entities ?? [],
    ...(affected?.category && { category: affected.category }),
    blockedBy: affected?.blockedBy ?? [],
  };
}

function scopeOf(file: string): HealthItem['scope'] {
  const path = classifyPath(file);
  if (path.kind === 'general') return { kind: 'general' };
  // `groups/assignment.yaml` is a kind of its own, so this is always a group.
  if (path.kind === 'group' || path.kind === 'killer') return { kind: path.kind, slug: path.slug };
  return undefined;
}

/** The killers the rules of a file cover. */
function killersOf(ruleset: CompiledRuleset | null, scope: HealthItem['scope']): string[] {
  if (scope?.kind === 'killer') return [scope.slug];
  if (!ruleset || !scope) return [];
  const covered = Object.values(ruleset.killers).filter(
    ({ status, groupSlugs }) => status !== 'out_of_pool' && (scope.kind === 'general' || groupSlugs?.includes(scope.slug)),
  );
  return covered.map(({ killerSlug }) => killerSlug);
}

function* notices(
  ruleset: CompiledRuleset,
  diagnostics: readonly ValidationDiagnostic[],
): Generator<HealthItem & { code: HealthNoticeCode }> {
  const reported = new Set(
    diagnostics
      .filter(({ code }) => code === 'category_fully_banned')
      .flatMap(({ affected }) => (affected?.killers ?? []).map((killer) => `${killer}|${affected?.category}`)),
  );
  const none = { entities: [], blockedBy: [] };
  const playable = Object.values(ruleset.killers).filter(({ status }) => status === 'allowed');

  const plain = playable.filter(({ groupSlugs, overrides, mapsRestricted }) => !groupSlugs?.length && !overrides && !mapsRestricted);
  if (plain.length > 0) yield { code: 'killer_without_rules', killers: plain.map(({ killerSlug }) => killerSlug), ...none };

  const stranded = playable.filter(({ maps }) => maps.allowed.length === 0 && maps.banned.length + maps.outOfPool.length > 0);
  if (stranded.length > 0) yield { code: 'no_maps_allowed', killers: stranded.map(({ killerSlug }) => killerSlug), ...none };

  for (const category of RULE_CATEGORIES) {
    const empty = playable.filter(({ killerSlug, rules }) => {
      const { allowed, banned, outOfPool, provenance } = rules[category];
      // Team limits of 0 are deliberate, and add-ons without an item are no news.
      const derived = banned.some((slug) => {
        const bans = (provenance?.[slug]?.checks ?? []).filter(({ outcome }) => outcome === 'banned');
        return bans.length > 0 && bans.every(isDerived);
      });
      return !derived && allowed.length === 0 && banned.length + outOfPool.length > 0 && !reported.has(`${killerSlug}|${category}`);
    });
    if (empty.length === 0) continue;
    yield { code: 'category_empty', category, killers: empty.map(({ killerSlug }) => killerSlug), ...none };
  }
}

/** The entries of a report that concern one killer, with only the items that do. */
export function killerHealth(report: HealthReport, killerSlug: string): HealthEntry[] {
  return entriesWith(report, ({ killers }) => killers.includes(killerSlug)).map((entry) => ({ ...entry, killers: [killerSlug] }));
}

/** The entries of a report about the file of one group, with only the items that are. */
export function groupHealth(report: HealthReport, groupSlug: string): HealthEntry[] {
  return entriesWith(report, ({ scope }) => scope?.kind === 'group' && scope.slug === groupSlug);
}

function entriesWith(report: HealthReport, concerns: (item: HealthItem) => boolean): HealthEntry[] {
  return report.entries.flatMap((entry) => {
    const items = entry.items.filter(concerns);
    return items.length > 0 ? [{ ...entry, items, killers: [...new Set(items.flatMap(({ killers }) => killers))].sort(compareStrings) }] : [];
  });
}
