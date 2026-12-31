import { type ItemType, type LocalizedText, RARITIES, type Rarity } from '@rbd/catalog';
import {
  type BalancingFileMap,
  COMBO_KINDS,
  type ComboKind,
  type CompiledRuleset,
  entryReasons,
  type PerkRepetitionException,
  POOL_CATEGORIES,
  type PoolCategory,
  type ReasonedEntry,
  reasonKey,
  type ReasonScope,
  RULE_CATEGORIES,
  type RarityAllowance,
  type RuleBlock,
  type RuleCategory,
  type RuledCategory,
  type RuleException,
  type RuleListKind,
  type ScopeRules,
} from '@rbd/core';
import { compileDraft, draftFiles, type DraftProject, type ProjectDraft, withoutEdits } from './projectDraft';
import { authoredLimit, exclusiveWithOf, mapListState, poolListed, poolMapListState, type RuleListState, ruleListState, sameText, type TeamLimit } from './ruleEditing';

// What an unsaved draft changes in the files, entry by entry: banning something and lifting the ban
// again is no change. What this amounts to for each killer is on the Changes tab.

export type ChangeScope = ReasonScope | { kind: 'project' };

export type ChangeSubject =
  | { kind: 'catalog' | 'untilChapter' | 'untilDate' }
  | { kind: 'chapter'; slug: string }
  | { kind: 'poolEntry'; category: PoolCategory; slug: string }
  /** The kind of a whole list; its entries are not listed one by one then. */
  | { kind: 'list'; category: RuledCategory }
  | { kind: 'entry'; category: RuledCategory; slug: string }
  | { kind: 'rarity'; category: RuledCategory; rarity: Rarity }
  /** A rarity that a whitelist lets through. */
  | { kind: 'allowedRarity'; category: RuleCategory; allowance: RarityAllowance }
  | { kind: 'require'; category: RuleCategory; slugs: readonly string[] }
  | { kind: 'combo'; combo: ComboKind; perks: readonly string[] }
  | { kind: 'limit'; limit: TeamLimit }
  | { kind: 'status' | 'antiFacecamp' | 'groups' | 'notes' }
  | { kind: 'group' | 'name' | 'color' | 'exclusive' };

export type ChangeState = 'none' | 'banned' | 'allowed' | 'listed' | 'unlisted' | 'disabled' | 'included' | 'excluded' | 'created' | 'deleted';

export type ChangeValue =
  | { is: 'state'; state: ChangeState; except?: readonly RuleException[]; reason?: string }
  | { is: 'require'; count: number | null; except?: readonly RuleException[]; reason?: string }
  | { is: 'text'; text: LocalizedText | undefined }
  | { is: 'number'; value: number | undefined; except?: readonly PerkRepetitionException[]; reason?: string }
  | { is: 'groups'; slugs: readonly string[] }
  | { is: 'list'; list: RuleListKind | null; count: number };

export interface DraftChange {
  /** The same as long as the change concerns the same thing. */
  id: string;
  scope: ChangeScope;
  subject: ChangeSubject;
  before: ChangeValue;
  after: ChangeValue;
}

const scopeKey = (scope: ChangeScope): string =>
  scope.kind === 'group' ? `group:${scope.groupSlug}` : scope.kind === 'killer' ? `killer:${scope.killerSlug}` : scope.kind;

export const sameScope = (a: ChangeScope, b: ChangeScope): boolean => scopeKey(a) === scopeKey(b);

const state = (value: ChangeState, except?: readonly RuleException[], reason?: string): ChangeValue => ({
  is: 'state',
  state: value,
  ...(except?.length && { except }),
  ...(reason !== undefined && { reason }),
});
const text = (value: LocalizedText | undefined): ChangeValue => ({ is: 'text', text: value });
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const union = <T>(...lists: readonly (readonly T[])[]): T[] => [...new Set(lists.flat())];
const comboId = (perks: readonly string[]) => [...perks].sort().join('+');

/** What the files give as the reasons of their entries, by `reasonKey`. */
export type EntryReasons = ReadonlyMap<string, string>;

const NO_REASONS: EntryReasons = new Map();
const readReasons = new WeakMap<BalancingFileMap, EntryReasons>();

/** The reasons in one state of the files, which are read only once. */
export function reasonsIn(files: BalancingFileMap): EntryReasons {
  let reasons = readReasons.get(files);
  if (!reasons) readReasons.set(files, (reasons = entryReasons(files)));
  return reasons;
}

type Side = 'before' | 'after';
/** The reason of an entry in the file that is being compared. */
type ReasonOn = (side: Side, entry: ReasonedEntry) => string | undefined;

type Found = Omit<DraftChange, 'id' | 'scope'> & { key: string };
type Compared = Pick<CompiledRuleset, 'catalogVersion' | 'pool' | 'general' | 'groups' | 'exclusiveGroups' | 'killers'>;

/** One list with its exceptions. Without a list, nothing is prohibited: the same as an empty blacklist. */
function listChanges(
  category: RuledCategory,
  before: RuleListState,
  after: RuleListState,
  banned: ChangeState,
  exceptions: (side: Side, slug: string) => readonly RuleException[] = () => [],
  excepted: readonly string[] = [],
  reason: ReasonOn = () => undefined,
): Found[] {
  if ((before.list ?? 'blacklist') !== (after.list ?? 'blacklist')) {
    const value = ({ list, slugs, rarities = [] }: RuleListState): ChangeValue => ({ is: 'list', list, count: slugs.length + rarities.length });
    return [{ key: `list:${category}`, subject: { kind: 'list', category }, before: value(before), after: value(after) }];
  }
  const [was, now] = [new Set(before.slugs), new Set(after.slugs)];
  const [on, off] = after.list === 'whitelist' || before.list === 'whitelist' ? (['listed', 'unlisted'] as const) : ([banned, 'none'] as const);
  const value = (side: Side, slug: string) => {
    const listed = (side === 'before' ? was : now).has(slug);
    return state(listed ? on : off, exceptions(side, slug), listed ? reason(side, { kind: 'entry', category, slug }) : undefined);
  };
  return union(before.slugs, after.slugs, excepted).map((slug) => ({
    key: `entry:${category}:${slug}`,
    subject: { kind: 'entry', category, slug },
    before: value('before', slug),
    after: value('after', slug),
  }));
}

function blockChanges(category: RuleCategory, before: RuleBlock | undefined, after: RuleBlock | undefined, reason: ReasonOn): Found[] {
  const exceptionsOf = (block: RuleBlock | undefined, slug: string) =>
    block?.list === 'whitelist'
      ? block.whitelistExceptions.filter((exception) => exception.slug === slug)
      : (block?.blacklist.find((entry) => entry.slug === slug)?.except ?? []);
  const excepted = [before, after].flatMap((block) => (block?.whitelistExceptions ?? []).map(({ slug }) => slug!));
  const rarityOf = (side: Side, rarity: Rarity) => {
    const ban = (side === 'before' ? before : after)?.banRarities.find((candidate) => candidate.rarity === rarity);
    return ban ? state('banned', ban.except, reason(side, { kind: 'rarity', category, rarity })) : state('none');
  };
  const [allowedWas, allowedNow] = [ruleListState(before).rarities ?? [], ruleListState(after).rarities ?? []].map(
    (list) => new Map(list.map((allowance) => [`${allowance.rarity}:${allowance.itemType ?? ''}`, allowance])),
  ) as [Map<string, RarityAllowance>, Map<string, RarityAllowance>];
  // Another kind of list is one change as a whole.
  const allowances = before?.list === after?.list ? [...new Map([...allowedWas, ...allowedNow])] : [];
  const [reqWas, reqNow] = [before?.require ?? [], after?.require ?? []];
  const reqMap = new Map([...reqWas, ...reqNow].map(({ slugs }) => [comboId(slugs), slugs]));
  const reqValue = (side: Side, id: string): ChangeValue => {
    const found = (side === 'before' ? reqWas : reqNow).find(({ slugs }) => comboId(slugs) === id);
    if (!found) return { is: 'require', count: null };
    const why = reason(side, { kind: 'require', category, slugs: found.slugs });
    return {
      is: 'require',
      count: found.count,
      ...(found.except.length > 0 && { except: found.except }),
      ...(why !== undefined && { reason: why }),
    };
  };
  return [
    ...listChanges(category, ruleListState(before), ruleListState(after), 'banned', (side, slug) => exceptionsOf(side === 'before' ? before : after, slug), excepted, reason),
    ...allowances.map(([id, allowance]): Found => ({
      key: `allowedRarity:${category}:${id}`,
      subject: { kind: 'allowedRarity', category, allowance },
      before: state(allowedWas.has(id) ? 'listed' : 'unlisted'),
      after: state(allowedNow.has(id) ? 'listed' : 'unlisted'),
    })),
    ...RARITIES.map((rarity): Found => ({ key: `rarity:${category}:${rarity}`, subject: { kind: 'rarity', category, rarity }, before: rarityOf('before', rarity), after: rarityOf('after', rarity) })),
    ...[...reqMap].map(([id, slugs]): Found => ({
      key: `require:${category}:${id}`,
      subject: { kind: 'require', category, slugs },
      before: reqValue('before', id),
      after: reqValue('after', id),
    })),
  ];
}

function limitReasonEntry({ limit, key = '' }: TeamLimit): ReasonedEntry {
  switch (limit) {
    case 'max_survivors':
    case 'max_perks_per_survivor':
    case 'max_total_perks':
    case 'max_perk_repetition':
      return { kind: 'team_constraint', key: limit };
    case 'perk_repetition':
      return { kind: 'team_constraint', key: `perk_repetition_overrides.${key}` };
    case 'item_type_cap':
      return { kind: 'team_constraint', key: `item_type_caps.${key as ItemType}` };
    case 'killer_max_perks':
      return { kind: 'killer_constraint', key: 'killer.max_perks' };
    case 'killer_max_power_addons':
      return { kind: 'killer_constraint', key: 'killer.max_power_addons' };
  }
}

function rulesChanges(before: ScopeRules | undefined, after: ScopeRules | undefined, reason: ReasonOn): Found[] {
  const combos = COMBO_KINDS.flatMap((combo) => {
    const [was, now] = [before?.[combo] ?? [], after?.[combo] ?? []];
    const all = new Map([...was, ...now].map(({ perks }) => [comboId(perks), perks]));
    const value = (side: Side, id: string) => {
      const found = (side === 'before' ? was : now).find(({ perks }) => comboId(perks) === id);
      return found ? state('banned', found.except, reason(side, { kind: 'combo', combo, perks: found.perks })) : state('none');
    };
    return [...all].map(([id, perks]): Found => ({ key: `combo:${combo}:${id}`, subject: { kind: 'combo', combo, perks }, before: value('before', id), after: value('after', id) }));
  });
  const [was, now] = [before?.teamConstraints, after?.teamConstraints];
  const perkKeys = union(
    Object.keys(was?.perkRepetitionOverrides ?? {}),
    Object.keys(now?.perkRepetitionOverrides ?? {}),
    (was?.perkRepetitionExceptions ?? []).map((ex) => ex.slug),
    (now?.perkRepetitionExceptions ?? []).map((ex) => ex.slug),
  );
  const itemKeys = union(Object.keys(was?.itemTypeCaps ?? {}), Object.keys(now?.itemTypeCaps ?? {}));
  const limits: TeamLimit[] = [
    { limit: 'max_survivors' },
    { limit: 'max_perks_per_survivor' },
    { limit: 'max_total_perks' },
    { limit: 'max_perk_repetition' },
    ...perkKeys.map((key): TeamLimit => ({ limit: 'perk_repetition', key })),
    ...itemKeys.map((key): TeamLimit => ({ limit: 'item_type_cap', key })),
    { limit: 'killer_max_perks' },
    { limit: 'killer_max_power_addons' },
  ];
  const limitValue = (side: Side, limit: TeamLimit): ChangeValue => {
    const scopeRules = side === 'before' ? before : after;
    const value = authoredLimit(scopeRules, limit);
    const except =
      limit.limit === 'perk_repetition' && limit.key
        ? scopeRules?.teamConstraints?.perkRepetitionExceptions?.filter((ex) => ex.slug === limit.key)
        : undefined;
    const why = value !== undefined || except?.length ? reason(side, limitReasonEntry(limit)) : undefined;
    return {
      is: 'number',
      value,
      ...(except?.length ? { except } : {}),
      ...(why !== undefined ? { reason: why } : {}),
    };
  };
  return [
    ...RULE_CATEGORIES.flatMap((category) => blockChanges(category, before?.rules[category], after?.rules[category], reason)),
    ...combos,
    ...limits.map((limit): Found => ({
      key: `limit:${limit.limit}:${limit.key ?? ''}`,
      subject: { kind: 'limit', limit },
      before: limitValue('before', limit),
      after: limitValue('after', limit),
    })),
  ];
}

function poolChanges(was: Compared, now: Compared, reason: ReasonOn): Found[] {
  const [before, after] = [was.pool, now.pool];
  const poolOn = (side: Side) => (side === 'before' ? before : after);
  const chapter = (side: Side, slug: string) =>
    poolOn(side).excludeChapters.includes(slug) ? state('excluded', [], reason(side, { kind: 'pool', list: 'excludeChapters', slug })) : state('none');
  const entry = (side: Side, category: PoolCategory, slug: string) => {
    const pool = poolOn(side);
    // Maps that are switched off make up the pool's blacklist of maps.
    const kind = category !== 'maps' && pool.disabled[category].includes(slug) ? 'disabled' : pool.included[category].includes(slug) ? 'included' : null;
    return kind ? state(kind, [], reason(side, poolListed(category, kind, slug))) : state('none');
  };
  return [
    { key: 'untilChapter', subject: { kind: 'untilChapter' }, before: text(before.untilChapter), after: text(after.untilChapter) },
    { key: 'untilDate', subject: { kind: 'untilDate' }, before: text(before.untilDate), after: text(after.untilDate) },
    ...union(before.excludeChapters, after.excludeChapters).map((slug): Found => ({
      key: `chapter:${slug}`,
      subject: { kind: 'chapter', slug },
      before: chapter('before', slug),
      after: chapter('after', slug),
    })),
    ...listChanges('maps', poolMapListState(was), poolMapListState(now), 'disabled', undefined, undefined, reason),
    ...POOL_CATEGORIES.flatMap((category) =>
      union(before.disabled[category], before.included[category], after.disabled[category], after.included[category]).map((slug): Found => ({
        key: `pool:${category}:${slug}`,
        subject: { kind: 'poolEntry', category, slug },
        before: entry('before', category, slug),
        after: entry('after', category, slug),
      })),
    ),
  ];
}

function groupChanges(before: Compared, after: Compared, slug: string, reason: ReasonOn): Found[] {
  const [was, now] = [before, after].map(({ groups }) => groups.find((group) => group.slug === slug));
  // Its rules and notes went with it: one change, which can only be taken back as a whole.
  if (was && !now) return [{ key: 'group', subject: { kind: 'group' }, before: text(was.name ?? slug), after: state('deleted') }];
  const about: Found[] =
    was && now
      ? [
          { key: 'name', subject: { kind: 'name' }, before: text(was.name), after: text(now.name) },
          { key: 'color', subject: { kind: 'color' }, before: text(was.color), after: text(now.color) },
          { key: 'notes', subject: { kind: 'notes' }, before: text(was.notes), after: text(now.notes) },
          {
            key: 'exclusive',
            subject: { kind: 'exclusive' },
            before: { is: 'groups', slugs: exclusiveWithOf(before, slug).sort() },
            after: { is: 'groups', slugs: exclusiveWithOf(after, slug).sort() },
          },
        ]
      : [{ key: 'group', subject: { kind: 'group' }, before: state('none'), after: state('created') }];
  return [...about, ...rulesChanges(was, now, reason)];
}

function killerChanges(before: Compared, after: Compared, slug: string, reason: ReasonOn): Found[] {
  const [was, now] = [before.killers[slug], after.killers[slug]];
  if (!was || !now) return [];
  const status = (side: Side, value: string) => state(value as ChangeState, [], value === 'banned' ? reason(side, { kind: 'killer' }) : undefined);
  const permitted = (killer: typeof was) => state(killer.antiFacecampPermitted ? 'allowed' : 'none');
  return [
    // Outside the pool, the ruleset does not tell whether the killer's file bans it too.
    ...(was.status === 'out_of_pool' || now.status === 'out_of_pool'
      ? []
      : [{ key: 'status', subject: { kind: 'status' as const }, before: status('before', was.status), after: status('after', now.status) }]),
    { key: 'antiFacecamp', subject: { kind: 'antiFacecamp' }, before: permitted(was), after: permitted(now) },
    {
      key: 'groups',
      subject: { kind: 'groups' },
      before: { is: 'groups', slugs: [...(was.groupSlugs ?? [])].sort() },
      after: { is: 'groups', slugs: [...(now.groupSlugs ?? [])].sort() },
    },
    { key: 'notes', subject: { kind: 'notes' }, before: text(was.overrides?.notes), after: text(now.overrides?.notes) },
    ...listChanges('maps', mapListState(was.mapList), mapListState(now.mapList), 'banned', undefined, undefined, reason),
    ...rulesChanges(was.overrides, now.overrides, reason),
  ];
}

const isSame = ({ before, after }: Found): boolean =>
  before.is === 'text' && after.is === 'text' ? sameText(before.text, after.text) : same(before, after);

/** Every difference between two states of the same files, in the order of the files. */
export function draftChanges(before: Compared, after: Compared, reasons: Record<Side, EntryReasons> = { before: NO_REASONS, after: NO_REASONS }): DraftChange[] {
  const reasonsOf =
    (scope: ReasonScope): ReasonOn =>
    (side, entry) =>
      reasons[side].get(reasonKey(scope, entry));
  const scoped = (scope: ChangeScope, found: readonly Found[]) =>
    found.filter((change) => !isSame(change)).map(({ key, ...change }): DraftChange => ({ id: `${scopeKey(scope)}|${key}`, scope, ...change }));
  return [
    ...scoped({ kind: 'project' }, [{ key: 'catalog', subject: { kind: 'catalog' }, before: text(before.catalogVersion), after: text(after.catalogVersion) }]),
    ...scoped({ kind: 'pool' }, poolChanges(before, after, reasonsOf({ kind: 'pool' }))),
    ...scoped({ kind: 'general' }, [
      { key: 'notes', subject: { kind: 'notes' }, before: text(before.general.notes), after: text(after.general.notes) },
      ...rulesChanges(before.general, after.general, reasonsOf({ kind: 'general' })),
    ]),
    ...union(before.groups.map(({ slug }) => slug), after.groups.map(({ slug }) => slug)).flatMap((groupSlug) =>
      scoped({ kind: 'group', groupSlug }, groupChanges(before, after, groupSlug, reasonsOf({ kind: 'group', groupSlug }))),
    ),
    ...Object.keys(after.killers).flatMap((killerSlug) => scoped({ kind: 'killer', killerSlug }, killerChanges(before, after, killerSlug, reasonsOf({ kind: 'killer', killerSlug })))),
  ];
}

export interface TakenBack {
  draft: ProjectDraft;
  /** The edits that made the change, oldest first. */
  labels: string[];
  /** How many other changes those edits had made, which are gone too. */
  others: number;
}

/**
 * Takes one change back by leaving out the edits that made it, so that comments and exceptions are as
 * they were. `null` when later edits build on them.
 */
export function takeBackChange(project: DraftProject, draft: ProjectDraft, id: string): TakenBack | null {
  const { ruleset: base } = compileDraft(project, draft.base);
  if (!base) return null;
  const changesIn = (files: ProjectDraft['base']) => {
    const { ruleset } = compileDraft(project, files);
    return ruleset && draftChanges(base, ruleset, { before: reasonsIn(draft.base), after: reasonsIn(files) });
  };
  const valueIn = (changes: readonly DraftChange[]) => JSON.stringify(changes.find((change) => change.id === id)?.after ?? null);
  const dropped = new Set<number>();
  let value = 'null';
  draft.steps.forEach(({ files }, index) => {
    const changes = changesIn(files);
    if (!changes || valueIn(changes) === value) return;
    dropped.add(index);
    value = valueIn(changes);
  });
  if (dropped.size === 0) return null;
  const next = withoutEdits(draft, dropped);
  const left = next && changesIn(draftFiles(next));
  if (!next || !left || left.some((change) => change.id === id)) return null;
  const kept = new Map(left.map((change) => [change.id, change]));
  const current = changesIn(draftFiles(draft)) ?? [];
  return {
    draft: next,
    labels: draft.steps.filter((_, index) => dropped.has(index)).map(({ label }) => label),
    others: current.filter((change) => change.id !== id && !same(kept.get(change.id), change)).length,
  };
}
