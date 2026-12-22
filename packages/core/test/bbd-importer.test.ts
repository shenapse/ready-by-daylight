import { describe, expect, it } from 'vitest';
import { importLegacyBbdJson, MAX_GROUPS_PER_KILLER } from '../src/index.js';
import { catalog, compile } from './fixture.js';

const killer = (Name: string, extra: object = {}) => ({
  Name,
  KillerNotes: '',
  IsDisabled: false,
  Map: ['0', '1'],
  BalanceTiers: [0, 1],
  SurvivorBalanceTiers: [0, 1],
  AntiFacecampPermitted: false,
  KillerIndvPerkBans: [],
  KillerComboPerkBans: [],
  SurvivorIndvPerkBans: [],
  SurvivorComboPerkBans: [],
  SurvivorWhitelistedPerks: [],
  SurvivorWhitelistedComboPerks: [],
  KillerWhitelistedPerks: [],
  KillerWhitelistedComboPerks: [],
  AddonTiersBanned: [],
  IndividualAddonBans: [],
  ItemWhitelist: [7, 4],
  AddonWhitelist: { 'Med-Kit': { Addons: [0] }, Flashlight: { Addons: [0] }, Key: { Addons: [] } },
  SurvivorOfferings: [0, 5],
  KillerOfferings: [5],
  ...extra,
});

const preset = {
  Name: 'Old League: Season 9',
  Version: 1723035499,
  MaxPerkRepetition: 1,
  GlobalNotes: 'Be nice: always',
  Tiers: [
    { Name: 'General', SurvivorIndvPerkBans: ['4', '5'], KillerIndvPerkBans: ['105'], SurvivorComboPerkBans: [['1', '2']], KillerComboPerkBans: [['103', '104']] },
    { Name: 'Iridescent ', SurvivorIndvPerkBans: [], KillerIndvPerkBans: ['101'], SurvivorComboPerkBans: [], KillerComboPerkBans: [] },
    { Name: 'Gold', SurvivorIndvPerkBans: ['3'], KillerIndvPerkBans: [], SurvivorComboPerkBans: [], KillerComboPerkBans: [] },
  ],
  KillerOverride: [
    killer('The Nurse', { IndividualAddonBans: [79, 'Heavy Panting'], KillerNotes: 'Careful', ItemWhitelist: [7, 8, 4] }),
    killer('The Trapper', {
      BalanceTiers: [0, 2],
      SurvivorBalanceTiers: [0, 2],
      AddonTiersBanned: [4],
      SurvivorIndvPerkBans: ['6', '4'],
      SurvivorWhitelistedPerks: ['5'],
      KillerWhitelistedComboPerks: [['104', '103']],
      AntiFacecampPermitted: true,
    }),
    killer('The Wraith', { BalanceTiers: [0, 1], SurvivorBalanceTiers: [0, 2] }),
    killer('The Oni', { IsDisabled: true, BalanceTiers: [0], SurvivorBalanceTiers: [0], ItemWhitelist: [] }),
  ],
};

const { files, warnings } = importLegacyBbdJson(preset, catalog);
const ruleset = compile(files);

describe('importLegacyBbdJson', () => {
  it('splits the preset into one file per scope', () => {
    expect(Object.keys(files).sort()).toEqual([
      'general.yaml',
      'groups/assignment.yaml',
      'groups/gold.yaml',
      'groups/iridescent.yaml',
      'killers/the_nurse.yaml',
      'killers/the_oni.yaml',
      'killers/the_trapper.yaml',
      'killers/the_wraith.yaml',
      'manifest.yaml',
    ]);
    expect(ruleset).toMatchObject({ slug: 'old-league-season-9', name: 'Old League: Season 9', general: { notes: 'Be nice: always' } });
    expect(ruleset.groups.map(({ slug, killerSlugs }) => [slug, killerSlugs])).toEqual([
      ['iridescent', ['the_nurse', 'the_wraith']],
      ['gold', ['the_trapper', 'the_wraith']],
    ]);
  });

  it('writes readable slugs and only what differs per killer', () => {
    expect(files['killers/the_nurse.yaml']).toBe(`killer: the_nurse

notes: Careful

maps:
  - coal_tower
  - wreckers_yard

power_addons:
  blacklist:
    - matchbox
    - heavy_panting

survivor:
  items:
    whitelist:
      - camping_aid_kit
      - first_aid_kit
      - flashlight
`);
  });

  it('preserves effective rules, including whitelisted perks and combos', () => {
    const { the_trapper: trapper, the_nurse: nurse, the_oni: oni } = ruleset.killers;
    expect(nurse!.rules.killer_perks.banned).toEqual(['corrupt_intervention', 'scourge_hook_pain_resonance']);
    expect(nurse!.rules.survivor_item_addons.allowed).toEqual(['bandages', 'battery']);
    expect(trapper).toMatchObject({
      groupSlugs: ['gold'],
      antiFacecampPermitted: true,
      killerCombos: [],
      survivorCombos: [{ perks: ['dead_hard', 'sprint_burst'] }],
    });
    expect(trapper!.rules.survivor_perks.banned).toEqual(['adrenaline', 'deliverance', 'lithe']);
    expect(trapper!.rules.killer_power_addons.banned).toEqual(['bloody_coil', 'iridescent_stone']);
    expect(oni!.status).toBe('banned');
    expect(oni!.rules.survivor_items.allowed).toEqual([]);
  });

  it('resolves offering IDs separately for each role', () => {
    expect(ruleset.baseline.rules.survivor_offerings.allowed).toEqual(['bloodied_blueprint', 'vigo_s_shroud']);
    expect(ruleset.baseline.rules.killer_offerings.allowed).toEqual(['cut_coin']);
  });

  it('keeps a killer in every tier it uses, on either side', () => {
    const { rules, groupSlugs } = ruleset.killers.the_wraith!;
    expect(groupSlugs).toEqual(['iridescent', 'gold']);
    expect(rules.survivor_perks.banned).toEqual(['adrenaline', 'lithe', 'unbreakable']);
    expect(rules.killer_perks.banned).toEqual(['corrupt_intervention', 'scourge_hook_pain_resonance']);
    // Neither tier has rules for the side it was not used on.
    expect(warnings).not.toContainEqual(expect.stringContaining('The Wraith'));
  });

  it('counts distinct non-general tiers across both sides before writing a workspace', () => {
    const indexes = Array.from({ length: MAX_GROUPS_PER_KILLER + 1 }, (_, i) => i);
    const convert = (extra: number[]) => importLegacyBbdJson({
      ...preset,
      Tiers: [{ Name: 'General' }, ...indexes.map((i) => ({ Name: `Tier ${i}` }))],
      KillerOverride: [killer('The Nurse', { BalanceTiers: indexes, SurvivorBalanceTiers: [0, 1, ...extra] })],
    }, catalog);
    expect(compile(convert([]).files).killers.the_nurse!.groupSlugs).toHaveLength(MAX_GROUPS_PER_KILLER);
    expect(() => convert([MAX_GROUPS_PER_KILLER + 1])).toThrow(
      new RegExp(`The Nurse.*${MAX_GROUPS_PER_KILLER + 1}.*${MAX_GROUPS_PER_KILLER}`),
    );
  });

  it('exempts a killer from the side of a tier it did not use, with a warning', () => {
    const result = importLegacyBbdJson(
      {
        ...preset,
        Tiers: [preset.Tiers[0], { ...preset.Tiers[1], SurvivorIndvPerkBans: ['6'], SurvivorComboPerkBans: [['3', '6']] }, preset.Tiers[2]],
        KillerOverride: [killer('The Nurse'), killer('The Wraith', { SurvivorBalanceTiers: [0, 2] })],
      },
      catalog,
    );
    const { killers } = compile(result.files);
    const perks = (slug: string) => killers[slug]!.rules.survivor_perks.banned;
    expect(perks('the_nurse')).toHaveLength(3);
    expect(perks('the_wraith')).toEqual(['adrenaline', 'lithe', 'unbreakable']);
    expect(killers.the_nurse!.survivorCombos).toHaveLength(2);
    expect(killers.the_wraith!.survivorCombos).toHaveLength(1);
    expect(result.warnings).toContainEqual(expect.stringMatching(/The Wraith uses "Iridescent" for one side only/));
  });

  it('warns about killers the preset does not cover', () => {
    expect(warnings).toContainEqual(expect.stringMatching(/no rules for the_artist, .*the_ghoul/));
  });

  it('skips unknown IDs and reports each once', () => {
    const result = importLegacyBbdJson(
      {
        ...preset,
        Tiers: [
          { Name: 'General', SurvivorIndvPerkBans: ['999', '1'], SurvivorComboPerkBans: [['1', '2', '999']] },
          { Name: 'Gold', SurvivorIndvPerkBans: [999] },
        ],
        KillerOverride: [killer('The Nurse'), killer('The Newcomer')],
      },
      catalog,
    );
    const { baseline } = compile(result.files);
    expect(baseline.rules.survivor_perks.banned).toEqual(['dead_hard']);
    expect(baseline.survivorCombos).toEqual([]);
    expect(result.warnings.filter((warning) => warning.includes('"999"'))).toEqual([
      'Skipped unknown Survivor perk "999", used in tier "General" and 1 more.',
    ]);
    expect(result.warnings).toContainEqual(expect.stringContaining('"The Newcomer"'));
  });

  it('rejects anything that is not a preset', () => {
    expect(() => importLegacyBbdJson({ foo: 1 }, catalog)).toThrow(/Not a Balanced by Daylight preset/);
    expect(() => importLegacyBbdJson(null, catalog)).toThrow(/Not a Balanced by Daylight preset/);
  });
});
