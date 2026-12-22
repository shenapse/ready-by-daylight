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
      rules: { survivor_perks: { nowAllowed: ['bond'], nowBanned: ['alert'], nowOutOfPool: [] } },
      survivorCombos: { added: [['bond', 'kindred']], removed: [] },
      constraints: [
        { key: 'item_type_caps.key', before: 0, after: undefined },
        { key: 'max_perk_repetition', before: 1, after: 2 },
      ],
    });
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
