import { describe, expect, it } from 'vitest';
import type { GameCatalog } from '@rbd/catalog';
import { compileRuleset } from '../src/index.js';
import { catalog, compile, MANIFEST, GROUPS, workspace } from './fixture.js';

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

  it('adopts individual entries past the cutoff as pool exceptions', () => {
    const ruleset = compile(
      workspace({ 'pool.yaml': 'until_chapter: chapter_34\ninclude_perks: [wicked]\ninclude_killers: [the_ghoul]\n' }),
    );
    expect(ruleset.pool.included.perks).toEqual(['wicked']);
    expect(ruleset.pool.outOfPool.killers).toEqual([]);
    expect(ruleset.baseline.rules.survivor_perks.allowed).toContain('wicked');
  });

  it('never lets a rule allow an out-of-pool entity', () => {
    const { killers } = compile(
      workspace({
        'pool.yaml': 'disabled_perks: [lithe]\n',
        'general.yaml': 'survivor:\n  perks: { whitelist: [lithe, bond] }\n',
      }),
    );
    expect(killers.the_nurse!.rules.survivor_perks).toMatchObject({ allowed: ['bond'], outOfPool: ['lithe'] });
  });
});

describe('catalog lock', () => {
  const versioned: GameCatalog = {
    ...catalog,
    version: '2026.12.2',
    versions: ['2026.12.1', '2026.12.2'],
    perks: {
      ...catalog.perks,
      new_perk: { ...catalog.perks.bond!, slug: 'new_perk', names: { en: 'New Perk' }, catalogSince: '2026.12.2' },
    },
  };

  it('hides content added to the catalog after the locked version', () => {
    const result = compileRuleset(workspace(), { catalog: versioned });
    expect(result.ruleset!.catalogVersion).toBe('2026.12.1');
    expect(result.ruleset!.baseline.rules.survivor_perks.allowed).not.toContain('new_perk');
    expect(result.diagnostics).toMatchObject([{ severity: 'warning', code: 'catalog_update_available' }]);
    const reference = compileRuleset(
      workspace({ 'general.yaml': 'survivor:\n  perks: { blacklist: [new_perk] }\n' }),
      { catalog: versioned },
    );
    expect(reference.diagnostics).toContainEqual(expect.objectContaining({ severity: 'error', code: 'unknown_slug' }));
  });

  it('keeps the pool selection when the lock is updated', () => {
    const files = workspace({
      'manifest.yaml': MANIFEST.replace('2026.12.1', '2026.12.2'),
      'pool.yaml': 'selected_from_catalog: "2026.12.1"\n',
    });
    const ruleset = compileRuleset(files, { catalog: versioned }).ruleset!;
    expect(ruleset.baseline.rules.survivor_perks.outOfPool).toEqual(['new_perk']);
    const adopted = compileRuleset(
      { ...files, 'pool.yaml': 'selected_from_catalog: "2026.12.1"\ninclude_perks: [new_perk]\n' },
      { catalog: versioned },
    ).ruleset!;
    expect(adopted.baseline.rules.survivor_perks.allowed).toContain('new_perk');
  });

  it('rejects an unknown catalog version', () => {
    const result = compileRuleset(workspace({ 'manifest.yaml': MANIFEST.replace('2026.12.1', '2030.1.1') }), {
      catalog,
    });
    expect(result.diagnostics).toMatchObject([{ severity: 'error', code: 'unknown_catalog_version' }]);
  });
});

describe('restrictions', () => {
  const layered = workspace({
    'general.yaml': `
survivor:
  perks:
    blacklist:
      - adrenaline # Too strong
      - slug: unbreakable
        except:
          - killer: the_nurse # Reviewed
killer:
  perks:
    blacklist: [deadlock]
`,
    'groups/assignment.yaml': GROUPS,
    'groups/s-tier.yaml': `
group: s-tier
survivor:
  perks:
    whitelist: [adrenaline, unbreakable, bond, kindred]
`,
    'killers/the_nurse.yaml': `
killer: the_nurse
survivor:
  perks:
    blacklist: [bond]
`,
    'killers/the_trapper.yaml': `
killer: the_trapper
killer_perks:
  whitelist: [deadlock, agitation]
`,
  });

  it('follows the worked example of the organizer guide', () => {
    const { rules } = compile(layered).killers.the_nurse!;
    const status = (slug: string) => rules.survivor_perks.provenance![slug]!.status;
    expect(['adrenaline', 'unbreakable', 'bond', 'kindred', 'lithe'].map(status)).toEqual([
      'banned',
      'allowed',
      'banned',
      'allowed',
      'banned',
    ]);
    expect(rules.survivor_perks.provenance!.adrenaline).toMatchObject({
      layer: 'general',
      reason: 'Too strong',
      checks: [
        { kind: 'blacklist', outcome: 'banned', file: 'general.yaml', path: ['survivor', 'perks', 'blacklist', 0] },
        { kind: 'whitelist', outcome: 'listed', file: 'groups/s-tier.yaml' },
      ],
    });
    expect(rules.survivor_perks.provenance!.unbreakable!.checks).toMatchObject([
      {
        kind: 'blacklist',
        outcome: 'exempt',
        exception: { killer: 'the_nurse', reason: 'Reviewed', path: ['survivor', 'perks', 'blacklist', 1, 'except', 0] },
      },
      { kind: 'whitelist', outcome: 'listed' },
    ]);
    expect(rules.survivor_perks.provenance!.bond).toMatchObject({ layer: 'killer', reason: 'Listed in survivor.perks.blacklist' });
    expect(rules.survivor_perks.provenance!.lithe).toMatchObject({ layer: 'group', reason: 'Not on the survivor.perks whitelist' });
  });

  it('keeps an exception to its matchup, and never lets a lower scope lift a ban', () => {
    const ruleset = compile(layered);
    // Another killer of S Tier: the general ban on Unbreakable stays in force.
    expect(ruleset.killers.the_blight!.rules.survivor_perks.banned).toEqual(['adrenaline', 'unbreakable']);
    // Dropping Unbreakable from the group whitelist prohibits it against The Nurse too.
    const withoutIt = compile({
      ...layered,
      'groups/s-tier.yaml': 'survivor:\n  perks:\n    whitelist: [adrenaline, bond, kindred]\n',
    });
    expect(withoutIt.killers.the_nurse!.rules.survivor_perks.provenance!.unbreakable).toMatchObject({
      status: 'banned',
      layer: 'group',
    });
  });

  it('applies a whitelist to its own scope only', () => {
    const { killer_perks } = compile(layered).killers.the_trapper!.rules;
    // Deadlock is on the killer whitelist but stays banned by general.yaml.
    expect(killer_perks.allowed).toEqual(['agitation']);
    expect(killer_perks.provenance!.enduring).toMatchObject({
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
    const shorthand = rules('killer: the_nurse\nkiller_perks: { blacklist: [eruption] }\npower_addons: { blacklist: [matchbox] }\nkiller_combo_perks_ban: [[hex_ruin, hex_undying]]\n');
    const block = rules('killer:\n  slug: the_nurse\n  perks: { blacklist: [eruption] }\n  power_addons: { blacklist: [matchbox] }\n  combo_perks_ban: [[hex_ruin, hex_undying]]\n');
    expect(shorthand).toEqual([['eruption'], ['matchbox'], [['hex_ruin', 'hex_undying']]]);
    expect(block).toEqual(shorthand);
  });

  it('records group exceptions by membership and lifts only the restriction they are on', () => {
    const files = (groupRule: string) =>
      compile(
        workspace({
          'general.yaml': 'survivor:\n  perks:\n    blacklist:\n      - slug: dead_hard\n        except: [{ group: s-tier }]\n',
          'groups/assignment.yaml': GROUPS,
          'groups/s-tier.yaml': `survivor:\n  perks:\n    blacklist:\n      - ${groupRule}\n`,
        }),
      ).killers;
    // The group's own ban still prohibits it for The Nurse, an S Tier killer.
    const banned = files('dead_hard');
    expect(banned.the_nurse!.rules.survivor_perks.banned).toEqual(['dead_hard']);
    expect(banned.the_trapper!.rules.survivor_perks.banned).toEqual(['dead_hard']);
    expect(banned.the_blight!.rules.survivor_perks.banned).toEqual(['dead_hard']);
    const exempt = files('{ slug: dead_hard, except: [{ killer: the_nurse }] }');
    expect(exempt.the_nurse!.rules.survivor_perks.banned).toEqual([]);
    expect(exempt.the_trapper!.rules.survivor_perks.banned).toEqual(['dead_hard']);
  });

  it('lets a whitelist exception admit an unlisted entry for one matchup', () => {
    const ruleset = compile(
      workspace({
        'general.yaml': `
survivor:
  items:
    whitelist: [flashlight]
    except:
      - { slug: camping_aid_kit, killer: the_nurse }
`,
      }),
    );
    expect(ruleset.killers.the_nurse!.rules.survivor_items.allowed).toEqual(['camping_aid_kit', 'flashlight']);
    expect(ruleset.killers.the_blight!.rules.survivor_items.allowed).toEqual(['flashlight']);
    expect(ruleset.baseline.rules.survivor_items.allowed).toEqual(['flashlight']);
  });
});

describe('add-on rarities', () => {
  const files = workspace({
    'general.yaml': `
survivor:
  item_addons:
    ban_rarities:
      - rarity: ultra_rare
        except: [{ slug: gel_dressings }]
`,
    'groups/assignment.yaml': GROUPS,
    'groups/a-tier.yaml': `
killer:
  power_addons:
    ban_rarities:
      - very_rare
      - rarity: ultra_rare
        except: [{ slug: bloody_coil, killer: the_trapper }]
`,
    'groups/s-tier.yaml': 'killer:\n  power_addons: { ban_rarities: [ultra_rare] }\n',
    'killers/the_nurse.yaml': 'power_addons: { whitelist: [matchbox, plaid_flannel] }\n',
  });

  it('records an exception on the rarity ban itself', () => {
    const { killers, baseline } = compile(files);
    expect(killers.the_trapper!.rules.killer_power_addons).toMatchObject({
      allowed: ['bloody_coil', 'padded_jaws'],
      banned: ['honing_stone', 'iridescent_stone'],
    });
    expect(baseline.rules.survivor_item_addons.banned).toEqual(['anti_hemorrhagic_syringe', 'brand_new_part']);
  });

  it('keeps an inherited rarity ban in force despite a killer whitelist', () => {
    const rules = compile(files).killers.the_nurse!.rules.killer_power_addons;
    expect(rules.allowed).toEqual(['plaid_flannel']);
    expect(rules.provenance!.matchbox).toMatchObject({ status: 'banned', layer: 'group', checks: [{ kind: 'rarity' }, { kind: 'whitelist', outcome: 'listed' }] });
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
  combo_perks_ban:
    - perks: [eruption, deadlock]
      except: [{ group: a-tier }]
`,
    'groups/assignment.yaml': GROUPS,
    'groups/s-tier.yaml': `
team_constraints:
  item_type_caps:
    med_kit: 0 # No healing
survivor:
  combo_perks_ban: [[balanced_landing, lithe], [bond, kindred]]
`,
    'groups/a-tier.yaml': 'killer:\n  combo_perks_ban: [[hex_ruin, hex_undying]]\n',
  });

  it('accumulates combos without duplicates', () => {
    expect(compile(files).killers.the_nurse!.survivorCombos).toMatchObject([
      { perks: ['lithe', 'balanced_landing'], provenance: { layer: 'general', reason: 'Double exhaustion' } },
      { perks: ['bond', 'kindred'], provenance: { layer: 'group' } },
    ]);
  });

  it('lifts a combination ban only through an exception recorded on it', () => {
    const { killerCombos, survivorCombos } = compile(files).killers.the_trapper!;
    expect(killerCombos.map((combo) => combo.perks)).toEqual([['hex_ruin', 'hex_undying']]);
    expect(survivorCombos.map((combo) => combo.perks)).toEqual([['lithe', 'balanced_landing']]);
    expect(compile(files).killers.the_nurse!.killerCombos.map((combo) => combo.perks)).toEqual([['eruption', 'deadlock']]);
  });

  it('merges team constraints key by key', () => {
    const { teamConstraints } = compile(files).killers.the_nurse!;
    expect(teamConstraints).toMatchObject({ maxPerkRepetition: 1, itemTypeCaps: { med_kit: 0, toolbox: 1 } });
    expect(teamConstraints.provenance).toMatchObject({
      'item_type_caps.med_kit': { layer: 'group', file: 'groups/s-tier.yaml', reason: 'No healing' },
      'item_type_caps.toolbox': { layer: 'general' },
    });
  });

  it('applies the strictest team limit of every scope, resolving per-perk caps within each scope first', () => {
    const limits = workspace({
      'general.yaml': `team_constraints:
  max_perk_repetition: 2
  perk_repetition_overrides: { borrowed_time: 3 } # Safe unhooks
  item_type_caps: { med_kit: 2, toolbox: 1, flashlight: 2 }
`,
      'groups/assignment.yaml': GROUPS,
      'groups/s-tier.yaml': `team_constraints:
  max_perk_repetition: 1 # Variety against the strongest killers
  perk_repetition_overrides: { lithe: 4 }
  item_type_caps: { med_kit: 3, toolbox: 0 }
`,
      'killers/the_nurse.yaml': `killer: the_nurse
team_constraints:
  perk_repetition_overrides: { borrowed_time: 4 }
  item_type_caps: { flashlight: 1 }
`,
    });
    const result = compileRuleset(limits, { catalog });
    const nurse = result.ruleset!.killers.the_nurse!.teamConstraints;
    // S Tier's max of 1 binds Borrowed Time too: no override elsewhere can bypass it. Lithe stays
    // at General's max of 2, since S Tier's own override cannot loosen another scope's limit.
    expect(nurse).toMatchObject({
      maxPerkRepetition: 1,
      perkRepetitionOverrides: { lithe: 2 },
      itemTypeCaps: { med_kit: 2, toolbox: 0, flashlight: 1 },
    });
    expect(nurse.provenance).toMatchObject({
      max_perk_repetition: { file: 'groups/s-tier.yaml', reason: 'Variety against the strongest killers' },
      'perk_repetition_overrides.lithe': { file: 'general.yaml', reason: 'Set by team_constraints.max_perk_repetition' },
      'item_type_caps.med_kit': { file: 'general.yaml' },
      'item_type_caps.toolbox': { file: 'groups/s-tier.yaml' },
      'item_type_caps.flashlight': { file: 'killers/the_nurse.yaml' },
    });
    expect(nurse.perkRepetitionOverrides.borrowed_time).toBeUndefined();
    // Within one scope an override does loosen that scope's own max.
    const trapper = result.ruleset!.killers.the_trapper!.teamConstraints;
    expect(trapper).toMatchObject({ maxPerkRepetition: 2, perkRepetitionOverrides: { borrowed_time: 3 } });
    expect(result.diagnostics.filter((d) => d.code === 'overruled_team_limit')).toMatchObject([
      { file: 'groups/s-tier.yaml', message: expect.stringContaining('looser than general.yaml team_constraints.max_perk_repetition (2)') },
      { file: 'groups/s-tier.yaml', message: expect.stringContaining('looser than general.yaml team_constraints.item_type_caps.med_kit (2)') },
      { file: 'killers/the_nurse.yaml', message: expect.stringContaining('looser than groups/s-tier.yaml team_constraints.max_perk_repetition (1)') },
    ]);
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
    'general.yaml': 'survivor:\n  perks:\n    blacklist:\n      - slug: lithe\n        except: [{ killer: the_nurse }]\n',
    'killers/the_nurse.yaml': 'maps: [coal_tower, wreckers_yard]\n',
  });

  it('bans on top of every other layer, and no exception lifts it', () => {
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
    expect(nurse.rules.survivor_perks.provenance).toMatchObject({
      lithe: { ...ban, checks: [{ outcome: 'exempt' }, { kind: 'hotfix', outcome: 'banned' }] },
      wicked: { status: 'out_of_pool' },
    });
    expect(nurse.rules.killer_perks.provenance!.eruption).toMatchObject(ban);
    expect(nurse.rules.survivor_items.banned).toEqual(['flashlight']);
    // With the only flashlight banned, its add-ons are of no use.
    expect(nurse.rules.survivor_item_addons.banned).toEqual(['bandages', 'battery', 'broken_bulb']);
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

describe('review warnings', () => {
  const warnings = (files: Record<string, string>) =>
    compileRuleset(workspace(files), { catalog }).diagnostics.filter((d) => d.severity === 'warning');

  it('reports an exception that leaves another prohibition in force', () => {
    expect(
      warnings({
        'general.yaml': 'survivor:\n  perks:\n    blacklist:\n      - slug: lithe\n        except: [{ killer: the_nurse }]\n',
        'killers/the_nurse.yaml': 'survivor:\n  perks:\n    blacklist: [lithe]\n',
      }),
    ).toMatchObject([
      {
        code: 'ineffective_exception',
        file: 'general.yaml',
        line: 5,
        message: expect.stringContaining('killers/the_nurse.yaml survivor.perks.blacklist'),
      },
    ]);
  });

  it('reports a whitelist entry banned at another scope', () => {
    expect(
      warnings({
        'general.yaml': 'survivor:\n  perks:\n    blacklist: [lithe]\n',
        'killers/the_nurse.yaml': 'survivor:\n  perks:\n    whitelist: [lithe, bond]\n',
      }),
    ).toMatchObject([{ code: 'whitelist_entry_banned', file: 'killers/the_nurse.yaml', message: expect.stringContaining('the_nurse') }]);
  });

  describe('about lists that narrow each other', () => {
    const TIERS =
      'groups: [{ slug: tier-1 }, { slug: tier-2 }]\nassignments:\n  tier-1: [the_nurse]\n  tier-2: [the_wraith]\n';
    const tiers = (extra: Record<string, string> = {}) => ({
      'pool.yaml': `disabled_killers: [${Object.keys(catalog.killers).filter((slug) => slug !== 'the_nurse' && slug !== 'the_wraith').join(', ')}]\n`,
      'groups/assignment.yaml': TIERS,
      'general.yaml': 'survivor:\n  perks:\n    whitelist: [bond, adrenaline, lithe]\n',
      'groups/tier-1.yaml': 'survivor:\n  perks:\n    whitelist: [bond, adrenaline]\n',
      'groups/tier-2.yaml': 'survivor:\n  perks:\n    whitelist: [bond]\n',
      ...extra,
    });
    const found = (files: Record<string, string>, hotfix?: { bannedSurvivorPerks: string[] }) =>
      compileRuleset(workspace(files), { catalog, hotfix }).diagnostics;

    it('warns only about an entry that is banned for every killer, and sums up the others', () => {
      expect(found(tiers())).toMatchObject([
        { severity: 'warning', code: 'whitelist_entry_banned', line: 3, affected: { entities: ['lithe'], killers: ['the_nurse', 'the_wraith'] } },
        {
          severity: 'info',
          code: 'whitelist_narrowed',
          file: 'general.yaml',
          line: 3,
          affected: { entities: ['adrenaline'], killers: ['the_wraith'], blockedBy: ['groups/tier-2.yaml survivor.perks.whitelist'] },
        },
      ]);
    });

    it('gives one note per list, however long it is', () => {
      const perks = ['bond', 'adrenaline', 'lithe', 'alert', 'kindred', 'streetwise', 'unbreakable'];
      const notes = found(
        tiers({
          'general.yaml': `survivor:\n  perks:\n    whitelist: [${perks.join(', ')}]\n`,
          'groups/tier-1.yaml': 'notes: Nothing banned\n',
        }),
      );
      expect(notes).toHaveLength(1);
      expect(notes[0]).toMatchObject({ code: 'whitelist_narrowed', message: expect.stringMatching(/6 entries .* and 1 more\.$/) });
      expect(notes[0]!.affected!.entities).toHaveLength(6);
    });

    it('does not count killers nobody may play, or a hotfix', () => {
      const disabled = found(tiers({ 'killers/the_nurse.yaml': 'disabled: true\n' }));
      expect(disabled.filter(({ code }) => code === 'whitelist_entry_banned').map(({ affected }) => affected!.entities)).toEqual([['adrenaline'], ['lithe']]);
      expect(found(tiers(), { bannedSurvivorPerks: ['bond', 'adrenaline'] })).toEqual(found(tiers()));
    });

    it('notes a ban that a broader file already makes', () => {
      const wraith = (blacklist: string) => ({ 'killers/the_wraith.yaml': `survivor:\n  perks:\n    blacklist: [${blacklist}]\n` });
      const redundant = (files: Record<string, string>) => found(files).filter(({ code }) => code === 'redundant_ban');
      expect(redundant(tiers(wraith('bond, adrenaline')))).toMatchObject([
        {
          severity: 'info',
          file: 'killers/the_wraith.yaml',
          line: 3,
          column: 23,
          message: '"adrenaline" is already banned for the_wraith by groups/tier-2.yaml survivor.perks.whitelist. This entry has no effect.',
        },
      ]);
    });

    it('notes rarities and combinations that a broader file already bans', () => {
      const redundant = (general: string, group: string) =>
        found({ 'groups/assignment.yaml': 'groups: [{ slug: a }]\nassignments:\n  a: [the_nurse, the_wraith]\n', 'general.yaml': general, 'groups/a.yaml': group }).filter(({ code }) => code === 'redundant_ban');
      const rarity = (entry: string) => `survivor:\n  item_addons:\n    ban_rarities: [${entry}]\n`;
      expect(redundant(rarity('rare'), rarity('rare'))).toMatchObject([
        {
          severity: 'info',
          file: 'groups/a.yaml',
          line: 3,
          message: expect.stringContaining('Every add-on of rarity rare is already banned'),
          affected: { killers: ['the_nurse', 'the_wraith'], category: 'survivor_item_addons', blockedBy: ['general.yaml survivor.item_addons.ban_rarities'] },
        },
      ]);
      // The group still bans the add-on that the General rules let through.
      expect(redundant(rarity('{ rarity: ultra_rare, except: [{ slug: gel_dressings }] }'), rarity('ultra_rare'))).toEqual([]);
      expect(redundant(rarity('rare'), rarity('uncommon'))).toEqual([]);

      for (const [side, key, perks] of [
        ['survivor', 'combo_perks_ban', ['lithe', 'kindred']],
        ['survivor', 'team_combo_perks_ban', ['lithe', 'kindred']],
        ['killer', 'combo_perks_ban', ['hex_ruin', 'hex_undying']],
      ] as const) {
        const combo = (entry: string) => `${side}:\n  ${key}: [${entry}]\n`;
        const reversed = [...perks].reverse();
        expect(redundant(combo(`[${perks.join(', ')}]`), combo(`[${reversed.join(', ')}]`))).toMatchObject([
          { severity: 'info', file: 'groups/a.yaml', line: 2, affected: { entities: reversed, blockedBy: [`general.yaml ${side}.${key}`] } },
        ]);
        expect(redundant(combo(`{ perks: [${perks.join(', ')}], except: [{ killer: the_nurse }] }`), combo(`[${perks.join(', ')}]`))).toEqual([]);
      }
    });

    it('keeps quiet while a ban still decides something', () => {
      const redundant = (files: Record<string, string>) => found(files).filter(({ code }) => code === 'redundant_ban');
      const ban = 'survivor:\n  perks:\n    blacklist: [lithe]\n';
      // The General ban exempts one of the two killers of the group.
      expect(
        redundant({
          'groups/assignment.yaml': 'groups: [{ slug: a }, { slug: b }]\nassignments:\n  a: [the_nurse, the_wraith]\n  b: [the_nurse, the_wraith]\n',
          'general.yaml': 'survivor:\n  perks:\n    blacklist: [{ slug: lithe, except: [{ killer: the_nurse }] }]\n',
          'groups/a.yaml': ban,
        }),
      ).toEqual([]);
      // Neither of two groups is broader than the other.
      expect(
        redundant({
          'groups/assignment.yaml': 'groups: [{ slug: a }, { slug: b }]\nassignments:\n  a: [the_nurse]\n  b: [the_nurse]\n',
          'groups/a.yaml': ban,
          'groups/b.yaml': ban,
        }),
      ).toEqual([]);
    });

    it('says how many findings it leaves out, without notes crowding out warnings', () => {
      const killers = ['the_nurse', 'the_wraith'];
      const perks = Object.values(catalog.perks).filter(({ role }) => role === 'survivor').map(({ slug }) => slug);
      const padded = {
        ...catalog,
        perks: {
          ...catalog.perks,
          ...Object.fromEntries(Array.from({ length: 120 }, (_, i) => [`extra_${i}`, { ...catalog.perks.bond!, slug: `extra_${i}`, names: { en: `Extra ${i}` } }])),
        },
      };
      const extra = Array.from({ length: 120 }, (_, i) => `extra_${i}`).join(', ');
      const { diagnostics } = compileRuleset(
        workspace({
          'general.yaml': `survivor:\n  perks:\n    blacklist: [${extra}]\n`,
          [`killers/${killers[0]}.yaml`]: `survivor:\n  perks:\n    blacklist: [${extra}]\n`,
          [`killers/${killers[1]}.yaml`]: `survivor:\n  perks:\n    whitelist: [${perks[0]}, extra_0]\n`,
        }),
        { catalog: padded },
      );
      expect(diagnostics[0]).toMatchObject({ severity: 'warning', code: 'whitelist_entry_banned' });
      expect(diagnostics.filter(({ code }) => code === 'redundant_ban')).toHaveLength(100);
      expect(diagnostics.at(-1)).toMatchObject({ severity: 'info', code: 'diagnostics_truncated', message: expect.stringContaining('20 more notes') });
    });
  });

  it('reports exceptions that never apply', () => {
    expect(
      warnings({
        'groups/assignment.yaml': GROUPS,
        'groups/s-tier.yaml': 'survivor:\n  perks:\n    blacklist:\n      - slug: lithe\n        except: [{ killer: the_trapper }]\n',
      }),
    ).toMatchObject([{ code: 'unused_exception', message: expect.stringContaining('not assigned to this group') }]);
  });
});

it('produces JSON-safe output that is identical for identical input', () => {
  const files = workspace({ 'groups/assignment.yaml': GROUPS });
  const json = JSON.stringify(compile(files));
  expect(JSON.stringify(compile(files))).toBe(json);
  expect(JSON.parse(json)).toEqual(JSON.parse(JSON.stringify(compile(files))));
});

describe('several groups per killer', () => {
  const BOTH = `groups:
  - slug: s-tier
  - slug: mobile
  - slug: trappers
assignments:
  s-tier: [the_nurse, the_blight]
  mobile: [the_nurse, the_trapper]
  trappers: [the_trapper]
`;
  const reversed = BOTH.replace('  - slug: s-tier\n  - slug: mobile\n', '  - slug: mobile\n  - slug: s-tier\n');
  const perks = (list: string) => `survivor:\n  perks:\n    ${list}\n`;

  it('applies the restrictions of every group, whatever their order', () => {
    const files = workspace({
      'groups/assignment.yaml': BOTH,
      'groups/s-tier.yaml': `${perks('blacklist: [bond]')}  combo_perks_ban: [[lithe, kindred]]\nteam_constraints: { item_type_caps: { med_kit: 2, toolbox: 1 } }\n`,
      'groups/mobile.yaml': `${perks('blacklist: [lithe]')}  combo_perks_ban: [[alert, kindred]]\nteam_constraints: { item_type_caps: { med_kit: 1, toolbox: 2 } }\n`,
    });
    const result = compileRuleset(files, { catalog });
    expect(result.diagnostics).toEqual([]);
    const { the_nurse: nurse, the_blight: blight, the_trapper: trapper, the_oni: oni } = result.ruleset!.killers;
    expect(nurse!.groupSlugs).toEqual(['s-tier', 'mobile']);
    expect(nurse!.rules.survivor_perks.banned).toEqual(['bond', 'lithe']);
    expect(nurse!.survivorCombos).toHaveLength(2);
    expect(nurse!.teamConstraints.itemTypeCaps).toEqual({ med_kit: 1, toolbox: 1 });
    expect(blight!.rules.survivor_perks.banned).toEqual(['bond']);
    expect(trapper!.rules.survivor_perks.banned).toEqual(['lithe']);
    expect(oni!.groupSlugs).toEqual([]);

    const swapped = compile({ ...files, 'groups/assignment.yaml': reversed }).killers.the_nurse!;
    expect(swapped.groupSlugs).toEqual(['mobile', 's-tier']);
    expect(swapped.rules.survivor_perks.banned).toEqual(nurse!.rules.survivor_perks.banned);
    expect(swapped.teamConstraints.itemTypeCaps).toEqual(nurse!.teamConstraints.itemTypeCaps);
  });

  it('lifts a ban when any one group is exempt, but only that ban', () => {
    const files = workspace({
      'general.yaml': perks('blacklist: [{ slug: bond, except: [{ group: mobile }] }, { slug: lithe, except: [{ group: mobile }] }]'),
      'groups/assignment.yaml': BOTH,
      'groups/s-tier.yaml': perks('blacklist: [lithe]'),
    });
    const { killers } = compile(files);
    expect(killers.the_nurse!.rules.survivor_perks.banned).toEqual(['lithe']);
    expect(killers.the_trapper!.rules.survivor_perks.banned).toEqual([]);
    expect(killers.the_blight!.rules.survivor_perks.banned).toEqual(['bond', 'lithe']);
  });

  it('lets a group exempt the members it shares with another group', () => {
    const rule = (group: string) =>
      workspace({
        'groups/assignment.yaml': BOTH,
        'groups/s-tier.yaml': `${perks(`blacklist: [{ slug: bond, except: [{ group: ${group} }] }]`)}  combo_perks_ban: [{ perks: [lithe, kindred], except: [{ group: ${group} }] }]\n`,
      });
    const { killers } = compile(rule('mobile'));
    expect(killers.the_nurse!.rules.survivor_perks.banned).toEqual([]);
    expect(killers.the_nurse!.survivorCombos).toEqual([]);
    expect(killers.the_blight!.rules.survivor_perks.banned).toEqual(['bond']);
    expect(killers.the_blight!.survivorCombos).toHaveLength(1);
    expect(compileRuleset(rule('trappers'), { catalog }).diagnostics).toMatchObject([
      { code: 'unused_exception', message: expect.stringContaining('no killer belongs to both "s-tier" and "trappers"') },
      { code: 'unused_exception' },
    ]);
  });

  it('warns when whitelists of several groups leave nothing to choose from', () => {
    const items = (list: string) => `survivor:\n  items: { whitelist: [${list}] }\n`;
    const files = (mobile: string) =>
      workspace({ 'groups/assignment.yaml': BOTH, 'groups/s-tier.yaml': items('flashlight'), 'groups/mobile.yaml': items(mobile) });
    const codes = (mobile: string) => compileRuleset(files(mobile), { catalog }).diagnostics.filter((d) => d.code === 'category_fully_banned');
    expect(codes('camping_aid_kit')).toMatchObject([
      { severity: 'warning', message: expect.stringMatching(/No items are left for the_nurse: groups\/mobile\.yaml .*groups\/s-tier\.yaml/) },
    ]);
    expect(codes('camping_aid_kit, flashlight')).toEqual([]);
    // One list that bans everything on its own is reported as an empty whitelist instead.
    expect(codes('')).toEqual([]);
  });

  it('compares team limits with broader scopes only, not with other groups', () => {
    const limit = (value: number) => `team_constraints: { item_type_caps: { med_kit: ${value} } }\n`;
    const files = workspace({
      'general.yaml': limit(2),
      'groups/assignment.yaml': BOTH,
      'groups/s-tier.yaml': limit(0),
      'groups/mobile.yaml': limit(1),
      'groups/trappers.yaml': limit(3),
    });
    expect(compileRuleset(files, { catalog }).diagnostics).toMatchObject([
      { code: 'overruled_team_limit', file: 'groups/trappers.yaml', message: expect.stringContaining('looser than general.yaml') },
    ]);
  });
});
