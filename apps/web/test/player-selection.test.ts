import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Module = typeof import('../src/lib/crafterStorage.js');

const pub = (rulesetSlug: string, versionTag?: string) => ({ kind: 'public' as const, orgSlug: 'org', rulesetSlug, ...(versionTag && { versionTag }) });

function createStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
}

describe('the ruleset of the player view', () => {
  let localStorage: ReturnType<typeof createStorage>;
  let selection: Module;

  /** A new tab, or with the `sessionStorage` of an open one, a reload. */
  const openTab = async (sessionStorage = createStorage()) => {
    vi.stubGlobal('window', { localStorage, sessionStorage });
    vi.resetModules();
    selection = await import('../src/lib/crafterStorage.js');
    return sessionStorage;
  };

  beforeEach(async () => {
    localStorage = createStorage();
    await openTab();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('starts with nothing chosen, which is not the same as choosing no rules', async () => {
    expect(selection.loadSelection()).toBeNull();
    selection.chooseSelection({ kind: 'unrestricted' });
    await openTab();
    expect(selection.loadSelection()).toEqual({ kind: 'unrestricted' });
  });

  it('keeps a choice after a reload and in new tabs', async () => {
    selection.chooseSelection(pub('a', 'v1'));
    const tab = await openTab();
    expect(selection.loadSelection()).toEqual(pub('a', 'v1'));
    await openTab(tab);
    expect(selection.loadSelection()).toEqual(pub('a', 'v1'));
  });

  it('keeps what a link opened in its tab only', async () => {
    selection.chooseSelection(pub('a'));
    const tab = createStorage();
    await openTab(tab);
    selection.visitSelection(pub('linked'));
    expect(selection.loadSelection()).toEqual(pub('linked'));
    await openTab(tab);
    expect(selection.loadSelection()).toEqual(pub('linked'));
    await openTab();
    expect(selection.loadSelection()).toEqual(pub('a'));
  });

  it('lets a choice replace what a link opened', () => {
    selection.visitSelection(pub('linked'));
    selection.chooseSelection(pub('b'));
    expect(selection.loadSelection()).toEqual(pub('b'));
  });

  it('does not change in one tab when another tab chooses', async () => {
    selection.chooseSelection(pub('a'));
    const first = await openTab();
    selection.chooseSelection(pub('a'));
    await openTab();
    selection.chooseSelection(pub('b'));
    await openTab(first);
    expect(selection.loadSelection()).toEqual(pub('a'));
  });

  it('forgets only the ruleset that is gone', () => {
    selection.chooseSelection(pub('a'));
    selection.visitSelection(pub('linked'));
    selection.forgetSelection(pub('other'));
    expect(selection.loadSelection()).toEqual(pub('linked'));
    selection.forgetSelection(pub('linked'));
    expect(selection.loadSelection()).toEqual(pub('a'));
    selection.forgetSelection(pub('a', 'v1'));
    expect(selection.loadSelection()).toEqual(pub('a'));
    selection.forgetSelection(pub('a'));
    expect(selection.loadSelection()).toBeNull();
  });

  it('returns to the previous one when the chosen one turns out to be gone', () => {
    selection.chooseSelection(pub('a'));
    selection.chooseSelection(pub('gone'));
    selection.forgetSelection(pub('gone'));
    expect(selection.loadSelection()).toEqual(pub('a'));
    // Also when it was chosen twice.
    selection.chooseSelection(pub('gone'));
    selection.chooseSelection(pub('gone'));
    selection.forgetSelection(pub('gone'));
    expect(selection.loadSelection()).toBeNull();
  });

  it('works without storage until the page is reloaded', async () => {
    const blocked = { get localStorage(): never { throw new Error('blocked'); }, get sessionStorage(): never { throw new Error('blocked'); } };
    vi.stubGlobal('window', blocked);
    selection.chooseSelection(pub('a'));
    expect(selection.loadSelection()).toEqual(pub('a'));
    selection.visitSelection(pub('linked'));
    expect(selection.loadSelection()).toEqual(pub('linked'));
  });
});
