import { type GameCatalog, getCatalog } from '@rbd/catalog';
import { belongsTo, entitiesOf } from './entities.js';
import { CATALOG_FILE, HOTFIX_FILE } from './paths.js';
import { currentHotfix, currentTarget } from './renamed-perks.js';
import {
  type CompiledKiller,
  type CompiledRuleset,
  type DisabledKiller,
  type EffectiveRules,
  type EffectiveScope,
  type HotfixCategory,
  type HotfixOverlay,
  type HotfixRuling,
  type HotfixTarget,
  RULE_CATEGORIES,
  type RuleCategory,
  type RuleProvenance,
  type RuleStatus,
} from './types.js';
import { compareStrings, lookup, statusIndex } from './util.js';

/*
 * Temporary rulings on a published version. They act on the result of the normal evaluation, which
 * stays recorded underneath, and replace nothing but the ruling on the one entity they name.
 */

export const HOTFIX_CATEGORIES = [...RULE_CATEGORIES, 'maps'] as const satisfies readonly HotfixCategory[];

export const hotfixKey = ({ category, slug, killer }: HotfixTarget): string => `${category}|${slug}|${killer ?? ''}`;

const targetOf = ({ category, slug, killer }: HotfixTarget): HotfixTarget => ({ category, slug, ...(killer !== undefined && { killer }) });

const byTarget = (a: HotfixTarget, b: HotfixTarget): number =>
  HOTFIX_CATEGORIES.indexOf(a.category) - HOTFIX_CATEGORIES.indexOf(b.category) ||
  compareStrings(a.slug, b.slug) ||
  compareStrings(a.killer ?? '', b.killer ?? '');

// ---------------------------------------------------------------------------
// The overlay
// ---------------------------------------------------------------------------

/** The categories that each of the older lists bans in. */
export const LEGACY_LISTS = [
  ['bannedKillerPerks', ['killer_perks']],
  ['bannedSurvivorPerks', ['survivor_perks']],
  ['bannedItems', ['survivor_items']],
  ['bannedAddons', ['killer_power_addons', 'survivor_item_addons']],
  ['bannedOfferings', ['killer_offerings', 'survivor_offerings']],
  ['bannedMaps', ['maps']],
] as const satisfies readonly (readonly [keyof HotfixOverlay, readonly HotfixCategory[]])[];

export const hasLegacyBans = (overlay: HotfixOverlay): boolean => LEGACY_LISTS.some(([field]) => (overlay[field] ?? []).length > 0);

const kindOf = (category: HotfixCategory) => (category === 'maps' ? 'map' : category);

function known(catalog: GameCatalog, category: HotfixCategory, slug: string): boolean {
  let slugs = knownSlugs.get(catalog);
  if (!slugs) {
    slugs = new Map(HOTFIX_CATEGORIES.map((each) => [each, new Set(entitiesOf(catalog, kindOf(each)).map((entity) => entity.slug))]));
    knownSlugs.set(catalog, slugs);
  }
  return slugs.get(category)!.has(slug);
}
const knownSlugs = new WeakMap<GameCatalog, Map<HotfixCategory, ReadonlySet<string>>>();

/** Every ruling of an overlay, with the bans of the older lists as bans for every killer. */
export function hotfixRulings(overlay: HotfixOverlay | null | undefined, catalog: GameCatalog = getCatalog()): HotfixRuling[] {
  if (!overlay) return [];
  const rulings = new Map<string, HotfixRuling>();
  const current = currentHotfix(overlay, catalog);
  for (const [field, categories] of LEGACY_LISTS) {
    for (const slug of current[field] ?? []) {
      for (const category of categories) {
        if (!known(catalog, category, slug)) continue;
        const ruling: HotfixRuling = { category, slug, verdict: 'banned', ...(overlay.reason && { reason: overlay.reason }) };
        rulings.set(hotfixKey(ruling), ruling);
      }
    }
  }
  for (const ruling of current.rulings ?? []) rulings.set(hotfixKey(ruling), ruling);
  return [...rulings.values()].sort(byTarget);
}

/**
 * The killers that an overlay disables, each with its own reason. In an overlay from before they had one,
 * the common reason is that of every killer.
 */
export function disabledKillerEntries(overlay: HotfixOverlay | null | undefined): DisabledKiller[] {
  const { disabledKillers = [], disabledKillerReasons, reason: common } = overlay ?? {};
  return [...new Set(disabledKillers)].sort(compareStrings).map((killer) => {
    const reason = disabledKillerReasons ? lookup(disabledKillerReasons, killer) : common;
    return { killer, ...(reason && { reason }) };
  });
}

/** The overlay without the older lists: each of their bans becomes a ruling that can be withdrawn on its own. */
export function normalizeHotfix(overlay: HotfixOverlay | null | undefined, catalog: GameCatalog = getCatalog()): HotfixOverlay {
  const rulings = hotfixRulings(overlay, catalog);
  const killers = disabledKillerEntries(overlay);
  const reasons = killers.flatMap(({ killer, reason }) => (reason ? [[killer, reason] as const] : []));
  const { globalNotesOverride } = overlay ?? {};
  // What is left of the common reason belongs to the notes, which have none of their own.
  const reason = globalNotesOverride && overlay?.reason;
  return {
    ...(rulings.length > 0 && { rulings }),
    ...(killers.length > 0 && { disabledKillers: killers.map(({ killer }) => killer) }),
    // Kept even when empty next to a common reason, which would count for the killers otherwise.
    ...((reasons.length > 0 || (killers.length > 0 && reason)) && { disabledKillerReasons: Object.fromEntries(reasons) }),
    ...(globalNotesOverride && { globalNotesOverride }),
    ...(reason && { reason }),
  };
}

/** Whether the overlay changes anything. Reasons alone do not. */
export const isEmptyHotfix = ({ reason: _, disabledKillerReasons: __, ...rest }: HotfixOverlay): boolean =>
  Object.values(rest).every((value) => (Array.isArray(value) ? value.length === 0 : !value));

export interface HotfixApplication {
  category: HotfixCategory;
  slug: string;
  verdict: HotfixRuling['verdict'];
  /** Absent: every killer. */
  killers?: string[];
  reason?: string;
  /**
   * For every killer only: the killers whose own ruling on the entity stays. The others are withdrawn,
   * because they would go before the new one.
   */
  keepKillers?: string[];
}

/** An edit of the rulings in force. Withdrawals come first, then reasons, then what is applied. */
export interface HotfixChange {
  withdraw?: HotfixTarget[];
  /** `null` or blank removes the reason. */
  reasons?: (HotfixTarget & { reason: string | null })[];
  apply?: HotfixApplication[];
  /** For a killer that is disabled already, only a reason changes anything. */
  disableKillers?: DisabledKiller[];
  /** Withdraws the hotfix ban of these killers. The files decide again. */
  restoreKillers?: string[];
  /** `null` or blank removes the reason. */
  killerReasons?: { killer: string; reason: string | null }[];
  /** Withdraws the replacement notes, together with their reason. Everything else stays. */
  withdrawNotes?: true;
  /** The reason of the replacement notes. `null` or blank removes it. */
  notesReason?: string | null;
}

/** What an edit is about although it is not in force. */
export type MissingHotfixEntry = HotfixTarget | { killer: string } | { notes: true };

/**
 * Applies an edit. `missing` holds the withdrawals and reasons whose entry is not in force. Applying what is
 * in force already, without a reason, keeps the reason it has: only an explicit `null` removes one.
 */
export function changeHotfix(
  live: HotfixOverlay | null | undefined,
  change: HotfixChange,
  catalog: GameCatalog = getCatalog(),
): { hotfix: HotfixOverlay; missing: MissingHotfixEntry[] } {
  const { rulings: current = [], disabledKillers: _killers, disabledKillerReasons: _reasons, ...rest } = normalizeHotfix(live, catalog);
  const rulings = new Map(current.map((ruling) => [hotfixKey(ruling), ruling]));
  const missing: MissingHotfixEntry[] = [];
  const text = (value: string | null | undefined) => value?.trim() || undefined;

  for (const target of (change.withdraw ?? []).map((each) => currentTarget(each, catalog))) {
    if (!rulings.delete(hotfixKey(target))) missing.push(targetOf(target));
  }
  for (const { reason: next, ...written } of change.reasons ?? []) {
    const target = currentTarget(written, catalog);
    const ruling = rulings.get(hotfixKey(target));
    if (!ruling) missing.push(targetOf(target));
    else rulings.set(hotfixKey(target), { ...targetOf(target), verdict: ruling.verdict, ...(text(next) && { reason: text(next) }) });
  }
  // Those for every killer first: they withdraw earlier rulings for single killers, not those of this edit.
  const applied = (change.apply ?? []).map((each) => currentTarget(each, catalog)).sort((a, b) => Number(a.killers !== undefined) - Number(b.killers !== undefined));
  for (const { category, slug, verdict, killers, reason: why, keepKillers } of applied) {
    if (!killers) {
      const kept = new Set(keepKillers);
      for (const [key, ruling] of rulings) {
        if (ruling.category !== category || ruling.slug !== slug || ruling.killer === undefined) continue;
        if (!kept.has(ruling.killer)) rulings.delete(key);
      }
    }
    for (const killer of killers ?? [undefined]) {
      const target = targetOf({ category, slug, killer });
      const old = rulings.get(hotfixKey(target));
      // The reason of the opposite verdict would explain nothing.
      const reason = text(why) ?? (old?.verdict === verdict ? old.reason : undefined);
      rulings.set(hotfixKey(target), { ...target, verdict, ...(reason && { reason }) });
    }
  }

  const disabled = new Map(disabledKillerEntries(live).map(({ killer, reason }) => [killer, reason]));
  for (const killer of change.restoreKillers ?? []) if (!disabled.delete(killer)) missing.push({ killer });
  for (const { killer, reason } of change.killerReasons ?? []) {
    if (disabled.has(killer)) disabled.set(killer, text(reason));
    else missing.push({ killer });
  }
  for (const { killer, reason } of change.disableKillers ?? []) disabled.set(killer, text(reason) ?? disabled.get(killer));
  const disabledKillerReasons = Object.fromEntries([...disabled].flatMap(([killer, reason]) => (reason ? [[killer, reason]] : [])));
  if ((change.withdrawNotes || change.notesReason !== undefined) && !rest.globalNotesOverride) missing.push({ notes: true });
  if (change.notesReason !== undefined) rest.reason = text(change.notesReason);
  if (change.withdrawNotes) delete rest.globalNotesOverride;
  return {
    hotfix: normalizeHotfix({ ...rest, rulings: [...rulings.values()], disabledKillers: [...disabled.keys()], disabledKillerReasons }, catalog),
    missing,
  };
}

/** The rulings for single killers that a new one for every killer withdraws unless they are kept. */
export const localRulings = (overlay: HotfixOverlay | null | undefined, { category, slug }: HotfixTarget, catalog?: GameCatalog): HotfixRuling[] =>
  hotfixRulings(overlay, catalog).filter((ruling) => ruling.category === category && ruling.slug === slug && ruling.killer !== undefined);

/** A verdict on one entity, with every ruling that gives it for the same reason: one for every killer, or several for single ones. */
export interface HotfixGroup<T extends HotfixRuling = HotfixRuling> extends Pick<HotfixRuling, 'category' | 'slug' | 'verdict' | 'reason'> {
  key: string;
  /** The killers with a ruling of their own. Absent for one ruling for every killer. */
  killers?: string[];
  rulings: T[];
}

/** Puts rulings for single killers together that say the same about the same entity. The order of the first ones stays. */
export function groupRulings<T extends HotfixRuling>(rulings: readonly T[]): HotfixGroup<T>[] {
  const groups = new Map<string, HotfixGroup<T>>();
  for (const ruling of rulings) {
    const { category, slug, verdict, reason, killer } = ruling;
    const key = JSON.stringify([category, slug, verdict, reason ?? '', killer === undefined]);
    const group = groups.get(key);
    if (group) {
      group.rulings.push(ruling);
      if (killer !== undefined) group.killers?.push(killer);
    } else {
      groups.set(key, { key, category, slug, verdict, ...(reason && { reason }), ...(killer !== undefined && { killers: [killer] }), rulings: [ruling] });
    }
  }
  return [...groups.values()];
}

/** One step in the history of an overlay. Those about a disabled killer name it as `killer`. */
export type HotfixLogEntry =
  | ({ change: 'applied' | 'withdrawn' } & HotfixRuling)
  | ({ change: 'replaced' | 'reason'; previous: Pick<HotfixRuling, 'verdict' | 'reason'> } & HotfixRuling)
  | { change: 'killer_disabled' | 'killer_restored'; killer: string; reason?: string }
  | { change: 'killer_reason'; killer: string; reason?: string; previous: { reason?: string } }
  | { change: 'notes' };

/** What changed from one overlay to the next. */
export function diffHotfix(
  before: HotfixOverlay | null | undefined,
  after: HotfixOverlay | null | undefined,
  catalog: GameCatalog = getCatalog(),
): HotfixLogEntry[] {
  const [was, now] = [before, after].map((overlay) => new Map(hotfixRulings(overlay, catalog).map((ruling) => [hotfixKey(ruling), ruling])));
  const entries: HotfixLogEntry[] = [];
  for (const [key, ruling] of was!) if (!now!.has(key)) entries.push({ change: 'withdrawn', ...ruling });
  for (const [key, ruling] of now!) {
    const old = was!.get(key);
    if (!old) entries.push({ change: 'applied', ...ruling });
    else if (old.verdict !== ruling.verdict || old.reason !== ruling.reason) {
      const previous = { verdict: old.verdict, ...(old.reason !== undefined && { reason: old.reason }) };
      entries.push({ change: old.verdict === ruling.verdict ? 'reason' : 'replaced', ...ruling, previous });
    }
  }
  const [wereDisabled, disabled] = [before, after].map((overlay) => new Map(disabledKillerEntries(overlay).map((entry) => [entry.killer, entry])));
  for (const entry of disabled!.values()) {
    const old = wereDisabled!.get(entry.killer);
    if (!old) entries.push({ change: 'killer_disabled', ...entry });
    else if (old.reason !== entry.reason) {
      entries.push({ change: 'killer_reason', ...entry, previous: { ...(old.reason !== undefined && { reason: old.reason }) } });
    }
  }
  for (const killer of wereDisabled!.keys()) if (!disabled!.has(killer)) entries.push({ change: 'killer_restored', killer });
  const notes = (overlay: HotfixOverlay | null | undefined) =>
    overlay?.globalNotesOverride ? JSON.stringify([overlay.globalNotesOverride, overlay.reason || undefined]) : undefined;
  if (notes(before) !== notes(after)) entries.push({ change: 'notes' });
  return entries;
}

// ---------------------------------------------------------------------------
// Applying it
// ---------------------------------------------------------------------------

/** Replaces the ruling on each named entity. The rest of the rules, and what they are based on, stays as it is. */
function overrule(rules: EffectiveRules, rulings: readonly HotfixRuling[]): EffectiveRules {
  if (rulings.length === 0) return rules;
  const status = statusIndex(rules);
  const next = new Map(status);
  const provenance = { ...rules.provenance };
  for (const { slug, verdict, reason } of rulings) {
    const was = status.get(slug);
    const normal: RuleProvenance =
      lookup(rules.provenance, slug) ??
      // The locked catalog does not have it yet, so the files cannot say anything about it.
      { status: was ?? 'out_of_pool', layer: 'catalog', file: CATALOG_FILE };
    const source = { layer: 'hotfix', file: HOTFIX_FILE, ...(reason && { reason }) } as const;
    next.set(slug, verdict);
    provenance[slug] = {
      status: verdict,
      ...source,
      checks: [{ kind: 'hotfix', outcome: verdict === 'banned' ? 'banned' : 'listed', ...source }],
      normal,
    };
  }
  return { ...slugsByStatus(next), provenance };
}

function slugsByStatus(status: ReadonlyMap<string, RuleStatus>): Pick<EffectiveRules, 'allowed' | 'banned' | 'outOfPool'> {
  const slugs = (wanted: RuleStatus) => [...status].flatMap(([slug, value]) => (value === wanted ? [slug] : [])).sort(compareStrings);
  return { allowed: slugs('allowed'), banned: slugs('banned'), outOfPool: slugs('out_of_pool') };
}

class Overruler {
  /** Killers that share the same rules and rulings keep sharing the result. */
  readonly #done = new WeakMap<EffectiveRules, Map<string, EffectiveRules>>();

  constructor(
    private readonly rulings: readonly HotfixRuling[],
    private readonly catalog: GameCatalog,
  ) {}

  /** Without `killer`: what holds for everyone. */
  rules(rules: EffectiveRules, category: HotfixCategory, killer?: string): EffectiveRules {
    const applying = new Map<string, HotfixRuling>();
    for (const ruling of this.rulings) {
      if (ruling.category !== category || !this.#covers(ruling, killer)) continue;
      // The more specific one goes first, whatever their order.
      if (ruling.killer === undefined && applying.has(ruling.slug)) continue;
      applying.set(ruling.slug, ruling);
    }
    if (applying.size === 0) return rules;
    const key = JSON.stringify([...applying.values()]);
    const done = this.#done.get(rules) ?? new Map<string, EffectiveRules>();
    this.#done.set(rules, done);
    const result = done.get(key) ?? overrule(rules, [...applying.values()]);
    done.set(key, result);
    return result;
  }

  scope<T extends EffectiveScope & { maps?: EffectiveRules }>(scope: T, killer?: string): T {
    return {
      ...scope,
      rules: Object.fromEntries(
        RULE_CATEGORIES.map((category) => [category, this.rules(scope.rules[category], category, killer)]),
      ) as Record<RuleCategory, EffectiveRules>,
      ...(scope.maps && { maps: this.rules(scope.maps, 'maps', killer) }),
    };
  }

  #covers(ruling: HotfixRuling, killer: string | undefined): boolean {
    if (ruling.killer !== undefined && ruling.killer !== killer) return false;
    if (ruling.category !== 'killer_power_addons' || killer === undefined) return true;
    const addon = lookup(this.catalog.powerAddons, ruling.slug);
    return !addon || belongsTo(addon, { killerSlug: killer });
  }
}

/** The rulings that somebody can meet. The others sleep until their killer is playable again. */
const activeRulings = ({ hotfix, killers }: CompiledRuleset, catalog: GameCatalog): HotfixRuling[] =>
  (hotfix?.rulings ?? []).filter((ruling) => !isDormant(ruling, killers, catalog));

/** The ruleset with the rulings of its hotfix in force. What the files say stays in `provenance.normal`. */
export function applyRulings(ruleset: CompiledRuleset, catalog: GameCatalog = getCatalog()): CompiledRuleset {
  const rulings = activeRulings(ruleset, catalog);
  if (rulings.length === 0) return ruleset;
  const overruler = new Overruler(rulings, catalog);
  return {
    ...ruleset,
    baseline: overruler.scope(ruleset.baseline),
    killers: Object.fromEntries(
      Object.entries(ruleset.killers).map(([slug, killer]): [string, CompiledKiller] => [
        slug,
        overruler.scope(killer, slug),
      ]),
    ),
  };
}

/** The same for rules that belong to no killer in particular, so that only rulings for everyone count. */
export function applyGlobalRulings<T extends EffectiveScope & { maps?: EffectiveRules }>(scope: T, ruleset: CompiledRuleset, catalog: GameCatalog = getCatalog()): T {
  const rulings = activeRulings(ruleset, catalog);
  return rulings.length > 0 ? new Overruler(rulings, catalog).scope(scope) : scope;
}

// ---------------------------------------------------------------------------
// Reading it
// ---------------------------------------------------------------------------

/** What the files alone say, for a ruling that a hotfix may have replaced. */
export function normalStatus(status: RuleStatus, provenance: RuleProvenance | undefined): RuleStatus {
  if (provenance?.normal) return normalStatus(provenance.normal.status, provenance.normal);
  if (provenance?.normalStatus) return provenance.normalStatus;
  const checks = provenance?.checks ?? [];
  // A ban of the older lists is one check among those of the files.
  // Without checks, such as in a public projection, it is only named where nothing else bans the entity.
  if (status !== 'banned' || !(provenance?.layer === 'hotfix' || checks.some(({ layer }) => layer === 'hotfix'))) return status;
  return checks.some(({ layer, outcome }) => layer !== 'hotfix' && outcome === 'banned') ? 'banned' : 'allowed';
}

/**
 * The provenance that the files gave, without a ruling on top. The normal evaluation holds everything
 * that has to do with files: their comments, exceptions and overlaps.
 */
export const normalProvenance = (provenance: RuleProvenance | undefined): RuleProvenance | undefined =>
  provenance?.normal ? normalProvenance(provenance.normal) : provenance;

/** Whether the entity may be used, or not, only because a hotfix says so. */
export function isTemporaryChange(status: RuleStatus, provenance: RuleProvenance | undefined): boolean {
  if (provenance?.layer !== 'hotfix') return false;
  // Where the files' result is unknown, such as with hidden general rules, the ruling counts as the change.
  if (!provenance.normal && !provenance.normalStatus && status === 'allowed') return true;
  return (normalStatus(status, provenance) === 'allowed') !== (status === 'allowed');
}

const withoutHotfixChecks = (provenance: RuleProvenance): RuleProvenance | undefined => {
  const normal = normalProvenance(provenance)!;
  const checks = (normal.checks ?? []).filter(({ layer }) => layer !== 'hotfix');
  if (normal.layer !== 'hotfix') return { ...normal, ...(normal.checks && { checks }) };
  // The hotfix was all that banned it. What an exception lifted before is still worth telling.
  return checks.length > 0 ? { status: 'allowed', layer: checks[0]!.layer, file: checks[0]!.file, checks } : undefined;
};

const fileRules = new WeakMap<EffectiveRules, EffectiveRules>();

/** What the files alone make of the rules, whatever a hotfix does on top. */
export function normalRules(rules: EffectiveRules): EffectiveRules {
  const provenance = rules.provenance ?? {};
  const known = fileRules.get(rules);
  if (known) return known;
  let result = rules;
  if (Object.values(provenance).some((entry) => entry.normal || entry.layer === 'hotfix' || entry.checks?.some(({ layer }) => layer === 'hotfix'))) {
    const next = new Map<string, RuleStatus>();
    const sources: Record<string, RuleProvenance> = {};
    for (const [slug, status] of statusIndex(rules)) {
      const entry = lookup(provenance, slug);
      const normal = normalStatus(status, entry);
      // A ruling on content that the locked catalog does not have yet: the files know nothing about it.
      if (normal === 'out_of_pool' && normalProvenance(entry)?.layer === 'catalog') continue;
      next.set(slug, normal);
      const source = entry && withoutHotfixChecks(entry);
      if (source) sources[slug] = source;
    }
    result = { ...slugsByStatus(next), provenance: sources };
  }
  fileRules.set(rules, result);
  return result;
}

/** Whether nobody can meet the ruling now: its killer, or the owner of the power add-on, is not playable. */
export function isDormant(
  { category, slug, killer }: HotfixTarget,
  killers: Readonly<Record<string, Pick<CompiledKiller, 'status'>>>,
  catalog: GameCatalog = getCatalog(),
): boolean {
  const needed = killer ?? (category === 'killer_power_addons' ? lookup(catalog.powerAddons, slug)?.killerSlug : undefined);
  return needed !== undefined && lookup(killers, needed)?.status !== 'allowed';
}

/**
 * The ruleset as it may leave the organizers' hands: without what is dormant and hidden from players. Bans of
 * the older lists are evaluated with the files, so a dormant one is taken out of the rules as well.
 */
export function withoutDormantRulings(ruleset: CompiledRuleset, catalog: GameCatalog = getCatalog()): CompiledRuleset {
  const { hotfix, ...rest } = ruleset;
  if (!hotfix) return ruleset;
  const rulings = activeRulings(ruleset, catalog);
  const killers = hotfixKillerStates(ruleset).filter(({ dormant }) => !dormant).map(({ killer }) => killer);
  const { rulings: _, disabledKillers, disabledKillerReasons, bannedAddons, reason: common, ...others } = hotfix;
  // Of the older lists, only this one holds what belongs to a killer.
  const addons = (bannedAddons ?? []).filter((slug) => !isDormant({ category: 'killer_power_addons', slug }, ruleset.killers, catalog));
  const sleeping = new Set((bannedAddons ?? []).filter((slug) => !addons.includes(slug)));
  const lists = { ...others, ...(addons.length > 0 && { bannedAddons: addons }) };
  // The common reason goes with the last thing that it explains.
  const reason = hasLegacyBans(lists) || lists.globalNotesOverride || (killers.length > 0 && !disabledKillerReasons) ? common : undefined;
  const visible: HotfixOverlay = {
    ...lists,
    ...(reason && { reason }),
    ...(rulings.length > 0 && { rulings }),
    ...(killers.length > 0 && { disabledKillers: disabledKillers!.filter((slug) => killers.includes(slug)) }),
    ...(killers.length > 0 && disabledKillerReasons && {
      disabledKillerReasons: Object.fromEntries(Object.entries(disabledKillerReasons).filter(([slug]) => killers.includes(slug))),
    }),
  };
  const isSame = sleeping.size === 0 && rulings.length === (hotfix.rulings ?? []).length && killers.length === new Set(disabledKillers).size;
  if (isSame) return ruleset;
  const result = sleeping.size === 0 ? rest : withoutAddonBans(rest, sleeping);
  return isEmptyHotfix(visible) ? result : { ...result, hotfix: visible };
}

/** The rules without the bans that the older form of a hotfix puts on these power add-ons. */
function withoutAddonBans(ruleset: CompiledRuleset, slugs: ReadonlySet<string>): CompiledRuleset {
  const scope = <T extends EffectiveScope>(source: T): T => {
    const rules = source.rules.killer_power_addons;
    const status = new Map(statusIndex(rules));
    const provenance = { ...rules.provenance };
    let isChanged = false;
    for (const slug of slugs) {
      const [was, entry] = [status.get(slug), lookup(rules.provenance, slug)];
      if (was === undefined || !(entry?.layer === 'hotfix' || entry?.checks?.some(({ layer }) => layer === 'hotfix'))) continue;
      isChanged = true;
      status.set(slug, normalStatus(was, entry));
      provenance[slug] = withoutHotfixChecks(entry) ?? { status: 'allowed', layer: 'catalog', file: CATALOG_FILE };
    }
    return isChanged ? { ...source, rules: { ...source.rules, killer_power_addons: { ...slugsByStatus(status), provenance } } } : source;
  };
  return {
    ...ruleset,
    baseline: scope(ruleset.baseline),
    killers: Object.fromEntries(Object.entries(ruleset.killers).map(([slug, killer]) => [slug, scope(killer)])),
  };
}

/** A ruling in force, next to what the files say without it. */
export interface HotfixRulingState extends HotfixRuling {
  /** Its killer is not playable, so it waits. It applies again when the killer returns. */
  dormant: boolean;
  /**
   * Whether the files come to the same result. `mixed`: for some killers only. A ban matches content that
   * is out of the pool, and so is everything of a killer that the locked catalog does not have. While dormant,
   * what the files say about the unplayable killer. `none`: nobody can meet the ruling, so there is nothing to
   * compare, such as when every playable killer has a ruling of its own.
   */
  normal: 'matches' | 'differs' | 'mixed' | 'none';
  /** For `mixed`: the killers for whom the files differ. */
  differsFor?: string[];
  /** For `mixed`: the files differ for builds without an opponent. */
  differsWithoutOpponent?: true;
  /** Killers with a ruling of their own on the entity, which goes before this one. */
  overriddenFor?: string[];
  /** Compared with the previous version. */
  transition?: 'dormant' | 'resumed';
}

/** A killer that the hotfix disables, next to what the files say. */
export interface HotfixKillerState extends DisabledKiller {
  /** The killer is out of the pool, so that the ban waits for its return. */
  dormant: boolean;
  /** Whether the files do not let the killer play either. */
  normal: 'matches' | 'differs';
}

export function hotfixKillerStates({ hotfix, killers }: Pick<CompiledRuleset, 'hotfix' | 'killers'>): HotfixKillerState[] {
  return disabledKillerEntries(hotfix).map((entry) => {
    const killer = lookup(killers, entry.killer);
    const status = killer?.status ?? 'out_of_pool';
    return {
      ...entry,
      dormant: status === 'out_of_pool',
      normal: normalStatus(status, killer?.provenance) === 'allowed' ? 'differs' : 'matches',
    };
  });
}

/** Every ruling of the ruleset's hotfix, with what it changes. `previous` tells which fell dormant or came back. */
export function hotfixStates(
  ruleset: CompiledRuleset,
  previous?: CompiledRuleset | null,
  catalog: GameCatalog = getCatalog(),
): HotfixRulingState[] {
  const rulings = hotfixRulings(ruleset.hotfix, catalog);
  const before = new Set(hotfixRulings(previous?.hotfix, catalog).map(hotfixKey));
  const rulesOf = (scope: EffectiveScope & { maps?: EffectiveRules }, category: HotfixCategory) =>
    category === 'maps' ? scope.maps : scope.rules[category];
  const agrees = (rules: EffectiveRules | undefined, { slug, verdict }: HotfixRuling): boolean => {
    const status = normalStatus(statusIndex(rules).get(slug) ?? 'out_of_pool', lookup(rules?.provenance, slug));
    return (status === 'allowed') === (verdict === 'allowed');
  };
  return rulings.map((ruling): HotfixRulingState => {
    const { category, slug, killer } = ruling;
    const dormant = isDormant(ruling, ruleset.killers, catalog);
    const wasDormant = previous && before.has(hotfixKey(ruling)) ? isDormant(ruling, previous.killers, catalog) : dormant;
    const transition = wasDormant === dormant ? undefined : dormant ? ('dormant' as const) : ('resumed' as const);
    const state = { ...ruling, dormant, ...(transition && { transition }) };
    if (killer !== undefined) {
      const own = lookup(ruleset.killers, killer);
      return { ...state, normal: agrees(own && rulesOf(own, category), ruling) ? 'matches' : 'differs' };
    }
    const overriddenFor = rulings.flatMap((other) =>
      other.category === category && other.slug === slug && other.killer !== undefined && !isDormant(other, ruleset.killers, catalog) ? [other.killer] : [],
    );
    const owner = category === 'killer_power_addons' ? lookup(catalog.powerAddons, slug)?.killerSlug : undefined;
    const covered = Object.values(ruleset.killers).filter(
      ({ killerSlug, status }) => (owner === undefined ? status === 'allowed' : killerSlug === owner) && !overriddenFor.includes(killerSlug),
    );
    const differsFor = covered.filter((each) => !agrees(rulesOf(each, category), ruling)).map(({ killerSlug }) => killerSlug);
    // Builds without an opponent follow the baseline. Maps and power add-ons always belong to a killer.
    const baseline = category === 'maps' || owner !== undefined ? [] : [agrees(ruleset.baseline.rules[category], ruling)];
    // The locked catalog has neither this add-on nor its killer.
    const isUnknown = owner !== undefined && !lookup(ruleset.killers, owner);
    const verdicts = isUnknown ? [agrees(undefined, ruling)] : [...covered.map(({ killerSlug }) => !differsFor.includes(killerSlug)), ...baseline];
    const normal = verdicts.length === 0 ? 'none' : verdicts.every(Boolean) ? 'matches' : verdicts.some(Boolean) ? 'mixed' : 'differs';
    return {
      ...state,
      normal,
      ...(normal === 'mixed' && { differsFor: differsFor.sort(compareStrings), ...(baseline[0] === false && { differsWithoutOpponent: true as const }) }),
      ...(overriddenFor.length > 0 && { overriddenFor }),
    };
  });
}

/** What the files say about an entity where that is not simply "allowed", for whoever prepares a ruling. */
export interface NormalUse {
  /** For builds without an opponent. Absent for maps, power add-ons and killers, which have none. */
  baseline?: Exclude<RuleStatus, 'allowed'>;
  /** Killers against whom, or on whose side, it may not be used. `true`: every one that the files let play. */
  banned?: string[] | true;
  outOfPool?: string[] | true;
  /** The same for the killers that the files do not let play: what a ruling for one of them starts from. */
  away?: { banned?: string[] | true; outOfPool?: string[] | true };
  /** For killers: the locked catalog does not have it, so the files allow nothing for it. Other entries do not name it. */
  unknown?: true;
}
export type NormalOverview = Partial<Record<HotfixCategory | 'killers', Record<string, NormalUse>>>;

/** What the files alone rule out, by category and entity of the whole catalog. What is allowed everywhere is left out. */
export function normalOverview(ruleset: CompiledRuleset, catalog: GameCatalog = getCatalog()): NormalOverview {
  const overview: NormalOverview = {};
  const isPlayable = ({ status, provenance }: CompiledKiller) => normalStatus(status, provenance) === 'allowed';
  const playable = Object.values(ruleset.killers).filter(isPlayable);
  const absent = Object.values(ruleset.killers).filter((killer) => !isPlayable(killer));
  for (const category of HOTFIX_CATEGORIES) {
    const of = (scope: EffectiveScope & { maps?: EffectiveRules }) => statusIndex(normalRules(category === 'maps' ? scope.maps! : scope.rules[category]));
    const baseline = category === 'maps' || category === 'killer_power_addons' ? undefined : of(ruleset.baseline);
    const uses: Record<string, NormalUse> = {};
    for (const { slug } of entitiesOf(catalog, kindOf(category))) {
      const owner = category === 'killer_power_addons' ? lookup(catalog.powerAddons, slug)?.killerSlug : undefined;
      const ruledOut = (all: readonly CompiledKiller[]): Pick<NormalUse, 'banned' | 'outOfPool'> => {
        const met = owner === undefined ? all : all.filter(({ killerSlug }) => killerSlug === owner);
        const killers = (wanted: RuleStatus): string[] | true | undefined => {
          const found = met.filter((killer) => (of(killer).get(slug) ?? 'out_of_pool') === wanted).map(({ killerSlug }) => killerSlug);
          return found.length === 0 ? undefined : found.length === met.length ? true : found;
        };
        const [banned, outOfPool] = [killers('banned'), killers('out_of_pool')];
        return { ...(banned && { banned }), ...(outOfPool && { outOfPool }) };
      };
      const general = baseline && (baseline.get(slug) ?? 'out_of_pool');
      const away = owner !== undefined && !lookup(ruleset.killers, owner) ? { outOfPool: true as const } : ruledOut(absent);
      const use: NormalUse = {
        ...(general && general !== 'allowed' && { baseline: general }),
        ...ruledOut(playable),
        ...(Object.keys(away).length > 0 && { away }),
      };
      if (Object.keys(use).length > 0) uses[slug] = use;
    }
    if (Object.keys(uses).length > 0) overview[category] = uses;
  }
  const killers = Object.keys(catalog.killers).flatMap((slug): [string, NormalUse][] => {
    const killer = lookup(ruleset.killers, slug);
    const status = killer ? normalStatus(killer.status, killer.provenance) : 'out_of_pool';
    return status === 'allowed' ? [] : [[slug, status === 'banned' ? { banned: true } : { outOfPool: true, ...(!killer && { unknown: true }) }]];
  });
  if (killers.length > 0) overview.killers = Object.fromEntries(killers);
  return overview;
}
