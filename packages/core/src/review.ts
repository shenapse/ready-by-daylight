import { type GameCatalog, getCatalog, resolveEntityName } from '@rbd/catalog';
import { describeCheck } from './compiler.js';
import { type GroupChange, type ValueChange, diffCompiledRulesets } from './diff.js';
import { type AuthoredRestriction, listExceptions } from './authored.js';
import { groupPath } from './paths.js';
import {
  type ComboBan,
  type ComboRule,
  type CompiledKiller,
  type CompiledRuleset,
  type EffectiveKillerConstraints,
  type EffectiveRequirement,
  type EffectiveScope,
  type EffectiveTeamConstraints,
  type EffectiveRules,
  type HotfixOverlay,
  POOL_CATEGORIES,
  type PoolCategory,
  type RequiredEntry,
  RULE_CATEGORIES,
  type RuleCategory,
  type RuleProvenance,
  type RuleStatus,
  type ScopeRules,
  type ValidationDiagnostic,
} from './types.js';
import { comboKey, compareStrings, coversMatchup, lookup, statusIndex } from './util.js';

/*
 * What an organizer checks before publishing: the rulings that change, starting with content that
 * becomes allowed. The previous rulings are those of the live version, including its hotfix.
 */

export type ReviewCategory = RuleCategory | 'killers' | 'maps';

/** One entity whose ruling changes, with every matchup in which it changes the same way. */
export interface ReviewEntry {
  category: ReviewCategory;
  slug: string;
  /** English name, for plain-text output. */
  name: string;
  /** `absent`: the previous version did not know the entity, or there is no previous version. */
  from: RuleStatus | 'absent';
  to: RuleStatus;
  /** Killers whose matchup changes. Empty for killers themselves. */
  killers: string[];
  /** Whether builds that face no particular killer change too. */
  baseline: boolean;
  /** Why the new ruling holds (exceptions, pool inclusions) or what used to decide it, in English. */
  causes: string[];
  /** The same causes, structured for localized display. */
  details: ReviewCause[];
}

/** One cause of a ruling change. `where` is the rule's file and dotted path, e.g. `general.yaml survivor.perks.blacklist`. */
export type ReviewCause =
  | { kind: 'exception'; where: string; killer?: string; group?: string; slug?: string }
  | { kind: 'pool_inclusion' }
  /** A whitelist lets everything of the entity's rarity through. */
  | { kind: 'rarity_listed'; where: string; rarity: string }
  | { kind: 'was_banned'; where: string }
  | { kind: 'hotfix_withdrawn' }
  | { kind: 'was_out_of_pool' }
  | { kind: 'banned'; where: string }
  | { kind: 'hotfix' }
  | { kind: 'out_of_pool' }
  | { kind: 'limit_set'; where: string }
  | { kind: 'was_limited'; where: string };

type Cause = { text: string; detail: ReviewCause };

/** `survivor`: one survivor's build; `survivor_team`: across the whole survivor team; `killer`: the killer's build. */
export type ReviewComboKind = 'survivor' | 'survivor_team' | 'killer';

/**
 * A combination ban no longer in force for some matchups. Only the restriction is relaxed: each
 * perk must still pass its own rules, and other combination bans still apply.
 */
export interface ReviewComboRelaxation {
  kind: ReviewComboKind;
  /** Sorted perk slugs. */
  perks: string[];
  /** English perk names, in the order of `perks`. */
  names: string[];
  /** Killers whose matchup no longer carries the ban. */
  killers: string[];
  /** Whether builds that face no particular killer lose the ban too. */
  baseline: boolean;
  causes: string[];
  details: ReviewCause[];
}

export type ReviewLimitKind =
  | 'max_survivors'
  | 'max_perks_per_survivor'
  | 'max_total_perks'
  | 'max_perk_repetition'
  | 'perk_repetition'
  | 'item_type_cap'
  | 'killer_max_perks'
  | 'killer_max_power_addons';

/** An equipment requirement that is removed or has its required count lowered for some matchups. */
export interface ReviewRequirementRelaxation {
  category: RuleCategory;
  /** Sorted candidate slugs (1 for a single entity, >= 2 for any_of). */
  slugs: string[];
  /** English entity names, in the order of `slugs`. */
  names: string[];
  /** Previous required count (`null` when newly required). */
  from: number | null;
  /** Proposed required count (`null` when requirement is removed/exempted). */
  to: number | null;
  killers: string[];
  baseline: boolean;
  causes: string[];
  details: ReviewCause[];
}

/** A team limit that becomes looser for some matchups. `null` means no limit. */
export interface ReviewLimitRelaxation {
  limit: ReviewLimitKind;
  /** Perk slug or item type; absent for `max_perk_repetition`. */
  key?: string;
  from: number | null;
  to: number | null;
  killers: string[];
  baseline: boolean;
  causes: string[];
  details: ReviewCause[];
}

export interface ReviewException {
  /** File the exception is recorded in. */
  file: string;
  /** e.g. `survivor_perks blacklist adrenaline`, `killer_power_addons rarity very_rare`. */
  restriction: string;
  slug?: string;
  killer?: string;
  group?: string;
}

/** A killer whose groups changed. The counts cover all of its changes, whatever their cause. */
export interface ReviewGroupChange extends GroupChange {
  /** Entities that become allowed / prohibited for this killer, across categories. */
  newlyAllowed: number;
  newlyProhibited: number;
  /** Combination bans lifted and team limits loosened for this killer. */
  relaxedRestrictions: number;
}

export interface PublicationReview {
  /** No version is live yet: there are no previous rulings to compare with. */
  firstPublication: boolean;
  previous?: { version?: string; hotfixActive: boolean };
  catalog?: ValueChange<string>;
  newlyAllowed: ReviewEntry[];
  newlyProhibited: ReviewEntry[];
  /**
   * Combination bans lifted for some matchups. On a first publication, only those an exception
   * lifts. Covered by the same acknowledgement as `newlyAllowed`.
   */
  relaxedCombos: ReviewComboRelaxation[];
  /** Combination bans newly in force for some matchups. Informational: they need no acknowledgement. */
  newlyBannedCombos: ReviewComboRelaxation[];
  /**
   * Team limits that become looser for some matchups. On a first publication, only per-perk caps
   * set above the matchup's `max_perk_repetition`. Covered by the same acknowledgement.
   */
  relaxedLimits: ReviewLimitRelaxation[];
  /**
   * Equipment requirements lifted or reduced in count for some matchups. Covered by the same acknowledgement.
   */
  relaxedRequirements?: ReviewRequirementRelaxation[];
  /**
   * Equipment requirements newly added or increased in count for some matchups. Informational.
   */
  newlyRequired?: ReviewRequirementRelaxation[];
  /** On a first publication, every exception counts as added. */
  exceptions: { added: ReviewException[]; removed: ReviewException[] };
  poolInclusions: { added: { category: PoolCategory; slug: string }[]; removed: { category: PoolCategory; slug: string }[] };
  groupChanges: ReviewGroupChange[];
  /** Hotfix bans the proposed version no longer carries. */
  withdrawnHotfixBans: string[];
  /** Warnings that call for review: ineffective exceptions, overruled whitelists, and so on. */
  warnings: ValidationDiagnostic[];
  /**
   * One acknowledgement covers the whole newly allowed list and the relaxed combinations. The token
   * changes whenever either does, so an acknowledgement given for one review never carries over to
   * a different one.
   */
  acknowledgement: { required: boolean; token: string };
}

const REVIEW_WARNING_CODES = new Set<ValidationDiagnostic['code']>([
  'ineffective_exception',
  'whitelist_entry_banned',
  'unused_exception',
  'overruled_team_limit',
  'unsatisfiable_requirement',
  'empty_whitelist',
  'category_fully_banned',
  'out_of_pool_reference',
  'catalog_update_available',
]);

export interface ReviewOptions {
  catalog?: GameCatalog;
  /** Compiler diagnostics of the proposed version. */
  diagnostics?: readonly ValidationDiagnostic[];
}

export function reviewPublication(
  live: CompiledRuleset | null | undefined,
  next: CompiledRuleset,
  { catalog = getCatalog(), diagnostics = [] }: ReviewOptions = {},
): PublicationReview {
  const name = (category: ReviewCategory, slug: string): string => {
    const records =
      category === 'killers'
        ? [catalog.killers]
        : category === 'maps'
          ? [catalog.maps]
          : category.endsWith('perks')
            ? [catalog.perks]
            : category.endsWith('addons')
              ? [catalog.itemAddons, catalog.powerAddons]
              : category.endsWith('offerings')
                ? [catalog.offerings]
                : [catalog.items];
    const entity = records.map((record) => lookup<{ slug: string; names: Record<string, string> }>(record, slug)).find(Boolean);
    return entity ? resolveEntityName(entity) : slug;
  };

  const allowed = new Grouper(name);
  const limits = new LimitGrouper(!live, (killer) => count(killer, 'combos'));
  const relaxed = new ComboGrouper(live, next, (slug) => name('survivor_perks', slug), (killer) => count(killer, 'combos'));
  const tightened = new ComboGrouper(live, next, (slug) => name('survivor_perks', slug), () => {}, 'banned');
  const relaxedReqs = new RequirementGrouper(live, next, name, (killer) => count(killer, 'combos'), 'relaxed');
  const tightenedReqs = new RequirementGrouper(live, next, name, () => {}, 'tightened');
  const prohibited = new Grouper(name);
  const perKiller = new Map<string, { allowed: number; prohibited: number; combos: number }>();
  const count = (killer: string, key: 'allowed' | 'prohibited' | 'combos') => {
    const entry = perKiller.get(killer) ?? { allowed: 0, prohibited: 0, combos: 0 };
    entry[key] += 1;
    perKiller.set(killer, entry);
  };

  const included = (category: ReviewCategory, slug: string): boolean => {
    const pool = poolCategoryOf(category);
    return pool !== undefined && (next.pool.included?.[pool] ?? []).includes(slug);
  };
  const compare = (
    category: ReviewCategory,
    before: EffectiveRules | undefined,
    after: EffectiveRules,
    killer: string | undefined,
  ) => {
    const was = statusIndex(before);
    const now = statusIndex(after);
    for (const [slug, to] of now) {
      const from = was.get(slug) ?? 'absent';
      if (from === to) continue;
      // The first publication has no previous rulings: only deliberate permissions need review.
      if (!live) {
        const causes = allowedCauses(after.provenance?.[slug], included(category, slug));
        if (to === 'allowed' && causes.length > 0) allowed.add(category, slug, from, to, killer, causes);
        continue;
      }
      if (to === 'allowed') {
        const causes = [
          ...allowedCauses(after.provenance?.[slug], included(category, slug)),
          ...previousCauses(before?.provenance?.[slug]),
        ];
        allowed.add(category, slug, from, to, killer, causes);
        if (killer) count(killer, 'allowed');
      } else if (from === 'allowed') {
        prohibited.add(category, slug, from, to, killer, bannedCauses(after.provenance?.[slug]));
        if (killer) count(killer, 'prohibited');
      }
    }
  };

  const killerSlugs = [...new Set([...Object.keys(live?.killers ?? {}), ...Object.keys(next.killers)])].sort(compareStrings);
  for (const slug of killerSlugs) {
    const after = next.killers[slug];
    if (!after) continue;
    const before = live?.killers[slug];
    compare('killers', killerRules(slug, before), killerRules(slug, after)!, undefined);
    if (after.status !== 'allowed') continue;
    for (const category of RULE_CATEGORIES) compare(category, before?.rules[category], after.rules[category], slug);
    compare('maps', before?.maps, after.maps, slug);
    relaxed.compare(before, after, slug, after.groupSlugs);
    tightened.compare(before, after, slug, after.groupSlugs);
    relaxedReqs.compare(before, after, slug, after.groupSlugs);
    tightenedReqs.compare(before, after, slug, after.groupSlugs);
    limits.compare(before?.teamConstraints, after.teamConstraints, slug, before?.killerConstraints, after.killerConstraints);
  }
  for (const category of RULE_CATEGORIES) {
    compare(category, live?.baseline.rules[category], next.baseline.rules[category], undefined);
  }
  relaxed.compare(live?.baseline, next.baseline, undefined);
  tightened.compare(live?.baseline, next.baseline, undefined);
  relaxedReqs.compare(live?.baseline, next.baseline, undefined);
  tightenedReqs.compare(live?.baseline, next.baseline, undefined);
  limits.compare(live?.baseline.teamConstraints, next.baseline.teamConstraints, undefined, live?.baseline.killerConstraints, next.baseline.killerConstraints);
  const relaxedCombos = relaxed.entries();
  const relaxedLimits = limits.entries();
  const relaxedRequirements = relaxedReqs.entries();
  const newlyRequired = tightenedReqs.entries();

  const diff = live ? diffCompiledRulesets(live, next, catalog) : undefined;
  const newlyAllowed = allowed.entries();
  const exceptionsBefore = live ? collectExceptions(live) : [];
  const exceptionsAfter = collectExceptions(next);
  const keyOf = (e: ReviewException) => JSON.stringify([e.file, e.restriction, e.slug, e.killer, e.group]);
  const missingFrom = (list: ReviewException[]) => {
    const keys = new Set(list.map(keyOf));
    return (e: ReviewException) => !keys.has(keyOf(e));
  };
  const includedBefore = live?.pool.included;
  const inclusions = (from: CompiledRuleset['pool']['included'] | undefined, to: CompiledRuleset['pool']['included'] | undefined) =>
    POOL_CATEGORIES.flatMap((category) => {
      const previous = new Set(from?.[category] ?? []);
      return (to?.[category] ?? []).filter((slug) => !previous.has(slug)).map((slug) => ({ category, slug }));
    });

  return {
    firstPublication: !live,
    ...(live && { previous: { version: live.version, hotfixActive: live.hotfix !== undefined } }),
    ...(live && live.catalogVersion !== next.catalogVersion && {
      catalog: { before: live.catalogVersion, after: next.catalogVersion },
    }),
    newlyAllowed,
    newlyProhibited: prohibited.entries(),
    relaxedCombos,
    newlyBannedCombos: tightened.entries(),
    relaxedLimits,
    ...(relaxedRequirements.length > 0 && { relaxedRequirements }),
    ...(newlyRequired.length > 0 && { newlyRequired }),
    exceptions: {
      added: exceptionsAfter.filter(missingFrom(exceptionsBefore)),
      removed: exceptionsBefore.filter(missingFrom(exceptionsAfter)),
    },
    poolInclusions: {
      added: inclusions(includedBefore, next.pool.included),
      removed: live ? inclusions(next.pool.included, includedBefore) : [],
    },
    groupChanges: (diff?.groupChanges ?? []).map((move) => ({
      ...move,
      newlyAllowed: perKiller.get(move.killerSlug)?.allowed ?? 0,
      newlyProhibited: perKiller.get(move.killerSlug)?.prohibited ?? 0,
      relaxedRestrictions: perKiller.get(move.killerSlug)?.combos ?? 0,
    })),
    withdrawnHotfixBans: withdrawnHotfixBans(live?.hotfix, next.hotfix),
    warnings: diagnostics.filter((d) => d.severity === 'warning' && REVIEW_WARNING_CODES.has(d.code)),
    acknowledgement: {
      required:
        newlyAllowed.length > 0 ||
        relaxedCombos.length > 0 ||
        relaxedLimits.length > 0 ||
        relaxedRequirements.length > 0,
      token: acknowledgementToken(!live, newlyAllowed, relaxedCombos, relaxedLimits, relaxedRequirements),
    },
  };
}

/** The token an acknowledgement must quote: it identifies the reviewed newly allowed list and relaxed restrictions. */
export function acknowledgementToken(
  firstPublication: boolean,
  entries: readonly ReviewEntry[],
  combos: readonly ReviewComboRelaxation[] = [],
  limits: readonly ReviewLimitRelaxation[] = [],
  requirements: readonly ReviewRequirementRelaxation[] = [],
): string {
  const canonical = JSON.stringify([
    firstPublication,
    entries.map((entry) => [entry.category, entry.slug, entry.from, entry.to, entry.killers, entry.baseline]),
    combos.map((combo) => [combo.kind, combo.perks, combo.killers, combo.baseline]),
    limits.map((limit) => [limit.limit, limit.key ?? null, limit.from, limit.to, limit.killers, limit.baseline]),
    ...(requirements.length > 0
      ? [requirements.map((req) => [req.category, req.slugs, req.from, req.to, req.killers, req.baseline])]
      : []),
  ]);
  return `ack-${entries.length + combos.length + limits.length + requirements.length}-${fnv1a64(canonical)}`;
}

const LIMIT_MAPS = [
  ['itemTypeCaps', 'item_type_cap', 'item_type_caps'],
] as const;

export type LimitValue = { limit: ReviewLimitKind; key?: string; value: number | null; path: string };

/** Every effective team and killer limit of a matchup, per-perk caps included, keyed for comparison. */
export function limitValues(
  constraints: EffectiveTeamConstraints,
  perks: Iterable<string>,
  killerConstraints?: EffectiveKillerConstraints,
): Map<string, LimitValue> {
  const values = new Map<string, LimitValue>();
  const maxSurvivors = constraints.maxSurvivors ?? 4;
  if (maxSurvivors < 4 || constraints.provenance?.['max_survivors']) {
    values.set('max_survivors', { limit: 'max_survivors', value: maxSurvivors, path: 'max_survivors' });
  }
  const maxPerksPerSurvivor = constraints.maxPerksPerSurvivor ?? 4;
  if (maxPerksPerSurvivor < 4 || constraints.provenance?.['max_perks_per_survivor']) {
    values.set('max_perks_per_survivor', {
      limit: 'max_perks_per_survivor',
      value: maxPerksPerSurvivor,
      path: 'max_perks_per_survivor',
    });
  }
  const maxTotalPerks = constraints.maxTotalPerks ?? 16;
  if (maxTotalPerks < 16 || constraints.provenance?.['max_total_perks']) {
    values.set('max_total_perks', { limit: 'max_total_perks', value: maxTotalPerks, path: 'max_total_perks' });
  }
  values.set('max_perk_repetition', { limit: 'max_perk_repetition', value: constraints.maxPerkRepetition, path: 'max_perk_repetition' });
  for (const perk of perks) {
    const override = lookup(constraints.perkRepetitionOverrides, perk);
    values.set(`perk_repetition_overrides.${perk}`, {
      limit: 'perk_repetition',
      key: perk,
      value: override ?? constraints.maxPerkRepetition,
      path: override === undefined ? 'max_perk_repetition' : `perk_repetition_overrides.${perk}`,
    });
  }
  for (const [field, limit, yaml] of LIMIT_MAPS) {
    for (const [key, value] of Object.entries(constraints[field] as Record<string, number>)) {
      values.set(`${yaml}.${key}`, { limit, key, value, path: `${yaml}.${key}` });
    }
  }
  if (killerConstraints) {
    if (killerConstraints.maxPerks < 4 || killerConstraints.provenance?.['killer.max_perks']) {
      values.set('killer.max_perks', {
        limit: 'killer_max_perks',
        value: killerConstraints.maxPerks,
        path: 'killer.max_perks',
      });
    }
    if (killerConstraints.maxPowerAddons < 2 || killerConstraints.provenance?.['killer.max_power_addons']) {
      values.set('killer.max_power_addons', {
        limit: 'killer_max_power_addons',
        value: killerConstraints.maxPowerAddons,
        path: 'killer.max_power_addons',
      });
    }
  }
  return values;
}

const DEFAULT_LIMIT_VALUES: Partial<Record<ReviewLimitKind, number>> = {
  max_survivors: 4,
  max_perks_per_survivor: 4,
  max_total_perks: 16,
  max_perk_repetition: 4,
  killer_max_perks: 4,
  killer_max_power_addons: 2,
};

const looser = (from: number | null, to: number | null): boolean => (to === null ? from !== null : from !== null && to > from);

/** Groups loosened team limits by limit, key and values, with every matchup concerned. */
class LimitGrouper {
  readonly #groups = new Map<string, ReviewLimitRelaxation>();

  constructor(
    private readonly firstPublication: boolean,
    private readonly onKiller: (killer: string) => void,
  ) {}

  compare(
    before: EffectiveTeamConstraints | undefined,
    after: EffectiveTeamConstraints,
    killer: string | undefined,
    beforeKiller?: EffectiveKillerConstraints,
    afterKiller?: EffectiveKillerConstraints,
  ): void {
    const where = (
      constraints: EffectiveTeamConstraints | undefined,
      kc: EffectiveKillerConstraints | undefined,
      path: string,
    ) => {
      if (path.startsWith('killer.')) {
        const prov = kc?.provenance?.[path];
        return prov ? `${prov.file} ${path}` : undefined;
      }
      const provenance = constraints?.provenance?.[path];
      return provenance ? `${provenance.file} team_constraints.${path}` : undefined;
    };
    if (this.firstPublication) {
      // No previous rulings: only per-perk caps deliberately set above the matchup's maximum.
      for (const [perk, cap] of Object.entries(after.perkRepetitionOverrides)) {
        if (cap <= after.maxPerkRepetition) continue;
        const set = where(after, afterKiller, `perk_repetition_overrides.${perk}`);
        this.#add({ limit: 'perk_repetition', key: perk, from: after.maxPerkRepetition, to: cap }, killer, [
          ...(set ? [{ text: `Set by ${set}`, detail: { kind: 'limit_set', where: set } } as Cause] : []),
        ]);
      }
      return;
    }
    if (!before) return;
    const perks = new Set([...Object.keys(before.perkRepetitionOverrides), ...Object.keys(after.perkRepetitionOverrides)]);
    const was = limitValues(before, perks, beforeKiller);
    const now = limitValues(after, perks, afterKiller);
    const keys = new Set([...was.keys(), ...now.keys()]);
    for (const key of keys) {
      const previous = was.get(key);
      const next = now.get(key);
      const template = next ?? previous!;
      const fallback = DEFAULT_LIMIT_VALUES[template.limit] ?? null;
      const from = previous?.value ?? fallback;
      const to = next?.value ?? fallback;
      if (!looser(from, to)) continue;
      const set = next && where(after, afterKiller, next.path);
      const old = previous && where(before, beforeKiller, previous.path);
      this.#add({ limit: template.limit, ...(template.key !== undefined && { key: template.key }), from, to }, killer, [
        ...(set ? [{ text: `Now set by ${set}`, detail: { kind: 'limit_set', where: set } } as Cause] : []),
        ...(old ? [{ text: `Was limited by ${old}`, detail: { kind: 'was_limited', where: old } } as Cause] : []),
      ]);
    }
  }

  #add(
    change: Pick<ReviewLimitRelaxation, 'limit' | 'key' | 'from' | 'to'>,
    killer: string | undefined,
    causes: Cause[],
  ): void {
    const groupKey = JSON.stringify([change.limit, change.key ?? null, change.from, change.to]);
    let entry = this.#groups.get(groupKey);
    if (!entry) {
      entry = { ...change, killers: [], baseline: false, causes: [], details: [] };
      this.#groups.set(groupKey, entry);
    }
    if (killer) {
      entry.killers.push(killer);
      this.onKiller(killer);
    } else entry.baseline = true;
    for (const { text, detail } of causes) {
      if (entry.causes.includes(text)) continue;
      entry.causes.push(text);
      entry.details.push(detail);
    }
  }

  entries(): ReviewLimitRelaxation[] {
    const order: ReviewLimitKind[] = [
      'max_survivors',
      'max_perks_per_survivor',
      'max_total_perks',
      'max_perk_repetition',
      'perk_repetition',
      'item_type_cap',
      'killer_max_perks',
      'killer_max_power_addons',
    ];
    return [...this.#groups.values()].sort(
      (a, b) =>
        order.indexOf(a.limit) - order.indexOf(b.limit) ||
        compareStrings(a.key ?? '', b.key ?? '') ||
        (a.from ?? Infinity) - (b.from ?? Infinity),
    );
  }
}

const REQUIRE_PATHS: Record<RuleCategory, string> = {
  survivor_perks: 'survivor.perks.require',
  survivor_items: 'survivor.items.require',
  survivor_item_addons: 'survivor.item_addons.require',
  survivor_offerings: 'survivor.offerings.require',
  killer_perks: 'killer.perks.require',
  killer_power_addons: 'killer.power_addons.require',
  killer_offerings: 'killer.offerings.require',
};

/** Groups equipment requirements that are lifted/reduced (`relaxed`) or newly added/increased (`tightened`). */
class RequirementGrouper {
  readonly #groups = new Map<string, ReviewRequirementRelaxation>();

  constructor(
    private readonly live: CompiledRuleset | null | undefined,
    private readonly next: CompiledRuleset,
    private readonly entityName: (category: ReviewCategory, slug: string) => string,
    private readonly onKiller: (killer: string) => void,
    private readonly direction: 'relaxed' | 'tightened',
  ) {}

  compare(
    before: EffectiveScope | undefined,
    after: EffectiveScope,
    killer: string | undefined,
    groups: readonly string[] = [],
  ): void {
    for (const category of RULE_CATEGORIES) {
      const path = REQUIRE_PATHS[category];
      const was = new Map((before?.requirements?.[category] ?? []).map((r) => [comboKey(r.slugs), r]));
      const now = new Map((after.requirements?.[category] ?? []).map((r) => [comboKey(r.slugs), r]));

      if (this.direction === 'tightened') {
        if (!this.live || !before) continue;
        for (const [key, req] of now) {
          const prev = was.get(key);
          if (prev && prev.count >= req.count) continue;
          const where = req.provenance ? `${req.provenance.file} ${path}` : undefined;
          this.#add(
            category,
            req.slugs,
            prev?.count ?? null,
            req.count,
            killer,
            where ? [{ text: `Required by ${where}`, detail: { kind: 'limit_set', where } }] : [],
          );
        }
        continue;
      }

      const exempted = this.#exempted(category, path, killer, groups);
      if (!this.live) {
        // First publication: only requirements lifted by an exception need review.
        for (const [key, { slugs, count, causes }] of exempted) {
          const current = now.get(key);
          if (current && current.count >= count) continue;
          this.#add(category, slugs, count, current?.count ?? null, killer, causes);
          if (killer) this.onKiller(killer);
        }
        continue;
      }

      for (const [key, prev] of was) {
        const current = now.get(key);
        if (current && current.count >= prev.count) continue;
        const causes: Cause[] = [...(exempted.get(key)?.causes ?? [])];
        if (prev.provenance) {
          const where = `${prev.provenance.file} ${path}`;
          causes.push({ text: `Was required by ${where}`, detail: { kind: 'was_limited', where } });
        }
        this.#add(category, prev.slugs, prev.count, current?.count ?? null, killer, causes);
        if (killer) this.onKiller(killer);
      }
    }
  }

  #exempted(
    category: RuleCategory,
    path: string,
    killer: string | undefined,
    groups: readonly string[],
  ): Map<string, { slugs: string[]; count: number; causes: Cause[] }> {
    const result = new Map<string, { slugs: string[]; count: number; causes: Cause[] }>();
    if (killer === undefined) return result;
    const scopes: [string, ScopeRules | undefined][] = [
      ['general.yaml', this.next.general],
      ...groups.map((slug): [string, ScopeRules | undefined] => [
        groupPath(slug),
        this.next.groups.find((group) => group.slug === slug),
      ]),
    ];
    for (const [file, rules] of scopes) {
      for (const req of (rules?.rules[category]?.require ?? []) as RequiredEntry[]) {
        const exception = req.except.find((e) => coversMatchup(e, { killer, groups }));
        if (!exception) continue;
        const key = comboKey(req.slugs);
        const entry = result.get(key) ?? { slugs: [...new Set(req.slugs)], count: req.count, causes: [] };
        if (req.count > entry.count) entry.count = req.count;
        const where = `${file} ${path}`;
        entry.causes.push({
          text: `Exception for ${target(exception)} on ${where}`,
          detail: {
            kind: 'exception',
            where,
            ...(exception.killer !== undefined && { killer: exception.killer }),
            ...(exception.group !== undefined && { group: exception.group }),
          },
        });
        result.set(key, entry);
      }
    }
    return result;
  }

  #add(
    category: RuleCategory,
    slugs: readonly string[],
    from: number | null,
    to: number | null,
    killer: string | undefined,
    causes: Cause[],
  ): void {
    const sorted = slugs.length > 1 ? [...new Set(slugs)].sort(compareStrings) : [...slugs];
    const groupKey = JSON.stringify([category, sorted, from, to]);
    let entry = this.#groups.get(groupKey);
    if (!entry) {
      entry = {
        category,
        slugs: sorted,
        names: sorted.map((s) => this.entityName(category, s)),
        from,
        to,
        killers: [],
        baseline: false,
        causes: [],
        details: [],
      };
      this.#groups.set(groupKey, entry);
    }
    if (killer) entry.killers.push(killer);
    else entry.baseline = true;
    for (const { text, detail } of causes) {
      if (entry.causes.includes(text)) continue;
      entry.causes.push(text);
      entry.details.push(detail);
    }
  }

  entries(): ReviewRequirementRelaxation[] {
    return [...this.#groups.values()].sort(
      (a, b) =>
        compareStrings(a.category, b.category) ||
        compareStrings(a.slugs.join('+'), b.slugs.join('+')) ||
        (a.from ?? Infinity) - (b.from ?? Infinity),
    );
  }
}

const COMBO_KINDS = [
  ['survivorCombos', 'survivor', 'survivor.combo_perks_ban'],
  ['survivorTeamCombos', 'survivor_team', 'survivor.team_combo_perks_ban'],
  ['killerCombos', 'killer', 'killer.combo_perks_ban'],
] as const satisfies readonly (readonly [keyof Pick<ScopeRules, 'survivorCombos' | 'survivorTeamCombos' | 'killerCombos'>, ReviewComboKind, string])[];

const comboKeyOf = (perks: readonly string[]): string => [...new Set(perks)].sort(compareStrings).join('+');

/** Groups lifted combination bans by kind and perks, with every matchup that loses them. */
class ComboGrouper {
  readonly #groups = new Map<string, ReviewComboRelaxation>();

  constructor(
    private readonly live: CompiledRuleset | null | undefined,
    private readonly next: CompiledRuleset,
    private readonly perkName: (slug: string) => string,
    private readonly onKiller: (killer: string) => void,
    /** `lifted`: bans the live version had and the proposed one drops; `banned`: the reverse. */
    private readonly direction: 'lifted' | 'banned' = 'lifted',
  ) {}

  /** `killer` undefined compares the baseline. */
  compare(before: EffectiveScope | undefined, after: EffectiveScope, killer: string | undefined, groups: readonly string[] = []): void {
    if (this.direction === 'banned') {
      this.#compareBanned(before, after, killer);
      return;
    }
    for (const [field, kind, path] of COMBO_KINDS) {
      // A combination still banned by an identical entry elsewhere stays banned: compare by key.
      const remaining = new Set(after[field].map((combo) => comboKeyOf(combo.perks)));
      const exempted = this.#exempted(field, path, killer, groups);
      const candidates: { perks: string[]; previous?: ComboRule }[] = this.live
        ? (before?.[field] ?? []).map((combo) => ({ perks: combo.perks, previous: combo }))
        : // The first publication has no previous rulings: only deliberate exceptions need review.
          [...exempted.values()].map(({ perks }) => ({ perks }));
      const seen = new Set<string>();
      for (const { perks, previous } of candidates) {
        const key = comboKeyOf(perks);
        if (remaining.has(key) || seen.has(key)) continue;
        seen.add(key);
        const causes: Cause[] = [...(exempted.get(key)?.causes ?? [])];
        if (previous?.provenance) {
          const where = `${previous.provenance.file} ${path}`;
          causes.push({ text: `Was banned by ${where}`, detail: { kind: 'was_banned', where } });
        }
        this.#add(kind, key, perks, killer, causes);
        if (killer) this.onKiller(killer);
      }
    }
  }

  /** Combinations the proposed version bans that the live version did not. Nothing on a first publication. */
  #compareBanned(before: EffectiveScope | undefined, after: EffectiveScope, killer: string | undefined): void {
    if (!this.live || !before) return;
    for (const [field, kind, path] of COMBO_KINDS) {
      const previous = new Set(before[field].map((combo) => comboKeyOf(combo.perks)));
      const seen = new Set<string>();
      for (const combo of after[field]) {
        const key = comboKeyOf(combo.perks);
        if (previous.has(key) || seen.has(key)) continue;
        seen.add(key);
        const where = combo.provenance ? `${combo.provenance.file} ${path}` : undefined;
        this.#add(kind, key, combo.perks, killer, where ? [{ text: `Banned by ${where}`, detail: { kind: 'banned', where } }] : []);
      }
    }
  }

  /** Combination bans of the proposed version that an exception lifts for this matchup, by key. */
  #exempted(
    field: (typeof COMBO_KINDS)[number][0],
    path: string,
    killer: string | undefined,
    groups: readonly string[],
  ): Map<string, { perks: string[]; causes: Cause[] }> {
    const result = new Map<string, { perks: string[]; causes: Cause[] }>();
    if (killer === undefined) return result;
    const scopes: [string, ScopeRules | undefined][] = [
      ['general.yaml', this.next.general],
      ...groups.map((slug): [string, ScopeRules | undefined] => [groupPath(slug), this.next.groups.find((group) => group.slug === slug)]),
    ];
    for (const [file, rules] of scopes) {
      for (const combo of (rules?.[field] ?? []) as ComboBan[]) {
        const exception = combo.except.find((e) => coversMatchup(e, { killer, groups }));
        if (!exception) continue;
        const key = comboKeyOf(combo.perks);
        const entry = result.get(key) ?? { perks: [...new Set(combo.perks)], causes: [] };
        const where = `${file} ${path}`;
        entry.causes.push({
          text: `Exception for ${target(exception)} on ${where}`,
          detail: {
            kind: 'exception',
            where,
            ...(exception.killer !== undefined && { killer: exception.killer }),
            ...(exception.group !== undefined && { group: exception.group }),
          },
        });
        result.set(key, entry);
      }
    }
    return result;
  }

  #add(kind: ReviewComboKind, key: string, perks: readonly string[], killer: string | undefined, causes: Cause[]): void {
    const groupKey = `${kind}|${key}`;
    let entry = this.#groups.get(groupKey);
    if (!entry) {
      const sorted = [...new Set(perks)].sort(compareStrings);
      entry = { kind, perks: sorted, names: sorted.map(this.perkName), killers: [], baseline: false, causes: [], details: [] };
      this.#groups.set(groupKey, entry);
    }
    if (killer) entry.killers.push(killer);
    else entry.baseline = true;
    for (const { text, detail } of causes) {
      if (entry.causes.includes(text)) continue;
      entry.causes.push(text);
      entry.details.push(detail);
    }
  }

  entries(): ReviewComboRelaxation[] {
    const order: ReviewComboKind[] = ['survivor', 'survivor_team', 'killer'];
    return [...this.#groups.values()].sort(
      (a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || compareStrings(a.perks.join('+'), b.perks.join('+')),
    );
  }
}

class Grouper {
  readonly #groups = new Map<string, ReviewEntry>();

  constructor(private readonly name: (category: ReviewCategory, slug: string) => string) {}

  add(
    category: ReviewCategory,
    slug: string,
    from: ReviewEntry['from'],
    to: RuleStatus,
    killer: string | undefined,
    causes: Cause[],
  ): void {
    const key = `${category}|${slug}|${from}|${to}`;
    let entry = this.#groups.get(key);
    if (!entry) {
      entry = { category, slug, name: this.name(category, slug), from, to, killers: [], baseline: false, causes: [], details: [] };
      this.#groups.set(key, entry);
    }
    if (killer) entry.killers.push(killer);
    else if (category !== 'killers') entry.baseline = true;
    for (const { text, detail } of causes) {
      if (entry.causes.includes(text)) continue;
      entry.causes.push(text);
      entry.details.push(detail);
    }
  }

  entries(): ReviewEntry[] {
    return [...this.#groups.values()].sort(
      (a, b) =>
        compareStrings(a.category, b.category) || compareStrings(a.name, b.name) || compareStrings(a.from, b.from),
    );
  }
}

function killerRules(slug: string, killer: CompiledKiller | undefined): EffectiveRules | undefined {
  if (!killer) return undefined;
  return {
    allowed: killer.status === 'allowed' ? [slug] : [],
    banned: killer.status === 'banned' ? [slug] : [],
    outOfPool: killer.status === 'out_of_pool' ? [slug] : [],
    provenance: killer.provenance && { [slug]: killer.provenance },
  };
}

function poolCategoryOf(category: ReviewCategory): PoolCategory | undefined {
  if (category === 'killers' || category === 'maps') return category;
  if (category.endsWith('perks')) return 'perks';
  if (category.endsWith('addons')) return 'addons';
  if (category.endsWith('offerings')) return 'offerings';
  return 'items';
}

const target = ({ killer, group }: { killer?: string; group?: string }): string =>
  killer ?? (group ? `group ${group}` : 'every matchup');

function allowedCauses(provenance: RuleProvenance | undefined, includedInPool: boolean): Cause[] {
  const causes: Cause[] = (provenance?.checks ?? [])
    .filter((check) => check.outcome === 'exempt')
    .map((check) => {
      const { killer, group, slug } = check.exception ?? {};
      const where = describeCheck(check);
      return {
        text: `Exception for ${target({ killer, group })}${slug ? ` (${slug})` : ''} on ${where}`,
        detail: { kind: 'exception', where, ...(killer && { killer }), ...(group && { group }), ...(slug && { slug }) },
      };
    });
  for (const check of provenance?.checks ?? []) {
    if (check.outcome !== 'listed' || check.rarity === undefined) continue;
    const where = describeCheck(check);
    causes.push({ text: `Rarity ${check.rarity} is allowed by ${where}`, detail: { kind: 'rarity_listed', where, rarity: check.rarity } });
  }
  if (includedInPool) causes.push({ text: 'Included in the pool (pool exception)', detail: { kind: 'pool_inclusion' } });
  return causes;
}

function previousCauses(provenance: RuleProvenance | undefined): Cause[] {
  if (!provenance) return [];
  if (provenance.status === 'out_of_pool') {
    return [{ text: `Was out of pool: ${provenance.reason ?? provenance.file}`, detail: { kind: 'was_out_of_pool' } }];
  }
  return (provenance.checks ?? [])
    .filter((check) => check.outcome === 'banned')
    .map((check): Cause =>
      check.layer === 'hotfix'
        ? { text: 'Emergency hotfix ban withdrawn', detail: { kind: 'hotfix_withdrawn' } }
        : { text: `Was banned by ${describeCheck(check)}`, detail: { kind: 'was_banned', where: describeCheck(check) } },
    );
}

function bannedCauses(provenance: RuleProvenance | undefined): Cause[] {
  if (!provenance) return [];
  if (provenance.status === 'out_of_pool') {
    return [{ text: `Out of pool: ${provenance.reason ?? provenance.file}`, detail: { kind: 'out_of_pool' } }];
  }
  return (provenance.checks ?? [])
    .filter((check) => check.outcome === 'banned')
    .map((check): Cause =>
      check.layer === 'hotfix'
        ? { text: 'Banned by the emergency hotfix', detail: { kind: 'hotfix' } }
        : { text: `Banned by ${describeCheck(check)}`, detail: { kind: 'banned', where: describeCheck(check) } },
    );
}

/** Every exception authored in the general, group and killer rules of a compiled ruleset. */
export function collectExceptions(ruleset: CompiledRuleset): ReviewException[] {
  return listExceptions(ruleset).map(({ file, restriction, slug, killer, group }) => ({
    file,
    restriction: restrictionText(restriction),
    ...(slug !== undefined && { slug }),
    ...(killer !== undefined && { killer }),
    ...(group !== undefined && { group }),
  }));
}

function restrictionText(restriction: AuthoredRestriction): string {
  switch (restriction.kind) {
    case 'blacklist':
      return `${restriction.category} blacklist ${restriction.slug}`;
    case 'whitelist':
      return `${restriction.category} whitelist`;
    case 'rarity':
      return `${restriction.category} rarity ${restriction.rarity}`;
    case 'require':
      return `${restriction.category} require ${[...restriction.slugs].sort(compareStrings).join('/')}`;
    case 'perk_repetition':
      return `perk_repetition_overrides ${restriction.slug}`;
    case 'combo':
      return `${restriction.comboKind} ${[...restriction.perks].sort(compareStrings).join('+')}`;
  }
}

function withdrawnHotfixBans(before: HotfixOverlay | undefined, after: HotfixOverlay | undefined): string[] {
  if (!before) return [];
  const result: string[] = [];
  for (const [key, value] of Object.entries(before)) {
    if (!Array.isArray(value)) continue;
    const kept = new Set((after?.[key as keyof HotfixOverlay] as string[] | undefined) ?? []);
    for (const slug of value) if (!kept.has(slug)) result.push(`${key}: ${slug}`);
  }
  return result;
}

/** 64-bit FNV-1a as hex; deterministic everywhere, no crypto API needed. */
function fnv1a64(text: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const bytes = new TextEncoder().encode(text);
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * prime) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, '0');
}
