import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  type BalancingFileMap,
  compileRuleset,
  mutateKillerGroups,
  packBundleZip,
  unpackBundleZip,
  validateBuild,
} from '../src/index.js';
import { realCatalog as catalog } from './fixture.js';

const root = fileURLToPath(new URL('../../../examples/sample-league/', import.meta.url));
const files: BalancingFileMap = Object.fromEntries(
  readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((path) => /\.(yaml|md)$/.test(path))
    .map((path) => [path.replaceAll('\\', '/'), readFileSync(root + path, 'utf8')]),
);

const compile = (input: BalancingFileMap = files) => {
  const result = compileRuleset(input, { catalog });
  if (!result.ruleset) throw new Error(JSON.stringify(result.diagnostics, null, 2));
  return result.ruleset;
};

const TIERS = {
  'tier-1': ['the_nurse', 'the_blight'],
  'tier-2': ['the_slasher'],
  'tier-3': ['the_oni', 'the_nightmare', 'the_mastermind', 'the_clown', 'the_artist'],
  'tier-4': ['the_unknown', 'the_lich', 'the_doctor', 'the_demogorgon', 'the_cenobite'],
  'tier-5': ['the_wraith', 'the_ghost_face', 'the_dredge'],
};

describe('examples/sample-league', () => {
  it('compiles without errors or warnings', () => {
    const result = compileRuleset(files, { catalog });
    // Tier 5 bans Lightweight itself, which the General rules ban as well.
    expect(result.diagnostics).toMatchObject([{ severity: 'info', code: 'redundant_ban', file: 'groups/tier-5.yaml', affected: { entities: ['lightweight'] } }]);
    expect(result.ruleset).toMatchObject({ slug: 'sample-league', version: 'v1.0.0', catalogVersion: '2026.9.30' });
  });

  it('has its changelog in two languages', () => {
    const { changelog } = compile();
    expect(changelog).toHaveLength(1);
    for (const { title, body } of changelog) {
      expect(Object.keys(title!)).toEqual(['en', 'ja']);
      expect(Object.keys(body)).toEqual(['en', 'ja']);
    }
  });

  it('puts exactly the killers of the five tiers in the pool', () => {
    const { killers, groups } = compile();
    expect(groups.map(({ slug }) => slug)).toEqual(Object.keys(TIERS));
    const played = Object.values(killers).filter(({ status }) => status === 'allowed').map(({ killerSlug }) => killerSlug);
    expect(played.sort()).toEqual(Object.values(TIERS).flat().sort());
    for (const [tier, slugs] of Object.entries(TIERS)) {
      for (const slug of slugs) expect(killers[slug]!.groupSlugs).toEqual([tier]);
    }
    expect(killers.the_hillbilly!.status).toBe('out_of_pool');
    expect(killers.the_ghoul!.status).toBe('out_of_pool');
  });

  it('resolves general, tier and killer rules together', () => {
    const { killers } = compile();
    const nurse = killers.the_nurse!;
    expect(nurse.maps.allowed).toEqual(['coal_tower_1', 'dead_dawg_saloon']);
    expect(nurse.rules.killer_power_addons.banned).toEqual(
      expect.arrayContaining(['matchbox', 'torn_bookmark', 'heavy_panting']),
    );
    expect(nurse.rules.killer_perks.banned).toEqual(
      expect.arrayContaining(['hex_undying', 'scourge_hook_pain_resonance', 'agitation', 'grim_embrace', 'hex_ruin', 'no_holds_barred']),
    );
    expect(nurse.rules.killer_perks.banned).not.toContain('eruption');
    expect(nurse.killerCombos.map(({ perks }) => perks)).toEqual([['eruption', 'pop_goes_the_weasel']]);
    expect(nurse.rules.survivor_perks.banned).toEqual(expect.arrayContaining(['saboteur', 'borrowed_time', 'kindred']));
    expect(nurse.rules.survivor_perks.banned).not.toContain('dead_hard');
    expect(nurse.survivorCombos.map(({ perks }) => perks)).toEqual([
      ['parental_guidance', 'will_to_live'],
      ['plot_twist', 'will_to_live'],
    ]);
    expect(nurse.rules.killer_offerings.allowed).toEqual(['cut_coin']);
    expect(nurse.teamConstraints).toMatchObject({
      maxPerkRepetition: 1,
      itemTypeCaps: { med_kit: 1, toolbox: 1, flashlight: 1, firecracker: 1, key: 0, map: 0 },
    });

    // Tier 1 bans neither Brutal Strength nor Infectious Fright for The Nurse: only The Blight's file does.
    expect(nurse.rules.killer_perks.banned).not.toContain('brutal_strength');
    expect(killers.the_blight!.rules.killer_perks.banned).toEqual(expect.arrayContaining(['brutal_strength', 'infectious_fright']));
    expect(killers.the_blight!.maps.allowed).toEqual(['mount_ormond_resort', 'suffocation_pit']);
  });

  it('removes items tier by tier and bans more Survivor perks', () => {
    const { killers } = compile();
    const caps = (slug: string) => killers[slug]!.teamConstraints.itemTypeCaps;
    expect(caps('the_slasher')).toMatchObject({ med_kit: 0, toolbox: 0, flashlight: 1, firecracker: 1 });
    expect(caps('the_oni')).toMatchObject({ med_kit: 0, toolbox: 0, flashlight: 1, firecracker: 1 });
    expect(caps('the_doctor')).toMatchObject({ med_kit: 0, toolbox: 0, flashlight: 0, firecracker: 0 });
    expect(caps('the_dredge')).toMatchObject({ med_kit: 0, toolbox: 0, flashlight: 0, firecracker: 0 });

    const banned = (slug: string) => killers[slug]!.rules.survivor_perks.banned;
    expect(banned('the_slasher')).toContain('kindred');
    expect(banned('the_slasher')).not.toContain('dead_hard');
    expect(banned('the_oni')).toEqual(expect.arrayContaining(['dead_hard', 'will_to_live', 'lithe']));
    expect(banned('the_oni')).not.toContain('sprint_burst');
    expect(banned('the_clown')).toEqual(expect.arrayContaining(['dead_hard', 'sprint_burst']));
    expect(banned('the_cenobite')).toEqual(expect.arrayContaining(['sprint_burst', 'head_on', 'fixated', 'mettle_of_man']));
    expect(banned('the_ghost_face')).toEqual(expect.arrayContaining(['premonition', 'spine_chill', 'eyes_of_belmont']));
    expect(banned('the_doctor')).not.toContain('premonition');
    expect(banned('the_wraith')).toContain('head_on');
    expect(banned('the_ghost_face')).not.toContain('head_on');

    // Hex: Ruin is banned in Tier 1 and Tier 5 only.
    expect(killers.the_wraith!.rules.killer_perks.banned).toContain('hex_ruin');
    expect(killers.the_lich!.rules.killer_perks.banned).not.toContain('hex_ruin');
    // The Cross-Ping rules are notes only: the perks stay allowed.
    for (const slug of ['the_blight', 'the_oni', 'the_nightmare', 'the_dredge']) {
      expect(killers[slug]!.rules.killer_perks.banned).not.toContain('eruption');
      expect(killers[slug]!.rules.killer_perks.banned).not.toContain('sloppy_butcher');
    }
    expect(files['killers/the_slasher.yaml']).toContain('Camping Aid Kit');
  });

  it('accepts legal builds and rejects illegal ones', () => {
    const slot = { perks: ['iron_will'], item: 'ranger_med_kit', addons: ['gel_dressings', 'bandages'] };
    const killer = { killerSlug: 'the_nurse', perks: ['eruption', 'enduring'], addons: ['plaid_flannel'] };
    const check = (survivors: (typeof slot)[]) =>
      validateBuild({ mode: 'survivor_squad', againstKillerSlug: 'the_nurse', survivors }, compile(), catalog);
    expect(validateBuild({ mode: 'solo_killer', killer }, compile(), catalog).violations).toEqual([]);
    expect(check([slot]).violations).toEqual([]);
    expect(check([slot, slot, slot]).violations.map((v) => v.code)).toEqual([
      'perk_repetition_exceeded',
      'item_type_cap_exceeded',
    ]);
    expect(check([{ ...slot, item: 'first_aid_kit' }]).violations.map((v) => v.code)).toContain('item_banned');
    expect(check([{ ...slot, addons: ['rubber_gloves'] }]).violations.map((v) => v.code)).toContain('addon_banned');
    const banned = { ...killer, perks: ['grim_embrace'], addons: ['matchbox'] };
    expect(
      validateBuild({ mode: 'solo_killer', killer: banned }, compile(), catalog).violations.map((v) => v.code),
    ).toEqual(expect.arrayContaining(['perk_banned', 'addon_banned']));
  });

  it('survives a ZIP round trip and a group move without losing a comment', () => {
    expect(unpackBundleZip(packBundleZip(files))).toEqual(files);
    const moved = mutateKillerGroups(files, 'the_wraith', { add: ['tier-4'] }, catalog);
    const comments = (text: string) => text.match(/#(?![0-9a-f]{6}").*/g);
    const path = 'groups/assignment.yaml';
    expect(comments(moved[path]!)?.sort()).toEqual(comments(files[path]!)?.sort());
    expect(compile(moved).killers.the_wraith!.groupSlugs).toEqual(['tier-4']);
  });
});
