import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  type BalancingFileMap,
  compileRuleset,
  mutateKillerTierAssignment,
  packBundleZip,
  unpackBundleZip,
  validateBuild,
} from '../src/index.js';
import { catalog, compile } from './fixture.js';

const root = fileURLToPath(new URL('../../../examples/sample-league/', import.meta.url));
const files: BalancingFileMap = Object.fromEntries(
  readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((path) => /\.(yaml|md)$/.test(path))
    .map((path) => [path.replaceAll('\\', '/'), readFileSync(root + path, 'utf8')]),
);

describe('examples/sample-league', () => {
  it('compiles without errors or warnings', () => {
    const result = compileRuleset(files, { catalog });
    expect(result.diagnostics).toEqual([]);
    expect(result.ruleset).toMatchObject({ slug: 'sample-league', version: 'v1.1.0' });
  });

  it('has its changelog in two languages', () => {
    for (const { title, body } of compile(files).changelog) {
      expect(Object.keys(title!)).toEqual(['en', 'ja']);
      expect(Object.keys(body)).toEqual(['en', 'ja']);
    }
  });

  it('resolves every layer as its comments describe', () => {
    const { killers } = compile(files);
    const nurse = killers.the_nurse!;
    expect(nurse.rules.survivor_perks.provenance).toMatchObject({
      adrenaline: { status: 'banned', layer: 'general' },
      unbreakable: {
        status: 'allowed',
        layer: 'general',
        checks: [{ outcome: 'exempt', exception: { tier: 's-tier' } }],
      },
      deliverance: {
        status: 'allowed',
        layer: 'general',
        reason: 'Compensates for early double downs',
        checks: [{ outcome: 'exempt', exception: { killer: 'the_nurse' } }],
      },
      wicked: { status: 'out_of_pool', layer: 'pool' },
    });
    expect(nurse.teamConstraints.itemTypeCaps.flashlight).toBe(1);
    expect(killers.the_blight!.teamConstraints.itemTypeCaps.flashlight).toBe(2);
    expect(killers.the_trapper!.killerCombos).toEqual([]);
    expect(killers.the_trapper!.rules.killer_power_addons.banned).toEqual(['iridescent_stone']);
    expect(killers.the_blight!.rules.killer_power_addons.allowed).toEqual(['foxglove']);
    expect(killers.the_skull_merchant!.status).toBe('out_of_pool');
  });

  it('accepts a legal match and rejects an illegal one', () => {
    const slot = { perks: ['borrowed_time'], item: 'camping_aid_kit', addons: ['bandages'] };
    const killer = { killerSlug: 'the_trapper', perks: ['corrupt_intervention', 'deadlock'], addons: ['bloody_coil'] };
    const check = (survivors: (typeof slot)[]) => validateBuild({ mode: 'full_squad', killer, survivors }, compile(files), catalog);
    expect(check([slot]).violations).toEqual([]);
    expect(check([slot, slot, slot]).violations.map((v) => v.code)).toEqual([
      'perk_repetition_exceeded',
      'item_type_cap_exceeded',
    ]);
  });

  it('survives a ZIP round trip and a tier move without losing a comment', () => {
    expect(unpackBundleZip(packBundleZip(files))).toEqual(files);
    const moved = mutateKillerTierAssignment(files, 'the_hillbilly', 'b-tier', catalog);
    const comments = (text: string) => text.match(/#(?![0-9a-f]{6}").*/g);
    const path = 'tiers/assignment.yaml';
    expect(comments(moved[path]!)?.sort()).toEqual(comments(files[path]!)?.sort());
    expect(compile(moved).killers.the_hillbilly!.tierSlug).toBe('b-tier');
  });
});
