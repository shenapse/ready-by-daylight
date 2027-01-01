import { type RefObject, useLayoutEffect, useReducer, useRef } from 'react';
import { useRouter } from '@tanstack/react-router';
import { foldKey, pendingReveal, revealDone } from './reveal';
import { authorPlace, placeParts, type PreviewSearch } from './projectPreview';

/**
 * What a move means for the scroll position:
 * - `return`: another place, or the author view again: where the author was in it, else its top.
 * - `part`: another part of the same page, which is as good as a place, but the page's head may stay in view.
 * - `start`: something else was looked up: its verdict comes first.
 * - `top`: the player view, which starts from its top.
 * - `stay`: a selection in place, such as the next killer, to be seen from the same spot.
 */
export type ScrollMove = 'return' | 'part' | 'start' | 'top' | 'stay';

interface Stop {
  search: PreviewSearch;
  /** The position in the history: a move that is not a replacement changes it. */
  entry: number | undefined;
}

export function scrollMove(from: Stop, to: Stop): ScrollMove {
  const [before, after] = [from.search, to.search];
  if (after.mode === 'player') return before.mode === 'player' ? 'stay' : 'top';
  if (before.mode === 'player' || (before.tab ?? 'overview') !== (after.tab ?? 'overview')) return 'return';
  if (authorPlace(before) === authorPlace(after)) return 'stay';
  if (from.entry !== to.entry) return 'return';
  if (after.tab === 'equipment') return 'start';
  return placeParts(before).section !== placeParts(after).section ? 'part' : 'stay';
}

const historyEntry = (): number | undefined => (window.history.state as { __TSR_index?: number } | null)?.__TSR_index;
const marginOf = (element: Element): number => parseFloat(getComputedStyle(element).scrollMarginTop) || 0;
/** Marks the top of what a page shows below its head. */
const PART_TOP = '[data-part-top]';

/**
 * Brings the author back to where they were in each place, and otherwise the editor into view.
 * A link can ask for one card instead. The router leaves the page alone for the moves of the editor, but scrolls to the very top after Back and Forward.
 */
export function usePlaceScroll(root: RefObject<HTMLElement | null>, search: PreviewSearch, memory: Map<string, unknown>): void {
  const router = useRouter({ warn: false });
  const player = search.mode === 'player';
  const place = authorPlace(search);
  /** The card that the way here asked for. It is unfolded before the place renders, so that the page has its full height. */
  const revealed = player ? null : pendingReveal(router?.latestLocation.state, place);
  if (revealed !== null) memory.set(foldKey(revealed), true);
  /** Counts the links to a card of the place that is open already: nothing else renders it again. */
  const [again, ask] = useReducer((count: number) => count + 1, 0);
  const answered = useRef(again);
  const last = useRef<Stop | null>(null);
  const latest = useRef({ place, player, memory, revealed });
  latest.current = { place, player, memory, revealed };
  /** Back or Forward was pressed, and the browser may have moved the old page already. */
  const travelling = useRef(false);
  /** Where the last move left the page, until the router has had its say. */
  const settled = useRef<number | null>(null);

  const arrive = useRef(() => {
    const element = root.current;
    if (!element) return;
    const { place, player, memory, revealed } = latest.current;
    if (revealed !== null) {
      revealDone();
      const card = element.querySelector(`[data-fold="${CSS.escape(revealed)}"]`);
      // This once, it matters more than where the author was in the place.
      if (card) {
        card.scrollIntoView({ block: 'start' });
        // The link is gone, or was in a dialog: the keyboard goes on from the card.
        card.querySelector<HTMLElement>('button, summary')?.focus({ preventScroll: true });
        return;
      }
    }
    const { top } = element.getBoundingClientRect();
    const margin = marginOf(element);
    const kept = player ? undefined : (memory.get(`scroll:${place}`) as number | undefined);
    // Measured from the editor, as what stands above it may have changed.
    if (kept !== undefined && kept >= -margin) window.scrollTo({ top: window.scrollY + top + kept });
    else if (top < margin || top > window.innerHeight / 4) element.scrollIntoView({ block: 'start' });
  });

  useLayoutEffect(() => {
    const from = last.current;
    const to = { search, entry: historyEntry() };
    last.current = to;
    if (!from) {
      // The page left the editor for something else of its own, and now comes back to it.
      if (!player && memory.has(`scroll:${place}`)) {
        arrive.current();
        settled.current = window.scrollY;
      }
      return;
    }
    const move = scrollMove(from, to);
    if (latest.current.revealed !== null || move === 'return' || move === 'top' || (move === 'part' && memory.has(`scroll:${place}`))) arrive.current();
    else if (move !== 'stay') {
      const start = root.current?.querySelector(PART_TOP);
      if (start && start.getBoundingClientRect().top < marginOf(start)) start.scrollIntoView({ block: 'start' });
    }
    // The router has had its say before it asks `again`.
    if (answered.current === again) settled.current = window.scrollY;
    answered.current = again;
  }, [search, place, memory, root, again]);

  // After the effect above, so that a place is recorded as it was brought into view.
  useLayoutEffect(() => {
    if (player) return;
    const record = () => {
      if (!travelling.current && root.current) memory.set(`scroll:${place}`, -root.current.getBoundingClientRect().top);
    };
    record();
    window.addEventListener('scroll', record, { passive: true });
    return () => window.removeEventListener('scroll', record);
  }, [player, place, memory, root]);

  useLayoutEffect(() => {
    // The router listens first, and may have rendered the other place by now.
    const onPop = () => {
      travelling.current = historyEntry() !== last.current?.entry;
    };
    // The person stayed after all, asked about input that would be lost: go on recording.
    const onInput = () => {
      travelling.current = false;
    };
    const inputs = ['pointerdown', 'wheel', 'keydown', 'touchstart'] as const;
    window.addEventListener('popstate', onPop);
    for (const type of inputs) window.addEventListener(type, onInput, { passive: true });
    const unsubscribe = router?.subscribe('onRendered', () => {
      // Its own subscription is older than this one, so the page has been sent to the top already.
      if (settled.current !== null && settled.current !== window.scrollY) window.scrollTo({ top: settled.current });
      settled.current = null;
      if (last.current) last.current = { ...last.current, entry: historyEntry() };
      travelling.current = false;
      const { place, player } = latest.current;
      if (!player && pendingReveal(router.latestLocation.state, place) !== null) ask();
    });
    return () => {
      window.removeEventListener('popstate', onPop);
      for (const type of inputs) window.removeEventListener(type, onInput);
      unsubscribe?.();
    };
  }, [router]);
}
