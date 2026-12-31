import { useCallback, useEffect, useMemo, useState } from 'react';
import type { BuildLoadout, BuildSlotRef } from '@rbd/core';
import { getBuildSide, matchesSlotRef, normalizeBuild, type Roster } from './buildState';
import {
  getPlayer,
  getRuleKillerSlug,
  getSlotSlug,
  getSurvivors,
  KILLER_CHARACTER_SLOT,
  listLoadoutSlots,
  type PlayerRef,
} from './loadout';

/** What the Build Crafter edits. The rules and how it is shown are settings of the page, not part of it. */
export interface EditedBuild {
  build: BuildLoadout;
  title: string;
  /** Players that the build's mode does not show. */
  roster: Roster;
}

/** Kept in memory only. States share what did not change between them. */
export interface BuildHistory {
  /** The latest last. */
  past: readonly EditedBuild[];
  present: EditedBuild;
  /** What Redo brings back, the next first. */
  future: readonly EditedBuild[];
  /** The text being typed: more of it belongs to the last step. */
  typing: string | null;
}

export const HISTORY_LIMIT = 50;

export const startHistory = (present: EditedBuild): BuildHistory => ({ past: [], present, future: [], typing: null });

/** An empty name is no name. */
const buildKey = (build: BuildLoadout): string =>
  JSON.stringify(normalizeBuild(build), (_, value: unknown) => (value === '' ? undefined : value));

const isSame = (a: EditedBuild, b: EditedBuild): boolean =>
  a.title === b.title && (a.build === b.build || buildKey(a.build) === buildKey(b.build));

/**
 * Makes one step of an edit, whatever it changes. An edit that changes nothing one could see makes none.
 * `typing` names a text field: what is typed there without a break is one step.
 */
export function recordEdit(history: BuildHistory, change: Partial<EditedBuild>, typing: string | null = null): BuildHistory {
  const { past, present } = history;
  const next = { ...present, ...change };
  if (isSame(present, next)) return { ...history, present: next };
  if (typing === null || typing !== history.typing) {
    return { past: [...past, present].slice(-HISTORY_LIMIT), present: next, future: [], typing };
  }
  // Typed back to what it was: there is nothing left to undo.
  const isBack = past.length > 0 && isSame(past.at(-1)!, next);
  return isBack
    ? { past: past.slice(0, -1), present: next, future: [], typing: null }
    : { past, present: next, future: [], typing };
}

export function undoStep(history: BuildHistory): BuildHistory {
  const { past, present, future } = history;
  const previous = past.at(-1);
  return previous
    ? { past: past.slice(0, -1), present: previous, future: [present, ...future], typing: null }
    : history;
}

export function redoStep(history: BuildHistory): BuildHistory {
  const { past, present, future } = history;
  const [next, ...rest] = future;
  return next ? { past: [...past, present], present: next, future: rest, typing: null } : history;
}

/** The slots whose content differs, without those of players that only one of the builds has. */
function listChangedSlots(from: BuildLoadout, to: BuildLoadout): BuildSlotRef[] {
  const players: PlayerRef[] = [
    { role: 'killer' },
    ...getSurvivors(to).map((_, survivorIndex) => ({ role: 'survivor' as const, survivorIndex })),
  ];
  const changed = players
    .filter((player) => getPlayer(from, player) && getPlayer(to, player))
    .flatMap(listLoadoutSlots)
    .filter((slot) => getSlotSlug(from, slot) !== getSlotSlug(to, slot));
  return getRuleKillerSlug(from) === getRuleKillerSlug(to) ? changed : [KILLER_CHARACTER_SLOT, ...changed];
}

/**
 * Which slot an open picker shows after Undo or Redo: one that has changed, the active one if it did.
 * Null when the picker has to close, because the build has no such slot any more.
 */
export function slotAfterStep(from: BuildLoadout, to: BuildLoadout, activeSlot: BuildSlotRef): BuildSlotRef | null {
  if (getBuildSide(from) !== getBuildSide(to)) return null;
  const changed = listChangedSlots(from, to);
  // Add-ons come and go with the item or killer, so that is the slot to show.
  const main = changed.filter(
    (slot) =>
      slot.slotType !== 'addon' ||
      !changed.some(
        (other) =>
          other.role === slot.role &&
          other.survivorIndex === slot.survivorIndex &&
          (other.slotType === 'item' || other.slotType === 'character'),
      ),
  );
  const shown = main.find((slot) => matchesSlotRef(slot, activeSlot)) ?? main[0];
  if (shown) return shown;
  return activeSlot.slotType === 'character' || getPlayer(to, activeSlot) ? activeSlot : null;
}

/** The build being edited, with the steps that led to it. */
export function useBuildHistory(load: () => EditedBuild) {
  const [history, setHistory] = useState(() => startHistory(load()));

  // Coming back to a field later is another step.
  useEffect(() => {
    const endTyping = () => setHistory((h) => (h.typing === null ? h : { ...h, typing: null }));
    document.addEventListener('focusout', endTyping);
    return () => document.removeEventListener('focusout', endTyping);
  }, []);

  const edit = useCallback(
    (change: (current: EditedBuild) => Partial<EditedBuild>, typing?: string) =>
      setHistory((h) => recordEdit(h, change(h.present), typing)),
    [],
  );
  /** Changes the build on behalf of the page and not the person: nothing to undo. */
  const adjust = useCallback(
    (change: (build: BuildLoadout) => BuildLoadout) =>
      setHistory((h) => {
        const build = change(h.present.build);
        return build === h.present.build ? h : { ...h, present: { ...h.present, build } };
      }),
    [],
  );
  /** Another build takes over the page. */
  const restart = useCallback((next: EditedBuild) => setHistory(startHistory(next)), []);
  const undo = useCallback(() => setHistory(undoStep), []);
  const redo = useCallback(() => setHistory(redoStep), []);

  return useMemo(
    () => ({
      ...history.present,
      /** What Undo and Redo lead to, if anything. */
      previous: history.past.at(-1) ?? null,
      next: history.future[0] ?? null,
      edit,
      adjust,
      restart,
      undo,
      redo,
    }),
    [history, edit, adjust, restart, undo, redo],
  );
}
