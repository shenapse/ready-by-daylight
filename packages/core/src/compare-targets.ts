import { type GameCatalog, getCatalog, lookupLocale, resolveLocalizedText } from '@rbd/catalog';
import { describeCheck } from './compiler.js';
import { entityName } from './entities.js';
import { rulebookLabels } from './exporter.js';
import { composeGroupStack } from './group-stack.js';
import { limitValues, type ReviewLimitKind } from './review.js';
import { COMBO_KINDS, type ComboKind } from './scope.js';
import {
  type ComboRule,
  type CompiledRuleset,
  type ConstraintProvenance,
  type EffectiveRules,
  type EffectiveScope,
  RULE_CATEGORIES,
  type RuleCategory,
  type RuleProvenance,
  type RuleStatus,
} from './types.js';
import { comboKey, compareStrings, lookup, statusIndex } from './util.js';

/*
 * Killers and group combinations of one ruleset, side by side. Everything is relative to a base:
 * `from` is always the base's ruling and `to` the target's.
 */

/** A real killer, or the General rules plus a set of groups that no killer needs to have. */
export type CompareTarget = { kind: 'killer'; killerSlug: string } | { kind: 'groups'; groupSlugs: string[] };

export type RuledCategory = RuleCategory | 'maps';

/** Power add-ons and maps are chosen for one killer each, so there is nothing to compare between killers. */
export const COMPARE_CATEGORIES: readonly RuleCategory[] = RULE_CATEGORIES.filter((category) => category !== 'killer_power_addons');

export const MAX_COMPARE_TARGETS = 3;

export interface Ruling {
  status: RuleStatus | 'absent';
  provenance?: RuleProvenance;
}

export interface EntityDifference {
  category: RuledCategory;
  slug: string;
  from: Ruling;
  to: Ruling;
}

/** A combination that only one side bans. */
export interface ComboDifference {
  kind: ComboKind;
  perks: string[];
  /** The ban on the base's side, if it is there. */
  from?: ComboRule;
  to?: ComboRule;
}

export interface LimitRuling {
  /** `null`: no limit. */
  value: number | null;
  provenance?: ConstraintProvenance;
}

export interface LimitDifference {
  limit: ReviewLimitKind;
  /** Perk slug or item type; absent for `max_perk_repetition`. */
  key?: string;
  from: LimitRuling;
  to: LimitRuling;
}

export interface ScopeDifferences {
  entities: EntityDifference[];
  combos: ComboDifference[];
  limits: LimitDifference[];
}

/** Marks a difference that other targets have too, by their index in `pairs`. */
export type Shared<T> = T & { sharedWith: number[] };

export interface TargetPair {
  target: CompareTarget;
  entities: Shared<EntityDifference>[];
  combos: Shared<ComboDifference>[];
  limits: Shared<LimitDifference>[];
}

/** Entities on which the sides disagree in the same way. Lists hold the base first, then the targets. */
export interface StatusPattern {
  statuses: Ruling['status'][];
  entities: { category: RuledCategory; slug: string }[];
}

export interface TargetComparison {
  base: CompareTarget;
  /** One per target, in the order given. */
  pairs: TargetPair[];
  patterns: {
    entities: StatusPattern[];
    combos: { kind: ComboKind; perks: string[]; banned: boolean[] }[];
    limits: { limit: ReviewLimitKind; key?: string; values: (number | null)[] }[];
  };
}

type ComparedScope = EffectiveScope & { maps?: EffectiveRules };

export interface CompareTargetsOptions {
  catalog?: GameCatalog;
}

/** The effective rules of a target. Throws when the ruleset does not know it. */
export function targetScope(ruleset: CompiledRuleset, target: CompareTarget, catalog: GameCatalog = getCatalog()): ComparedScope {
  if (target.kind === 'groups') return composeGroupStack(ruleset, target.groupSlugs, catalog);
  const killer = lookup(ruleset.killers, target.killerSlug);
  if (!killer) throw new Error(`Unknown killer: ${target.killerSlug}`);
  return killer;
}

/** Compares a base with one to three targets of the same ruleset. Never covers power add-ons. */
export function compareTargets(
  ruleset: CompiledRuleset,
  base: CompareTarget,
  targets: readonly CompareTarget[],
  { catalog = getCatalog() }: CompareTargetsOptions = {},
): TargetComparison {
  if (targets.length < 1 || targets.length > MAX_COMPARE_TARGETS) {
    throw new Error(`Compare with 1 to ${MAX_COMPARE_TARGETS} targets, not ${targets.length}`);
  }
  const scopes = [base, ...targets].map((target) => targetScope(ruleset, target, catalog));
  const [from, ...to] = scopes as [ComparedScope, ...ComparedScope[]];
  const differences = to.map((scope) => diffScopes(from, scope, COMPARE_CATEGORIES));
  return {
    base,
    pairs: targets.map((target, index) => ({
      target,
      entities: share(differences, index, 'entities', entityId),
      combos: share(differences, index, 'combos', comboId),
      limits: share(differences, index, 'limits', limitId),
    })),
    patterns: {
      entities: statusPatterns(scopes),
      combos: comboPatterns(scopes),
      limits: limitPatterns(scopes),
    },
  };
}

/**
 * What a killer's own file and the exceptions that name it change: the rules of its groups, then the
 * killer's. Leaves out what the groups cannot be compared by: see `COMPARE_CATEGORIES`.
 */
export function killerDelta(ruleset: CompiledRuleset, killerSlug: string, catalog: GameCatalog = getCatalog()): ScopeDifferences {
  const killer = lookup(ruleset.killers, killerSlug);
  if (!killer) throw new Error(`Unknown killer: ${killerSlug}`);
  const stack = composeGroupStack(ruleset, killer.groupSlugs ?? [], catalog);
  return diffScopes(stack, killer, COMPARE_CATEGORIES);
}

const rulesOf = (scope: ComparedScope, category: RuledCategory): EffectiveRules | undefined =>
  category === 'maps' ? scope.maps : scope.rules[category];

const rulingOf = (rules: EffectiveRules | undefined, slug: string): Ruling => {
  const provenance = lookup(rules?.provenance, slug);
  return { status: statusIndex(rules).get(slug) ?? 'absent', ...(provenance && { provenance }) };
};

function diffScopes(from: ComparedScope, to: ComparedScope, categories: readonly RuledCategory[]): ScopeDifferences {
  const entities = categories.flatMap((category) => {
    const [before, after] = [rulesOf(from, category), rulesOf(to, category)];
    const was = statusIndex(before);
    return [...statusIndex(after)]
      .filter(([slug, status]) => (was.get(slug) ?? 'absent') !== status)
      .map(([slug]) => ({ category, slug, from: rulingOf(before, slug), to: rulingOf(after, slug) }))
      .sort((a, b) => compareStrings(a.slug, b.slug));
  });
  const combos = COMBO_KINDS.flatMap((kind) => {
    const [before, after] = [combosByKey(from[kind]), combosByKey(to[kind])];
    return [...new Set([...before.keys(), ...after.keys()])]
      .filter((key) => before.has(key) !== after.has(key))
      .sort(compareStrings)
      .map((key): ComboDifference => {
        const [was, now] = [before.get(key), after.get(key)];
        return { kind, perks: (now ?? was)!.perks, ...(was && { from: was }), ...(now && { to: now }) };
      });
  });
  const limits = alignLimits([from, to]).flatMap(({ limit, key, rulings }): LimitDifference[] => {
    const [before, after] = rulings as [LimitRuling, LimitRuling];
    return before.value === after.value ? [] : [{ limit, ...(key !== undefined && { key }), from: before, to: after }];
  });
  return { entities, combos, limits };
}

const combosByKey = (combos: readonly ComboRule[]) => new Map(combos.map((combo) => [comboKey(combo.perks), combo]));

const DEFAULT_LIMITS_BY_KIND: Partial<Record<ReviewLimitKind, number>> = {
  max_survivors: 4,
  max_perks_per_survivor: 4,
  max_total_perks: 16,
  max_perk_repetition: 4,
  killer_max_perks: 4,
  killer_max_power_addons: 2,
};

/** Every limit any of the scopes sets, with its effective value in each: a perk without its own cap follows the general one. */
function alignLimits(scopes: readonly EffectiveScope[]): { limit: ReviewLimitKind; key?: string; rulings: LimitRuling[] }[] {
  const perks = [...new Set(scopes.flatMap(({ teamConstraints }) => Object.keys(teamConstraints.perkRepetitionOverrides)))].sort(compareStrings);
  const values = scopes.map(({ teamConstraints, killerConstraints }) => limitValues(teamConstraints, perks, killerConstraints));
  return [...new Set(values.flatMap((limits) => [...limits.keys()]))].map((id) => {
    const { limit, key } = values.map((limits) => limits.get(id)).find((value) => value !== undefined)!;
    const fallback = DEFAULT_LIMITS_BY_KIND[limit] ?? null;
    return {
      limit,
      ...(key !== undefined && { key }),
      rulings: values.map((limits, index): LimitRuling => {
        const value = limits.get(id);
        const provSource = value?.path.startsWith('killer.')
          ? scopes[index]!.killerConstraints?.provenance
          : scopes[index]!.teamConstraints.provenance;
        const provenance = value && lookup(provSource, value.path);
        return { value: value?.value ?? fallback, ...(provenance && { provenance }) };
      }),
    };
  });
}

// What makes a difference the same for several targets. The rules behind it do not matter.
const entityId = ({ category, slug, to }: EntityDifference): unknown[] => [category, slug, to.status];
const comboId = ({ kind, perks, to }: ComboDifference): unknown[] => [kind, comboKey(perks), to !== undefined];
const limitId = ({ limit, key, to }: LimitDifference): unknown[] => [limit, key ?? null, to.value];

function share<K extends keyof ScopeDifferences>(
  all: readonly ScopeDifferences[],
  index: number,
  field: K,
  identify: (difference: ScopeDifferences[K][number]) => unknown[],
): Shared<ScopeDifferences[K][number]>[] {
  const idOf = (difference: ScopeDifferences[K][number]) => JSON.stringify(identify(difference));
  const others = all.map((differences) => new Set((differences[field] as ScopeDifferences[K][number][]).map(idOf)));
  return (all[index]![field] as ScopeDifferences[K][number][]).map((difference) => ({
    ...difference,
    sharedWith: others.flatMap((ids, other) => (other !== index && ids.has(idOf(difference)) ? [other] : [])),
  }));
}

function statusPatterns(scopes: readonly ComparedScope[]): StatusPattern[] {
  const patterns = new Map<string, StatusPattern>();
  for (const category of COMPARE_CATEGORIES) {
    const indexes = scopes.map((scope) => statusIndex(rulesOf(scope, category)));
    for (const slug of [...new Set(indexes.flatMap((index) => [...index.keys()]))].sort(compareStrings)) {
      const statuses = indexes.map((index): Ruling['status'] => index.get(slug) ?? 'absent');
      if (new Set(statuses).size === 1) continue;
      const key = statuses.join('|');
      const pattern = patterns.get(key) ?? { statuses, entities: [] };
      pattern.entities.push({ category, slug });
      patterns.set(key, pattern);
    }
  }
  return [...patterns.values()].sort((a, b) => b.entities.length - a.entities.length);
}

function comboPatterns(scopes: readonly ComparedScope[]): TargetComparison['patterns']['combos'] {
  return COMBO_KINDS.flatMap((kind) => {
    const byKey = scopes.map((scope) => combosByKey(scope[kind]));
    return [...new Set(byKey.flatMap((combos) => [...combos.keys()]))].sort(compareStrings).flatMap((key) => {
      const banned = byKey.map((combos) => combos.has(key));
      if (banned.every(Boolean)) return [];
      return [{ kind, perks: byKey.map((combos) => combos.get(key)).find(Boolean)!.perks, banned }];
    });
  });
}

const limitPatterns = (scopes: readonly ComparedScope[]): TargetComparison['patterns']['limits'] =>
  alignLimits(scopes)
    .map(({ rulings, ...limit }) => ({ ...limit, values: rulings.map(({ value }) => value) }))
    .filter(({ values }) => new Set(values).size > 1);

// --- Text --------------------------------------------------------------------

/** Explanations the compiler writes when a rule has no comment. */
const GENERATED_REASON =
  /^(Listed in |Required by |Set by (team_constraints\.|killer\.|killer_max_perks|max_power_addons)|Not on the .+ whitelist$|Not listed in maps(\.whitelist)?$|Rarity .+ is listed in |Emergency hotfix \(|Killer is disabled$|No item of its type is allowed$|Allowed: no restriction)/;

/** The organizer's own explanation, if there is one: a generated one only repeats where the rule is. */
export const authoredReason = (reason: string | undefined): string | undefined =>
  reason === undefined || GENERATED_REASON.test(reason) ? undefined : reason;

/**
 * Whether a temporary ruling decides. It replaces the result of the files, which `normal` holds, or only
 * `normalStatus` where players may not see it. A ban of the older lists is one check among those of the files.
 */
const isRuling = ({ layer, status, normal, normalStatus }: RuleProvenance): boolean =>
  layer === 'hotfix' && (normal !== undefined || normalStatus !== undefined || status === 'allowed');

/** The rules that decide a ruling, e.g. `general.yaml survivor.perks.blacklist`, with the organizer's comments. */
export function rulingSources(provenance: RuleProvenance | undefined): { where: string; reason?: string }[] {
  if (!provenance) return [];
  if (isRuling(provenance)) {
    const reason = authoredReason(provenance.reason);
    return [{ where: describeCheck({ kind: 'hotfix', outcome: provenance.status === 'allowed' ? 'listed' : 'banned', layer: 'hotfix', file: provenance.file }), ...(reason && { reason }) }];
  }
  const outcome = provenance.status === 'allowed' ? 'exempt' : 'banned';
  const checks = (provenance.checks ?? []).filter((check) => check.outcome === outcome);
  if (checks.length === 0) {
    if (provenance.status === 'allowed') return [];
    const reason = authoredReason(provenance.reason);
    return [{ where: provenance.file, ...(reason && { reason }) }];
  }
  return checks.map((check) => {
    const reason = authoredReason(outcome === 'exempt' ? check.exception?.reason : check.reason);
    return { where: describeCheck(check), ...(reason && { reason }) };
  });
}

export interface DifferenceSource {
  /**
   * `exception`: it admits the entity. `hotfix`: a temporary ruling for the target decides. `base`: only the
   * base has this ban, and the target does not.
   */
  kind: 'rule' | 'exception' | 'hotfix' | 'base';
  where: string;
  reason?: string;
}

/** Why the target's ruling differs. What is allowed is explained by its exception, or by the ban only the base has. */
export function differenceSources({ from, to }: Pick<EntityDifference, 'from' | 'to'>): DifferenceSource[] {
  const as = (kind: DifferenceSource['kind'], ruling: Ruling) => rulingSources(ruling.provenance).map((source) => ({ kind, ...source }));
  if (to.provenance && isRuling(to.provenance)) return as('hotfix', to);
  if (to.status !== 'allowed') return as('rule', to);
  const admitted = as('exception', to);
  return admitted.length > 0 ? admitted : as('base', from);
}

/** A difference every target has. `sides` holds it once per target: each may have its own rule behind it. */
export type Common<T> = T & { sides: T[] };

export interface CommonDifferences {
  entities: Common<EntityDifference>[];
  combos: Common<ComboDifference>[];
  limits: Common<LimitDifference>[];
}

/** Splits a comparison into what all targets have in common and what is left for each of them. */
export function splitComparison({ pairs }: TargetComparison): { common: CommonDifferences; own: TargetPair[] } {
  const isCommon = ({ sharedWith }: { sharedWith: number[] }) => pairs.length > 1 && sharedWith.length === pairs.length - 1;
  const collect = <T extends object>(lists: Shared<T>[][], identify: (difference: T) => string): Common<T>[] => {
    const indexes = lists.map((list) => new Map(list.map((difference) => [identify(difference), difference])));
    return lists[0]!.filter(isCommon).map((difference) => ({
      ...difference,
      sides: indexes.map((index) => index.get(identify(difference))!),
    }));
  };
  return {
    common: {
      entities: collect<EntityDifference>(pairs.map(({ entities }) => entities), (difference) => JSON.stringify(entityId(difference))),
      combos: collect<ComboDifference>(pairs.map(({ combos }) => combos), (difference) => JSON.stringify(comboId(difference))),
      limits: collect<LimitDifference>(pairs.map(({ limits }) => limits), (difference) => JSON.stringify(limitId(difference))),
    },
    own: pairs.map((pair) => ({
      target: pair.target,
      entities: pair.entities.filter((difference) => !isCommon(difference)),
      combos: pair.combos.filter((difference) => !isCommon(difference)),
      limits: pair.limits.filter((difference) => !isCommon(difference)),
    })),
  };
}

/** The distinct explanations of a common difference, each with the indexes of the targets it holds for. */
export function groupExplanations<T>(sides: readonly T[], explain: (side: T) => string): { text: string; sides: number[] }[] {
  const groups = new Map<string, number[]>();
  sides.forEach((side, index) => {
    const text = explain(side);
    groups.set(text, [...(groups.get(text) ?? []), index]);
  });
  return [...groups].map(([text, indexes]) => ({ text, sides: indexes }));
}

interface CompareLabels {
  title: string;
  excluded: string;
  hypothetical: string;
  general: string;
  shared: string;
  sharedWith: (who: string) => string;
  same: string;
  statuses: Record<Ruling['status'], string>;
  becomes: Record<Ruling['status'], string>;
  exception: string;
  ruling: string;
  comboBanned: string;
  comboLifted: string;
  noLimit: string;
  pattern: string;
}

const EN_LABELS: CompareLabels = {
  title: 'Comparison',
  excluded: 'Power add-ons and maps are excluded from the comparison.',
  hypothetical: 'Group combinations do not include exceptions that name a killer.',
  general: 'General rules',
  shared: 'Common to every target',
  sharedWith: (who) => `also ${who}`,
  same: 'No differences.',
  statuses: { allowed: 'allowed', banned: 'banned', out_of_pool: 'out of pool', absent: 'unknown' },
  becomes: { allowed: 'Allowed', banned: 'Banned', out_of_pool: 'Out of pool', absent: 'Unknown' },
  exception: 'exception on',
  ruling: 'temporary ruling (hotfix)',
  comboBanned: 'Combination banned',
  comboLifted: 'Combination not banned',
  noLimit: 'no limit',
  pattern: 'By pattern',
};

const JA_LABELS: CompareLabels = {
  title: '比較',
  excluded: 'パワーアドオンとマップは比較対象外です。',
  hypothetical: 'グループの組み合わせには、キラー名を指定した例外は適用されません。',
  general: '共通ルール',
  shared: 'すべての比較対象に共通',
  sharedWith: (who) => `${who}も同じ`,
  same: '差分はありません。',
  statuses: { allowed: '許可', banned: '禁止', out_of_pool: 'プール外', absent: '不明' },
  becomes: { allowed: '許可', banned: '禁止', out_of_pool: 'プール外', absent: '不明' },
  exception: '例外',
  ruling: '一時的な裁定（ホットフィックス）',
  comboBanned: 'コンボ禁止',
  comboLifted: 'コンボ禁止なし',
  noLimit: '制限なし',
  pattern: 'パターン別',
};

const COMPARE_LABELS: Record<string, CompareLabels> = { en: EN_LABELS, ja: JA_LABELS };

const compareLabels = (locale: string): CompareLabels => lookupLocale(COMPARE_LABELS, locale) ?? EN_LABELS;

export interface FormatComparisonOptions {
  /** Language of the wording, English when there is none for it. */
  locale?: string;
  /** Language of the names of entities and groups; `locale` when left out. */
  entityLocale?: string;
  catalog?: GameCatalog;
  /** `pairs`: what differs from the base, per target. `patterns`: who allows and who bans what. */
  view?: 'pairs' | 'patterns';
}

/** The name of a target: the killer, or "General rules + S Tier + High Mobility". */
export function targetName(
  ruleset: CompiledRuleset,
  target: CompareTarget,
  { locale = 'en', entityLocale = locale, catalog = getCatalog() }: Omit<FormatComparisonOptions, 'view'> = {},
): string {
  if (target.kind === 'killer') return entityName(catalog, 'killer', target.killerSlug, entityLocale);
  const labels = compareLabels(locale);
  const names = ruleset.groups.filter(({ slug }) => target.groupSlugs.includes(slug)).map(({ name }) => resolveLocalizedText(name, entityLocale));
  return [labels.general, ...names].join(' + ');
}

/** Plain text for a chat message: every difference with the rule behind it. */
export function formatTargetComparison(
  ruleset: CompiledRuleset,
  comparison: TargetComparison,
  { locale = 'en', entityLocale = locale, catalog = getCatalog(), view = 'pairs' }: FormatComparisonOptions = {},
): string {
  const labels = compareLabels(locale);
  const rulebook = rulebookLabels(locale);
  const nameOf = (target: CompareTarget) => targetName(ruleset, target, { locale, entityLocale, catalog });
  const entity = (category: RuledCategory, slug: string) => entityName(catalog, category === 'maps' ? 'map' : category, slug, entityLocale);
  const categoryName = (category: RuleCategory) => capitalize(rulebook.categories[category]);
  const comboName = (perks: readonly string[]) => perks.map((slug) => entityName(catalog, 'perk', slug, entityLocale)).join(' + ');
  const limitName = (limit: ReviewLimitKind, key?: string) => {
    switch (limit) {
      case 'max_survivors':
        return rulebook.maxSurvivors;
      case 'max_perks_per_survivor':
        return rulebook.maxPerksPerSurvivor;
      case 'max_total_perks':
        return rulebook.maxTotalPerks;
      case 'killer_max_perks':
        return rulebook.killerMaxPerks;
      case 'killer_max_power_addons':
        return rulebook.killerMaxPowerAddons;
      case 'item_type_cap':
        return `${rulebook.itemCaps} (${lookup(rulebook.terms, key!) ?? key})`;
      case 'max_perk_repetition':
      case 'perk_repetition':
        return `${rulebook.maxRepetition}${key === undefined ? '' : ` (${entityName(catalog, 'perk', key, entityLocale)})`}`;
    }
  };
  const limitText = (value: number | null) => value?.toString() ?? labels.noLimit;
  const quote = (sources: { where: string; reason?: string }[]) =>
    sources.map(({ where, reason }) => (reason ? `${where}: ${reason}` : where)).join('; ');

  const { base, pairs, patterns } = comparison;
  const explainEntity = (difference: EntityDifference) =>
    quote(
      differenceSources(difference).map(({ kind, where, reason }) => ({
        where: kind === 'hotfix' ? labels.ruling : kind === 'exception' ? `${labels.exception} ${where}` : kind === 'base' ? `${nameOf(base)}${rulebook.colon}${where}` : where,
        ...(reason && { reason }),
      })),
    );
  const explainCombo = ({ from, to }: ComboDifference) => quote(sourceOf((to ?? from)!.provenance));
  const explainLimit = ({ from, to }: LimitDifference) => quote(sourceOf(to.provenance ?? from.provenance));
  /** Targets with the same difference may have it for different reasons: then each reason names its targets. */
  const note = <T>(difference: T | Common<T>, explain: (difference: T) => string): string => {
    const reasons = groupExplanations('sides' in (difference as object) ? (difference as Common<T>).sides : [difference], explain);
    const text =
      reasons.length === 1
        ? reasons[0]!.text
        : reasons
            .filter((reason) => reason.text)
            .map((reason) => `${reason.sides.map((index) => nameOf(pairs[index]!.target)).join(rulebook.separator)} → ${reason.text}`)
            .join(' / ');
    return text ? ` [${text}]` : '';
  };
  const sides = [base, ...pairs.map(({ target }) => target)];
  const lines = [`${labels.title}${rulebook.colon}${nameOf(base)} → ${pairs.map(({ target }) => nameOf(target)).join(' / ')}`, labels.excluded];
  if (sides.some(({ kind }) => kind === 'groups')) lines.push(labels.hypothetical);

  const section = (title: string, differences: CommonDifferences | Omit<TargetPair, 'target'>) => {
    lines.push('', `■ ${title}`);
    const start = lines.length;
    const also = (difference: object) => {
      const others = 'sides' in difference ? [] : (difference as Shared<object>).sharedWith;
      return others.length > 0 ? ` (${labels.sharedWith(others.map((index) => nameOf(pairs[index]!.target)).join(rulebook.separator))})` : '';
    };
    for (const category of COMPARE_CATEGORIES) {
      const own = differences.entities.filter((difference) => difference.category === category);
      if (own.length === 0) continue;
      lines.push(`${categoryName(category)}`);
      for (const difference of own) {
        lines.push(`- ${labels.becomes[difference.to.status]}${rulebook.colon}${entity(category, difference.slug)}${note(difference, explainEntity)}${also(difference)}`);
      }
    }
    for (const difference of differences.combos) {
      lines.push(`- ${difference.to ? labels.comboBanned : labels.comboLifted}${rulebook.colon}${comboName(difference.perks)}${note(difference, explainCombo)}${also(difference)}`);
    }
    for (const difference of differences.limits) {
      const { limit, key, from, to } = difference;
      lines.push(`- ${limitName(limit, key)}${rulebook.colon}${limitText(from.value)} → ${limitText(to.value)}${note(difference, explainLimit)}${also(difference)}`);
    }
    if (lines.length === start) lines.push(labels.same);
  };

  if (view === 'patterns') {
    lines.push('', `■ ${labels.pattern}`);
    const start = lines.length;
    for (const { statuses, entities } of patterns.entities) {
      const who = [...new Set(statuses)].map(
        (status) => `${labels.statuses[status]}${rulebook.colon}${sides.filter((_, i) => statuses[i] === status).map(nameOf).join(rulebook.separator)}`,
      );
      lines.push(who.join(' / '));
      for (const category of COMPARE_CATEGORIES) {
        const slugs = entities.filter((candidate) => candidate.category === category).map(({ slug }) => entity(category, slug));
        if (slugs.length > 0) lines.push(`- ${categoryName(category)}${rulebook.colon}${slugs.join(rulebook.separator)}`);
      }
    }
    for (const { perks, banned } of patterns.combos) {
      lines.push(`- ${labels.comboBanned}${rulebook.colon}${comboName(perks)} (${sides.filter((_, i) => banned[i]).map(nameOf).join(rulebook.separator)})`);
    }
    for (const { limit, key, values } of patterns.limits) {
      lines.push(`- ${limitName(limit, key)}${rulebook.colon}${sides.map((side, i) => `${nameOf(side)} ${limitText(values[i]!)}`).join(rulebook.separator)}`);
    }
    if (lines.length === start) lines.push(labels.same);
    return lines.join('\n');
  }

  const { common, own } = splitComparison(comparison);
  if (common.entities.length + common.combos.length + common.limits.length > 0) section(labels.shared, common);
  for (const pair of own) section(`${nameOf(base)} → ${nameOf(pair.target)}`, pair);
  return lines.join('\n');
}

function sourceOf(provenance: ConstraintProvenance | undefined): { where: string; reason?: string }[] {
  if (!provenance) return [];
  const reason = authoredReason(provenance.reason);
  return [{ where: provenance.file, ...(reason && { reason }) }];
}

const capitalize = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
