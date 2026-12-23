import { describe, expect, it } from 'vitest';
import { parseSavedSelection, toSavedSelection } from '../src/lib/crafterStorage.js';

describe('remembered ruleset', () => {
  const published = {
    kind: 'public',
    orgSlug: 'org',
    orgName: 'Org',
    rulesetSlug: 'main',
    rulesetName: 'Main',
    versionTag: 'v1',
    latestVersionTag: 'v2',
  } as const;

  it('pins the version only when an older one was chosen', () => {
    expect(toSavedSelection({ ...published, isOutdated: true })).toEqual({
      kind: 'public', orgSlug: 'org', rulesetSlug: 'main', versionTag: 'v1',
    });
    expect(toSavedSelection({ ...published, versionTag: 'v2', isOutdated: false })).toEqual({
      kind: 'public', orgSlug: 'org', rulesetSlug: 'main',
    });
    expect(toSavedSelection({ kind: 'unrestricted' })).toBeNull();
  });

  it('reads back what it saved and ignores anything else', () => {
    for (const saved of [
      { kind: 'demo' },
      { kind: 'event', eventId: 'e1' },
      { kind: 'public', orgSlug: 'org', rulesetSlug: 'main', versionTag: 'v1' },
    ]) {
      expect(parseSavedSelection(JSON.parse(JSON.stringify(saved)))).toEqual(saved);
    }
    for (const invalid of [null, 'demo', {}, { kind: 'event' }, { kind: 'public', orgSlug: 'org' }, { kind: 'event', eventId: 3 }]) {
      expect(parseSavedSelection(invalid)).toBeNull();
    }
  });
});
