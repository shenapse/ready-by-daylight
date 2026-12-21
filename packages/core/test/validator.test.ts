import { describe, expect, it } from 'vitest';
import {
  type BuildLoadout,
  type CompiledRuleset,
  type KillerBuildSlot,
  type SurvivorBuildSlot,
  validateBuild,
} from '../src/index.js';
import { catalog, compile, TIERS, workspace } from './fixture.js';

const survivor = (slot: Partial<SurvivorBuildSlot> = {}): SurvivorBuildSlot => ({ perks: [], addons: [], ...slot });
const killer = (slot: Partial<KillerBuildSlot> = {}): KillerBuildSlot => ({
  killerSlug: 'the_nurse',
  perks: [],
  addons: [],
  ...slot,
});
const soloKiller = (slot: Partial<KillerBuildSlot>): BuildLoadout => ({ mode: 'solo_killer', killer: killer(slot) });
const soloSurvivor = (slot: Partial<SurvivorBuildSlot>, against?: string | null): BuildLoadout => ({
  mode: 'solo_survivor',
  againstKillerSlug: against,
  survivor: survivor(slot),
});
const squad = (survivors: Partial<SurvivorBuildSlot>[], slot: Partial<KillerBuildSlot> = {}): BuildLoadout => ({
  mode: 'full_squad',
  killer: killer(slot),
  survivors: survivors.map(survivor),
});

const survivorSquad = (survivors: Partial<SurvivorBuildSlot>[], against?: string | null): BuildLoadout => ({
  mode: 'survivor_squad',
  againstKillerSlug: against,
  survivors: survivors.map(survivor),
});

const violations = (build: BuildLoadout, ruleset?: CompiledRuleset | null) =>
  validateBuild(build, ruleset, catalog).violations;
const codes = (build: BuildLoadout, ruleset?: CompiledRuleset | null) => violations(build, ruleset).map((v) => v.code);

describe('without a ruleset', () => {
  it('accepts legal builds in every mode', () => {
    const legalSurvivor = {
      perks: ['dead_hard', null, 'bond', 'adrenaline'],
      item: 'camping_aid_kit',
      addons: ['bandages', 'gauze_roll'],
      offering: 'annotated_blueprint',
    };
    const legalKiller = { perks: ['hex_ruin', 'eruption', null, null], addons: ['matchbox', null], offering: 'ebony_memento_mori' };
    expect(validateBuild(soloKiller(legalKiller), null, catalog)).toEqual({ isValid: true, mode: 'solo_killer', violations: [] });
    expect(codes(soloSurvivor(legalSurvivor))).toEqual([]);
    expect(codes(squad([legalSurvivor, legalSurvivor, legalSurvivor, legalSurvivor], legalKiller))).toEqual([]);
    expect(validateBuild(survivorSquad([legalSurvivor, legalSurvivor, {}, {}]), null, catalog)).toEqual({
      isValid: true,
      mode: 'survivor_squad',
      violations: [],
    });
  });

  it('finds duplicates on the same player and marks both slots', () => {
    const [perk, addon] = violations(
      soloSurvivor({ perks: ['bond', 'alert', null, 'bond'], item: 'camping_aid_kit', addons: ['bandages', 'bandages'] }),
    );
    const slot = { role: 'survivor', survivorIndex: 0 };
    expect(perk).toMatchObject({
      code: 'duplicate_perk',
      slotRef: { ...slot, slotType: 'perk', slotIndex: 3 },
      relatedSlotRefs: [{ slotIndex: 0 }, { slotIndex: 3 }],
      i18nKey: 'violation.duplicate_perk',
      i18nParams: { perk: 'Bond' },
      message: 'Bond is equipped more than once by Survivor 1.',
    });
    expect(addon).toMatchObject({ code: 'duplicate_addon', slotRef: { ...slot, slotType: 'addon', slotIndex: 1 } });
    expect(codes(soloKiller({ addons: ['matchbox', 'matchbox'] }))).toEqual(['duplicate_addon']);
  });

  it('checks that add-ons fit', () => {
    expect(violations(soloKiller({ addons: ['padded_jaws'] }))).toMatchObject([
      { code: 'addon_wrong_killer', i18nParams: { addon: 'Padded Jaws', killer: 'The Trapper' } },
    ]);
    expect(codes(soloSurvivor({ item: 'flashlight', addons: ['battery', 'bandages'] }))).toEqual(['addon_wrong_item_type']);
    expect(codes(soloSurvivor({ addons: ['bandages'] }))).toEqual(['addon_without_item']);
  });

  it('checks roles, slot limits and unknown slugs', () => {
    expect(codes(soloSurvivor({ perks: ['hex_ruin'], offering: 'cut_coin' }))).toEqual(['wrong_role', 'wrong_role']);
    expect(codes(soloKiller({ perks: ['hex_ruin', 'hex_undying', 'eruption', 'deadlock', 'enduring'] }))).toEqual(['too_many_perks']);
    expect(codes(soloSurvivor({ item: 'camping_aid_kit', addons: ['bandages', 'gauze_roll', 'styptic_agent'] }))).toEqual(['too_many_addons']);
    expect(codes(squad([{}, {}, {}, {}, {}]))).toEqual(['too_many_survivors']);
    expect(codes(survivorSquad([{}, {}, {}, {}, {}]))).toEqual(['too_many_survivors']);
    expect(codes(survivorSquad([{}], 'the_toString'))).toEqual(['unknown_entity']);
    expect(codes(soloKiller({ killerSlug: 'the_toString', perks: ['constructor'] }))).toEqual(['unknown_entity', 'unknown_entity']);
  });

  it('localizes entity names in i18nParams and keeps the message English', () => {
    const { violations: [violation] } = validateBuild(
      soloSurvivor({ perks: ['dead_hard', 'dead_hard'] }), null, catalog, { locale: 'ja' },
    );
    expect(violation).toMatchObject({
      i18nParams: { perk: 'デッド・ハード' },
      message: 'Dead Hard is equipped more than once by Survivor 1.',
    });
  });
});

describe('entity rules', () => {
  const ruleset = compile(
    workspace({
      'pool.yaml': 'until_chapter: chapter_34\n',
      'general.yaml': `
survivor:
  perks:
    blacklist:
      - { slug: adrenaline, except: [{ tier: s-tier }] } # Too strong
  items: { blacklist: [flashlight] }
  item_addons: { blacklist: [gauze_roll] }
  offerings: { blacklist: [vigo_s_shroud] }
killer:
  perks: { blacklist: [deadlock] }
  offerings: { blacklist: [cut_coin] }
`,
      'tiers/assignment.yaml': TIERS,
      'tiers/s-tier.yaml': 'survivor:\n  perks: { blacklist: [bond] }\nkiller:\n  power_addons: { ban_rarities: [ultra_rare] }\n',
      'killers/the_blight.yaml': 'disabled: true # Broken\n',
      'changelog/v2.md': 'x',
    }),
  );

  it('checks a survivor squad against its opponent, or the general rules without one', () => {
    const team = [{}, { perks: ['adrenaline'] }, {}, { perks: ['bond'] }];
    const atSurvivor = (survivorIndex: number) => ({ slotRef: { role: 'survivor', survivorIndex } });
    for (const against of [undefined, null]) {
      expect(violations(survivorSquad(team, against), ruleset)).toMatchObject([{ code: 'perk_banned', ...atSurvivor(1) }]);
    }
    // General rules spare S tier from the Adrenaline ban; S tier bans Bond.
    expect(violations(survivorSquad(team, 'the_nurse'), ruleset)).toMatchObject([
      { code: 'perk_banned', ...atSurvivor(3), provenance: { file: 'tiers/s-tier.yaml' } },
    ]);
    expect(violations(survivorSquad([{}], 'the_blight'), ruleset)).toMatchObject([
      { code: 'killer_disabled', slotRef: { role: 'killer', slotType: 'character' } },
    ]);
  });

  it('explains bans with slot, names and provenance', () => {
    const result = validateBuild(soloSurvivor({ perks: [null, 'adrenaline'] }, 'the_trapper'), ruleset, catalog);
    expect(result).toEqual({
      isValid: false,
      mode: 'solo_survivor',
      rulesetRef: { slug: 'test-league', version: 'v2' },
      violations: [
        {
          code: 'perk_banned',
          slotRef: { role: 'survivor', survivorIndex: 0, slotType: 'perk', slotIndex: 1 },
          entitySlugs: ['adrenaline'],
          i18nKey: 'violation.perk_banned',
          i18nParams: { perk: 'Adrenaline' },
          message: 'Adrenaline is banned.',
          provenance: {
            status: 'banned',
            layer: 'general',
            file: 'general.yaml',
            reason: 'Too strong',
            checks: [
              {
                outcome: 'banned',
                kind: 'blacklist',
                layer: 'general',
                file: 'general.yaml',
                path: ['survivor', 'perks', 'blacklist', 0],
                reason: 'Too strong',
              },
            ],
          },
        },
      ],
    });
  });

  it('checks every slot type', () => {
    expect(
      codes(squad(
        [{ perks: ['bond', 'wicked'], item: 'flashlight' }, { item: 'camping_aid_kit', addons: ['gauze_roll'], offering: 'vigo_s_shroud' }],
        { perks: ['deadlock'], addons: ['matchbox'], offering: 'cut_coin' },
      ), ruleset),
    ).toEqual([
      'perk_banned',
      'addon_banned',
      'offering_banned',
      'perk_banned',
      'perk_out_of_pool',
      'item_banned',
      'addon_banned',
      'offering_banned',
    ]);
  });

  it('uses the rules of the opposing killer, or the general rules without one', () => {
    const build = { perks: ['adrenaline'] };
    expect(codes(soloSurvivor(build, 'the_nurse'), ruleset)).toEqual([]);
    expect(codes(soloSurvivor(build), ruleset)).toEqual(['perk_banned']);
  });

  it('flags disabled and out-of-pool killers for both sides', () => {
    expect(violations(soloKiller({ killerSlug: 'the_blight' }), ruleset)).toMatchObject([
      { code: 'killer_disabled', slotRef: { role: 'killer', slotType: 'character' }, provenance: { reason: 'Broken' } },
    ]);
    expect(codes(soloSurvivor({}, 'the_ghoul'), ruleset)).toEqual(['killer_out_of_pool']);
  });

  it('treats entities released after the ruleset was compiled as out of pool', () => {
    const newer = {
      ...catalog,
      perks: { ...catalog.perks, brand_new: { ...catalog.perks.bond!, slug: 'brand_new' } },
    };
    const { violations: found } = validateBuild(soloSurvivor({ perks: ['brand_new'] }, 'the_nurse'), ruleset, newer);
    expect(found.map((v) => v.code)).toEqual(['perk_out_of_pool']);
  });
});

describe('combos and team constraints', () => {
  const ruleset = compile(
    workspace({
      'general.yaml': `
team_constraints:
  max_perk_repetition: 1
  perk_repetition_overrides: { borrowed_time: 2, alert: 0 }
  item_type_caps: { med_kit: 1, key: 0 }
  team_perk_tag_caps: { boon: 1 }
  individual_perk_tag_caps: { exhaustion: 1 }
survivor:
  combo_perks_ban: [[for_the_people, buckle_up]]
  team_combo_perks_ban: [[prove_thyself, streetwise]]
killer:
  combo_perks_ban: [[hex_ruin, hex_undying]]
`,
    }),
  );

  it('applies individual combos per player', () => {
    expect(codes(squad([{ perks: ['for_the_people'] }, { perks: ['buckle_up'] }]), ruleset)).toEqual([]);
    expect(violations(squad([{}, { perks: ['buckle_up', null, 'for_the_people'] }]), ruleset)).toMatchObject([
      {
        code: 'combo_banned',
        slotRef: { survivorIndex: 1, slotIndex: 2 },
        relatedSlotRefs: [{ slotIndex: 2 }, { slotIndex: 0 }],
        entitySlugs: ['for_the_people', 'buckle_up'],
        i18nParams: { perks: 'For The People + Buckle Up' },
        provenance: { layer: 'general' },
      },
    ]);
    expect(codes(soloKiller({ perks: ['hex_undying', 'hex_ruin'] }), ruleset)).toEqual(['combo_banned']);
  });

  it('applies team combos across players and within one player', () => {
    expect(violations(squad([{ perks: ['streetwise'] }, {}, {}, { perks: ['prove_thyself'] }]), ruleset)).toMatchObject([
      { code: 'team_combo_banned', relatedSlotRefs: [{ survivorIndex: 3 }, { survivorIndex: 0 }] },
    ]);
    expect(codes(soloSurvivor({ perks: ['streetwise', 'prove_thyself'] }), ruleset)).toEqual(['team_combo_banned']);
  });

  it('limits perk repetition, honoring per-perk overrides', () => {
    const team = (perk: string, count: number) => squad(Array.from({ length: count }, () => ({ perks: [perk] })));
    expect(violations(team('bond', 3), ruleset)).toMatchObject([
      {
        code: 'perk_repetition_exceeded',
        slotRef: { survivorIndex: 1 },
        relatedSlotRefs: [{}, {}, {}],
        i18nParams: { perk: 'Bond', count: 3, limit: 1 },
        provenance: { status: 'banned', file: 'general.yaml' },
      },
    ]);
    expect(codes(team('borrowed_time', 2), ruleset)).toEqual([]);
    expect(codes(team('borrowed_time', 3), ruleset)).toEqual(['perk_repetition_exceeded']);
    expect(codes(soloSurvivor({ perks: ['alert'] }), ruleset)).toEqual(['perk_repetition_exceeded']);
  });

  it('applies every team rule to a survivor squad without an opponent', () => {
    const team = survivorSquad([
      { perks: ['bond', 'boon_circle_of_healing', 'streetwise'], item: 'camping_aid_kit' },
      {},
      { perks: ['prove_thyself', 'boon_shadow_step'] },
      { perks: ['bond'], item: 'first_aid_kit' },
    ]);
    expect(violations(team, ruleset)).toMatchObject([
      { code: 'team_combo_banned', relatedSlotRefs: [{ survivorIndex: 2 }, { survivorIndex: 0 }] },
      { code: 'perk_repetition_exceeded', slotRef: { survivorIndex: 3 }, entitySlugs: ['bond'] },
      { code: 'item_type_cap_exceeded', slotRef: { survivorIndex: 3 } },
      { code: 'team_perk_tag_cap_exceeded', slotRef: { survivorIndex: 2 } },
    ]);
  });

  it('reports a perk doubled by one player only as a duplicate', () => {
    expect(codes(squad([{ perks: ['bond', 'bond'] }]), ruleset)).toEqual(['duplicate_perk']);
  });

  it('caps item types across the team', () => {
    expect(violations(squad([{ item: 'camping_aid_kit' }, { item: 'flashlight' }, { item: 'first_aid_kit' }]), ruleset)).toMatchObject([
      {
        code: 'item_type_cap_exceeded',
        slotRef: { role: 'survivor', survivorIndex: 2, slotType: 'item' },
        i18nParams: { itemType: 'med_kit', count: 2, limit: 1 },
      },
    ]);
    expect(codes(soloSurvivor({ item: 'skeleton_key' }), ruleset)).toEqual(['item_type_cap_exceeded']);
  });

  it('caps perk tags per team and per player', () => {
    const boons = [{ perks: ['boon_circle_of_healing'] }, { perks: ['boon_shadow_step'] }];
    expect(violations(squad(boons), ruleset)).toMatchObject([
      { code: 'team_perk_tag_cap_exceeded', slotRef: { survivorIndex: 1 }, i18nParams: { tag: 'boon', count: 2, limit: 1 } },
    ]);
    expect(codes(squad([{ perks: ['lithe'] }, { perks: ['dead_hard'] }]), ruleset)).toEqual([]);
    expect(violations(squad([{}, {}, { perks: ['lithe', 'bond', 'dead_hard'] }]), ruleset)).toMatchObject([
      { code: 'individual_perk_tag_cap_exceeded', slotRef: { survivorIndex: 2, slotIndex: 2 } },
    ]);
  });
});
