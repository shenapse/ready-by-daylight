import { describe, expect, it } from 'vitest';
import { type BalancingFileMap, type CompileOptions, compileRuleset, exportEffectiveRules, projectPublicRuleset } from '../src/index.js';
import { catalog, GROUPS, workspace } from './fixture.js';

const compile = (files: BalancingFileMap, options: CompileOptions = {}) => {
  const { ruleset, diagnostics } = compileRuleset(workspace(files), { catalog, ...options });
  return { ruleset: ruleset!, diagnostics };
};
const general = (body: string) => ({ 'general.yaml': body });
const addonsOf = (...types: string[]) =>
  Object.values(catalog.itemAddons).filter(({ itemType }) => types.includes(itemType)).map(({ slug }) => slug).sort();
const NO_MED_KIT = 'team_constraints: { item_type_caps: { med_kit: 0 } }\n';
const FLASHLIGHTS_ONLY = 'survivor: { items: { whitelist: [flashlight] } }\n';

describe('add-ons of item types without an allowed item', () => {
  it('are banned, with the rule that bans the items', () => {
    const { ruleset, diagnostics } = compile(general(FLASHLIGHTS_ONLY));
    expect(exportEffectiveRules(ruleset).killers.the_nurse!.survivor_item_addons).toEqual(addonsOf('flashlight'));
    expect(ruleset.baseline.rules.survivor_item_addons.provenance!.gel_dressings).toMatchObject({
      status: 'banned',
      layer: 'general',
      reason: 'No item of its type is allowed',
      checks: [{ kind: 'no_item', outcome: 'banned', file: 'general.yaml', path: ['survivor', 'items', 'whitelist'] }],
    });
    expect(diagnostics).toEqual([]);
  });

  it('are decided per matchup', () => {
    const { ruleset } = compile({
      'groups/assignment.yaml': GROUPS,
      'groups/s-tier.yaml': FLASHLIGHTS_ONLY,
      'killers/the_wraith.yaml': 'survivor: { items: { whitelist: [camping_aid_kit] } }\n',
    });
    const allowed = (killer: string) => ruleset.killers[killer]!.rules.survivor_item_addons.allowed;
    expect(allowed('the_nurse')).toEqual(addonsOf('flashlight'));
    expect(allowed('the_wraith')).toEqual(addonsOf('med_kit'));
    expect(allowed('the_trapper')).toEqual(expect.arrayContaining(addonsOf('flashlight', 'med_kit')));
  });

  it('stay allowed while one item of the type is', () => {
    const { ruleset } = compile(general('survivor: { items: { blacklist: [first_aid_kit] } }\n'));
    expect(ruleset.baseline.rules.survivor_item_addons.allowed).toEqual(expect.arrayContaining(addonsOf('med_kit')));
  });

  it('name every rule involved only if none bans the whole type', () => {
    const kits = Object.values(catalog.items).filter(({ itemType }) => itemType === 'med_kit').map(({ slug }) => slug);
    const split = { ...general(`survivor: { items: { blacklist: [${kits[0]}] } }\n`), 'killers/the_nurse.yaml': `survivor: { items: { blacklist: [${kits.slice(1).join(', ')}] } }\n` };
    const files = (body: BalancingFileMap) =>
      compile(body).ruleset.killers.the_nurse!.rules.survivor_item_addons.provenance!.gel_dressings!.checks!.map(({ file }) => file);
    expect(files(split)).toEqual(['general.yaml', 'killers/the_nurse.yaml']);
    expect(files({ ...split, 'killers/the_nurse.yaml': NO_MED_KIT })).toEqual(['killers/the_nurse.yaml']);
  });

  it('follow the pool and the hotfix', () => {
    const kits = Object.values(catalog.items).filter(({ itemType }) => itemType === 'med_kit').map(({ slug }) => slug);
    const verdict = (files: BalancingFileMap, options?: CompileOptions) =>
      compile(files, options).ruleset.baseline.rules.survivor_item_addons.provenance!.gel_dressings;
    expect(verdict({ 'pool.yaml': `disabled_items: [${kits.join(', ')}]\n` })).toMatchObject({ status: 'banned', layer: 'pool', file: 'pool.yaml' });
    expect(verdict({}, { hotfix: { bannedItems: kits } })).toMatchObject({ status: 'banned', layer: 'hotfix' });
  });

  it('do not name a group that the public rules hide', () => {
    const { ruleset } = compile({ 'groups/assignment.yaml': GROUPS, 'groups/s-tier.yaml': NO_MED_KIT });
    const rules = projectPublicRuleset(ruleset).killers.the_nurse!.rules.survivor_item_addons;
    expect(rules.banned).toContain('gel_dressings');
    expect(JSON.stringify(rules)).not.toContain('s-tier');
  });
});

describe('a limit of 0 on an item type', () => {
  it('bans its items and their add-ons, and keeps the reason of the limit', () => {
    const { ruleset, diagnostics } = compile(general('team_constraints:\n  item_type_caps:\n    med_kit: 0 # No healing\n    flashlight: 1\n'));
    const { survivor_items: items, survivor_item_addons: addons } = ruleset.baseline.rules;
    expect(items.provenance!.camping_aid_kit).toMatchObject({ status: 'banned', reason: 'No healing', checks: [{ kind: 'item_type_cap' }] });
    expect(items.allowed).toContain('flashlight');
    expect(addons.banned).toEqual(addonsOf('med_kit'));
    expect(diagnostics).toEqual([]);
  });

  it('adds no warnings about whitelists that name the items', () => {
    expect(compile(general(`${NO_MED_KIT}survivor: { items: { whitelist: [camping_aid_kit, flashlight] } }\n`)).diagnostics).toEqual([]);
  });
});

describe('addon_item_banned', () => {
  const found = (files: BalancingFileMap) => compile(files).diagnostics.map(({ code, severity, affected }) => ({ code, severity, entities: affected?.entities }));

  it('notes listed add-ons that no item can carry, once per list', () => {
    expect(found(general(`${NO_MED_KIT}survivor: { item_addons: { whitelist: [bandages, gel_dressings, battery] } }\n`))).toEqual([
      { code: 'addon_item_banned', severity: 'info', entities: ['bandages', 'gel_dressings'] },
    ]);
  });

  it('covers rarities that allow nothing else, and exceptions', () => {
    expect(found(general(`${NO_MED_KIT}survivor: { item_addons: { whitelist: [{ rarity: rare, item_type: med_kit }, { rarity: common }] } }\n`))).toEqual([
      { code: 'addon_item_banned', severity: 'info', entities: ['gauze_roll'] },
    ]);
    expect(found(general(`${NO_MED_KIT}survivor: { item_addons: { blacklist: [{ slug: bandages, except: [{ killer: the_nurse }] }] } }\n`))).toEqual([
      { code: 'addon_item_banned', severity: 'info', entities: ['bandages'] },
    ]);
  });

  it('says nothing while the entry works for some killer', () => {
    expect(found({ ...general('survivor: { item_addons: { whitelist: [bandages, battery] } }\n'), 'killers/the_nurse.yaml': NO_MED_KIT })).toEqual([]);
  });
});
