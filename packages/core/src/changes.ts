import { type GameCatalog, getCatalog } from '@rbd/catalog';
import { type AuthoredFile, authoredFiles, type AuthoredRestriction, exceptionsIn } from './authored.js';
import { addedAfter } from './catalog-lock.js';
import type { RuledCategory } from './compare-targets.js';
import { admittingRarity, entitiesOf } from './entities.js';
import { ASSIGNMENT_PATH, POOL_PATH } from './paths.js';
import { pooledEntities } from './pool.js';
import { limitValues, type ReviewLimitKind } from './review.js';
import { COMBO_KINDS, type ComboKind } from './scope.js';
import {
  type CompiledKiller,
  type CompiledRuleset,
  type EffectiveRules,
  type EffectiveScope,
  type ExceptionTarget,
  type MapList,
  POOL_CATEGORIES,
  type PoolCategory,
  type RarityAllowance,
  RULE_CATEGORIES,
  type RuleBlock,
  type RuleCategory,
  type RuleListKind,
  type TeamConstraintValues,
} from './types.js';
import { comboKey, compareStrings, coversMatchup, lookup, sortedRecord, statusIndex } from './util.js';

/*
 * The rules an organizer edited, and what each edit amounts to. A new ban changes nothing where
 * another rule already bans the entity, or where an exception lifts it; those killers are listed
 * apart from the ones for whom it really makes a difference.
 */

export type AuthoredRule =
  | AuthoredRestriction
  | { kind: 'exception'; restriction: AuthoredRestriction; target: ExceptionTarget; slug?: string }
  | { kind: 'limit'; limit: ReviewLimitKind; key?: string }
  /** Which killers `groups/assignment.yaml` puts in a group. */
  | { kind: 'assignment'; group: string }
  /** The list of maps in a killer's file. Another kind of list is one list removed and one added. */
  | { kind: 'maps'; list: RuleListKind }
  /** `disabled: true` in a killer's file. */
  | { kind: 'killer_disabled' }
  /** What `pool.yaml` leaves out: `added` came back into the pool, `removed` left it. */
  | { kind: 'pool'; category: PoolCategory };

/**
 * What became of the killers a rule covers. For a limit, `restricted` is tighter and `relaxed` looser.
 * A killer is in both when the change bans one thing and allows another, and in the `still` lists only
 * when nothing changed for it.
 */
export interface ChangeImpact {
  /** Something the rule concerns was allowed and no longer is. */
  restricted: string[];
  /** Something it concerns was prohibited and is now allowed. */
  relaxed: string[];
  /** Prohibited before and after: another rule bans it too. */
  stillProhibited: string[];
  /** Allowed before and after: an exception lifts the ban, or nothing ever banned it. */
  stillAllowed: string[];
}

export interface AuthoredChange {
  file: string;
  layer: AuthoredFile['layer'] | 'assignment' | 'pool';
  /** The group or killer whose file it is in. */
  owner?: string;
  /** `changed`: a list with other entries, or a limit with another value. */
  change: 'added' | 'removed' | 'changed';
  rule: AuthoredRule;
  /** For whitelists, map lists (also blacklists), assignments and the pool: what was added and removed. */
  entries?: { added: string[]; removed: string[] };
  /** For whitelists: the rarities they let through, if those changed. */
  rarities?: { added: RarityAllowance[]; removed: RarityAllowance[] };
  /** For limits. `null`: the file sets none. */
  values?: { before: number | null; after: number | null };
  impact: ChangeImpact;
}

export interface ChangeImpactOptions {
  catalog?: GameCatalog;
}

/** Every edited rule of the pool, the group assignment, and general, group and killer files. `before` needs no provenance. */
export function analyzeChangeImpact(
  before: CompiledRuleset,
  after: CompiledRuleset,
  { catalog = getCatalog() }: ChangeImpactOptions = {},
): AuthoredChange[] {
  const files = new Map<string, { before?: AuthoredFile; after?: AuthoredFile }>();
  for (const file of authoredFiles(before)) files.set(file.file, { before: file });
  for (const file of authoredFiles(after)) files.set(file.file, { ...files.get(file.file), after: file });
  const context: Context = { before, after, catalog };

  return [
    ...poolChanges(context).map((change): AuthoredChange => ({ file: POOL_PATH, layer: 'pool', ...change })),
    ...assignmentChanges(context).map((change): AuthoredChange => ({ file: ASSIGNMENT_PATH, layer: 'assignment', ...change })),
    ...[...files.values()].flatMap((versions) => {
      const { file, layer, slug: owner } = (versions.after ?? versions.before)!;
      const changes = [...(layer === 'killer' ? killerFileChanges(context, owner!) : []), ...fileChanges(context, versions)];
      return changes.map((change) => ({ file, layer, ...(owner !== undefined && { owner }), ...change }));
    }),
  ];
}

interface Context {
  before: CompiledRuleset;
  after: CompiledRuleset;
  catalog: GameCatalog;
}

interface Versions {
  before?: AuthoredFile;
  after?: AuthoredFile;
}

type FileChange = Omit<AuthoredChange, 'file' | 'layer' | 'owner'>;

const listChange = (before: readonly string[], after: readonly string[]) => {
  const [was, now] = [new Set(before), new Set(after)];
  return { added: after.filter((slug) => !was.has(slug)), removed: before.filter((slug) => !now.has(slug)) };
};

const POOL_RULES: Record<Exclude<PoolCategory, 'killers'>, readonly RuledCategory[]> = {
  perks: ['survivor_perks', 'killer_perks'],
  items: ['survivor_items'],
  addons: ['survivor_item_addons', 'killer_power_addons'],
  offerings: ['survivor_offerings', 'killer_offerings'],
  maps: ['maps'],
};

function poolChanges(context: Context): FileChange[] {
  const { before, after, catalog } = context;
  const playable = playableKillers(after);
  return POOL_CATEGORIES.flatMap((category) => {
    // Content that the reference's catalog did not have yet neither left the pool nor came back.
    const known = new Set(pooledEntities(catalog)[category].filter((entity) => !addedAfter(entity, before.catalogVersion)).map(({ slug }) => slug));
    const { added: left, removed: returned } = listChange(before.pool.outOfPool[category], after.pool.outOfPool[category]);
    return ([['added', returned], ['removed', left]] as const).flatMap(([change, all]): FileChange[] => {
      const slugs = all.filter((slug) => known.has(slug));
      if (slugs.length === 0) return [];
      const impact = category === 'killers' ? availabilityImpact(context, slugs) : entityImpact(context, playable, POOL_RULES[category], slugs);
      return [{ change, rule: { kind: 'pool', category }, entries: { added: [], removed: [], [change]: slugs }, impact }];
    });
  });
}

function assignmentChanges(context: Context): FileChange[] {
  const [was, now] = [context.before, context.after].map(({ groups }) => new Map(groups.map(({ slug, killerSlugs }) => [slug, killerSlugs]))) as [Map<string, string[]>, Map<string, string[]>];
  const playable = new Set(playableKillers(context.after));
  return [...new Set([...now.keys(), ...was.keys()])].flatMap((group): FileChange[] => {
    const entries = listChange(was.get(group) ?? [], now.get(group) ?? []);
    const moved = [...entries.added, ...entries.removed];
    if (moved.length === 0) return [];
    const impact = scopeImpact(context, moved.filter((killer) => playable.has(killer)));
    return [{ change: 'changed', rule: { kind: 'assignment', group }, entries, impact }];
  });
}

/** What a killer's file says about the killer itself, apart from the rules of its matchup. */
function killerFileChanges(context: Context, slug: string): FileChange[] {
  const { before, after } = context;
  const [was, now] = [lookup(before.killers, slug), lookup(after.killers, slug)];
  if (!was || !now || was.status === 'out_of_pool' || now.status === 'out_of_pool') return [];
  const changes: FileChange[] = [];

  const [off, turnedOff] = [disabledByFile(before, was), disabledByFile(after, now)];
  if (off !== turnedOff) {
    changes.push({ change: turnedOff ? 'added' : 'removed', rule: { kind: 'killer_disabled' }, impact: availabilityImpact(context, [slug]) });
  }

  const [listed, lists] = mapLists(context, was, now);
  for (const list of ['whitelist', 'blacklist'] as const) {
    const [old, next] = [listed, lists].map((mapList) => (mapList?.list === list ? mapList.slugs : undefined));
    if (!old && !next) continue;
    const entries = listChange(old ?? [], next ?? []);
    const moved = [...entries.added, ...entries.removed];
    // An empty blacklist restricts nothing; an empty whitelist does.
    if (moved.length === 0 && (list === 'blacklist' || (old && next))) continue;
    changes.push({
      change: old && next ? 'changed' : next ? 'added' : 'removed',
      rule: { kind: 'maps', list },
      entries,
      // A whitelist that appears or goes away concerns every map.
      impact: entityImpact(context, now.status === 'allowed' ? [slug] : [], ['maps'], list === 'blacklist' || (old && next) ? moved : Object.keys(context.catalog.maps)),
    });
  }
  return changes;
}

/** The lists of maps in both versions of a killer's file. */
function mapLists({ before, after }: Context, was: CompiledKiller, now: CompiledKiller): (MapList | undefined)[] {
  if ([was, now].every(({ mapsRestricted, mapList }) => mapList || !mapsRestricted)) return [was.mapList, now.mapList];
  // An older version records only what its list came to, where a listed map that the pool or a hotfix
  // takes away looks like one that is not listed. Such maps are left out of the comparison.
  const hidden = new Set([before, after].flatMap(({ pool, hotfix }) => [...pool.outOfPool.maps, ...(hotfix?.bannedMaps ?? [])]));
  return [was, now].map(({ mapsRestricted, mapList, maps }) => {
    const list = mapList ?? (mapsRestricted ? { list: 'whitelist' as const, slugs: maps.allowed } : undefined);
    return list && { ...list, slugs: list.slugs.filter((slug) => !hidden.has(slug)) };
  });
}

/** Without provenance, a killer that a hotfix disables counts as disabled by the hotfix alone. */
function disabledByFile({ hotfix }: CompiledRuleset, { killerSlug, status, provenance }: CompiledKiller): boolean {
  if (status !== 'banned') return false;
  return provenance?.checks?.some(({ kind }) => kind === 'killer_disabled') ?? !hotfix?.disabledKillers?.includes(killerSlug);
}

const playableKillers = ({ killers }: CompiledRuleset): string[] =>
  Object.values(killers).filter(({ status }) => status === 'allowed').map(({ killerSlug }) => killerSlug);

function fileChanges(context: Context, versions: Versions): FileChange[] {
  const changes: FileChange[] = [];
  const covered = coveredKillers(context, versions);

  const categories = new Set([...Object.keys(versions.before?.rules.rules ?? {}), ...Object.keys(versions.after?.rules.rules ?? {})]);
  for (const category of categories as Set<RuleCategory>) {
    const [was, now] = [versions.before?.rules.rules[category], versions.after?.rules.rules[category]];
    changes.push(...blockChanges(context, covered, category, was, now));
  }

  for (const comboKind of COMBO_KINDS) {
    const [was, now] = [versions.before, versions.after].map(
      (file) => new Map((file?.rules[comboKind] ?? []).map(({ perks }) => [comboKey(perks), perks])),
    ) as [Map<string, string[]>, Map<string, string[]>];
    for (const { change, key } of keyChanges(was, now)) {
      const perks = (now.get(key) ?? was.get(key))!;
      changes.push({ change, rule: { kind: 'combo', comboKind, perks }, impact: comboImpact(context, covered, comboKind, perks) });
    }
  }

  changes.push(...exceptionChanges(context, versions, covered));

  const limits = [versions.before, versions.after].map((file) =>
    authoredLimits(file?.rules.teamConstraints, file?.rules.killerConstraints),
  ) as [Limits, Limits];
  for (const id of [...new Set([...limits[0].keys(), ...limits[1].keys()])].sort(compareStrings)) {
    const [was, now] = [limits[0].get(id), limits[1].get(id)];
    if (was?.value === now?.value) continue;
    const { limit, key } = (now ?? was)!;
    changes.push({
      change: !was ? 'added' : !now ? 'removed' : 'changed',
      rule: { kind: 'limit', limit, ...(key !== undefined && { key }) },
      values: { before: was?.value ?? null, after: now?.value ?? null },
      impact: limitImpact(context, covered, id, key),
    });
  }
  return changes;
}

/** Playable killers whose matchup the file covers in either version. */
function coveredKillers({ before, after }: Context, versions: Versions): string[] {
  const covers = (killer: CompiledKiller | undefined, file: AuthoredFile | undefined) =>
    killer !== undefined &&
    file !== undefined &&
    (file.layer === 'general' || (file.layer === 'group' ? (killer.groupSlugs ?? []).includes(file.slug!) : killer.killerSlug === file.slug));
  return Object.keys(after.killers).filter((slug) => {
    const [was, now] = [lookup(before.killers, slug), lookup(after.killers, slug)];
    return now?.status === 'allowed' && (covers(was, versions.before) || covers(now, versions.after));
  });
}

function blockChanges(
  context: Context,
  covered: readonly string[],
  category: RuleCategory,
  was: RuleBlock | undefined,
  now: RuleBlock | undefined,
): FileChange[] {
  const changes: FileChange[] = [];
  const impact = (slugs: readonly string[]) => entityImpact(context, covered, [category], slugs);

  const bans = [was, now].map((block) => new Set((block?.blacklist ?? []).map(({ slug }) => slug))) as [Set<string>, Set<string>];
  for (const { change, key: slug } of keyChanges(...bans)) {
    changes.push({ change, rule: { kind: 'blacklist', category, slug }, impact: impact([slug]) });
  }

  const [listed, lists] = [was?.list === 'whitelist', now?.list === 'whitelist'];
  if (listed || lists) {
    const [before, after] = [listed ? was!.whitelist : [], lists ? now!.whitelist : []];
    const entries = {
      added: after.filter((slug) => !before.includes(slug)),
      removed: before.filter((slug) => !after.includes(slug)),
    };
    const key = ({ rarity, itemType }: RarityAllowance) => `${rarity}|${itemType ?? ''}`;
    const [wasRare, nowRare] = [(listed && was!.whitelistRarities) || [], (lists && now!.whitelistRarities) || []];
    const missingIn = (others: RarityAllowance[]) => (allowance: RarityAllowance) => !others.some((other) => key(other) === key(allowance));
    const rarities = { added: nowRare.filter(missingIn(wasRare)), removed: wasRare.filter(missingIn(nowRare)) };
    const changedRarities = [...rarities.added, ...rarities.removed];
    if (listed !== lists || entries.added.length + entries.removed.length + changedRarities.length > 0) {
      changes.push({
        change: listed === lists ? 'changed' : lists ? 'added' : 'removed',
        rule: { kind: 'whitelist', category },
        entries,
        ...(changedRarities.length > 0 && { rarities }),
        // A whitelist that appears or goes away concerns everything of its category.
        impact: impact(
          entitiesOf(context.catalog, category)
            .map(({ slug }) => slug)
            .filter(
              (slug) =>
                listed !== lists ||
                entries.added.includes(slug) ||
                entries.removed.includes(slug) ||
                admittingRarity(context.catalog, category, slug, changedRarities) >= 0,
            ),
        ),
      });
    }
  }

  const rarities = [was, now].map((block) => new Set<string>((block?.banRarities ?? []).map(({ rarity }) => rarity))) as [Set<string>, Set<string>];
  for (const { change, key: rarity } of keyChanges(...rarities)) {
    changes.push({ change, rule: { kind: 'rarity', category, rarity }, impact: impact(ofRarity(context.catalog, category, rarity)) });
  }

  const reqs = [was, now].map(
    (block) => new Map((block?.require ?? []).map((req) => [comboKey(req.slugs), req])),
  ) as [Map<string, RuleBlock['require'][number]>, Map<string, RuleBlock['require'][number]>];
  for (const key of new Set([...reqs[0].keys(), ...reqs[1].keys()])) {
    const [prevReq, nextReq] = [reqs[0].get(key), reqs[1].get(key)];
    if (prevReq?.count === nextReq?.count) continue;
    const template = (nextReq ?? prevReq)!;
    changes.push({
      change: !prevReq ? 'added' : !nextReq ? 'removed' : 'changed',
      rule: { kind: 'require', category, slugs: template.slugs, count: template.count },
      values: { before: prevReq?.count ?? null, after: nextReq?.count ?? null },
      impact: requirementImpact(context, covered, category, template.slugs),
    });
  }
  return changes;
}

function exceptionChanges(context: Context, versions: Versions, covered: readonly string[]): FileChange[] {
  const exceptions = [versions.before, versions.after].map((file) => new Map((file ? exceptionsIn(file) : []).map((exception) => {
    const { restriction, slug, killer, group } = exception;
    const on =
      restriction.kind === 'combo'
        ? [restriction.comboKind, comboKey(restriction.perks)]
        : restriction.kind === 'require'
          ? ['require', restriction.category, comboKey(restriction.slugs)]
          : restriction;
    return [JSON.stringify([on, slug, killer, group]), exception];
  }))) as [Map<string, ReturnType<typeof exceptionsIn>[number]>, Map<string, ReturnType<typeof exceptionsIn>[number]>];
  return keyChanges(...exceptions).map(({ change, key }) => {
    const { restriction, slug, killer, group } = (exceptions[1].get(key) ?? exceptions[0].get(key))!;
    const target = { ...(killer !== undefined && { killer }), ...(group !== undefined && { group }) };
    const killers = covered.filter((candidate) =>
      [context.before, context.after].some((ruleset) =>
        coversMatchup(target, { killer: candidate, groups: lookup(ruleset.killers, candidate)?.groupSlugs ?? [] }),
      ),
    );
    const impact =
      restriction.kind === 'combo'
        ? comboImpact(context, killers, restriction.comboKind, restriction.perks)
        : restriction.kind === 'require'
          ? requirementImpact(context, killers, restriction.category, restriction.slugs)
          : restriction.kind === 'perk_repetition'
            ? limitImpact(context, killers, `perk_repetition_overrides.${restriction.slug}`, restriction.slug)
            : entityImpact(context, killers, [restriction.category], slug !== undefined ? [slug] : restriction.kind === 'rarity' ? ofRarity(context.catalog, restriction.category, restriction.rarity) : []);
    return { change, rule: { kind: 'exception', restriction, target, ...(slug !== undefined && { slug }) }, impact };
  });
}

function keyChanges(was: { keys(): Iterable<string>; has(key: string): boolean }, now: { keys(): Iterable<string>; has(key: string): boolean }) {
  return [
    ...[...now.keys()].filter((key) => !was.has(key)).map((key) => ({ change: 'added' as const, key })),
    ...[...was.keys()].filter((key) => !now.has(key)).map((key) => ({ change: 'removed' as const, key })),
  ];
}

const ofRarity = (catalog: GameCatalog, category: RuleCategory, rarity: string): string[] =>
  entitiesOf(catalog, category)
    .filter((entity) => (entity as { rarity?: string }).rarity === rarity)
    .map(({ slug }) => slug);

// --- Impact ------------------------------------------------------------------

type Outcome = keyof ChangeImpact;

/** Sorts killers by what `judge` says happened to them; nothing when nothing the rule concerns applies to them. */
function classify(killers: readonly string[], judge: (killer: string) => Iterable<Outcome>): ChangeImpact {
  const impact: ChangeImpact = { restricted: [], relaxed: [], stillProhibited: [], stillAllowed: [] };
  for (const killer of killers) for (const outcome of notable(judge(killer))) impact[outcome].push(killer);
  return impact;
}

const outcomeOf = (was: boolean, now: boolean): Outcome => (was ? (now ? 'stillAllowed' : 'restricted') : now ? 'relaxed' : 'stillProhibited');

/** Whatever changes for a killer outweighs what does not. */
function notable(all: Iterable<Outcome>): Outcome[] {
  const outcomes = new Set(all);
  const changed = (['restricted', 'relaxed'] as const).filter((outcome) => outcomes.has(outcome));
  if (changed.length > 0) return changed;
  const unchanged = (['stillProhibited', 'stillAllowed'] as const).find((outcome) => outcomes.has(outcome));
  return unchanged ? [unchanged] : [];
}

const rulesOf = (killer: CompiledKiller | undefined, category: RuledCategory): EffectiveRules | undefined =>
  category === 'maps' ? killer?.maps : killer?.rules[category];

function entityImpact({ before, after }: Context, killers: readonly string[], categories: readonly RuledCategory[], slugs: readonly string[]): ChangeImpact {
  return classify(killers, (killer) =>
    categories.flatMap((category) => {
      const was = statusIndex(rulesOf(lookup(before.killers, killer), category));
      const now = statusIndex(rulesOf(lookup(after.killers, killer), category));
      return slugs.filter((slug) => was.has(slug) || now.has(slug)).map((slug) => outcomeOf(was.get(slug) === 'allowed', now.get(slug) === 'allowed'));
    }),
  );
}

/** Whether the killers themselves can be played. */
const availabilityImpact = ({ before, after }: Context, killers: readonly string[]): ChangeImpact =>
  classify(killers, (killer) => [outcomeOf(lookup(before.killers, killer)?.status === 'allowed', lookup(after.killers, killer)?.status === 'allowed')]);

/** Everything that differs in the matchups of the killers, maps apart: groups have none. */
function scopeImpact({ before, after }: Context, killers: readonly string[]): ChangeImpact {
  return classify(killers, (killer) => {
    const [was, now] = [lookup(before.killers, killer), lookup(after.killers, killer)];
    if (!was || !now) return [];
    const outcomes: Outcome[] = RULE_CATEGORIES.flatMap((category) => {
      const [old, next] = [statusIndex(was.rules[category]), statusIndex(now.rules[category])];
      return [...new Set([...old.keys(), ...next.keys()])].map((slug) => outcomeOf(old.get(slug) === 'allowed', next.get(slug) === 'allowed'));
    });
    for (const kind of COMBO_KINDS) {
      const [old, next] = [was, now].map((scope) => new Set(scope[kind].map(({ perks }) => comboKey(perks)))) as [Set<string>, Set<string>];
      for (const key of new Set([...old, ...next])) outcomes.push(outcomeOf(!old.has(key), !next.has(key)));
    }
    for (const category of RULE_CATEGORIES) {
      const [oldReqs, nextReqs] = [was, now].map(
        (scope) => new Map((scope.requirements?.[category] ?? []).map((r) => [comboKey(r.slugs), r.count])),
      ) as [Map<string, number>, Map<string, number>];
      for (const key of new Set([...oldReqs.keys(), ...nextReqs.keys()])) {
        const [fromCount, toCount] = [oldReqs.get(key) ?? 0, nextReqs.get(key) ?? 0];
        if (fromCount !== toCount) outcomes.push(toCount > fromCount ? 'restricted' : 'relaxed');
      }
    }
    const perks = [was, now].flatMap(({ teamConstraints }) => Object.keys(teamConstraints.perkRepetitionOverrides));
    const [old, next] = [was, now].map(({ teamConstraints, killerConstraints }) =>
      limitValues(teamConstraints, perks, killerConstraints),
    ) as [ReturnType<typeof limitValues>, ReturnType<typeof limitValues>];
    for (const id of new Set([...old.keys(), ...next.keys()])) {
      const [from, to] = [old.get(id)?.value ?? Infinity, next.get(id)?.value ?? Infinity];
      if (from !== to) outcomes.push(to < from ? 'restricted' : 'relaxed');
    }
    // Among everything a killer faces, what stayed the same says nothing about the move.
    return outcomes.filter((outcome) => outcome === 'restricted' || outcome === 'relaxed');
  });
}

function comboImpact({ before, after }: Context, killers: readonly string[], kind: ComboKind, perks: readonly string[]): ChangeImpact {
  const key = comboKey(perks);
  const allowed = (scope: EffectiveScope | undefined) => !scope?.[kind].some((combo) => comboKey(combo.perks) === key);
  return classify(killers, (killer) => [outcomeOf(allowed(lookup(before.killers, killer)), allowed(lookup(after.killers, killer)))]);
}

function requirementImpact(
  { before, after }: Context,
  killers: readonly string[],
  category: RuleCategory,
  slugs: readonly string[],
): ChangeImpact {
  const key = comboKey(slugs);
  const requiredCount = (scope: EffectiveScope | undefined) =>
    scope?.requirements?.[category]?.find((r) => comboKey(r.slugs) === key)?.count ?? 0;
  return classify(killers, (killer) => {
    const [was, now] = [requiredCount(lookup(before.killers, killer)), requiredCount(lookup(after.killers, killer))];
    if (now > was) return ['restricted'];
    if (now < was) return ['relaxed'];
    return [now > 0 ? 'stillProhibited' : 'stillAllowed'];
  });
}

const DEFAULT_LIMITS: Record<string, number> = {
  max_survivors: 4,
  max_perks_per_survivor: 4,
  max_total_perks: 16,
  max_perk_repetition: 4,
  'killer.max_perks': 4,
  'killer.max_power_addons': 2,
};

function limitImpact({ before, after }: Context, killers: readonly string[], id: string, key: string | undefined): ChangeImpact {
  const fallback = DEFAULT_LIMITS[id] ?? Infinity;
  const effective = (killer: CompiledKiller | undefined) =>
    (killer && limitValues(killer.teamConstraints, key === undefined ? [] : [key], killer.killerConstraints).get(id)?.value) ??
    fallback;
  return classify(killers, (killer) => {
    const [was, now] = [effective(lookup(before.killers, killer)), effective(lookup(after.killers, killer))];
    // An unchanged limit is decided by a stricter one elsewhere.
    return [now < was ? 'restricted' : now > was ? 'relaxed' : 'stillProhibited'];
  });
}

type Limits = Map<string, { limit: ReviewLimitKind; key?: string; value: number }>;

function authoredLimits(
  constraints: TeamConstraintValues | undefined,
  killerConstraints?: { maxPerks?: number; maxPowerAddons?: number },
): Limits {
  const limits: Limits = new Map();
  if (constraints?.maxSurvivors !== undefined) {
    limits.set('max_survivors', { limit: 'max_survivors', value: constraints.maxSurvivors });
  }
  if (constraints?.maxPerksPerSurvivor !== undefined) {
    limits.set('max_perks_per_survivor', { limit: 'max_perks_per_survivor', value: constraints.maxPerksPerSurvivor });
  }
  if (constraints?.maxTotalPerks !== undefined) {
    limits.set('max_total_perks', { limit: 'max_total_perks', value: constraints.maxTotalPerks });
  }
  if (constraints?.maxPerkRepetition !== undefined) {
    limits.set('max_perk_repetition', { limit: 'max_perk_repetition', value: constraints.maxPerkRepetition });
  }
  for (const [key, value] of Object.entries(constraints?.perkRepetitionOverrides ?? {})) {
    limits.set(`perk_repetition_overrides.${key}`, { limit: 'perk_repetition', key, value });
  }
  for (const [key, value] of Object.entries(constraints?.itemTypeCaps ?? {})) {
    limits.set(`item_type_caps.${key}`, { limit: 'item_type_cap', key, value });
  }
  if (killerConstraints?.maxPerks !== undefined) {
    limits.set('killer.max_perks', { limit: 'killer_max_perks', value: killerConstraints.maxPerks });
  }
  if (killerConstraints?.maxPowerAddons !== undefined) {
    limits.set('killer.max_power_addons', { limit: 'killer_max_power_addons', value: killerConstraints.maxPowerAddons });
  }
  return limits;
}

// --- Size --------------------------------------------------------------------

/**
 * The ruleset without the reasons behind its rulings, about a tenth of the size: enough to compare
 * with and to validate builds against.
 */
export function withoutProvenance(ruleset: CompiledRuleset): CompiledRuleset {
  const rules = ({ allowed, banned, outOfPool }: EffectiveRules): EffectiveRules => ({ allowed, banned, outOfPool });
  const scope = <T extends EffectiveScope>(value: T): T => {
    const { provenance: _, ...teamConstraints } = value.teamConstraints;
    const { provenance: __, ...killerConstraints } = value.killerConstraints ?? { maxPerks: 4, maxPowerAddons: 2 };
    const requirements =
      value.requirements &&
      (Object.fromEntries(
        Object.entries(value.requirements).map(([cat, list]) => [
          cat,
          (list ?? []).map(({ slugs, count }) => ({ slugs, count })),
        ]),
      ) as Partial<Record<RuleCategory, { slugs: string[]; count: number }[]>>);
    return {
      ...value,
      rules: Object.fromEntries(Object.entries(value.rules).map(([category, block]) => [category, rules(block)])),
      ...(requirements && { requirements }),
      ...Object.fromEntries(COMBO_KINDS.map((kind) => [kind, value[kind].map(({ perks }) => ({ perks }))])),
      teamConstraints,
      killerConstraints,
    };
  };
  return {
    ...ruleset,
    baseline: scope(ruleset.baseline),
    killers: sortedRecord(
      Object.fromEntries(
        Object.entries(ruleset.killers).map(([slug, { provenance: _, ...killer }]) => [slug, { ...scope(killer), maps: rules(killer.maps) }]),
      ),
    ),
  };
}
