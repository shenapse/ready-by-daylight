import { describe, expect, it } from 'vitest';
import type { GameCatalog } from '@rbd/catalog';
import {
  analyzeChangeImpact,
  type BalancingFileMap,
  compileRuleset,
  composeGroupStack,
  entryReasons,
  exportRulesetText,
  mutateEntityRule,
  mutateRuleList,
  projectPublicRuleset,
  reviewPublication,
} from '../src/index.js';
import { catalog, workspace } from './fixture.js';

const itemAddons = (body: string) => ({ 'general.yaml': `survivor:\n  item_addons:\n${body}` });
const nurse = (body: string) => ({ 'killers/the_nurse.yaml': `killer: the_nurse\npower_addons:\n${body}` });
const compile = (files: BalancingFileMap, from: GameCatalog = catalog) => compileRuleset(workspace(files), { catalog: from });
const found = (files: BalancingFileMap) => compile(files).diagnostics.map(({ code, severity, line }) => ({ code, severity, line }));
const itemRules = (files: BalancingFileMap) => compile(files).ruleset!.baseline.rules.survivor_item_addons;
const addonsOf = (accept: (addon: { rarity?: string; itemType?: string }) => boolean) =>
  Object.values(catalog.itemAddons).filter(accept).map(({ slug }) => slug).sort();
const general = { kind: 'general' } as const;

describe('whitelists by rarity', () => {
  it('let every add-on of a rarity through, or only those for one type of item', () => {
    expect(itemRules(itemAddons('    whitelist: [{ rarity: common }]\n')).allowed).toEqual(addonsOf(({ rarity }) => rarity === 'common'));
    const { allowed, provenance } = itemRules(
      itemAddons('    whitelist:\n      - { rarity: common, item_type: med_kit } # Cheap healing\n      - battery # Named\n'),
    );
    expect(allowed).toEqual([...addonsOf(({ rarity, itemType }) => rarity === 'common' && itemType === 'med_kit'), 'battery'].sort());
    const path = ['survivor', 'item_addons', 'whitelist'];
    expect(provenance!.bandages!.checks).toMatchObject([{ kind: 'whitelist', outcome: 'listed', rarity: 'common', path: [...path, 0], reason: 'Cheap healing' }]);
    expect(provenance!.battery!.checks).toMatchObject([{ outcome: 'listed', path: [...path, 1], reason: 'Named' }]);
    expect(provenance!.battery!.checks?.[0]).not.toHaveProperty('rarity');
  });

  it('apply to power add-ons, next to exceptions', () => {
    const { ruleset, diagnostics } = compile(nurse('  whitelist: [{ rarity: common }, matchbox]\n'));
    expect(diagnostics).toEqual([]);
    expect(ruleset!.killers.the_nurse!.rules.killer_power_addons.allowed).toEqual(
      Object.values(catalog.powerAddons)
        .filter(({ killerSlug, rarity, slug }) => killerSlug === 'the_nurse' && (rarity === 'common' || slug === 'matchbox'))
        .map(({ slug }) => slug)
        .sort(),
    );
  });

  it('give composed groups the reasons of the right entries', () => {
    const { ruleset } = compile(itemAddons('    whitelist:\n      - { rarity: common, item_type: med_kit } # First\n      - battery # Second\n'));
    const { provenance } = composeGroupStack(ruleset!, [], catalog).rules.survivor_item_addons;
    expect(provenance!.bandages!.checks![0]!.reason).toBe('First');
    expect(provenance!.battery!.checks![0]!.reason).toBe('Second');
  });

  it.each([
    ['survivor:\n  items:\n    whitelist: [{ rarity: common }]\n'],
    ['survivor:\n  perks:\n    whitelist: [{ rarity: common }]\n'],
    ['survivor:\n  item_addons:\n    blacklist: [{ rarity: common }]\n'],
    ['survivor:\n  item_addons:\n    whitelist: [{ rarity: commn }]\n'],
  ])('are refused elsewhere: %j', (yaml) => {
    expect(compile({ 'general.yaml': yaml }).ruleset).toBeNull();
  });

  it('know item types for item add-ons only', () => {
    expect(compile(nurse('  whitelist: [{ rarity: common, item_type: med_kit }]\n')).ruleset).toBeNull();
  });

  it('report contradictions and repeats at their line', () => {
    expect(found(itemAddons('    whitelist:\n      - battery\n      - rarity: common\n    ban_rarities: [common]\n'))).toContainEqual({ code: 'conflicting_rule', severity: 'error', line: 5 });
    expect(found(itemAddons('    whitelist:\n      - battery\n      - rarity: common\n      - battery\n      - { rarity: common, item_type: med_kit }\n'))).toEqual([
      { code: 'duplicate_entry', severity: 'warning', line: 6 },
      { code: 'duplicate_entry', severity: 'warning', line: 7 },
    ]);
  });

  it('warn when nothing gets through, but not when a part is banned elsewhere', () => {
    const files = (ban: string) => ({ ...itemAddons(`    ban_rarities: [${ban}]\n`), 'killers/the_nurse.yaml': 'killer: the_nurse\nsurvivor:\n  item_addons:\n    whitelist:\n      - rarity: common\n' });
    expect(compile(files('common')).diagnostics.filter(({ code }) => code !== 'category_fully_banned')).toMatchObject([
      { code: 'whitelist_entry_banned', file: 'killers/the_nurse.yaml', line: 5, affected: { killers: ['the_nurse'] } },
    ]);
    expect(found(files('rare'))).toEqual([]);
  });

  it('meet requirements', () => {
    const files = (rarity: string) => itemAddons(`    whitelist: [{ rarity: ${rarity} }]\n    require: [bandages]\n`);
    expect(found(files('common')).filter(({ severity }) => severity === 'error')).toEqual([]);
    expect(found(files('rare'))).toContainEqual(expect.objectContaining({ code: 'conflicting_rule' }));
  });

  it('need an acknowledgement when game data moves an add-on into the rarity', () => {
    const files = itemAddons('    whitelist: [{ rarity: common }]\n');
    const [moved] = addonsOf(({ rarity }) => rarity === 'rare');
    const later: GameCatalog = { ...catalog, itemAddons: { ...catalog.itemAddons, [moved!]: { ...catalog.itemAddons[moved!]!, rarity: 'common' } } };
    const next = compile(files, later);
    const review = reviewPublication(compile(files).ruleset!, next.ruleset!, { catalog: later, diagnostics: next.diagnostics });
    expect(review.acknowledgement.required).toBe(true);
    expect(review.newlyAllowed).toMatchObject([
      { slug: moved, details: expect.arrayContaining([{ kind: 'rarity_listed', where: 'general.yaml survivor.item_addons.whitelist', rarity: 'common' }]) },
    ]);
  });

  it('show up in exports, comparisons and the public projection', () => {
    const before = compile(itemAddons('    whitelist: [battery]\n')).ruleset!;
    const after = compile(itemAddons('    whitelist: [battery, { rarity: common, item_type: med_kit }]\n')).ruleset!;
    expect(exportRulesetText(after, { catalog })).toMatch(/all Common \(Med-Kit\).*Battery/i);
    const changes = analyzeChangeImpact(before, after, { catalog });
    expect(changes).toMatchObject([{ rule: { kind: 'whitelist' }, entries: { added: [], removed: [] }, rarities: { added: [{ rarity: 'common', itemType: 'med_kit' }], removed: [] } }]);
    expect(Object.values(changes[0]!.impact).flat().length).toBeGreaterThan(0);
    expect(projectPublicRuleset(after).general?.rules.survivor_item_addons!.whitelistRarities).toHaveLength(1);
  });
});

describe('editing whitelists by rarity', () => {
  const files = workspace(itemAddons('    whitelist:\n      - rarity: common # Cheap\n      - gel_dressings\n'));
  const category = 'survivor_item_addons';
  const list = (input: object, from = files) => mutateRuleList(from, { scope: general, category, list: 'whitelist', ...input }, catalog)['general.yaml']!;

  it('keeps, adds and removes rarities', () => {
    expect(list({ slugs: ['battery'] })).toMatch(/rarity: common # Cheap\n\s+- battery\n/);
    const added = list({ slugs: ['gel_dressings'], rarities: [{ rarity: 'common' }, { rarity: 'rare', itemType: 'med_kit' }] });
    expect(added).toContain('# Cheap');
    expect(added).toContain('- {rarity: rare, item_type: med_kit}');
    expect(list({ slugs: ['gel_dressings'], rarities: [] })).not.toContain('rarity');
  });

  it('refuses to replace a list whose rarities the caller did not see', () => {
    const replaces = { list: 'whitelist', slugs: ['gel_dressings'] };
    expect(() => list({ slugs: [], replaces })).toThrow(/not the one this edit was made for/);
    expect(list({ slugs: [], replaces: { ...replaces, rarities: [{ rarity: 'common' }] } })).not.toContain('gel_dressings');
  });

  it('never bans or lists a single add-on that its rarity allows', () => {
    const rule = (action: 'ban' | 'unban', slug: string) => mutateEntityRule(files, { scope: general, category, action, slugs: [slug] }, catalog);
    expect(() => rule('ban', 'bandages')).toThrow(/by its rarity \(common\)/);
    expect(rule('unban', 'bandages')).toEqual(files);
    expect(rule('ban', 'gel_dressings')['general.yaml']).not.toContain('gel_dressings');
  });

  it('refuses rarities where there can be none', () => {
    const rarities = [{ rarity: 'common' as const }];
    expect(() => mutateRuleList(files, { scope: general, category: 'survivor_items', list: 'whitelist', rarities }, catalog)).toThrow(/whitelist of add-ons/);
    expect(() => mutateRuleList(files, { scope: general, category, list: 'blacklist', rarities }, catalog)).toThrow(/whitelist of add-ons/);
  });

  it('reads the reasons of the entries beside them', () => {
    expect([...entryReasons(workspace(itemAddons('    whitelist:\n      - rarity: common # Cheap\n      - battery # Named\n')), catalog).values()]).toEqual(['Named']);
  });
});
