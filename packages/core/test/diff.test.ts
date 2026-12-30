import { describe, expect, it } from 'vitest';
import { type BalancingFileMap, diffCompiledRulesets } from '../src/index.js';
import { catalog, compile, GROUPS, workspace } from './fixture.js';

const diff = (before: BalancingFileMap, after: BalancingFileMap) =>
  diffCompiledRulesets(compile(workspace(before)), compile(workspace(after)), catalog);

describe('diffCompiledRulesets', () => {
  it('reports no changes for equal rulesets, whatever the formatting', () => {
    const result = diff(
      { 'general.yaml': 'survivor: { perks: { blacklist: [bond, alert] } }' },
      { 'general.yaml': '# Reordered\nsurvivor:\n  perks:\n    blacklist: [alert, bond]\n' },
    );
    expect(result).toMatchObject({ hasChanges: false, killers: [], general: { rules: {}, constraints: [] } });
  });

  it('reports pool changes', () => {
    const { pool, availabilityChanges } = diff({}, { 'pool.yaml': 'until_chapter: chapter_34\nexclude_chapters: [chapter_10]\n' });
    expect(pool).toMatchObject({
      untilChapter: { before: undefined, after: 'chapter_34' },
      excludeChapters: { added: ['chapter_10'], removed: [] },
      outOfPool: { killers: { added: ['the_ghoul', 'the_spirit'], removed: [] }, perks: { added: ['wicked'] } },
    });
    expect(availabilityChanges).toEqual([
      { killerSlug: 'the_ghoul', from: 'allowed', to: 'out_of_pool' },
      { killerSlug: 'the_spirit', from: 'allowed', to: 'out_of_pool' },
    ]);
  });

  it('reports general rule, combo, constraint and note changes', () => {
    const { general } = diff(
      { 'general.yaml': 'notes: Old\nteam_constraints: { max_perk_repetition: 1, item_type_caps: { key: 0 } }\nsurvivor:\n  perks: { blacklist: [bond] }\n  combo_perks_ban: [[lithe, alert]]\n' },
      { 'general.yaml': 'notes: New\nteam_constraints: { max_perk_repetition: 2 }\nsurvivor:\n  perks: { blacklist: [alert] }\n  combo_perks_ban: [[alert, lithe], [bond, kindred]]\n' },
    );
    expect(general).toEqual({
      notes: { before: 'Old', after: 'New' },
      rules: {
        survivor_perks: { nowAllowed: ['bond'], nowBanned: ['alert'], nowOutOfPool: [] },
        survivor_items: { nowAllowed: ['skeleton_key'], nowBanned: [], nowOutOfPool: [] },
      },
      survivorCombos: { added: [['bond', 'kindred']], removed: [] },
      constraints: [
        { key: 'item_type_caps.key', before: 0, after: undefined },
        { key: 'max_perk_repetition', before: 1, after: 2 },
      ],
    });
  });

  describe('perk repetition overrides', () => {
    const limits = (max: number | undefined, lithe?: number) => ({
      'general.yaml': `team_constraints: { ${[
        ...(max === undefined ? [] : [`max_perk_repetition: ${max}`]),
        ...(lithe === undefined ? [] : [`perk_repetition_overrides: { lithe: ${lithe} }`]),
      ].join(', ')} }`,
    });
    const max = (before: number, after: number) => ({ key: 'max_perk_repetition', before, after });
    const lithe = (before: number, after: number) => ({ key: 'perk_repetition_overrides.lithe', before, after });

    it.each([
      ['is removed below a stricter maximum', limits(1, 2), limits(1), [lithe(2, 1)]],
      ['is removed below a looser maximum', limits(2, 1), limits(2), [lithe(1, 2)]],
      ['is added below the maximum', limits(2), limits(2, 1), [lithe(2, 1)]],
      ['is added above the maximum', limits(1), limits(1, 2), [lithe(1, 2)]],
      ['is absorbed by a maximum tightened past it', limits(3, 2), limits(1), [max(3, 1), lithe(2, 1)]],
      ['is absorbed by a maximum loosened past it', limits(2, 1), limits(3), [max(2, 3), lithe(1, 3)]],
      ['is absorbed by a maximum tightened to the same value', limits(2, 1), limits(1, 1), [max(2, 1)]],
      ['is absorbed by a maximum loosened to the same value', limits(1, 2), limits(2, 2), [max(1, 2)]],
      ['keeps the previous value when the maximum changes', limits(1), limits(2, 1), [max(1, 2)]],
      ['is removed without any maximum', limits(undefined, 2), limits(undefined), [lithe(2, 4)]],
    ])('reports effective limits when an override %s', (_, before, after, expected) => {
      expect(diff(before, after).general.constraints).toEqual(expected);
    });

    it('reports a group override that cancels the general one', () => {
      const files = {
        ...limits(1, 2),
        'groups/a-tier.yaml': 'team_constraints: { perk_repetition_overrides: { lithe: 1 } }',
      };
      const moved = GROUPS.replace('    - the_nurse\n', '').replace('- the_trapper', '- the_trapper\n    - the_nurse').replace('s-tier:\n', 's-tier: []\n');
      const result = diff({ ...files, 'groups/assignment.yaml': GROUPS }, { ...files, 'groups/assignment.yaml': moved });
      expect(result.general.constraints).toEqual([]);
      expect(result.killers).toMatchObject([{ killerSlug: 'the_nurse', constraints: [lithe(2, 1)] }]);
    });
  });

  it('reports added and removed item caps as unlimited on the other side', () => {
    const none = { 'general.yaml': 'team_constraints: { max_perk_repetition: 1 }' };
    const capped = { 'general.yaml': 'team_constraints: { max_perk_repetition: 1, item_type_caps: { med_kit: 2 } }' };
    expect(diff(none, capped).general.constraints).toEqual([{ key: 'item_type_caps.med_kit', before: undefined, after: 2 }]);
    expect(diff(capped, none).general.constraints).toEqual([{ key: 'item_type_caps.med_kit', before: 2, after: undefined }]);
  });

  it('reports group moves with their effect on the killer', () => {
    const groupRules = { 'groups/s-tier.yaml': 'killer: { perks: { blacklist: [eruption] } }' };
    const moved = GROUPS.replace('    - the_nurse\n', '').replace('- the_trapper', '- the_trapper\n    - the_nurse').replace('s-tier:\n', 's-tier: []\n');
    const result = diff({ 'groups/assignment.yaml': GROUPS, ...groupRules }, { 'groups/assignment.yaml': moved, ...groupRules });
    expect(result.groupChanges).toEqual([{ killerSlug: 'the_nurse', added: ['a-tier'], removed: ['s-tier'] }]);
    expect(result.killers).toEqual([
      {
        killerSlug: 'the_nurse',
        killerName: 'The Nurse',
        groups: { added: ['a-tier'], removed: ['s-tier'] },
        rules: { killer_perks: { nowAllowed: ['eruption'], nowBanned: [], nowOutOfPool: [] } },
        constraints: [],
      },
    ]);
  });

  it('reports killer settings and group definition changes', () => {
    const result = diff(
      { 'groups/assignment.yaml': GROUPS },
      {
        'groups/assignment.yaml': GROUPS.replace('"S Tier"', '"Top Group"'),
        'killers/the_nurse.yaml': 'disabled: true\nmaps: [coal_tower]\nanti_facecamp_permitted: true\n',
      },
    );
    expect(result.groups).toMatchObject({ added: [], removed: [], changed: [{ slug: 's-tier', name: { after: { en: 'Top Group' } } }] });
    expect(result.killers).toMatchObject([
      {
        killerSlug: 'the_nurse',
        availability: { from: 'allowed', to: 'banned' },
        antiFacecampPermitted: { before: false, after: true },
        maps: { nowAllowed: [], nowBanned: expect.arrayContaining(['blood_lodge']) },
      },
    ]);
  });
});
