import { useEffect, useRef } from 'react';
import { createBrowserHistory, type RouterHistory } from '@tanstack/react-router';

// Back closes the open dialog instead of leaving the page below it. For that, an open dialog has an entry
// of its own in the history: the page again, with a level. The router never learns about these entries. It
// would take them for moves, and so scroll the page or ask about input that would be lost.

/** In the state of an entry: how many dialogs were open below and including it. */
const LEVEL = 'rbdDialog';
type EntryState = Record<string, unknown> | null;

const levelOf = (state: EntryState): number => Number(state?.[LEVEL] ?? 0);
const indexOf = (state: unknown): number => (state as { __TSR_index?: number } | null)?.__TSR_index ?? 0;
function withLevel(state: EntryState, level: number): EntryState {
  if (!state) return level > 0 ? { [LEVEL]: level } : state;
  const { [LEVEL]: _, ...rest } = state;
  return level > 0 ? { ...rest, [LEVEL]: level } : rest;
}

export interface DialogHistory {
  /** For the router. */
  history: RouterHistory;
  /** `close` is called for Back. The returned function says that the dialog has closed, however that came about. */
  open: (close: () => void) => () => void;
  /** The page that Back leads to, or `undefined` where this visit does not know it, such as after a reload. */
  previousPath: () => string | undefined;
}

export function createDialogHistory(win: Window & typeof globalThis): DialogHistory {
  const native = {
    push: win.history.pushState.bind(win.history),
    replace: win.history.replaceState.bind(win.history),
  };
  /** The dialogs on display, the topmost last. */
  const dialogs: { close: () => void }[] = [];
  const look = () => ({ state: win.history.state as EntryState, href: win.location.href });
  /** The entry that the browser is at. */
  let here = look();
  /** Undoing a Back that answered a question. */
  let returning = false;
  /** Leaving the entries of closed dialogs, from this scroll position. */
  let tidying: { steps: number; left: number; top: number } | null = null;
  /** Undoing that, because the page moved on meanwhile. */
  let catchingUp = false;
  /** The page of every entry seen, by the router's index. */
  const paths = new Map<number, string>();
  const isFramed = win.parent !== undefined && win.parent !== win;

  function read() {
    const entry = look();
    paths.set(indexOf(entry.state), win.location.pathname);
    return entry;
  }

  // A dialog that closes by itself leaves its entry: going back takes time, and the page may be moving on
  // already. The next dialog uses the entry again, the next page takes its place, and Back passes over it.
  win.history.pushState = (state: EntryState, title, url) => {
    const write = levelOf(here.state) > 0 ? native.replace : native.push;
    write(withLevel(state, 0), title, url);
    here = read();
    if (dialogs.length > 0) win.setTimeout(arm);
  };
  win.history.replaceState = (state: EntryState, title, url) => {
    native.replace(withLevel(state, levelOf(here.state)), title, url);
    here = read();
  };

  // On `win` before the router, so that it can be kept from hearing about these entries.
  win.addEventListener('popstate', onPop, { capture: true });
  const history = createBrowserHistory({ window: win });
  here = read();
  // A dialog may stay open after Back, for example to ask first. Browsers skip entries added without a gesture.
  for (const type of ['pointerdown', 'keydown'] as const) win.addEventListener(type, arm, { capture: true, passive: true });

  /** Gives every open dialog its entry. */
  function arm(): void {
    if (dialogs.length <= levelOf(here.state)) return;
    // While the router asks whether to leave, the browser is at the other page: an entry there would cut off the way back.
    if (indexOf(here.state) !== indexOf(history.location.state)) return;
    if (!here.state) native.replace(history.location.state, '', here.href);
    here = read();
    while (levelOf(here.state) < dialogs.length) {
      native.push(withLevel(here.state, levelOf(here.state) + 1), '', here.href);
      here = read();
    }
  }

  /**
   * Back passes over the entry of a closed dialog, but on the first page of a tab there is nothing to pass on to,
   * and the press would do nothing. So there, the entry is left at once. Not in a frame, whose history is also
   * that of the page around it.
   */
  function tidy(): void {
    const steps = levelOf(here.state) - dialogs.length;
    if (steps <= 0 || tidying || catchingUp || returning || isFramed) return;
    if (indexOf(here.state) !== 0 || indexOf(history.location.state) !== 0) return;
    tidying = { steps, left: win.scrollX, top: win.scrollY };
    win.history.go(-steps);
  }

  function onPop(event: PopStateEvent): void {
    const from = here;
    here = read();
    if (catchingUp) {
      catchingUp = false;
      event.stopImmediatePropagation();
      return;
    }
    if (tidying) {
      const { steps, left, top } = tidying;
      tidying = null;
      event.stopImmediatePropagation();
      if (indexOf(from.state) !== indexOf(here.state)) {
        // Another page took the place of the entry before the browser got here.
        catchingUp = true;
        win.history.go(steps);
        return;
      }
      if (from.href !== here.href || from.state?.key !== here.state?.key) {
        native.replace(withLevel(from.state, levelOf(here.state)), '', from.href);
        here = read();
      }
      // The browser goes to where the page was when the dialog opened.
      win.scrollTo(left, top);
      arm();
      return;
    }
    if (returning) {
      returning = false;
      event.stopImmediatePropagation();
      dialogs.at(-1)?.close();
      return;
    }
    const [before, after, routed] = [indexOf(from.state), indexOf(here.state), indexOf(history.location.state)];
    if (before !== after) {
      // Back once more while asked whether to leave means no.
      if (dialogs.length > 0 && before !== routed && after !== routed) {
        event.stopImmediatePropagation();
        returning = true;
        win.history.go(before - after);
      }
      return;
    }
    const [level, target] = [levelOf(from.state), levelOf(here.state)];
    // Without a state, it is a link to a place in the page.
    if (level === target || !here.state) return;

    event.stopImmediatePropagation();
    // The address may have changed meanwhile, such as by a filter: the page is still the same.
    if (from.href !== here.href || from.state?.key !== here.state.key) {
      native.replace(withLevel(from.state, target), '', from.href);
      here = read();
    }
    if (target > level) {
      if (dialogs.length < target) win.history.forward();
    } else if (dialogs.length > target) {
      dialogs.at(-1)?.close();
      win.setTimeout(arm);
    } else {
      win.history.back();
    }
  }

  return {
    history,
    open(close) {
      const dialog = { close };
      dialogs.push(dialog);
      arm();
      return () => {
        const at = dialogs.indexOf(dialog);
        if (at >= 0) dialogs.splice(at, 1);
        win.setTimeout(tidy);
      };
    },
    previousPath: () => paths.get(indexOf(here.state) - 1),
  };
}

/** Without a document, as in tests, there is nothing to go back in. */
export const dialogHistory = typeof document === 'undefined' ? null : createDialogHistory(window);

/** While `isOpen`, the browser's Back button closes this instead of leaving the page. */
export function useBackCloses(isOpen: boolean, onClose: () => void): void {
  const latest = useRef(onClose);
  latest.current = onClose;
  useEffect(() => (isOpen ? dialogHistory?.open(() => latest.current()) : undefined), [isOpen]);
}
