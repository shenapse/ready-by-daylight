import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDialogHistory, type DialogHistory } from '../src/lib/dialogHistory.js';

// The real history of the router, on a browser window of which only the session history is there.

interface Entry {
  state: unknown;
  url: string;
}

/** A browser that has been to `/organizer`, or was opened there. */
function createWindow() {
  const target = new EventTarget();
  const entries: Entry[] = [{ state: null, url: '/organizer' }];
  let at = 0;
  const url = () => new URL(entries[at]!.url, 'https://rbd.test');
  const win = Object.assign(target, {
    setTimeout,
    scrollX: 0,
    scrollY: 0,
    scrollTo: (left: number, top: number) => Object.assign(win, { scrollX: left, scrollY: top }),
    location: {
      get href() {
        return url().href;
      },
      get pathname() {
        return url().pathname;
      },
      get search() {
        return url().search;
      },
      get hash() {
        return url().hash;
      },
    },
    history: {
      get state() {
        return entries[at]!.state;
      },
      get length() {
        return entries.length;
      },
      pushState(state: unknown, _: string, to: string) {
        entries.splice(at + 1, Infinity, { state: structuredClone(state), url: to });
        at += 1;
      },
      replaceState(state: unknown, _: string, to?: string) {
        entries[at] = { state: structuredClone(state), url: to ?? entries[at]!.url };
      },
      go(delta: number) {
        setTimeout(() => {
          if (!entries[at + delta]) return;
          at += delta;
          // As browsers do, to where the page was when the entry was left.
          win.scrollTo(0, 0);
          target.dispatchEvent(Object.assign(new Event('popstate'), { state: entries[at]!.state }));
        });
      },
      back: () => win.history.go(-1),
      forward: () => win.history.go(1),
    },
  });
  return { win, path: () => url().pathname + url().search, urls: () => entries.map((entry) => entry.url.replace('https://rbd.test', '')) };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

let page: ReturnType<typeof createWindow>;
let dialogs: DialogHistory;
/** The moves that the router heard of. */
let moves: string[];

const press = async (direction: 'back' | 'forward' = 'back') => {
  page.win.history[direction]();
  await settled();
};
const go = async (path: string, how: 'push' | 'replace' = 'push') => {
  dialogs.history[how](path);
  await settled();
};
/** A dialog as a component has it: closing it for whatever reason takes it away. */
function openDialog({ stays = false } = {}) {
  const dialog = { open: true, asked: 0, close: () => {} };
  const closed = dialogs.open(() => {
    dialog.asked += 1;
    if (!stays) dialog.close();
  });
  dialog.close = () => {
    dialog.open = false;
    closed();
  };
  return dialog;
}

beforeEach(async () => {
  // The router asks its blockers only where there is a document.
  vi.stubGlobal('document', {});
  page = createWindow();
  dialogs = createDialogHistory(page.win as never);
  await go('/');
  moves = [];
  dialogs.history.subscribe(({ location, action }) => moves.push(`${action.type} ${location.href}`));
});
afterEach(() => vi.unstubAllGlobals());

describe('the Back button with a dialog', () => {
  it('closes the picker and stays in the Crafter, instead of returning to the authoring page', async () => {
    const picker = openDialog();
    await press();
    expect(picker.open).toBe(false);
    expect(page.path()).toBe('/');
    // Nothing for the router to do: no scrolling, no question about input.
    expect(moves).toEqual([]);

    await press();
    expect(page.path()).toBe('/organizer');
    expect(moves).toEqual(['BACK /organizer']);
  });

  it('needs one press to leave after the dialog was closed on the page', async () => {
    openDialog().close();
    openDialog().close();
    await press();
    expect(page.path()).toBe('/organizer');
    expect(moves).toEqual(['BACK /organizer']);
  });

  it('closes one dialog at a time', async () => {
    const [below, above] = [openDialog(), openDialog()];
    await press();
    expect([below.open, above.open]).toEqual([true, false]);
    await press();
    expect(below.open).toBe(false);
    expect(page.path()).toBe('/');
  });

  it('closes the dialog below after the one above was closed on the page', async () => {
    const [below, above] = [openDialog(), openDialog()];
    above.close();
    await press();
    expect(below.open).toBe(false);
    expect(page.path()).toBe('/');
  });

  it('asks again when the dialog stays open', async () => {
    const dialog = openDialog({ stays: true });
    await press();
    await press();
    expect(dialog.asked).toBe(2);
    expect(page.path()).toBe('/');
  });

  it('leaves no entry between the pages when the dialog leads to another one', async () => {
    const dialog = openDialog();
    dialogs.history.push('/watch/list');
    dialog.close();
    await settled();
    expect(page.urls().slice(1)).toEqual(['/', '/watch/list']);
    await press();
    expect(page.path()).toBe('/');
    expect(moves).toEqual(['PUSH /watch/list', 'BACK /']);
  });

  it('keeps an address that changed while the dialog was open', async () => {
    openDialog();
    await go('/?ruleset=league/main', 'replace');
    await press();
    expect(page.path()).toBe('/?ruleset=league/main');
    await press('forward');
    expect(page.path()).toBe('/?ruleset=league/main');
    expect(moves).toEqual(['REPLACE /?ruleset=league/main']);
  });
});

describe('a question about input that would be lost', () => {
  let question: ReturnType<typeof openDialog> | undefined;
  let answer: (leave: boolean) => void;
  beforeEach(() => {
    question = undefined;
    dialogs.history.block({
      blockerFn: () =>
        new Promise<boolean>((resolve) => {
          const asked = openDialog();
          question = asked;
          const { close } = asked;
          answer = (leave) => {
            close();
            resolve(!leave);
          };
          asked.close = () => answer(false);
        }),
    });
  });

  it('does not come up for closing a dialog', async () => {
    const picker = openDialog();
    await press();
    expect(picker.open).toBe(false);
    expect(question).toBeUndefined();
  });

  it('can keep the person on the page, or let them leave', async () => {
    await press();
    expect(question?.open).toBe(true);
    answer(false);
    await settled();
    expect(page.path()).toBe('/');

    await press();
    answer(true);
    await settled();
    expect(page.path()).toBe('/organizer');
    expect(moves.at(-1)).toBe('BACK /organizer');
  });

  it('is answered with no by going back again, also for a link', async () => {
    dialogs.history.push('/rules', undefined, { ignoreBlocker: true });
    await settled();
    await press();
    expect(question?.open).toBe(true);
    await press();
    expect(question?.open).toBe(false);
    expect(page.path()).toBe('/rules');

    dialogs.history.push('/watch');
    await settled();
    expect(question?.open).toBe(true);
    await press();
    expect(question?.open).toBe(false);
    expect(page.path()).toBe('/rules');
  });
});

describe('the first page of a tab', () => {
  const level = () => (page.win.history.state as Record<string, unknown> | null)?.rbdDialog;
  beforeEach(() => {
    page = createWindow();
    dialogs = createDialogHistory(page.win as never);
    moves = [];
    dialogs.history.subscribe(({ location, action }) => moves.push(`${action.type} ${location.href}`));
  });

  it('has no entry left over after a dialog was closed on the page, so that Back is not wasted', async () => {
    const dialog = openDialog();
    expect(level()).toBe(1);
    page.win.scrollTo(0, 300);
    dialog.close();
    await settled();
    expect(level()).toBeUndefined();
    expect(page.win.scrollY).toBe(300);
    expect(moves).toEqual([]);
  });

  it('closes a dialog with Back as elsewhere', async () => {
    const dialog = openDialog();
    await press();
    expect([dialog.open, level()]).toEqual([false, undefined]);
  });

  it('keeps an address that changed while the dialog was open', async () => {
    const dialog = openDialog();
    await go('/organizer?view=league', 'replace');
    dialog.close();
    await settled();
    expect(page.path()).toBe('/organizer?view=league');
    expect(level()).toBeUndefined();
  });

  it('keeps the dialog below, and one that opens at the same time', async () => {
    const [below, above] = [openDialog(), openDialog()];
    above.close();
    await settled();
    expect([below.open, level()]).toEqual([true, 1]);
    below.close();
    // The entry is being left when the next dialog opens.
    await new Promise((resolve) => setTimeout(resolve));
    const next = openDialog();
    await settled();
    expect([next.open, level()]).toEqual([true, 1]);
    await press();
    expect([next.open, level()]).toEqual([false, undefined]);
  });

  it('does not hold up a page that the dialog leads to', async () => {
    for (const wait of [false, true]) {
      const before = page.path();
      const dialog = openDialog();
      dialog.close();
      if (wait) await new Promise((resolve) => setTimeout(resolve));
      dialogs.history.push('/rules');
      await settled();
      expect(page.path()).toBe('/rules');
      expect(dialogs.history.location.pathname).toBe('/rules');
      await press();
      expect(page.path()).toBe(before);
    }
  });

  it('leaves the history of a page around it alone', async () => {
    page = createWindow();
    dialogs = createDialogHistory(Object.assign(page.win, { parent: {} }) as never);
    openDialog().close();
    await settled();
    expect(level()).toBe(1);
  });
});

describe('the page before', () => {
  it('is the one that Back leads to, whatever was open in between', async () => {
    expect(dialogs.previousPath()).toBe('/organizer');
    const dialog = openDialog();
    expect(dialogs.previousPath()).toBe('/organizer');
    dialog.close();
    await go('/watch/list?tab=builds');
    await go('/rules');
    expect(dialogs.previousPath()).toBe('/watch/list');
    await press();
    expect(dialogs.previousPath()).toBe('/');
    await go('/watch', 'replace');
    expect(dialogs.previousPath()).toBe('/');
  });

  it('is unknown on the first page, and after a reload', async () => {
    const reloaded = createDialogHistory(page.win as never);
    expect(reloaded.previousPath()).toBeUndefined();
    await press();
    expect(dialogs.previousPath()).toBeUndefined();
  });
});
