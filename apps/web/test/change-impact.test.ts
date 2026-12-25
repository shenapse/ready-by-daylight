import { describe, expect, it } from 'vitest';
import { type BalancingFileMap, diffCompiledRulesets, mutateEntityRule, mutatePoolEntries, mutateReason } from '@rbd/core';
import { editImpact, summarizeImpact } from '../src/lib/changeImpact.js';
import { DEMO_EXAMPLE } from '../src/lib/demoSandbox.js';
import { compileDraft } from '../src/lib/projectDraft.js';
import { sampleTrial, TRIAL_PROJECT } from '../src/lib/trial.js';

const base = (await sampleTrial('My League')).draft.base;
const ban = (files: BalancingFileMap) =>
  mutateEntityRule(files, { scope: { kind: 'general' }, category: 'survivor_perks', action: 'ban', slugs: [DEMO_EXAMPLE.bannedPerk] });
const playableIn = (files: BalancingFileMap) =>
  Object.entries(rules(files).killers).flatMap(([slug, killer]) => (killer.status === 'allowed' ? [slug] : []));
const rules = (files: BalancingFileMap) => compileDraft(TRIAL_PROJECT, files).ruleset!;
const summary = (from: BalancingFileMap, to: BalancingFileMap) => summarizeImpact(diffCompiledRulesets(rules(from), rules(to)), rules(from), rules(to));

describe('impact of an edit', () => {
  it('counts only playable killers, and keeps the others apart', () => {
    const after = ban(base);
    const { matchups, unavailable } = summary(base, after);
    const playable = playableIn(base);
    expect(matchups.length).toBeGreaterThan(0);
    expect(unavailable.length).toBeGreaterThan(0);
    expect(matchups.every((slug) => playable.includes(slug))).toBe(true);
    expect(unavailable.some((slug) => playable.includes(slug))).toBe(false);
    expect(editImpact(TRIAL_PROJECT, base, after)).toEqual({ kind: 'matchups', matchups: matchups.length, banned: 0, unbanned: 0 });
  });

  it('tells a reason from a rule', () => {
    const banned = ban(base);
    const reasoned = mutateReason(banned, {
      scope: { kind: 'general' },
      entry: { kind: 'entry', category: 'survivor_perks', slug: DEMO_EXAMPLE.bannedPerk },
      reason: 'Too strong',
    });
    expect(editImpact(TRIAL_PROJECT, banned, reasoned)).toEqual({ kind: 'explanation' });
  });

  it('counts a killer that is banned or unbanned itself, in this step only', () => {
    const slug = playableIn(base)[0]!;
    const without = mutatePoolEntries(base, { add: { disabledKillers: [slug] } });
    expect(editImpact(TRIAL_PROJECT, base, without)).toMatchObject({ kind: 'matchups', banned: 1, unbanned: 0 });
    expect(editImpact(TRIAL_PROJECT, without, base)).toMatchObject({ kind: 'matchups', banned: 0, unbanned: 1 });
    expect(editImpact(TRIAL_PROJECT, without, without)).toEqual({ kind: 'none' });
  });

  it('says so when errors leave nothing to compare', () => {
    expect(editImpact(TRIAL_PROJECT, base, { ...base, 'general.yaml': 'survivor: [' })).toEqual({ kind: 'unknown' });
  });
});
