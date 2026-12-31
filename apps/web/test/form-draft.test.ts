import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearProjectFormDrafts,
  type CreateDraft,
  createTarget,
  FORM_DRAFT_TTL_MS,
  formDraftKey,
  linkBase,
  loadCreateDraft,
  loadModesDraft,
  loadSettingsDraft,
  loadSourceDraft,
  modesTarget,
  settingsTarget,
  sourceTarget,
  storeFormDraft,
} from '../src/lib/formDraft.js';
import type { GitHubLink } from '../src/lib/types.js';
import { memoryStorage } from './memory-storage.js';

const source = { repository: '7:2', branch: 'next', directory: 'balancing' };
const draft: CreateDraft = { name: 'Season 2', slug: 'season-2', template: 'github', base: '', source, left: true };
const link = { id: 'l1', syncMode: 'push', publishMode: 'manual' } as GitHubLink;

describe('the input kept for the project forms', () => {
  let storage: Storage;
  beforeEach(() => {
    storage = memoryStorage();
    vi.stubGlobal('window', { localStorage: storage });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('comes back to the same account and owner until it is discarded', () => {
    storeFormDraft('u1', createTarget('night-league'), draft);
    expect(loadCreateDraft('u1', 'night-league')).toEqual(draft);
    expect(loadCreateDraft('u1', 'night-league')).toEqual(draft);
    expect(loadCreateDraft('u1', undefined)).toBeNull();
    expect(loadCreateDraft('u1', 'other')).toBeNull();
    expect(loadCreateDraft('u2', 'night-league')).toBeNull();
    storeFormDraft('u1', createTarget('night-league'), null);
    expect(storage.length).toBe(0);
  });

  it('keeps nothing without an account', () => {
    storeFormDraft('', createTarget(undefined), draft);
    expect(storage.length).toBe(0);
  });

  it('expires, whichever form is opened next', () => {
    vi.useFakeTimers({ now: 1_000_000 });
    storage.setItem('rbd:other', 'stays');
    storeFormDraft('u1', createTarget(undefined), draft);
    vi.setSystemTime(1_000_000 + FORM_DRAFT_TTL_MS);
    expect(loadCreateDraft('u1', undefined)).toEqual(draft);
    vi.setSystemTime(1_000_001 + FORM_DRAFT_TTL_MS);
    expect(loadSettingsDraft('u2', 'p1')).toBeNull();
    expect(storage.length).toBe(1);
    expect(storage.getItem('rbd:other')).toBe('stays');
  });

  it('keeps the forms of a project apart and forgets them with it', () => {
    storeFormDraft('u1', settingsTarget('p1'), { name: 'New', copyOrg: 'night', copySlug: 's1' });
    storeFormDraft('u1', settingsTarget('p2'), { name: null, copyOrg: '', copySlug: 's2' });
    storeFormDraft('u1', sourceTarget('p1'), { base: '', source, modes: null });
    storeFormDraft('u1', modesTarget('p1'), { base: linkBase(link), modes: { syncMode: 'manual', publishMode: 'manual' } });
    expect(loadSettingsDraft('u1', 'p1')).toEqual({ name: 'New', copyOrg: 'night', copySlug: 's1' });
    clearProjectFormDrafts('u1', 'p1');
    expect(storage.length).toBe(1);
    expect(loadSettingsDraft('u1', 'p2')).toEqual({ name: null, copyOrg: '', copySlug: 's2' });
  });

  it('drops input for a link that has changed since', () => {
    const modes = { syncMode: 'push', publishMode: 'release' };
    const state = { link, canAutoPublish: true };
    storeFormDraft('u1', sourceTarget('p1'), { base: linkBase(link), source, modes });
    storeFormDraft('u1', modesTarget('p1'), { base: linkBase(link), modes });
    expect(loadSourceDraft('u1', 'p1', state)).toEqual({ source, modes });
    expect(loadModesDraft('u1', 'p1', state)).toEqual(modes);
    // A sync changes the link too, but nothing that the input depends on.
    expect(loadModesDraft('u1', 'p1', { ...state, link: { ...link, updatedAt: 9, lastSyncedSha: 'abc' } })).toEqual(modes);
    for (const changed of [null, { ...link, id: 'l2' }, { ...link, syncMode: 'manual' as const }]) {
      expect(loadSourceDraft('u1', 'p1', { ...state, link: changed })).toBeNull();
      expect(loadModesDraft('u1', 'p1', { ...state, link: changed })).toBeNull();
    }
    // Publishing automatically is no longer offered.
    expect(loadSourceDraft('u1', 'p1', { link, canAutoPublish: false })).toEqual({ source, modes: null });
    expect(loadModesDraft('u1', 'p1', { link, canAutoPublish: false })).toBeNull();
  });

  it('ignores broken input and refused storage', () => {
    const key = formDraftKey('u1', createTarget(undefined));
    for (const broken of ['{', '[]', '{"v":2}', JSON.stringify({ v: 1, savedAt: Date.now(), value: 'x' })]) {
      storage.setItem(key, broken);
      expect(loadCreateDraft('u1', undefined)).toBeNull();
    }
    storeFormDraft('u1', createTarget(undefined), { name: 1, slug: 2, template: 'other', source: { branch: 'main' } });
    expect(loadCreateDraft('u1', undefined)).toEqual({ name: '', slug: null, template: null, base: '', source: null, left: false });
    vi.stubGlobal('window', {});
    expect(() => storeFormDraft('u1', createTarget(undefined), draft)).not.toThrow();
    expect(loadCreateDraft('u1', undefined)).toBeNull();
  });
});
