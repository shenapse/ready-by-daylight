import type { HistoryState } from '@tanstack/react-router';
import { authorPlace, type PreviewSearch } from './projectPreview';

// A link to one card of another place, which may be folded there. The request travels with the entry of the
// history that the link makes: a move that the author calls off leaves no entry, so nothing comes of it.

/** Where the editor keeps whether a card is open. */
export const foldKey = (card: string): string => `fold:${card}`;

interface RevealState {
  reveal?: string;
}

interface Reveal {
  token: string;
  card: string;
  place: string;
}

let asked = 0;
/** The last request that has not been answered. Another one replaces it. */
let waiting: Reveal | null = null;

/** Asks for a card of the place that is about to be opened. What it returns belongs in the state of that move. */
export function askReveal(card: string, to: PreviewSearch): HistoryState {
  asked += 1;
  // Entries of the history outlast a reload, after which counting starts over.
  const token = `${Date.now()}-${asked}`;
  waiting = { token, card, place: authorPlace(to) };
  const state: RevealState & HistoryState = { reveal: token };
  return state;
}

/** The card that the move to this place asked for. */
export const pendingReveal = (state: object | undefined, place: string): string | null =>
  waiting && (state as RevealState | undefined)?.reveal === waiting.token && waiting.place === place ? waiting.card : null;

/** The card has been shown: coming back to the same entry of the history returns to where the author was. */
export function revealDone(): void {
  waiting = null;
}
