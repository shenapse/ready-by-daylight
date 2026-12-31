import { describe, expect, it } from 'vitest';
import { composeGroupEffect, type CompiledRuleset, groupEffectOf, hasSamePublicContent, type HotfixOverlay, isEmptyDelta, projectPublicRuleset } from '../src/index.js';
import { catalog, compile, workspace } from './fixture.js';

const OPEN = { showGeneralRules: true, showGroups: true };
const FILES = workspace({
  'groups/assignment.yaml': `groups:
  - { slug: strict, name: Strict, color: "#ff0000" }
  - { slug: loose, name: Loose }
  - { slug: same, name: Same }
assignments:
  strict: [the_nurse]
  loose: [the_trapper]
  same: [the_wraith]
`,
  'general.yaml': `survivor:
  perks:
    blacklist:
      - { slug: dead_hard, except: [{ group: loose }, { killer: the_nurse }] } # Private rationale
      - adrenaline
    require: [{ slug: kindred, count: 1, except: [{ group: loose }] }]
  combo_perks_ban:
    - { perks: [lithe, sprint_burst], except: [{ group: loose }] }
team_constraints:
  max_perk_repetition: 3
  perk_repetition_overrides: { bond: { limit: 1, except: [{ group: loose }] } }
  item_type_caps: { med_kit: 1 }
`,
  'groups/strict.yaml': `survivor:
  perks:
    blacklist: [adrenaline, lithe]
    require: [{ slug: kindred, count: 2 }]
  team_combo_perks_ban: [[bond, kindred]]
killer:
  perks: { blacklist: [deadlock] }
  power_addons: { ban_rarities: [common, uncommon, rare, very_rare, ultra_rare] }
team_constraints:
  max_perk_repetition: 2
  item_type_caps: { med_kit: 0, toolbox: 2 }
`,
  'groups/same.yaml': 'survivor: { perks: { blacklist: [adrenaline] } }\n',
});
const project = (hotfix?: HotfixOverlay, policy: object = OPEN) => projectPublicRuleset(compile(FILES, { hotfix }), policy, catalog);

describe('groupEffects', () => {
  const { groupEffects, baseline } = project();
  const { strict, loose, same } = groupEffects!;

  it('has the effective rules of General and the group', () => {
    expect(strict!.scope.rules.survivor_perks.banned).toEqual(['adrenaline', 'dead_hard', 'lithe']);
    expect(strict!.scope.teamConstraints).toMatchObject({ maxPerkRepetition: 2, itemTypeCaps: { med_kit: 0, toolbox: 2 } });
    expect(same!.scope.rules.survivor_perks.banned).toEqual(baseline!.rules.survivor_perks.banned);
  });

  it('counts only what General does not ban already', () => {
    expect(strict!.delta.rules.survivor_perks).toEqual({ banned: ['lithe'], allowed: [] });
    expect(strict!.delta.rules.killer_perks).toEqual({ banned: ['deadlock'], allowed: [] });
    expect(strict!.delta.combos).toEqual({ survivorTeamCombos: { added: [['bond', 'kindred']], lifted: [] } });
    expect(isEmptyDelta(same!.delta)).toBe(true);
    expect(isEmptyDelta(strict!.delta)).toBe(false);
  });

  it('covers limits, items banned by a limit of 0 and requirements', () => {
    expect(strict!.delta.limits).toEqual([
      { key: 'max_perk_repetition', before: 3, after: 2 },
      { key: 'item_type_caps.med_kit', before: 1, after: 0 },
      { key: 'item_type_caps.toolbox', before: null, after: 2 },
    ]);
    const medKits = Object.values(catalog.items).filter(({ itemType }) => itemType === 'med_kit').map(({ slug }) => slug);
    expect(medKits.length).toBeGreaterThan(0);
    expect(strict!.delta.rules.survivor_items!.banned).toEqual(medKits.sort());
    expect(strict!.delta.requirements).toEqual({ survivor_perks: [{ slugs: ['kindred'], before: 1, after: 2 }] });
  });

  it('knows what an exception for the group allows again', () => {
    expect(loose!.scope.rules.survivor_perks.allowed).toContain('dead_hard');
    expect(loose!.delta).toEqual({
      rules: { survivor_perks: { banned: [], allowed: ['dead_hard'] } },
      requirements: { survivor_perks: [{ slugs: ['kindred'], before: 1, after: 0 }] },
      combos: { survivorCombos: { added: [], lifted: [['lithe', 'sprint_burst']] } },
      limits: [{ key: 'perk_repetition_overrides.bond', before: 1, after: 4 }],
    });
  });

  it('has only the power add-ons of its own killers', () => {
    const own = Object.values(catalog.powerAddons).filter(({ killerSlug }) => killerSlug === 'the_nurse').map(({ slug }) => slug).sort();
    expect(own.length).toBeGreaterThan(0);
    expect(strict!.delta.rules.killer_power_addons!.banned).toEqual(own);
    expect(strict!.scope.rules.killer_power_addons.allowed).toEqual([]);
  });

  it('includes hotfix bans, which are no difference of the group', () => {
    const fixed = project({ bannedSurvivorPerks: ['dead_hard', 'lithe', 'kindred'] }).groupEffects!;
    expect(fixed.strict!.scope.rules.survivor_perks.banned).toEqual(['adrenaline', 'dead_hard', 'kindred', 'lithe']);
    // Lithe is banned for everyone now, and no exception lifts a hotfix.
    expect(fixed.strict!.delta.rules.survivor_perks).toBeUndefined();
    expect(fixed.loose!.scope.rules.survivor_perks.banned).toContain('dead_hard');
    expect(fixed.loose!.delta.rules).toEqual({});
  });

  it('is left out where the General rules or the groups are hidden', () => {
    for (const hidden of ['showGeneralRules', 'showGroups']) {
      const projection = project(undefined, { ...OPEN, [hidden]: false });
      expect(projection).not.toHaveProperty('groupEffects');
      expect(groupEffectOf(projection, 'strict')).toBeUndefined();
      const compiled = compile(FILES);
      expect(groupEffectOf({ ...compiled, visibility: projection.visibility }, 'strict')).toBeUndefined();
    }
  });

  it('carries neither provenance nor comments', () => {
    const json = JSON.stringify(project(undefined, { ...OPEN, allowDataDownload: true }).groupEffects);
    expect(json).not.toMatch(/provenance|Private rationale|\.yaml/);
  });

  it('is absent from older projections, and composed from rulesets that have everything', () => {
    const { groupEffects: _, ...older } = project();
    expect(groupEffectOf(older, 'strict')).toBeUndefined();
    expect(groupEffectOf(project(), 'strict')).toEqual(strict);
    expect(groupEffectOf(project(), 'constructor')).toBeUndefined();
  });

  it('can be made of rulesets compiled before equipment requirements existed', () => {
    const old = JSON.parse(JSON.stringify(compile(FILES))) as CompiledRuleset;
    for (const { rules } of [old.general, ...old.groups]) {
      for (const block of Object.values(rules)) delete (block as { require?: unknown }).require;
    }
    expect(composeGroupEffect(old, 'strict', catalog).delta.rules).toEqual(strict!.delta.rules);
  });

  it('does not make equal rulesets differ', () => {
    expect(hasSamePublicContent(compile(FILES), compile(FILES), OPEN, catalog)).toBe(true);
  });
});

describe('maps taken away by a hotfix', () => {
  const layers = (maps: string, policy: object) => {
    const files = { ...FILES, 'killers/the_nurse.yaml': `maps: ${maps}\n` };
    const { maps: rules } = projectPublicRuleset(compile(files, { hotfix: { bannedMaps: ['coal_tower'] } }), policy, catalog).killers.the_nurse!;
    return rules.banned.filter((slug) => rules.provenance?.[slug]?.layer === 'hotfix');
  };

  it.each([OPEN, { showGeneralRules: false, showGroups: false, showKillerOverrides: false }])('stay told apart from the bans of the killer with %j', (policy) => {
    expect(layers('{ blacklist: [] }', policy)).toEqual(['coal_tower']);
    expect(layers('{ whitelist: [coal_tower] }', policy)).toEqual(['coal_tower']);
    expect(layers('{ blacklist: [coal_tower] }', policy)).toEqual([]);
  });
});
