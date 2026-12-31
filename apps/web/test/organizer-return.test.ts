import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearOrganizerReturn,
  EMPTY_ORG_REQUEST,
  ORGANIZER_RETURN_KEY,
  type OrganizerReturn,
  storeOrganizerReturn,
  takeOrganizerReturn,
} from '../src/lib/organizerReturn.js';

const value: OrganizerReturn = {
  view: '__register__',
  form: { ...EMPTY_ORG_REQUEST, proposedSlug: 'my-league', applicantNotes: 'Notes' },
  guildId: '123456789012345678',
  recheck: null,
};

describe('the organizer input kept during a Discord check', () => {
  const items = new Map<string, string>();
  beforeEach(() => {
    items.clear();
    vi.stubGlobal('window', {
      sessionStorage: {
        getItem: (key: string) => items.get(key) ?? null,
        setItem: (key: string, text: string) => void items.set(key, text),
        removeItem: (key: string) => void items.delete(key),
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('comes back once', () => {
    storeOrganizerReturn('u1', value);
    expect(takeOrganizerReturn('u1')).toEqual(value);
    expect(takeOrganizerReturn('u1')).toBeNull();
  });

  it('keeps the evidence of a representative re-check', () => {
    const recheck = { ...value, view: 'my-org', recheck: { evidence: 'Proof' } };
    storeOrganizerReturn('u1', recheck);
    expect(takeOrganizerReturn('u1')).toEqual(recheck);
  });

  it('is never shown to another account', () => {
    storeOrganizerReturn('u1', value);
    expect(takeOrganizerReturn('u2')).toBeNull();
    expect(items.size).toBe(0);
  });

  it('ignores cleared, broken and refused storage', () => {
    storeOrganizerReturn('u1', value);
    clearOrganizerReturn();
    expect(takeOrganizerReturn('u1')).toBeNull();
    items.set(ORGANIZER_RETURN_KEY, '{');
    expect(takeOrganizerReturn('u1')).toBeNull();
    vi.stubGlobal('window', {});
    expect(() => storeOrganizerReturn('u1', value)).not.toThrow();
    expect(takeOrganizerReturn('u1')).toBeNull();
  });
});
