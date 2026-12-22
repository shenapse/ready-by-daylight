import { type GameCatalog, getCatalog } from '@rbd/catalog';
import { type AuthoredFile, authoredFiles, type AuthoredRestriction, exceptionsIn } from './authored.js';
import { entitiesOf } from './entities.js';
import { limitValues, type ReviewLimitKind } from './review.js';
import { COMBO_KINDS, type ComboKind } from './scope.js';
import type {
  CompiledKiller,
  CompiledRuleset,
  EffectiveRules,
  EffectiveScope,
  ExceptionTarget,
  RuleBlock,
  RuleCategory,
  TeamConstraintValues,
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
  | { kind: 'limit'; limit: ReviewLimitKind; key?: string };

/** What became of the killers a rule covers. For a limit, `restricted` is tighter and `relaxed` looser. */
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
  layer: AuthoredFile['layer'];
  /** The group or killer whose file it is in. */
  owner?: string;
  /** `changed`: a whitelist with other entries, or a limit with another value. */
  change: 'added' | 'removed' | 'changed';
  rule: AuthoredRule;
  /** For whitelists: entries added to and removed from it. */
  entries?: { added: string[]; removed: string[] };
  /** For limits. `null`: the file sets none. */
  values?: { before: number | null; after: number | null };
  impact: ChangeImpact;
}

export interface ChangeImpactOptions {
  catalog?: GameCatalog;
}

/** Every edited rule of general, group and killer files. `before` needs no provenance. */
export function analyzeChangeImpact(
  before: CompiledRuleset,
  after: CompiledRuleset,
  { catalog = getCatalog() }: ChangeImpactOptions = {},
): AuthoredChange[] {
  const files = new Map<string, { before?: AuthoredFile; after?: AuthoredFile }>();
  for (const file of authoredFiles(before)) files.set(file.file, { before: file });
  for (const file of authoredFiles(after)) files.set(file.file, { ...files.get(file.file), after: file });
  const context: Context = { before, after, catalog };

  return [...files.values()].flatMap((versions) => {
    const { file, layer, slug: owner } = (versions.after ?? versions.before)!;
    return fileChanges(context, versions).map((change) => ({ file, layer, ...(owner !== undefined && { owner }), ...change }));
  });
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

  const limits = [versions.before, versions.after].map((file) => authoredLimits(file?.rules.teamConstraints)) as [Limits, Limits];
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
  const impact = (slugs: readonly string[]) => entityImpact(context, covered, category, slugs);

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
    if (listed !== lists || entries.added.length + entries.removed.length > 0) {
      changes.push({
        change: listed === lists ? 'changed' : lists ? 'added' : 'removed',
        rule: { kind: 'whitelist', category },
        entries,
        // A whitelist that appears or goes away concerns everything of its category.
        impact: impact(listed === lists ? [...entries.added, ...entries.removed] : entitiesOf(context.catalog, category).map(({ slug }) => slug)),
      });
    }
  }

  const rarities = [was, now].map((block) => new Set<string>((block?.banRarities ?? []).map(({ rarity }) => rarity))) as [Set<string>, Set<string>];
  for (const { change, key: rarity } of keyChanges(...rarities)) {
    changes.push({ change, rule: { kind: 'rarity', category, rarity }, impact: impact(ofRarity(context.catalog, category, rarity)) });
  }
  return changes;
}

function exceptionChanges(context: Context, versions: Versions, covered: readonly string[]): FileChange[] {
  const exceptions = [versions.before, versions.after].map((file) => new Map((file ? exceptionsIn(file) : []).map((exception) => {
    const { restriction, slug, killer, group } = exception;
    const on = restriction.kind === 'combo' ? [restriction.comboKind, comboKey(restriction.perks)] : restriction;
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
        : entityImpact(context, killers, restriction.category, slug !== undefined ? [slug] : restriction.kind === 'rarity' ? ofRarity(context.catalog, restriction.category, restriction.rarity) : []);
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

/** Sorts killers by what `judge` says happened to them; `undefined` when nothing the rule concerns applies to them. */
function classify(killers: readonly string[], judge: (killer: string) => keyof ChangeImpact | undefined): ChangeImpact {
  const impact: ChangeImpact = { restricted: [], relaxed: [], stillProhibited: [], stillAllowed: [] };
  for (const killer of killers) {
    const outcome = judge(killer);
    if (outcome) impact[outcome].push(killer);
  }
  return impact;
}

const outcomeOf = (was: boolean, now: boolean): keyof ChangeImpact =>
  was ? (now ? 'stillAllowed' : 'restricted') : now ? 'relaxed' : 'stillProhibited';

const OUTCOMES: (keyof ChangeImpact)[] = ['restricted', 'relaxed', 'stillProhibited', 'stillAllowed'];

/** With several entities, one that changes for a killer outweighs those that do not. */
function entityImpact({ before, after }: Context, killers: readonly string[], category: RuleCategory, slugs: readonly string[]): ChangeImpact {
  return classify(killers, (killer) => {
    const was = statusIndex(lookup(before.killers, killer)?.rules[category]);
    const now = statusIndex(lookup(after.killers, killer)?.rules[category]);
    const outcomes = new Set(
      slugs.filter((slug) => was.has(slug) || now.has(slug)).map((slug) => outcomeOf(was.get(slug) === 'allowed', now.get(slug) === 'allowed')),
    );
    return OUTCOMES.find((outcome) => outcomes.has(outcome));
  });
}

function comboImpact({ before, after }: Context, killers: readonly string[], kind: ComboKind, perks: readonly string[]): ChangeImpact {
  const key = comboKey(perks);
  const allowed = (scope: EffectiveScope | undefined) => !scope?.[kind].some((combo) => comboKey(combo.perks) === key);
  return classify(killers, (killer) => outcomeOf(allowed(lookup(before.killers, killer)), allowed(lookup(after.killers, killer))));
}

function limitImpact({ before, after }: Context, killers: readonly string[], id: string, key: string | undefined): ChangeImpact {
  const effective = (killer: CompiledKiller | undefined) =>
    (killer && limitValues(killer.teamConstraints, key === undefined ? [] : [key]).get(id)?.value) ?? Infinity;
  return classify(killers, (killer) => {
    const [was, now] = [effective(lookup(before.killers, killer)), effective(lookup(after.killers, killer))];
    // An unchanged limit is decided by a stricter one elsewhere.
    return now < was ? 'restricted' : now > was ? 'relaxed' : 'stillProhibited';
  });
}

type Limits = Map<string, { limit: ReviewLimitKind; key?: string; value: number }>;

function authoredLimits(constraints: TeamConstraintValues | undefined): Limits {
  const limits: Limits = new Map();
  if (constraints?.maxPerkRepetition !== undefined) {
    limits.set('max_perk_repetition', { limit: 'max_perk_repetition', value: constraints.maxPerkRepetition });
  }
  for (const [key, value] of Object.entries(constraints?.perkRepetitionOverrides ?? {})) {
    limits.set(`perk_repetition_overrides.${key}`, { limit: 'perk_repetition', key, value });
  }
  for (const [key, value] of Object.entries(constraints?.itemTypeCaps ?? {})) {
    limits.set(`item_type_caps.${key}`, { limit: 'item_type_cap', key, value });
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
    return {
      ...value,
      rules: Object.fromEntries(Object.entries(value.rules).map(([category, block]) => [category, rules(block)])),
      ...Object.fromEntries(COMBO_KINDS.map((kind) => [kind, value[kind].map(({ perks }) => ({ perks }))])),
      teamConstraints,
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
