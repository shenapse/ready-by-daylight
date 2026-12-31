import { describe, expect, it } from 'vitest';
import { type BalancingFileMap, compileRuleset, type HotfixOverlay, reviewPublication } from '../src/index.js';
import { catalog, compile, GROUPS, workspace } from './fixture.js';

const GENERAL = 'survivor:\n  perks:\n    blacklist:\n      - adrenaline\n      - unbreakable\n';

const review = (before: BalancingFileMap | null, after: BalancingFileMap, hotfix?: HotfixOverlay) => {
  const next = compileRuleset(workspace({ 'groups/assignment.yaml': GROUPS, ...after }), { catalog });
  return reviewPublication(
    before && compile(workspace({ 'groups/assignment.yaml': GROUPS, ...before }), { hotfix }),
    next.ruleset!,
    { catalog, diagnostics: next.diagnostics },
  );
};

describe('reviewPublication', () => {
  it('lists newly allowed content per matchup, with the exception that allows it', () => {
    const result = review(
      { 'general.yaml': GENERAL },
      { 'general.yaml': GENERAL.replace('- unbreakable', '- slug: unbreakable\n        except: [{ killer: the_nurse }]') },
    );
    expect(result.firstPublication).toBe(false);
    expect(result.newlyAllowed).toEqual([
      {
        category: 'survivor_perks',
        slug: 'unbreakable',
        name: 'Unbreakable',
        from: 'banned',
        to: 'allowed',
        killers: ['the_nurse'],
        baseline: false,
        origin: 'files',
        causes: [
          'Exception for the_nurse on general.yaml survivor.perks.blacklist',
          'Was banned by general.yaml survivor.perks.blacklist',
        ],
        details: [
          { kind: 'exception', where: 'general.yaml survivor.perks.blacklist', killer: 'the_nurse' },
          { kind: 'was_banned', where: 'general.yaml survivor.perks.blacklist' },
        ],
      },
    ]);
    expect(result.exceptions.added).toEqual([
      { file: 'general.yaml', restriction: 'survivor_perks blacklist unbreakable', slug: 'unbreakable', killer: 'the_nurse' },
    ]);
    expect(result.acknowledgement).toEqual({ required: true, token: expect.stringMatching(/^ack-1-[0-9a-f]{16}$/) });
  });

  it('changes the acknowledgement token whenever the newly allowed list changes', () => {
    const one = review({ 'general.yaml': GENERAL }, { 'general.yaml': 'survivor:\n  perks:\n    blacklist: [adrenaline]\n' });
    const same = review({ 'general.yaml': GENERAL }, { 'general.yaml': 'survivor:\n  perks:\n    blacklist: [adrenaline] # reworded\n' });
    const other = review({ 'general.yaml': GENERAL }, { 'general.yaml': 'survivor:\n  perks:\n    blacklist: [unbreakable]\n' });
    expect(same.acknowledgement.token).toBe(one.acknowledgement.token);
    expect(other.acknowledgement.token).not.toBe(one.acknowledgement.token);
    expect(review({ 'general.yaml': GENERAL }, { 'general.yaml': GENERAL }).acknowledgement).toMatchObject({ required: false });
  });

  it('compares with the live version including its hotfix', () => {
    const result = review({ 'general.yaml': GENERAL }, { 'general.yaml': GENERAL }, { bannedSurvivorPerks: ['lithe'], reason: 'Bug' });
    expect(result.previous).toEqual({ version: undefined, hotfixActive: true });
    expect(result.withdrawnHotfixBans).toEqual(['bannedSurvivorPerks: lithe']);
    expect(result.newlyAllowed).toMatchObject([
      { slug: 'lithe', from: 'banned', baseline: true, causes: ['Emergency hotfix ban withdrawn'] },
    ]);
  });

  it('reports pool inclusions and group moves', () => {
    const moved = GROUPS.replace('    - the_nurse\n', '').replace('- the_trapper', '- the_trapper\n    - the_nurse').replace('s-tier:\n', 's-tier: []\n');
    const result = review(
      { 'pool.yaml': 'until_chapter: chapter_34\n', 'groups/s-tier.yaml': 'killer: { perks: { blacklist: [eruption] } }' },
      {
        'pool.yaml': 'until_chapter: chapter_34\ninclude_perks: [wicked]\n',
        'groups/assignment.yaml': moved,
        'groups/s-tier.yaml': 'killer: { perks: { blacklist: [eruption] } }',
      },
    );
    expect(result.poolInclusions.added).toEqual([{ category: 'perks', slug: 'wicked' }]);
    expect(result.groupChanges).toEqual([
      { killerSlug: 'the_nurse', added: ['a-tier'], removed: ['s-tier'], newlyAllowed: 2, newlyProhibited: 0, relaxedRestrictions: 0 },
    ]);
    expect(result.newlyAllowed.map((entry) => [entry.slug, entry.from])).toEqual([
      ['eruption', 'banned'],
      ['wicked', 'out_of_pool'],
    ]);
  });

  it('requires an acknowledgement when joining a second group allows something', () => {
    const general = 'survivor:\n  perks:\n    blacklist:\n      - slug: unbreakable\n        except: [{ group: a-tier }]\n';
    const joined = GROUPS.replace('- the_trapper', '- the_trapper\n    - the_nurse');
    const result = review({ 'general.yaml': general }, { 'general.yaml': general, 'groups/assignment.yaml': joined });
    expect(result.groupChanges).toEqual([
      { killerSlug: 'the_nurse', added: ['a-tier'], removed: [], newlyAllowed: 1, newlyProhibited: 0, relaxedRestrictions: 0 },
    ]);
    expect(result.newlyAllowed).toMatchObject([
      { slug: 'unbreakable', killers: ['the_nurse'], details: [{ kind: 'exception', group: 'a-tier' }, { kind: 'was_banned' }] },
    ]);
    expect(result.acknowledgement.required).toBe(true);
  });

  it('reviews only deliberate permissions on a first publication', () => {
    const result = review(null, {
      'pool.yaml': 'until_chapter: chapter_34\ninclude_perks: [wicked]\n',
      'general.yaml': 'survivor:\n  perks:\n    blacklist:\n      - slug: unbreakable\n        except: [{ group: s-tier }]\n',
    });
    expect(result.firstPublication).toBe(true);
    expect(result.newlyAllowed.map((entry) => [entry.slug, entry.from, entry.killers])).toEqual([
      ['unbreakable', 'absent', ['the_nurse']],
      ['wicked', 'absent', expect.arrayContaining(['the_nurse', 'the_blight'])],
    ]);
    expect(result.exceptions.added).toHaveLength(1);
    expect(result.acknowledgement.required).toBe(true);
  });
  describe('combination bans', () => {
    const COMBOS = `survivor:
  combo_perks_ban:
    - [lithe, balanced_landing]
  team_combo_perks_ban:
    - [lithe, balanced_landing]
killer:
  combo_perks_ban:
    - [eruption, deadlock]
`;

    it('lists a combination ban an exception lifts, under the same acknowledgement', () => {
      const result = review(
        { 'general.yaml': COMBOS },
        { 'general.yaml': COMBOS.replace('    - [eruption, deadlock]', '    - perks: [eruption, deadlock]\n      except: [{ killer: the_nurse }]') },
      );
      expect(result.newlyAllowed).toEqual([]);
      expect(result.relaxedCombos).toEqual([
        {
          kind: 'killer',
          perks: ['deadlock', 'eruption'],
          names: ['Deadlock', 'Eruption'],
          killers: ['the_nurse'],
          baseline: false,
          causes: [
            'Exception for the_nurse on general.yaml killer.combo_perks_ban',
            'Was banned by general.yaml killer.combo_perks_ban',
          ],
          details: [
            { kind: 'exception', where: 'general.yaml killer.combo_perks_ban', killer: 'the_nurse' },
            { kind: 'was_banned', where: 'general.yaml killer.combo_perks_ban' },
          ],
        },
      ]);
      expect(result.acknowledgement).toEqual({ required: true, token: expect.stringMatching(/^ack-1-[0-9a-f]{16}$/) });
    });

    it('tells individual and team combinations apart, and changes the token with them', () => {
      const individual = review({ 'general.yaml': COMBOS }, { 'general.yaml': COMBOS.replace('  combo_perks_ban:\n    - [lithe, balanced_landing]\n', '') });
      const team = review({ 'general.yaml': COMBOS }, { 'general.yaml': COMBOS.replace('  team_combo_perks_ban:\n    - [lithe, balanced_landing]\n', '') });
      expect(individual.relaxedCombos.map((combo) => [combo.kind, combo.baseline])).toEqual([['survivor', true]]);
      expect(team.relaxedCombos.map((combo) => [combo.kind, combo.baseline])).toEqual([['survivor_team', true]]);
      expect(individual.relaxedCombos[0]!.killers).toEqual(expect.arrayContaining(['the_nurse', 'the_trapper']));
      expect(individual.acknowledgement.required).toBe(true);
      expect(individual.acknowledgement.token).not.toBe(team.acknowledgement.token);
    });

    it('does not report a combination that an identical ban elsewhere still prohibits', () => {
      const result = review(
        { 'general.yaml': COMBOS, 'groups/s-tier.yaml': 'survivor:\n  combo_perks_ban: [[balanced_landing, lithe]]\n' },
        {
          'general.yaml': COMBOS.replace('    - [lithe, balanced_landing]\n  team', '    - perks: [lithe, balanced_landing]\n      except: [{ killer: the_nurse }, { killer: the_trapper }]\n  team'),
          'groups/s-tier.yaml': 'survivor:\n  combo_perks_ban: [[balanced_landing, lithe]]\n',
        },
      );
      // The Nurse is in S Tier, which bans the same combination again.
      expect(result.relaxedCombos.map((combo) => [combo.kind, combo.killers])).toEqual([['survivor', ['the_trapper']]]);
    });

    it('reports a group move into a group that is exempt from a combination ban', () => {
      const moved = GROUPS.replace('    - the_nurse\n', '').replace('- the_trapper', '- the_trapper\n    - the_nurse').replace('s-tier:\n', 's-tier: []\n');
      const general = COMBOS.replace('    - [eruption, deadlock]', '    - perks: [eruption, deadlock]\n      except: [{ group: a-tier }]');
      const result = review({ 'general.yaml': general }, { 'general.yaml': general, 'groups/assignment.yaml': moved });
      expect(result.relaxedCombos).toMatchObject([
        { kind: 'killer', perks: ['deadlock', 'eruption'], killers: ['the_nurse'], details: [{ kind: 'exception', group: 'a-tier' }, { kind: 'was_banned' }] },
      ]);
      expect(result.groupChanges).toMatchObject([{ killerSlug: 'the_nurse', relaxedRestrictions: 1 }]);
      expect(result.acknowledgement.required).toBe(true);
    });

    it('lists newly banned combinations without requiring an acknowledgement', () => {
      const result = review(
        { 'general.yaml': COMBOS },
        { 'general.yaml': COMBOS, 'groups/s-tier.yaml': 'survivor:\n  team_combo_perks_ban: [[bond, kindred], [lithe, balanced_landing]]\n' },
      );
      // The second entry repeats a General ban: nothing changes for it.
      expect(result.newlyBannedCombos).toEqual([
        {
          kind: 'survivor_team',
          perks: ['bond', 'kindred'],
          names: ['Bond', 'Kindred'],
          killers: ['the_nurse'],
          baseline: false,
          causes: ['Banned by groups/s-tier.yaml survivor.team_combo_perks_ban'],
          details: [{ kind: 'banned', where: 'groups/s-tier.yaml survivor.team_combo_perks_ban' }],
        },
      ]);
      expect(result.relaxedCombos).toEqual([]);
      expect(result.acknowledgement.required).toBe(false);
      expect(review(null, { 'general.yaml': COMBOS }).newlyBannedCombos).toEqual([]);
    });

    it('lists only combinations an exception lifts on a first publication', () => {
      const result = review(null, {
        'general.yaml': COMBOS.replace('    - [eruption, deadlock]', '    - perks: [eruption, deadlock]\n      except: [{ group: s-tier }]'),
      });
      expect(result.relaxedCombos.map((combo) => [combo.kind, combo.perks, combo.killers, combo.details[0]?.kind])).toEqual([
        ['killer', ['deadlock', 'eruption'], ['the_nurse'], 'exception'],
      ]);
      expect(result.acknowledgement.required).toBe(true);
      expect(review(null, { 'general.yaml': COMBOS }).acknowledgement.required).toBe(false);
    });
  });
  describe('team limits', () => {
    const LIMITS = 'team_constraints:\n  max_perk_repetition: 1\n  item_type_caps: { med_kit: 1 }\n';

    it('lists loosened limits apart from individual unlocks, under the same acknowledgement', () => {
      const result = review(
        { 'general.yaml': LIMITS },
        { 'general.yaml': 'team_constraints:\n  max_perk_repetition: 1\n  perk_repetition_overrides: { lithe: 2 } # Common pick\n' },
      );
      expect(result.newlyAllowed).toEqual([]);
      expect(result.relaxedLimits).toEqual([
        {
          limit: 'perk_repetition',
          key: 'lithe',
          from: 1,
          to: 2,
          killers: expect.arrayContaining(['the_nurse', 'the_trapper']),
          baseline: true,
          causes: [
            'Now set by general.yaml team_constraints.perk_repetition_overrides.lithe',
            'Was limited by general.yaml team_constraints.max_perk_repetition',
          ],
          details: [
            { kind: 'limit_set', where: 'general.yaml team_constraints.perk_repetition_overrides.lithe' },
            { kind: 'was_limited', where: 'general.yaml team_constraints.max_perk_repetition' },
          ],
        },
        {
          limit: 'item_type_cap',
          key: 'med_kit',
          from: 1,
          to: null,
          killers: expect.arrayContaining(['the_nurse', 'the_trapper']),
          baseline: true,
          causes: ['Was limited by general.yaml team_constraints.item_type_caps.med_kit'],
          details: [{ kind: 'was_limited', where: 'general.yaml team_constraints.item_type_caps.med_kit' }],
        },
      ]);
      expect(result.acknowledgement).toEqual({ required: true, token: expect.stringMatching(/^ack-2-[0-9a-f]{16}$/) });
    });

    it('ignores limits that only tighten, and a looser value a stricter scope overrules', () => {
      const tightened = review({ 'general.yaml': LIMITS }, { 'general.yaml': LIMITS.replace('med_kit: 1', 'med_kit: 0') });
      expect(tightened.relaxedLimits).toEqual([]);
      expect(tightened.acknowledgement.required).toBe(false);
      const overruled = review(
        { 'general.yaml': LIMITS },
        { 'general.yaml': LIMITS, 'groups/s-tier.yaml': 'team_constraints:\n  item_type_caps: { med_kit: 3 }\n' },
      );
      expect(overruled.relaxedLimits).toEqual([]);
      expect(overruled.warnings.map((warning) => warning.code)).toEqual(['overruled_team_limit']);
    });

    it('reports a group move out of a stricter group', () => {
      const moved = GROUPS.replace('    - the_nurse\n', '').replace('- the_trapper', '- the_trapper\n    - the_nurse').replace('s-tier:\n', 's-tier: []\n');
      const files = { 'general.yaml': LIMITS, 'groups/s-tier.yaml': 'team_constraints:\n  item_type_caps: { med_kit: 0 }\n' };
      const result = review(files, { ...files, 'groups/assignment.yaml': moved });
      expect(result.relaxedLimits).toMatchObject([{ limit: 'item_type_cap', key: 'med_kit', from: 0, to: 1, killers: ['the_nurse'], baseline: false }]);
      expect(result.groupChanges).toMatchObject([{ killerSlug: 'the_nurse', relaxedRestrictions: 1 }]);
    });

    it('lists only per-perk caps above the maximum on a first publication', () => {
      expect(review(null, { 'general.yaml': LIMITS }).relaxedLimits).toEqual([]);
      const result = review(null, { 'general.yaml': 'team_constraints:\n  max_perk_repetition: 1\n  perk_repetition_overrides: { lithe: 2 }\n' });
      expect(result.relaxedLimits).toMatchObject([{ limit: 'perk_repetition', key: 'lithe', from: 1, to: 2, baseline: true }]);
      expect(result.acknowledgement.required).toBe(true);
    });
  });
});
