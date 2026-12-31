import { type EntityCategory, getCatalog } from '@rbd/catalog';
import {
  type DisabledKiller,
  type HotfixCategory,
  type HotfixChange,
  hotfixKey,
  type HotfixRuling,
  MAX_HOTFIX_RULINGS,
  type NormalOverview,
  type NormalUse,
  type RuleStatus,
} from '@rbd/core';
import type { HotfixManagement } from './types';

/** What a temporary ruling can be about. Killers can only be disabled. */
export type HotfixSubject = HotfixCategory | 'killers';

export const HOTFIX_SUBJECTS: Record<HotfixSubject, { category: EntityCategory; role?: 'killer' | 'survivor' }> = {
  survivor_perks: { category: 'perk', role: 'survivor' },
  killer_perks: { category: 'perk', role: 'killer' },
  survivor_items: { category: 'item' },
  survivor_item_addons: { category: 'item_addon' },
  killer_power_addons: { category: 'power_addon' },
  survivor_offerings: { category: 'offering', role: 'survivor' },
  killer_offerings: { category: 'offering', role: 'killer' },
  maps: { category: 'map' },
  killers: { category: 'killer' },
};

/** Temporary rulings being prepared: one verdict for several entities. */
export interface HotfixDraft {
  subject: HotfixSubject;
  slugs: string[];
  verdict: HotfixRuling['verdict'];
  /** `null`: against every killer. */
  killers: string[] | null;
  reason: string;
  /** Keys of the rulings for single killers that stay in force next to one for every killer. */
  keep: string[];
}

export const EMPTY_HOTFIX_DRAFT: HotfixDraft = { subject: 'survivor_perks', slugs: [], verdict: 'banned', killers: null, reason: '', keep: [] };

export const isHotfixDraftEmpty = ({ slugs, reason }: HotfixDraft): boolean => slugs.length === 0 && reason.trim() === '';

/** A power add-on belongs to one killer, so there is no choice of killers for it. */
export const hasKillerScope = (subject: HotfixSubject): boolean => subject !== 'killers' && subject !== 'killer_power_addons';

const scopeOf = ({ subject, killers }: HotfixDraft): string[] | null => (hasKillerScope(subject) ? killers : null);

/** Whether the draft says enough to be saved. */
export const isHotfixDraftComplete = (draft: HotfixDraft): boolean => draft.slugs.length > 0 && scopeOf(draft)?.length !== 0;

/** How many single rulings a draft stands for: a killer more is one more for each of its entries. */
export const hotfixDraftSize = (draft: HotfixDraft): number => draft.slugs.length * (scopeOf(draft)?.length ?? 1);

// ---------------------------------------------------------------------------
// Several edits, saved together
// ---------------------------------------------------------------------------

/** Everything edited since the last save. Entries in force go by `hotfixKey`, `killerKey` or `NOTES_KEY`. */
export interface HotfixEdits {
  withdraw: string[];
  /** The reasons being edited, with the one that each started from. */
  reasons: Record<string, { text: string; was: string }>;
  /** Finished drafts that wait for the save. A later one goes before an earlier one. */
  added: HotfixDraft[];
  /** The one in the form. Saved too when it is complete, after the others. */
  draft: HotfixDraft;
}

export const EMPTY_HOTFIX_EDITS: HotfixEdits = { withdraw: [], reasons: {}, added: [], draft: EMPTY_HOTFIX_DRAFT };

export const killerKey = (killer: string): string => `killers|${killer}`;
export const NOTES_KEY = 'notes';

/** Opening a reason without writing anything is no edit, whatever became of the reason meanwhile. */
const isWritten = ({ text, was }: HotfixEdits['reasons'][string]): boolean => !isSameReason(text, was);

/** Reasons are saved without spaces around them, but older ones may still have some. */
const isSameReason = (a: string, b: string): boolean => a.trim() === b.trim();

/** Whether leaving would lose something. */
export const hasHotfixEdits = ({ withdraw, reasons, added, draft }: HotfixEdits): boolean =>
  withdraw.length > 0 || added.length > 0 || !isHotfixDraftEmpty(draft) || Object.values(reasons).some(isWritten);

/** An empty form for the next ruling of the same kind. */
export const nextHotfixDraft = ({ subject }: HotfixDraft): HotfixDraft => ({ ...EMPTY_HOTFIX_DRAFT, subject });

type InForce = Pick<HotfixManagement, 'rulings' | 'disabledKillers' | 'notes'>;

/** The reasons of all entries in force, by key. */
const reasonsInForce = ({ rulings, disabledKillers, notes }: InForce): Map<string, string> =>
  new Map([
    ...rulings.map((ruling) => [hotfixKey(ruling), ruling.reason ?? ''] as const),
    ...disabledKillers.map(({ killer, reason }) => [killerKey(killer), reason ?? ''] as const),
    ...(notes ? [[NOTES_KEY, notes.reason ?? ''] as const] : []),
  ]);

/**
 * The edits that still apply to what is in force: someone else may have withdrawn an entry meanwhile. A reason
 * that is open but not written on follows the current one.
 */
export function currentHotfixEdits(edits: HotfixEdits, state: InForce): HotfixEdits {
  const current = reasonsInForce(state);
  return {
    ...edits,
    withdraw: edits.withdraw.filter((key) => current.has(key)),
    reasons: Object.fromEntries(
      Object.entries(edits.reasons).flatMap(([key, edit]) => {
        const now = current.get(key);
        if (now === undefined) return [];
        return [[key, isWritten(edit) ? edit : { text: now, was: now }]];
      }),
    ),
  };
}

/** An entry in force whose reason can be edited. */
export interface ReasonEntry {
  key: string;
  reason?: string;
}

/** Whether somebody wrote on one of the reasons. */
export const hasWrittenReason = ({ reasons }: HotfixEdits, entries: readonly ReasonEntry[]): boolean =>
  entries.some(({ key }) => reasons[key] !== undefined && isWritten(reasons[key]));

/** Gives all entries the same new reason. What somebody else wrote meanwhile is only replaced on request. */
export function writeReason(edits: HotfixEdits, entries: readonly ReasonEntry[], text: string): HotfixEdits {
  const reasons = { ...edits.reasons };
  for (const { key, reason } of entries) reasons[key] = { text, was: reasons[key]?.was ?? reason ?? '' };
  return { ...edits, reasons };
}

/** Leaves the reasons as they are in force. */
export function dropReasons(edits: HotfixEdits, entries: readonly ReasonEntry[]): HotfixEdits {
  const dropped = new Set(entries.map(({ key }) => key));
  return { ...edits, reasons: Object.fromEntries(Object.entries(edits.reasons).filter(([key]) => !dropped.has(key))) };
}

/** Lets the written reasons replace what somebody else wrote meanwhile. */
export function overwriteReasons(edits: HotfixEdits, entries: readonly ReasonEntry[]): HotfixEdits {
  const reasons = { ...edits.reasons };
  for (const { key, reason } of entries) if (reasons[key]) reasons[key] = { ...reasons[key], was: reason ?? '' };
  return { ...edits, reasons };
}

/** An entry as it will be, and whether that is only prepared. */
export type Planned<T> = T & { pending: boolean };

/** What one draft does to everything in force and prepared before it. */
export interface HotfixStep {
  /** What the draft meets: the entries in force without those to be withdrawn, and those of earlier drafts. */
  rulings: Planned<HotfixRuling>[];
  disabledKillers: Planned<DisabledKiller>[];
  /** For a draft for every killer: the rulings for single killers on its entries, which stay only if they are kept. */
  locals: Planned<HotfixRuling>[];
  /** Those of `locals` that go. */
  withdrawn: Planned<HotfixRuling>[];
  /** How many of its rulings change nothing, because they hold already. */
  unchanged: number;
  /** How many of its rulings a later draft replaces, so that they are never in force. */
  superseded: number;
}

export interface HotfixPlan {
  /** One request with all edits. `null` while there is nothing to save, or something in the way. */
  change: HotfixChange | null;
  /** How many entries differ after the save. */
  count: number;
  /** One for each added draft, and the last one for the form. */
  steps: HotfixStep[];
  /** Keys of written reasons whose entry got another reason from someone else meanwhile. They block the save. */
  conflicts: string[];
  /** Set when the drafts hold more rulings than one save may, which blocks it as well. */
  tooMany?: number;
}

interface Entry {
  verdict?: HotfixRuling['verdict'];
  reason?: string;
}

/** What the edits lead to, worked out in their order, so that what is shown, counted and sent is the same. */
export function planHotfix(edits: HotfixEdits, state: InForce): HotfixPlan {
  const withdrawnKeys = new Set(edits.withdraw);
  const current = reasonsInForce(state);
  const conflicts: string[] = [];
  /** The reason of an entry in force after the edits of reasons. */
  const reasonOf = (key: string): string | undefined => {
    const [edit, now] = [edits.reasons[key], current.get(key) ?? ''];
    if (!edit || !isWritten(edit) || isSameReason(edit.text, now)) return now || undefined;
    if (!isSameReason(edit.was, now)) {
      conflicts.push(key);
      return now || undefined;
    }
    return edit.text.trim() || undefined;
  };
  const planned = <T extends DisabledKiller | HotfixRuling>(entry: T, key: string): Planned<T> => {
    const { reason: _, ...rest } = entry;
    const reason = reasonOf(key);
    return { ...rest, ...(reason && { reason }), pending: false } as Planned<T>;
  };
  const rulings = new Map<string, Planned<HotfixRuling>>();
  for (const { category, slug, killer, verdict } of state.rulings) {
    const ruling = { category, slug, ...(killer !== undefined && { killer }), verdict };
    const key = hotfixKey(ruling);
    if (!withdrawnKeys.has(key)) rulings.set(key, planned<HotfixRuling>(ruling, key));
  }
  const killers = new Map<string, Planned<DisabledKiller>>();
  for (const { killer } of state.disabledKillers) {
    if (!withdrawnKeys.has(killerKey(killer))) killers.set(killer, planned<DisabledKiller>({ killer }, killerKey(killer)));
  }
  const notesReason = state.notes && !withdrawnKeys.has(NOTES_KEY) ? reasonOf(NOTES_KEY) : undefined;

  const drafts = [...edits.added, edits.draft];
  const size = drafts.reduce((sum, draft) => sum + hotfixDraftSize(draft), 0);
  // Checked before anything is multiplied: every entry for every chosen killer can be a lot.
  if (size > MAX_HOTFIX_RULINGS) {
    const step: HotfixStep = { rulings: [...rulings.values()], disabledKillers: [...killers.values()], locals: [], withdrawn: [], unchanged: 0, superseded: 0 };
    return { change: null, count: 0, steps: drafts.map(() => step), conflicts, tooMany: size };
  }

  /** The draft that last changed an entry, by `hotfixKey` or `killerKey`. */
  const changedBy = new Map<string, number>();
  const steps = drafts.map((draft, index): HotfixStep & { changed: string[] } => {
    const { subject, slugs, verdict, keep } = draft;
    const scope = scopeOf(draft);
    const reason = draft.reason.trim() || undefined;
    const step = { rulings: [...rulings.values()], disabledKillers: [...killers.values()], locals: [], withdrawn: [], unchanged: 0, superseded: 0 };
    const changed: string[] = [];
    let unchanged = 0;
    const isSame = (old: Entry | undefined, next: Entry) => old !== undefined && old.verdict === next.verdict && old.reason === next.reason;
    const mark = (key: string) => {
      changed.push(key);
      changedBy.set(key, index);
    };
    if (!isHotfixDraftComplete(draft)) return { ...step, changed };
    if (subject === 'killers') {
      for (const killer of slugs) {
        const old = killers.get(killer);
        const next = { killer, ...((reason ?? old?.reason) && { reason: reason ?? old?.reason }) };
        if (isSame(old, next)) unchanged += 1;
        else {
          killers.set(killer, { ...next, pending: true });
          mark(killerKey(killer));
        }
      }
      return { ...step, unchanged, changed };
    }
    const chosen = new Set(slugs);
    const locals = scope === null ? step.rulings.filter(({ category, slug, killer }) => killer !== undefined && category === subject && chosen.has(slug)) : [];
    const withdrawn = locals.filter((ruling) => !keep.includes(hotfixKey(ruling)));
    for (const ruling of withdrawn) {
      rulings.delete(hotfixKey(ruling));
      changedBy.set(hotfixKey(ruling), index);
    }
    for (const slug of slugs) {
      for (const killer of scope ?? [undefined]) {
        const target = { category: subject, slug, ...(killer !== undefined && { killer }) };
        const key = hotfixKey(target);
        const old = rulings.get(key);
        // As in `changeHotfix`: without a new reason, the same verdict keeps the one it has.
        const kept = reason ?? (old?.verdict === verdict ? old.reason : undefined);
        const next = { ...target, verdict, ...(kept && { reason: kept }) };
        if (isSame(old, next)) unchanged += 1;
        else {
          rulings.set(key, { ...next, pending: true });
          mark(key);
        }
      }
    }
    return { ...step, locals, withdrawn, unchanged, changed };
  });

  const lists = {
    ...rulingChanges(state.rulings, rulings),
    restoreKillers: state.disabledKillers.map(({ killer }) => killer).filter((killer) => !killers.has(killer)),
    disableKillers: [...killers.values()].flatMap(({ killer, reason }) =>
      state.disabledKillers.some((entry) => entry.killer === killer) ? [] : [{ killer, ...(reason && { reason }) }],
    ),
    killerReasons: state.disabledKillers.flatMap(({ killer, reason }) => {
      const next = killers.get(killer);
      return !next || next.reason === (reason || undefined) ? [] : [{ killer, reason: next.reason ?? null }];
    }),
  };
  const withdrawsNotes = state.notes !== null && withdrawnKeys.has(NOTES_KEY);
  const editsNotes = state.notes !== null && !withdrawsNotes && notesReason !== (state.notes.reason || undefined);
  const count =
    lists.withdraw.length +
    lists.reasons.length +
    lists.apply.reduce((sum, { killers: against }) => sum + (against?.length ?? 1), 0) +
    lists.restoreKillers.length +
    lists.disableKillers.length +
    lists.killerReasons.length +
    Number(withdrawsNotes || editsNotes);
  const change: HotfixChange = {
    ...Object.fromEntries(Object.entries(lists).filter(([, list]) => list.length > 0)),
    ...(withdrawsNotes && { withdrawNotes: true as const }),
    ...(editsNotes && { notesReason: notesReason ?? null }),
  };
  return {
    change: count > 0 && conflicts.length === 0 && rulings.size <= MAX_HOTFIX_RULINGS ? change : null,
    count,
    steps: steps.map(({ changed, ...step }, index) => ({ ...step, superseded: changed.filter((key) => changedBy.get(key) !== index).length })),
    conflicts,
    ...(rulings.size > MAX_HOTFIX_RULINGS && { tooMany: rulings.size }),
  };
}

/** The smallest edit that turns the rulings in force into the planned ones. */
function rulingChanges(before: readonly HotfixRuling[], after: ReadonlyMap<string, HotfixRuling>) {
  const inForce = new Map(before.map((ruling) => [hotfixKey(ruling), ruling]));
  const target = ({ category, slug, killer }: HotfixRuling) => ({ category, slug, ...(killer !== undefined && { killer }) });
  const withdraw = before.filter((ruling) => !after.has(hotfixKey(ruling))).map(target);
  const reasons: NonNullable<HotfixChange['reasons']> = [];
  const apply = new Map<string, NonNullable<HotfixChange['apply']>[number]>();
  for (const [key, ruling] of after) {
    const { category, slug, killer, verdict, reason } = ruling;
    const old = inForce.get(key);
    if (old?.verdict === verdict) {
      if ((old.reason || undefined) !== reason) reasons.push({ ...target(ruling), reason: reason ?? null });
      continue;
    }
    const group = JSON.stringify([category, slug, verdict, reason, killer === undefined]);
    const application = apply.get(group);
    if (application) {
      application.killers!.push(killer!);
      continue;
    }
    // A ruling for every killer withdraws the ones for single killers in force, except those named here.
    const keepKillers =
      killer === undefined
        ? before.flatMap((local) => (local.killer !== undefined && local.category === category && local.slug === slug && after.has(hotfixKey(local)) ? [local.killer] : []))
        : [];
    apply.set(group, {
      category,
      slug,
      verdict,
      ...(killer !== undefined && { killers: [killer] }),
      ...(reason && { reason }),
      ...(keepKillers.length > 0 && { keepKillers }),
    });
  }
  return { withdraw, reasons, apply: [...apply.values()] };
}

/**
 * What is left after a save: what the save did not hold, because it was not complete yet or was entered
 * while the save was running.
 */
export const afterHotfixSave = (now: HotfixEdits, saved: HotfixEdits): HotfixEdits => ({
  withdraw: now.withdraw.filter((key) => !saved.withdraw.includes(key)),
  reasons: Object.fromEntries(Object.entries(now.reasons).filter(([key, { text }]) => saved.reasons[key]?.text !== text)),
  added: now.added.filter((draft) => !saved.added.includes(draft)),
  draft: now.draft === saved.draft && isHotfixDraftComplete(now.draft) ? nextHotfixDraft(now.draft) : now.draft,
});

/** How many prepared rulings a withdrawal of everything in force leaves waiting: it does not save them. */
export const waitingDrafts = ({ added, draft }: HotfixEdits): number => added.length + Number(!isHotfixDraftEmpty(draft));

// ---------------------------------------------------------------------------
// What a new ruling starts from
// ---------------------------------------------------------------------------

const includes = (list: string[] | true | undefined, killer: string): boolean => list === true || (list?.includes(killer) ?? false);

/** What the files say for one killer, whether or not they let it play. */
function normalAgainst({ banned, outOfPool, away }: NormalUse, killer: string, isAway: boolean): RuleStatus {
  const lists = isAway ? (away ?? {}) : { banned, outOfPool };
  return includes(lists.banned, killer) ? 'banned' : includes(lists.outOfPool, killer) ? 'out_of_pool' : 'allowed';
}

/** Builds without an opponent follow the general rules. Maps, power add-ons and killers have none. */
const hasBaseline = (subject: HotfixSubject): boolean => hasKillerScope(subject) && subject !== 'maps';

export interface NormalResult {
  /** `none`: no killer is chosen, or none can be played, so that there is nobody to tell it for. */
  status: RuleStatus | 'mixed' | 'none';
  /** For `mixed`: the chosen killers for whom it is banned. `true`: all that can be played. */
  bannedFor?: string[] | true;
  /** For `mixed` and every killer: what holds for builds without an opponent. */
  baseline?: RuleStatus;
}

/**
 * What the files say about an entry for the chosen killers, `null` for everyone: every killer that the files
 * let play, and builds without an opponent.
 */
export function normallyFor(normal: NormalOverview, subject: HotfixSubject, slug: string, killers: string[] | null): NormalResult {
  const use = normal[subject]?.[slug] ?? {};
  const isAway = (killer: string) => normal.killers?.[killer] !== undefined;
  const owner = subject === 'killer_power_addons' ? getCatalog().powerAddons[slug]?.killerSlug : undefined;
  const chosen = owner === undefined ? killers : [owner];
  if (chosen !== null) {
    const statuses = chosen.map((killer) => (normal.killers?.[killer]?.unknown ? 'out_of_pool' : normalAgainst(use, killer, isAway(killer))));
    const status = new Set(statuses).size > 1 ? 'mixed' : (statuses[0] ?? 'none');
    return { status, ...(status === 'mixed' && { bannedFor: chosen.filter((_, index) => statuses[index] === 'banned') }) };
  }
  const { banned, outOfPool } = use;
  const everyone: RuleStatus | 'mixed' = banned === true ? 'banned' : outOfPool === true ? 'out_of_pool' : banned || outOfPool ? 'mixed' : 'allowed';
  const baseline = hasBaseline(subject) ? (use.baseline ?? 'allowed') : undefined;
  if (subject !== 'killers' && Object.keys(getCatalog().killers).every(isAway)) return { status: baseline ?? 'none' };
  if (everyone !== 'mixed' && (baseline === undefined || baseline === everyone)) return { status: everyone };
  return { status: 'mixed', ...(banned && { bannedFor: banned }), ...(baseline && { baseline }) };
}

/** Whether the killer cannot be played now, so that a ruling for it alone would wait. */
export const isKillerAway = (killer: string, { normal, disabledKillers }: { normal: NormalOverview; disabledKillers: readonly DisabledKiller[] }): boolean =>
  normal.killers?.[killer] !== undefined || disabledKillers.some((entry) => entry.killer === killer);
