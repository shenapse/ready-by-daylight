import { type LocalizedText, RARITIES, type Rarity } from '@rbd/catalog';
import {
  COMBO_KINDS,
  type ComboKind,
  type CompiledRuleset,
  type MutationScope,
  POOL_CATEGORIES,
  type PoolCategory,
  RULE_CATEGORIES,
  type RuleBlock,
  type RuledCategory,
  type RuleException,
  type RuleListKind,
  type ScopeRules,
} from '@rbd/core';
import { compileDraft, draftFiles, type DraftProject, type ProjectDraft, withoutEdits } from './projectDraft';
import { authoredLimit, exclusiveWithOf, mapListState, poolMapListState, type RuleListState, ruleListState, sameText, type TeamLimit } from './ruleEditing';

// What an unsaved draft changes in the files, entry by entry: banning something and lifting the ban
// again is no change. What this amounts to for each killer is on the Changes tab.

export type ChangeScope = MutationScope | { kind: 'project' } | { kind: 'pool' };

export type ChangeSubject =
  | { kind: 'catalog' | 'untilChapter' | 'untilDate' }
  | { kind: 'chapter'; slug: string }
  | { kind: 'poolEntry'; category: PoolCategory; slug: string }
  /** The kind of a whole list; its entries are not listed one by one then. */
  | { kind: 'list'; category: RuledCategory }
  | { kind: 'entry'; category: RuledCategory; slug: string }
  | { kind: 'rarity'; category: RuledCategory; rarity: Rarity }
  | { kind: 'combo'; combo: ComboKind; perks: readonly string[] }
  | { kind: 'limit'; limit: TeamLimit }
  | { kind: 'status' | 'antiFacecamp' | 'groups' | 'notes' }
  | { kind: 'group' | 'name' | 'color' | 'exclusive' };

export type ChangeState = 'none' | 'banned' | 'allowed' | 'listed' | 'unlisted' | 'disabled' | 'included' | 'excluded' | 'created';

export type ChangeValue =
  | { is: 'state'; state: ChangeState; except?: readonly RuleException[] }
  | { is: 'text'; text: LocalizedText | undefined }
  | { is: 'number'; value: number | undefined }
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

const state = (value: ChangeState, except?: readonly RuleException[]): ChangeValue => ({ is: 'state', state: value, ...(except?.length && { except }) });
const text = (value: LocalizedText | undefined): ChangeValue => ({ is: 'text', text: value });
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const union = <T>(...lists: readonly (readonly T[])[]): T[] => [...new Set(lists.flat())];
const comboId = (perks: readonly string[]) => [...perks].sort().join('+');

type Found = Omit<DraftChange, 'id' | 'scope'> & { key: string };
type Compared = Pick<CompiledRuleset, 'catalogVersion' | 'pool' | 'general' | 'groups' | 'exclusiveGroups' | 'killers'>;

/** One list with its exceptions. Without a list, nothing is prohibited: the same as an empty blacklist. */
function listChanges(
  category: RuledCategory,
  before: RuleListState,
  after: RuleListState,
  banned: ChangeState,
  exceptions: (side: 'before' | 'after', slug: string) => readonly RuleException[] = () => [],
  excepted: readonly string[] = [],
): Found[] {
  if ((before.list ?? 'blacklist') !== (after.list ?? 'blacklist')) {
    const value = ({ list, slugs }: RuleListState): ChangeValue => ({ is: 'list', list, count: slugs.length });
    return [{ key: `list:${category}`, subject: { kind: 'list', category }, before: value(before), after: value(after) }];
  }
  const [was, now] = [new Set(before.slugs), new Set(after.slugs)];
  const [on, off] = after.list === 'whitelist' || before.list === 'whitelist' ? (['listed', 'unlisted'] as const) : ([banned, 'none'] as const);
  return union(before.slugs, after.slugs, excepted).map((slug) => ({
    key: `entry:${category}:${slug}`,
    subject: { kind: 'entry', category, slug },
    before: state(was.has(slug) ? on : off, exceptions('before', slug)),
    after: state(now.has(slug) ? on : off, exceptions('after', slug)),
  }));
}

function blockChanges(category: RuledCategory, before: RuleBlock | undefined, after: RuleBlock | undefined): Found[] {
  const exceptionsOf = (block: RuleBlock | undefined, slug: string) =>
    block?.list === 'whitelist'
      ? block.whitelistExceptions.filter((exception) => exception.slug === slug)
      : (block?.blacklist.find((entry) => entry.slug === slug)?.except ?? []);
  const excepted = [before, after].flatMap((block) => (block?.whitelistExceptions ?? []).map(({ slug }) => slug!));
  const rarityOf = (block: RuleBlock | undefined, rarity: Rarity) => {
    const ban = block?.banRarities.find((candidate) => candidate.rarity === rarity);
    return ban ? state('banned', ban.except) : state('none');
  };
  return [
    ...listChanges(category, ruleListState(before), ruleListState(after), 'banned', (side, slug) => exceptionsOf(side === 'before' ? before : after, slug), excepted),
    ...RARITIES.map((rarity): Found => ({ key: `rarity:${category}:${rarity}`, subject: { kind: 'rarity', category, rarity }, before: rarityOf(before, rarity), after: rarityOf(after, rarity) })),
  ];
}

function rulesChanges(before: ScopeRules | undefined, after: ScopeRules | undefined): Found[] {
  const combos = COMBO_KINDS.flatMap((combo) => {
    const [was, now] = [before?.[combo] ?? [], after?.[combo] ?? []];
    const all = new Map([...was, ...now].map(({ perks }) => [comboId(perks), perks]));
    const value = (list: typeof was, id: string) => {
      const found = list.find(({ perks }) => comboId(perks) === id);
      return found ? state('banned', found.except) : state('none');
    };
    return [...all].map(([id, perks]): Found => ({ key: `combo:${combo}:${id}`, subject: { kind: 'combo', combo, perks }, before: value(was, id), after: value(now, id) }));
  });
  const [was, now] = [before?.teamConstraints, after?.teamConstraints];
  const keys = (field: 'perkRepetitionOverrides' | 'itemTypeCaps') => union(Object.keys(was?.[field] ?? {}), Object.keys(now?.[field] ?? {}));
  const limits: TeamLimit[] = [
    { limit: 'max_perk_repetition' },
    ...keys('perkRepetitionOverrides').map((key): TeamLimit => ({ limit: 'perk_repetition', key })),
    ...keys('itemTypeCaps').map((key): TeamLimit => ({ limit: 'item_type_cap', key })),
  ];
  return [
    ...RULE_CATEGORIES.flatMap((category) => blockChanges(category, before?.rules[category], after?.rules[category])),
    ...combos,
    ...limits.map((limit): Found => ({
      key: `limit:${limit.limit}:${limit.key ?? ''}`,
      subject: { kind: 'limit', limit },
      before: { is: 'number', value: authoredLimit(was, limit) },
      after: { is: 'number', value: authoredLimit(now, limit) },
    })),
  ];
}

function poolChanges({ pool: before, ...was }: Compared, { pool: after, ...now }: Compared): Found[] {
  const chapter = (pool: typeof before, slug: string) => state(pool.excludeChapters.includes(slug) ? 'excluded' : 'none');
  const entry = (pool: typeof before, category: PoolCategory, slug: string) =>
    // Maps that are switched off make up the pool's blacklist of maps.
    state(category !== 'maps' && pool.disabled[category].includes(slug) ? 'disabled' : pool.included[category].includes(slug) ? 'included' : 'none');
  return [
    { key: 'untilChapter', subject: { kind: 'untilChapter' }, before: text(before.untilChapter), after: text(after.untilChapter) },
    { key: 'untilDate', subject: { kind: 'untilDate' }, before: text(before.untilDate), after: text(after.untilDate) },
    ...union(before.excludeChapters, after.excludeChapters).map((slug): Found => ({
      key: `chapter:${slug}`,
      subject: { kind: 'chapter', slug },
      before: chapter(before, slug),
      after: chapter(after, slug),
    })),
    ...listChanges('maps', poolMapListState({ ...was, pool: before }), poolMapListState({ ...now, pool: after }), 'disabled'),
    ...POOL_CATEGORIES.flatMap((category) =>
      union(before.disabled[category], before.included[category], after.disabled[category], after.included[category]).map((slug): Found => ({
        key: `pool:${category}:${slug}`,
        subject: { kind: 'poolEntry', category, slug },
        before: entry(before, category, slug),
        after: entry(after, category, slug),
      })),
    ),
  ];
}

function groupChanges(before: Compared, after: Compared, slug: string): Found[] {
  const [was, now] = [before, after].map(({ groups }) => groups.find((group) => group.slug === slug));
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
      : [{ key: 'group', subject: { kind: 'group' }, before: state(was ? 'created' : 'none'), after: state(now ? 'created' : 'none') }];
  return [...about, ...rulesChanges(was, now)];
}

function killerChanges(before: Compared, after: Compared, slug: string): Found[] {
  const [was, now] = [before.killers[slug], after.killers[slug]];
  if (!was || !now) return [];
  const permitted = (killer: typeof was) => state(killer.antiFacecampPermitted ? 'allowed' : 'none');
  return [
    // Outside the pool, the ruleset does not tell whether the killer's file bans it too.
    ...(was.status === 'out_of_pool' || now.status === 'out_of_pool'
      ? []
      : [{ key: 'status', subject: { kind: 'status' as const }, before: state(was.status as ChangeState), after: state(now.status as ChangeState) }]),
    { key: 'antiFacecamp', subject: { kind: 'antiFacecamp' }, before: permitted(was), after: permitted(now) },
    {
      key: 'groups',
      subject: { kind: 'groups' },
      before: { is: 'groups', slugs: [...(was.groupSlugs ?? [])].sort() },
      after: { is: 'groups', slugs: [...(now.groupSlugs ?? [])].sort() },
    },
    { key: 'notes', subject: { kind: 'notes' }, before: text(was.overrides?.notes), after: text(now.overrides?.notes) },
    ...listChanges('maps', mapListState(was.mapList), mapListState(now.mapList), 'banned'),
    ...rulesChanges(was.overrides, now.overrides),
  ];
}

const isSame = ({ before, after }: Found): boolean =>
  before.is === 'text' && after.is === 'text' ? sameText(before.text, after.text) : same(before, after);

/** Every difference between two states of the same files, in the order of the files. */
export function draftChanges(before: Compared, after: Compared): DraftChange[] {
  const scoped = (scope: ChangeScope, found: readonly Found[]) =>
    found.filter((change) => !isSame(change)).map(({ key, ...change }): DraftChange => ({ id: `${scopeKey(scope)}|${key}`, scope, ...change }));
  return [
    ...scoped({ kind: 'project' }, [{ key: 'catalog', subject: { kind: 'catalog' }, before: text(before.catalogVersion), after: text(after.catalogVersion) }]),
    ...scoped({ kind: 'pool' }, poolChanges(before, after)),
    ...scoped({ kind: 'general' }, rulesChanges(before.general, after.general)),
    ...union(before.groups.map(({ slug }) => slug), after.groups.map(({ slug }) => slug)).flatMap((groupSlug) =>
      scoped({ kind: 'group', groupSlug }, groupChanges(before, after, groupSlug)),
    ),
    ...Object.keys(after.killers).flatMap((killerSlug) => scoped({ kind: 'killer', killerSlug }, killerChanges(before, after, killerSlug))),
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
    return ruleset && draftChanges(base, ruleset);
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
