import { describe, expect, it } from 'vitest';
import { compileRuleset, createStarterWorkspace, projectPublicRuleset } from '@rbd/core';
import { parseSavedSelection, toSavedSelection } from '../src/lib/crafterStorage.js';
import { getOrganizerNotes, hasOrganizerNotes } from '../src/lib/organizerNotes.js';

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
    expect(toSavedSelection({ kind: 'unrestricted' })).toEqual({ kind: 'unrestricted' });
  });

  it('reads back what it saved and ignores anything else', () => {
    for (const saved of [
      { kind: 'unrestricted' },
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

describe('organizer notes', () => {
  const starter = createStarterWorkspace({ slug: 'notes', name: 'Notes' });
  const files = { 'manifest.yaml': starter['manifest.yaml']!, 'general.yaml': '{}\n' };
  const compile = (extra: Record<string, string>) => {
    const { ruleset, diagnostics } = compileRuleset({ ...files, ...extra });
    if (!ruleset) throw new Error(JSON.stringify(diagnostics));
    return ruleset;
  };
  const ruleset = compile({
    'general.yaml': 'notes: { en: "Be on time.", ja: "時間厳守。" }\n',
    'groups/assignment.yaml':
      'groups: [{ slug: fast, name: Fast }, { slug: slow, name: Slow }]\nassignments: { fast: [the_nurse], slow: [the_trapper] }\n',
    'groups/fast.yaml': 'notes: No early slugging.\n',
    'groups/slow.yaml': 'notes: Slow rules.\n',
    'killers/the_nurse.yaml': 'notes: Three blinks at most.\n',
  });

  it('lists the notes of a matchup, most specific first', () => {
    expect(getOrganizerNotes(ruleset, 'the_nurse', 'en').map(({ source, text }) => [source, text])).toEqual([
      ['killer', 'Three blinks at most.'],
      ['group', 'No early slugging.'],
      ['general', 'Be on time.'],
    ]);
    expect(getOrganizerNotes(ruleset, null, 'ja').map((note) => note.text)).toEqual(['時間厳守。']);
  });

  it('shows only what the organizer publishes', () => {
    const hidden = projectPublicRuleset(ruleset, { showGroups: false, showGeneralRules: false });
    expect(getOrganizerNotes(hidden, 'the_nurse', 'en').map((note) => note.source)).toEqual(['killer']);
    expect(getOrganizerNotes(hidden, 'the_trapper', 'en')).toEqual([]);
    expect(hasOrganizerNotes(hidden, 'en')).toBe(true);
  });

  it('shows the notes of a hotfix even when the general rules are hidden', () => {
    const { ruleset: fixed } = compileRuleset(files, { hotfix: { globalNotesOverride: 'Servers are down.' } });
    const hidden = projectPublicRuleset(fixed!, { showGeneralRules: false });
    expect(getOrganizerNotes(hidden, null, 'en').map((note) => note.text)).toEqual(['Servers are down.']);
  });

  it('is on unless the manifest turns it off', () => {
    expect(ruleset.visibility.showNotesInCrafter).toBe(true);
    const manifest = files['manifest.yaml'].replace('show_notes_in_crafter: true', 'show_notes_in_crafter: false');
    const off = compile({ 'manifest.yaml': manifest });
    expect(projectPublicRuleset(off).visibility.showNotesInCrafter).toBe(false);
  });
});
