import { describe, expect, it } from 'vitest';
import { compileRuleset } from '../src/index.js';
import { catalog, compile, TIERS, workspace } from './fixture.js';

describe('pool', () => {
  it('cuts off by chapter order, inclusively', () => {
    const { pool, killers, baseline } = compile(workspace({ 'pool.yaml': 'until_chapter: chapter_34\n' }));
    expect(pool.outOfPool.killers).toEqual(['the_ghoul']);
    expect(killers.the_ghoul).toMatchObject({
      status: 'out_of_pool',
      provenance: { layer: 'pool', file: 'pool.yaml', reason: expect.stringContaining('chapter_35') },
    });
    expect(baseline.rules.survivor_perks.outOfPool).toEqual(['wicked']);
  });

  it('cuts off by release date, inclusively', () => {
    const outOfPool = (date: string) =>
      compile(workspace({ 'pool.yaml': `until_date: "${date}"\n` })).pool.outOfPool.killers;
    expect(outOfPool('2025-04-22')).toEqual([]);
    expect(outOfPool('2025-04-21')).toEqual(['the_ghoul']);
    expect(outOfPool('2018-12-10')).toEqual(['the_ghoul', 'the_spirit']);
  });

  it('removes excluded chapters and individually disabled entities', () => {
    const yaml = `exclude_chapters: [chapter_10]
disabled_killers:
  - the_nurse # Bugged blink
disabled_addons: [bandages, padded_jaws]
disabled_maps: [coal_tower]
`;
    const ruleset = compile(workspace({ 'pool.yaml': yaml }));
    expect(ruleset.pool.outOfPool.killers).toEqual(['the_nurse', 'the_spirit']);
    expect(ruleset.killers.the_nurse!.provenance!.reason).toBe('Bugged blink');
    expect(ruleset.baseline.rules.survivor_item_addons.outOfPool).toEqual(['bandages']);
    expect(ruleset.killers.the_trapper!.rules.killer_power_addons.outOfPool).toEqual(['padded_jaws']);
    expect(ruleset.killers.the_trapper!.maps.outOfPool).toEqual(['coal_tower']);
  });

  it('never lets a later layer re-enable an out-of-pool entity', () => {
    const { killers } = compile(
      workspace({
        'pool.yaml': 'disabled_perks: [lithe]\n',
        'general.yaml': 'survivor:\n  perks: { mode: whitelist, allow: [lithe, bond] }\n',
        'killers/the_nurse.yaml': 'survivor:\n  perks: { allow: [lithe] }\n',
      }),
    );
    expect(killers.the_nurse!.rules.survivor_perks).toMatchObject({ allowed: ['bond'], outOfPool: ['lithe'] });
  });
});

describe('layered inheritance', () => {
  const layered = workspace({
    'general.yaml': `
survivor:
  perks:
    ban:
      - adrenaline # Too strong
      - unbreakable
killer:
  perks:
    ban: [deadlock]
`,
    'tiers/assignment.yaml': TIERS,
    'tiers/s-tier.yaml': `
tier: s-tier
survivor:
  perks:
    allow: [unbreakable]
    ban: [kindred]
`,
    'killers/the_nurse.yaml': `
killer: the_nurse
survivor:
  perks:
    ban: [bond]
    allow:
      - kindred # Needed here
`,
    'killers/the_trapper.yaml': `
killer: the_trapper
killer_perks:
  mode: whitelist
  allow: [deadlock, agitation]
`,
  });

  it('applies deltas on top of inherited rules and records which file decided', () => {
    const { rules } = compile(layered).killers.the_nurse!;
    expect(rules.survivor_perks.banned).toEqual(['adrenaline', 'bond']);
    expect(rules.survivor_perks.provenance).toMatchObject({
      adrenaline: { status: 'banned', layer: 'general', file: 'general.yaml', reason: 'Too strong' },
      unbreakable: { status: 'allowed', layer: 'tier', file: 'tiers/s-tier.yaml' },
      bond: { status: 'banned', layer: 'killer', file: 'killers/the_nurse.yaml', reason: 'Listed in survivor.perks.ban' },
      kindred: { status: 'allowed', layer: 'killer', reason: 'Needed here' },
      lithe: { status: 'allowed', layer: 'catalog' },
    });
  });

  it('keeps tier rules away from killers in other tiers', () => {
    expect(compile(layered).killers.the_blight!.rules.survivor_perks.banned).toEqual(['adrenaline', 'unbreakable']);
  });

  it('replaces everything inherited in whitelist mode', () => {
    const { killer_perks } = compile(layered).killers.the_trapper!.rules;
    expect(killer_perks.allowed).toEqual(['agitation', 'deadlock']);
    expect(killer_perks.provenance!.enduring).toEqual({
      status: 'banned',
      layer: 'killer',
      file: 'killers/the_trapper.yaml',
      reason: 'Not on the killer_perks whitelist',
    });
  });

  it('gives every entity exactly one status with matching provenance', () => {
    for (const killer of Object.values(compile(layered).killers)) {
      for (const { allowed, banned, outOfPool, provenance } of Object.values(killer.rules)) {
        const statuses = [
          ...allowed.map((slug) => [slug, 'allowed']),
          ...banned.map((slug) => [slug, 'banned']),
          ...outOfPool.map((slug) => [slug, 'out_of_pool']),
        ];
        expect(Object.entries(provenance!).map(([slug, p]) => [slug, p.status]).sort()).toEqual(statuses.sort());
      }
    }
  });

  it('accepts killer_perks shorthand and the killer.perks block as equivalents', () => {
    const rules = (yaml: string) => {
      const { rules, killerCombos } = compile(workspace({ 'killers/the_nurse.yaml': yaml })).killers.the_nurse!;
      return [rules.killer_perks.banned, rules.killer_power_addons.banned, killerCombos.map((c) => c.perks)];
    };
    const shorthand = rules('killer: the_nurse\nkiller_perks: { ban: [eruption] }\npower_addons: { ban: [matchbox] }\nkiller_combo_perks_ban: [[hex_ruin, hex_undying]]\n');
    const block = rules('killer:\n  slug: the_nurse\n  perks: { ban: [eruption] }\n  power_addons: { ban: [matchbox] }\n  combo_perks_ban: [[hex_ruin, hex_undying]]\n');
    expect(shorthand).toEqual([['eruption'], ['matchbox'], [['hex_ruin', 'hex_undying']]]);
    expect(block).toEqual(shorthand);
  });
});

describe('add-on rarities', () => {
  const files = workspace({
    'general.yaml': 'survivor:\n  item_addons: { ban_rarities: [ultra_rare], allow: [gel_dressings] }\n',
    'tiers/assignment.yaml': TIERS,
    'tiers/a-tier.yaml': 'killer:\n  power_addons: { ban_rarities: [very_rare, ultra_rare] }\n',
    'tiers/s-tier.yaml': 'killer:\n  power_addons: { ban_rarities: [ultra_rare] }\n',
    'killers/the_trapper.yaml': 'power_addons: { allow: [bloody_coil] }\n',
    'killers/the_nurse.yaml': 'power_addons: { mode: whitelist, allow: [matchbox] }\n',
  });

  it('accumulates rarity bans and lets explicit allows win', () => {
    const { killers, baseline } = compile(files);
    expect(killers.the_trapper!.rules.killer_power_addons).toMatchObject({
      allowed: ['bloody_coil', 'padded_jaws'],
      banned: ['honing_stone', 'iridescent_stone'],
    });
    expect(baseline.rules.survivor_item_addons.banned).toEqual(['anti_hemorrhagic_syringe', 'brand_new_part']);
  });

  it('ignores inherited rarity bans for an explicit killer whitelist', () => {
    expect(compile(files).killers.the_nurse!.rules.killer_power_addons.allowed).toEqual(['matchbox']);
  });

  it('limits power add-ons to the killer they belong to', () => {
    const { provenance } = compile(files).killers.the_blight!.rules.killer_power_addons;
    expect(Object.keys(provenance!)).toEqual(['adrenaline_vial', 'alchemists_ring', 'blighted_crow', 'foxglove']);
  });
});

describe('combos and team constraints', () => {
  const files = workspace({
    'general.yaml': `
team_constraints:
  max_perk_repetition: 1
  item_type_caps: { med_kit: 1, toolbox: 1 }
survivor:
  combo_perks_ban:
    - [lithe, balanced_landing] # Double exhaustion
killer:
  combo_perks_ban: [[eruption, deadlock]]
`,
    'tiers/assignment.yaml': TIERS,
    'tiers/s-tier.yaml': `
team_constraints:
  item_type_caps:
    med_kit: 2 # More healing
survivor:
  combo_perks_ban: [[balanced_landing, lithe], [bond, kindred]]
`,
    'tiers/a-tier.yaml': 'replace_combo_bans: true\nkiller:\n  combo_perks_ban: [[hex_ruin, hex_undying]]\n',
  });

  it('accumulates combos without duplicates', () => {
    expect(compile(files).killers.the_nurse!.survivorCombos).toMatchObject([
      { perks: ['lithe', 'balanced_landing'], provenance: { layer: 'general', reason: 'Double exhaustion' } },
      { perks: ['bond', 'kindred'], provenance: { layer: 'tier' } },
    ]);
  });

  it('drops inherited combos when replace_combo_bans is set', () => {
    const { killerCombos, survivorCombos } = compile(files).killers.the_trapper!;
    expect(killerCombos.map((combo) => combo.perks)).toEqual([['hex_ruin', 'hex_undying']]);
    expect(survivorCombos).toEqual([]);
  });

  it('merges team constraints key by key', () => {
    const { teamConstraints } = compile(files).killers.the_nurse!;
    expect(teamConstraints).toMatchObject({ maxPerkRepetition: 1, itemTypeCaps: { med_kit: 2, toolbox: 1 } });
    expect(teamConstraints.provenance).toMatchObject({
      'item_type_caps.med_kit': { layer: 'tier', file: 'tiers/s-tier.yaml', reason: 'More healing' },
      'item_type_caps.toolbox': { layer: 'general' },
    });
  });

  it('defaults to unrestricted repetition', () => {
    expect(compile(workspace()).baseline.teamConstraints.maxPerkRepetition).toBe(4);
  });
});

describe('killer settings', () => {
  it('resolves maps, disabled state and flags', () => {
    const { killers } = compile(
      workspace({
        'killers/the_nurse.yaml': 'disabled: true # Under review\nanti_facecamp_permitted: true\nmaps: [coal_tower]\nnotes: Hi\n',
      }),
    );
    expect(killers.the_nurse).toMatchObject({
      status: 'banned',
      provenance: { layer: 'killer', reason: 'Under review' },
      antiFacecampPermitted: true,
      notes: 'Hi',
      mapsRestricted: true,
      maps: { allowed: ['coal_tower'] },
    });
    expect(killers.the_blight).toMatchObject({ status: 'allowed', mapsRestricted: false, maps: { banned: [] } });
  });
});

describe('hotfix overlay', () => {
  const files = workspace({
    'pool.yaml': 'disabled_perks: [wicked]\n',
    'killers/the_nurse.yaml': 'survivor:\n  perks: { allow: [lithe] }\nmaps: [coal_tower, wreckers_yard]\n',
  });

  it('overrides every other layer except the pool', () => {
    const ruleset = compile(files, {
      hotfix: {
        disabledKillers: ['the_blight'],
        bannedSurvivorPerks: ['lithe', 'wicked'],
        bannedKillerPerks: ['eruption'],
        bannedItems: ['flashlight'],
        bannedAddons: ['bandages', 'plaid_flannel'],
        bannedOfferings: ['sacrificial_ward'],
        bannedMaps: ['coal_tower'],
        globalNotesOverride: 'Read this',
        reason: 'Exploit',
      },
    });
    const ban = { status: 'banned', layer: 'hotfix', file: 'hotfix', reason: 'Exploit' };
    const nurse = ruleset.killers.the_nurse!;
    expect(ruleset.killers.the_blight).toMatchObject({ status: 'banned', provenance: ban });
    expect(nurse.rules.survivor_perks.provenance).toMatchObject({ lithe: ban, wicked: { status: 'out_of_pool' } });
    expect(nurse.rules.killer_perks.provenance!.eruption).toEqual(ban);
    expect(nurse.rules.survivor_items.banned).toEqual(['flashlight']);
    expect(nurse.rules.survivor_item_addons.banned).toEqual(['bandages']);
    expect(nurse.rules.killer_power_addons.banned).toEqual(['plaid_flannel']);
    expect(nurse.rules.survivor_offerings.banned).toEqual(['sacrificial_ward']);
    expect(nurse.rules.killer_offerings.banned).toEqual(['sacrificial_ward']);
    expect(nurse.maps.allowed).toEqual(['wreckers_yard']);
    expect(ruleset.general.notes).toBe('Read this');
  });

  it('rejects unknown slugs', () => {
    const result = compileRuleset(files, { catalog, hotfix: { bannedItems: ['flashligt'] } });
    expect(result).toMatchObject({
      ok: false,
      ruleset: null,
      diagnostics: [{ file: 'hotfix', code: 'unknown_slug', suggestions: ['flashlight'] }],
    });
  });
});

it('produces JSON-safe output that is identical for identical input', () => {
  const files = workspace({ 'tiers/assignment.yaml': TIERS });
  const json = JSON.stringify(compile(files));
  expect(JSON.stringify(compile(files))).toBe(json);
  expect(JSON.parse(json)).toEqual(JSON.parse(JSON.stringify(compile(files))));
});
