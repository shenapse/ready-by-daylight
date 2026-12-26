import { beforeEach, describe, expect, it, vi } from 'vitest';
import { previewNavigation } from '../src/components/preview/context.js';
import { authorPlace, changeTarget, type PreviewSearch, ruleCardId } from '../src/lib/projectPreview.js';
import { foldKey, revealDone } from '../src/lib/reveal.js';
import { usePlaceScroll } from '../src/lib/usePlaceScroll.js';

// There is no DOM here, so the hook runs on just enough of React and of a page to follow a link to a card.

const hooks = vi.hoisted(() => {
  let cells: unknown[] = [];
  let at = 0;
  let effects: (() => void)[] = [];
  let stale = false;
  const cell = <T,>(first: () => T): { value: T } => (cells[at++] ??= { value: first() }) as { value: T };
  return {
    reset: () => void ([cells, stale] = [[], false]),
    /** Renders, and again for as long as that is asked for. Returns how often. */
    render(run: () => void): number {
      let times = 0;
      do {
        [at, effects, stale] = [0, [], false];
        run();
        for (const effect of effects) effect();
        times += 1;
      } while (stale);
      return times;
    },
    isStale: () => stale,
    useRef: (first: unknown) => cell(() => ({ current: first })).value,
    useReducer(reduce: (state: unknown) => unknown, first: unknown) {
      const state = cell(() => first);
      return [state.value, () => void ([state.value, stale] = [reduce(state.value), true])];
    },
    useLayoutEffect(effect: () => (() => void) | void, deps: unknown[]) {
      const kept = cell<{ deps?: unknown[]; clean?: (() => void) | void }>(() => ({})).value;
      if (kept.deps?.every((dep, index) => Object.is(dep, deps[index]))) return;
      effects.push(() => {
        kept.clean?.();
        [kept.deps, kept.clean] = [deps, effect()];
      });
    },
  };
});
vi.mock('react', async (original) => ({ ...(await original<object>()), useRef: hooks.useRef, useReducer: hooks.useReducer, useLayoutEffect: hooks.useLayoutEffect }));

const router = vi.hoisted(() => ({ latestLocation: { state: {} as object }, rendered: () => undefined as void, subscribe: (_type: string, listener: () => void) => ((router.rendered = listener), () => undefined) }));
vi.mock('@tanstack/react-router', () => ({ useRouter: () => router }));

const CARD = ruleCardId({ kind: 'general' }, 'survivor_perks');
const place: PreviewSearch = { tab: 'general', generalSection: 'survivor' };

const calls: string[] = [];
const heading = { focus: (options: object) => calls.push(`focus ${JSON.stringify(options)}`) };
const card = { scrollIntoView: () => calls.push('card'), querySelector: () => heading };
const root = {
  current: {
    getBoundingClientRect: () => ({ top: 0 }),
    scrollIntoView: () => calls.push('place'),
    querySelector: (selector: string) => (selector === `[data-fold="${CARD}"]` ? card : null),
  } as unknown as HTMLElement,
};

let memory: Map<string, unknown>;
const page = { scrollY: 0, innerHeight: 800, history: { state: { __TSR_index: 1 } }, scrollTo: () => calls.push('scrollTo'), addEventListener: () => undefined, removeEventListener: () => undefined };
const render = (search: PreviewSearch) => hooks.render(() => usePlaceScroll(root, search, memory));
/** Follows a link as the page does: the router has the new entry at once, and says when it is done. */
const open = (next: Partial<PreviewSearch>, wanted?: string) =>
  previewNavigation(
    (_next, { state = {} }) => {
      router.latestLocation = { state };
      page.history.state = { __TSR_index: page.history.state.__TSR_index + 1 };
    },
    () => undefined,
  ).open(next, wanted);

beforeEach(() => {
  hooks.reset();
  revealDone();
  calls.length = 0;
  memory = new Map();
  router.latestLocation = { state: {} };
  page.history.state = { __TSR_index: 1 };
  vi.stubGlobal('window', page);
  vi.stubGlobal('CSS', { escape: (value: string) => value });
  vi.stubGlobal('getComputedStyle', () => ({ scrollMarginTop: '0px' }));
});

describe('a link to a card', () => {
  it('unfolds it, scrolls to it and moves the keyboard there from another place', () => {
    render({ tab: 'changes' });
    calls.length = 0;
    open({ ...place, mode: undefined }, CARD);
    render(place);
    expect(memory.get(foldKey(CARD))).toBe(true);
    expect(calls).toEqual(['card', 'focus {"preventScroll":true}']);
    router.rendered();
    expect(hooks.isStale()).toBe(false);
  });

  it('does the same in the place that is open already, which nothing else renders again', () => {
    render(place);
    memory.set(foldKey(CARD), false);
    calls.length = 0;
    const target = changeTarget({ id: '', scope: { kind: 'general' }, subject: { kind: 'entry', category: 'survivor_perks', slug: 'lithe' }, before: { is: 'state', state: 'none' }, after: { is: 'state', state: 'banned' } }, {} as never)!;
    expect(authorPlace(target.search)).toBe(authorPlace(place));
    open(target.search, target.card);
    router.rendered();
    expect(hooks.isStale()).toBe(true);
    // The search is the same object: only the request differs.
    expect(render(place)).toBe(1);
    expect(memory.get(foldKey(CARD))).toBe(true);
    expect(calls).toEqual(['card', 'focus {"preventScroll":true}']);
    // Answered: moving on does not come back to it.
    calls.length = 0;
    page.scrollY = 300;
    router.rendered();
    page.scrollY = 0;
    expect(hooks.isStale()).toBe(false);
    expect(calls).toEqual([]);
  });

  it('leaves the page alone without a card to show', () => {
    render(place);
    calls.length = 0;
    open(place);
    router.rendered();
    expect(hooks.isStale()).toBe(false);
    expect(calls).toEqual([]);
  });
});
