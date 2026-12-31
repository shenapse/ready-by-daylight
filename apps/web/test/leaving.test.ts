import type { MouseEvent, ReactElement, ReactNode } from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AddDialog } from '../src/components/preview/edit/AddPicker.js';
import { createPendingInputs, type PendingInputs } from '../src/components/preview/edit/pending.js';
import { useReturnClick, useReturnTo } from '../src/lib/useReturn.js';
import { usePageParams } from '../src/lib/usePageParams.js';
import { useConfirmedClose, useUnsavedInput } from '../src/lib/useUnsavedInput.js';

// How pages, dialogs and forms are left. The hooks run once, as on the first display.

interface Blocker {
  disabled: boolean;
  shouldBlockFn: (move: { current: object; next: object }) => Promise<boolean>;
  enableBeforeUnload: () => boolean;
}
const mocks = vi.hoisted(() => ({
  calls: [] as unknown[],
  previousPath: undefined as string | undefined,
  answer: true,
  asked: 0,
  blocker: null as unknown,
  guard: (() => null) as () => string[] | null,
  dialog: null as unknown as { onClose: () => void; keepOpen: boolean; footer: ReactElement<{ children: ReactNode[] }> },
  editing: undefined as { pending: PendingInputs } | undefined,
  chosen: undefined as string[] | undefined,
}));
vi.mock('react', async (original) => {
  const react = await original<typeof import('react')>();
  return {
    ...react,
    useEffect: (run: () => void) => void run(),
    // The choice in the picker, which is its only list, as if it had been clicked together.
    useState: (first: unknown) => (Array.isArray(first) && mocks.chosen ? [mocks.chosen, () => undefined] : react.useState(first)),
  };
});
vi.mock('../src/lib/dialogHistory', () => ({ dialogHistory: { previousPath: () => mocks.previousPath } }));
vi.mock('@tanstack/react-router', () => ({
  useRouter: () => ({
    buildLocation: ({ to, params }: { to: string; params?: Record<string, string> }) => ({ pathname: to.replace(/\$(\w+)/g, (_, name) => params![name]!) }),
    history: { back: () => mocks.calls.push('back') },
    navigate: (to: unknown) => mocks.calls.push(to),
  }),
  useNavigate: () => (to: unknown) => mocks.calls.push(to),
  useSearch: () => ({ tab: 'publish', edit: 1 }),
  useBlocker: (options: unknown) => (mocks.blocker = options),
}));
vi.mock('../src/i18n', async (original) => ({ ...(await original<object>()), useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('../src/lib/signOut', () => ({ useSignOutGuard: (guard: () => string[] | null) => (mocks.guard = guard) }));
const confirm = async () => {
  mocks.asked += 1;
  return mocks.answer;
};
vi.mock('../src/components/ConfirmDialog', () => ({ useConfirm: () => confirm, EffectList: () => null }));
vi.mock('../src/components/Dialog', () => ({
  Dialog: (props: typeof mocks.dialog) => {
    mocks.dialog = props;
    return null;
  },
}));
vi.mock('../src/components/preview/context', () => ({
  usePreview: () => ({ editing: mocks.editing, killerName: String, nameOf: (_: string, slug: string) => slug, gameLocale: 'en' }),
}));
vi.mock('../src/lib/previewDisplay', () => ({ usePreviewDisplay: () => ({ style: 'names' }) }));

function run<T>(hook: () => T): T {
  let result: T;
  renderToStaticMarkup(
    createElement(() => {
      result = hook();
      return null;
    }),
  );
  return result!;
}
const settled = () => new Promise((resolve) => setTimeout(resolve));

beforeEach(() => {
  Object.assign(mocks, { calls: [], previousPath: undefined, answer: true, asked: 0, blocker: null, editing: undefined, chosen: undefined });
});

describe('leaving a page that is done with', () => {
  const list = { to: '/watch/$listId', params: { listId: 'one' }, search: {} } as const;

  it('goes back to the list for whoever came from there, which keeps its tab and filter', () => {
    mocks.previousPath = '/watch/one';
    run(useReturnTo)(list);
    expect(mocks.calls).toEqual(['back']);
  });

  it('puts the list in the place of the page for everyone else', () => {
    for (const path of [undefined, '/watch/two', '/']) {
      mocks.previousPath = path;
      run(useReturnTo)(list);
    }
    expect(mocks.calls).toEqual(Array(3).fill({ ...list, replace: true }));
  });

  it('works the same for links, except for those opened in a new tab', () => {
    const click = (keys: object = {}) => {
      const event = { button: 0, currentTarget: { pathname: '/watch/one' }, preventDefault: vi.fn(), ...keys };
      run(useReturnClick)(event as unknown as MouseEvent<HTMLAnchorElement>);
      return event.preventDefault.mock.calls.length > 0;
    };
    expect(click()).toBe(false);
    mocks.previousPath = '/watch/one';
    expect([click({ ctrlKey: true }), click({ metaKey: true }), click({ button: 1 })]).toEqual([false, false, false]);
    expect(mocks.calls).toEqual([]);
    expect(click()).toBe(true);
    expect(mocks.calls).toEqual(['back']);
  });
});

it('keeps an open tab in the address, without an entry in the history', () => {
  const [params, change] = run(usePageParams);
  expect(params.tab).toBe('publish');
  change({ tab: 'settings' });
  const [move] = mocks.calls as [{ search: (previous: object) => object }];
  expect(move).toMatchObject({ to: '.', replace: true, resetScroll: false });
  expect(move.search({ tab: 'publish', edit: 1 })).toEqual({ tab: 'settings', edit: 1 });
});

describe('input that would be lost', () => {
  const blocker = () => mocks.blocker as Blocker;
  const at = (pathname: string, search = {}) => ({ pathname, search });

  it('holds up nothing while there is none', () => {
    run(() => useUnsavedInput({ label: null }));
    expect(blocker().disabled).toBe(true);
    expect(blocker().enableBeforeUnload()).toBe(false);
    expect(mocks.guard()).toBeNull();
  });

  it('is asked about before another page, a reload and a logout', async () => {
    run(() => useUnsavedInput({ label: 'Names' }));
    expect(await blocker().shouldBlockFn({ current: at('/a'), next: at('/b') })).toBe(false);
    mocks.answer = false;
    expect(await blocker().shouldBlockFn({ current: at('/a'), next: at('/b') })).toBe(true);
    expect(mocks.asked).toBe(2);
    expect(blocker().enableBeforeUnload()).toBe(true);
    expect(mocks.guard()).toEqual(['Names']);
  });

  it('is asked about on the same page only when its part of the page goes', async () => {
    mocks.answer = false;
    run(() => useUnsavedInput({ label: 'Names', parts: ['tab'] }));
    expect(await blocker().shouldBlockFn({ current: at('/a', { tab: 'x' }), next: at('/a', { tab: 'x', other: 1 }) })).toBe(false);
    expect(mocks.asked).toBe(0);
    expect(await blocker().shouldBlockFn({ current: at('/a', { tab: 'x' }), next: at('/a') })).toBe(true);
  });

  it('may leave the site once it has been kept', () => {
    run(() => useUnsavedInput({ label: 'Request', isLeaving: () => true }));
    expect(blocker().enableBeforeUnload()).toBe(false);
  });

  it('closes a dialog only after a yes', async () => {
    const onClose = vi.fn();
    run(() => useConfirmedClose(false, onClose))();
    expect([onClose.mock.calls.length, mocks.asked]).toEqual([1, 0]);
    mocks.answer = false;
    run(() => useConfirmedClose(true, onClose))();
    await settled();
    expect([onClose.mock.calls.length, mocks.asked]).toEqual([1, 1]);
    mocks.answer = true;
    run(() => useConfirmedClose(true, onClose))();
    await settled();
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe('the picker of the editor', () => {
  const open = (initial: string[], chosen: string[]) => {
    mocks.chosen = chosen;
    mocks.editing = { pending: createPendingInputs(confirm, String) };
    const onClose = vi.fn();
    renderToStaticMarkup(createElement(AddDialog, { label: 'Add', category: 'survivor_perks' as never, slugs: ['a', 'b'], initial, onAdd: () => undefined, onClose }));
    return onClose;
  };

  /** The button that cancels, below the dialog. */
  const cancel = () => (mocks.dialog.footer.props.children.flat() as ReactElement<{ onClick?: () => void; children: string }>[]).find((child) => child && child.props.children === 'common.cancel')!.props.onClick!();

  it('closes at once without a change, also with the same choice in another order', async () => {
    for (const [initial, chosen] of [[[], []], [['a', 'b'], ['b', 'a']]] as [string[], string[]][]) {
      const onClose = open(initial, chosen);
      expect(mocks.dialog.keepOpen).toBe(false);
      mocks.dialog.onClose();
      await settled();
      expect([onClose.mock.calls.length, mocks.asked]).toEqual([1, 0]);
    }
  });

  it('asks before a changed choice is lost, for Back and Esc as for the button', async () => {
    for (const [initial, chosen] of [[[], ['a']], [['a'], []], [['a'], ['b']]] as [string[], string[]][]) {
      for (const close of [() => mocks.dialog.onClose(), cancel]) {
        mocks.asked = 0;
        const onClose = open(initial, chosen);
        expect(mocks.dialog.keepOpen).toBe(true);
        mocks.answer = false;
        close();
        await settled();
        expect([onClose.mock.calls.length, mocks.asked]).toEqual([0, 1]);
        mocks.answer = true;
        close();
        await settled();
        expect([onClose.mock.calls.length, mocks.asked]).toEqual([1, 2]);
      }
    }
  });
});
