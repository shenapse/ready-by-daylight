import { describe, expect, it } from 'vitest';
import { exportEffectiveCsv, exportEffectiveRules, hasRulesBeyondCsv, RULE_CATEGORIES } from '../src/index.js';
import { catalog, compile, GROUPS, workspace } from './fixture.js';

const ruleset = compile(
  workspace({
    'pool.yaml': 'until_chapter: chapter_34\n',
    'general.yaml': `
team_constraints: { max_perk_repetition: 2, item_type_caps: { med_kit: 1 } }
survivor:
  perks:
    blacklist: [dead_hard, { slug: adrenaline, except: [{ group: s-tier }] }]
    require: [bond]
killer:
  combo_perks_ban: [{ perks: [eruption, deadlock], except: [{ group: a-tier }] }]
`,
    'groups/assignment.yaml': GROUPS,
    'groups/s-tier.yaml': 'team_constraints: { max_perk_repetition: 1 }\n',
    'killers/the_nurse.yaml': 'maps: [coal_tower]\npower_addons: { whitelist: [plaid_flannel] }\n',
    'killers/the_oni.yaml': 'disabled: true\n',
  }),
);

describe('exportEffectiveRules', () => {
  const effective = exportEffectiveRules(ruleset);

  it('lists what each playable killer allows, without who decided it', () => {
    const { the_nurse: nurse, the_wraith: wraith } = effective.killers;
    expect(Object.keys(nurse!)).toEqual(expect.arrayContaining([...RULE_CATEGORIES, 'maps']));
    expect(nurse).toMatchObject({ killer_power_addons: ['plaid_flannel'], maps: ['coal_tower'], teamConstraints: { maxPerkRepetition: 1, itemTypeCaps: { med_kit: 1 } } });
    expect(nurse!.survivor_perks).toContain('adrenaline');
    expect(wraith!.survivor_perks).not.toContain('adrenaline');
    expect(wraith!.killerCombos).toEqual([['deadlock', 'eruption']]);
    expect(wraith!.requirements).toEqual({ survivor_perks: [{ slugs: ['bond'], count: 1 }] });
    for (const category of [...RULE_CATEGORIES, 'maps'] as const) expect(nurse![category]).toEqual([...nurse![category]].sort());
    expect(JSON.stringify(effective)).not.toMatch(/provenance|general\.yaml|s-tier/);
  });

  it('names the killers that cannot be played and why', () => {
    expect(effective.excluded).toMatchObject({ the_oni: 'banned' });
    expect(effective.killers).not.toHaveProperty('the_oni');
    expect(Object.keys(effective.excluded).length + Object.keys(effective.killers).length).toBe(Object.keys(ruleset.killers).length);
  });
});

describe('exportEffectiveCsv', () => {
  const lines = exportEffectiveCsv(ruleset, { catalog }).trimEnd().split('\n');
  const header = lines[0]!.split(',');
  const row = (start: string) => {
    const cells = lines.find((line) => line.startsWith(`${start},`))!.split(',');
    return Object.fromEntries(header.map((name, i) => [name, cells[i]]));
  };

  it('has a column per playable killer and a row per entry', () => {
    expect(header.slice(0, 3)).toEqual(['category', 'slug', 'name']);
    expect(header).toContain('the_wraith');
    expect(header).not.toContain('the_oni');
    for (const line of lines) expect(line.split(',')).toHaveLength(header.length);
    expect(row('survivor_perks,adrenaline')).toMatchObject({ name: 'Adrenaline', the_nurse: 'allowed', the_wraith: 'banned' });
    expect(row('killer_power_addons,plaid_flannel')).toMatchObject({ the_nurse: 'allowed', the_wraith: '' });
    expect(row('maps,coal_tower')).toMatchObject({ the_nurse: 'allowed' });
  });

  it('ends with the limits', () => {
    expect(row('limits,max_perk_repetition')).toMatchObject({ the_nurse: '1', the_wraith: '2' });
    expect(row('limits,item_type_caps.med_kit')).toMatchObject({ the_nurse: '1' });
    expect(row('limits,killer.max_perks')).toMatchObject({ the_nurse: '4' });
  });

  it('quotes names with commas and quotes', () => {
    const perks = { ...catalog.perks, dead_hard: { ...catalog.perks.dead_hard!, names: { en: 'Dead, "Hard"' } } };
    expect(exportEffectiveCsv(ruleset, { catalog: { ...catalog, perks } })).toContain('survivor_perks,dead_hard,"Dead, ""Hard""",banned');
  });

  it('knows when it leaves rules out', () => {
    expect(hasRulesBeyondCsv(ruleset)).toBe(true);
    expect(hasRulesBeyondCsv(compile(workspace({ 'general.yaml': 'survivor: { perks: { blacklist: [dead_hard] } }\n' })))).toBe(false);
  });
});
