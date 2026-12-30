import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  type BalancingFileMap,
  MutationError,
  catalogOfFiles,
  mutateCatalogVersion,
  mutateComboRule,
  mutateEntityRule,
  mutateKillerSettings,
  mutateGroup,
  mutateKillerGroups,
  mutatePoolCutoff,
  mutateRuleException,
  mutateRuleList,
  mutateTeamConstraints,
} from '../src/index.js';
import { catalog, compile, GROUPS, workspace } from './fixture.js';

/** Deliberately irregular formatting that a YAML serializer would normalize. */
const GENERAL = `# Header comment

notes: 'Single quoted'


survivor:
  perks:
    # Everything else is allowed
    blacklist:
      # Endgame
      - adrenaline               # Too strong
      - "unbreakable"
      # Rescue
      - deliverance
  combo_perks_ban:
    - [lithe,   balanced_landing]   # Double exhaustion
  offerings:
    whitelist: []                # None yet

killer:
    perks:
        blacklist: [eruption]   # Four-space indent

# Trailing comment
`;

const general = { kind: 'general' } as const;
const files = workspace({ 'general.yaml': GENERAL });

/** Lines present in only one of the two texts, as a compact diff. */
function changedLines(before: string, after: string): string[] {
  const [left, right] = [before.split('\n'), after.split('\n')];
  return [
    ...left.filter((line) => !right.includes(line)).map((line) => `- ${line.trim()}`),
    ...right.filter((line) => !left.includes(line)).map((line) => `+ ${line.trim()}`),
  ];
}

const editGeneral = (mutation: Omit<Parameters<typeof mutateEntityRule>[1], 'scope'>) =>
  mutateEntityRule(files, { scope: general, ...mutation }, catalog)['general.yaml']!;

describe('formatting', () => {
  it('touches only the line it adds', () => {
    const after = editGeneral({ category: 'survivor_perks', action: 'ban', slugs: ['off_the_record'] });
    expect(changedLines(GENERAL, after)).toEqual(['+ - off_the_record']);
    expect(after.split('\n')).toHaveLength(GENERAL.split('\n').length + 1);
  });

  it('keeps group comments when the entry below them is removed', () => {
    const after = editGeneral({ category: 'survivor_perks', action: 'unban', slugs: ['deliverance', 'adrenaline'] });
    expect(changedLines(GENERAL, after)).toEqual([
      '- - adrenaline               # Too strong',
      '- - deliverance',
    ]);
    expect(after).toContain('# Endgame');
    expect(after).toContain('# Rescue');
  });

  it('keeps comments when a list is emptied and when an empty list is filled', () => {
    const emptied = editGeneral({
      category: 'survivor_perks',
      action: 'unban',
      slugs: ['adrenaline', 'unbreakable', 'deliverance'],
    });
    expect(emptied).toContain('# Endgame');
    expect(emptied).toContain('# Rescue');
    const filled = editGeneral({ category: 'survivor_offerings', action: 'unban', slugs: ['vigo_s_shroud'] });
    expect(filled).toContain('# None yet');
    expect(compile({ ...files, 'general.yaml': filled }).general.rules.survivor_offerings!.whitelist).toEqual(['vigo_s_shroud']);
  });

  it('returns identical text when nothing changes, and never mutates its input', () => {
    const snapshot = { ...files };
    expect(editGeneral({ category: 'survivor_perks', action: 'ban', slugs: ['adrenaline'] })).toBe(GENERAL);
    editGeneral({ category: 'survivor_perks', action: 'ban', slugs: ['bond'] });
    expect(files).toEqual(snapshot);
  });

  it('keeps CRLF line endings and unindented lists', () => {
    const crlf = 'survivor:\r\n  perks:\r\n    blacklist:\r\n    - bond   # why\r\n';
    const result = mutateEntityRule(
      workspace({ 'general.yaml': crlf }),
      { scope: general, category: 'survivor_perks', action: 'ban', slugs: ['alert'] },
      catalog,
    );
    expect(result['general.yaml']).toBe(`${crlf}    - alert\r\n`);
  });

  it('keeps a comment on a key that has no value yet', () => {
    const result = mutateEntityRule(
      workspace({ 'general.yaml': 'survivor:\n  perks:\n    blacklist: # nothing yet\n' }),
      { scope: general, category: 'survivor_perks', action: 'ban', slugs: ['alert'] },
      catalog,
    );
    expect(result['general.yaml']).toContain('nothing yet');
    expect(compile(result).baseline.rules.survivor_perks.banned).toEqual(['alert']);
  });

  it('keeps the comments of a file that contains nothing else', () => {
    const result = mutatePoolCutoff(
      workspace({ 'pool.yaml': '# Season 2 pool\n# until_date: later\n' }),
      { untilChapter: 'chapter_34' },
      catalog,
    );
    expect(result['pool.yaml']).toContain('# Season 2 pool\n# until_date: later\n');
    expect(compile(result).pool.untilChapter).toBe('chapter_34');
  });

  it('refuses to edit broken YAML or rules shared through anchors', () => {
    const edit = (yaml: string) => () =>
      mutateEntityRule(
        workspace({ 'general.yaml': yaml }),
        { scope: general, category: 'survivor_perks', action: 'ban', slugs: ['alert'] },
        catalog,
      );
    expect(edit('survivor: [\n')).toThrow(MutationError);
    expect(edit('survivor:\n  perks:\n    blacklist: &shared [bond]\n  offerings:\n    blacklist: *shared\n')).toThrow(/anchor/);
  });
});

describe('mutateEntityRule', () => {
  it('lifts only this scope\'s ban', () => {
    const start = workspace({
      'general.yaml': 'survivor:\n  perks:\n    blacklist: [adrenaline]\n',
      'killers/the_nurse.yaml': 'survivor:\n  perks:\n    blacklist: [adrenaline]\n',
    });
    const scope = { kind: 'killer', killerSlug: 'the_nurse' } as const;
    const after = mutateEntityRule(start, { scope, category: 'survivor_perks', action: 'unban', slugs: ['adrenaline'] }, catalog);
    expect(compile(after).killers.the_nurse!.rules.survivor_perks.provenance!.adrenaline).toMatchObject({ status: 'banned', layer: 'general' });
  });

  it('bans and unbans in a whitelist by leaving and joining it', () => {
    const start = workspace({ 'general.yaml': 'survivor:\n  items:\n    whitelist: [flashlight, camping_aid_kit]\n' });
    const result = mutateEntityRule(start, { scope: general, category: 'survivor_items', action: 'ban', slugs: ['flashlight'] }, catalog);
    expect(result['general.yaml']).toBe('survivor:\n  items:\n    whitelist: [camping_aid_kit]\n');
    const back = mutateEntityRule(result, { scope: general, category: 'survivor_items', action: 'unban', slugs: ['flashlight'] }, catalog);
    expect(back['general.yaml']).toBe('survivor:\n  items:\n    whitelist: [camping_aid_kit, flashlight]\n');
  });

  it('creates group and killer files on demand', () => {
    const start = workspace({ 'groups/assignment.yaml': GROUPS });
    const withGroup = mutateEntityRule(
      start,
      { scope: { kind: 'group', groupSlug: 's-tier' }, category: 'killer_perks', action: 'ban', slugs: ['eruption'] },
      catalog,
    );
    const withKiller = mutateRuleList(
      withGroup,
      { scope: { kind: 'killer', killerSlug: 'the_nurse' }, category: 'killer_perks', list: 'whitelist', slugs: ['agitation'] },
      catalog,
    );
    expect(withKiller['groups/s-tier.yaml']).toBe('group: s-tier\n\nkiller:\n  perks:\n    blacklist:\n      - eruption\n');
    expect(withKiller['killers/the_nurse.yaml']).toBe('killer: the_nurse\n\nkiller_perks:\n  whitelist:\n    - agitation\n');
    expect(compile(withKiller).killers.the_nurse!.rules.killer_perks.allowed).toEqual(['agitation']);
  });

  it('writes into an existing killer block instead of the shorthand', () => {
    const start = workspace({ 'killers/the_nurse.yaml': 'killer:\n  slug: the_nurse\n' });
    const result = mutateEntityRule(
      start,
      { scope: { kind: 'killer', killerSlug: 'the_nurse' }, category: 'killer_power_addons', action: 'ban', slugs: ['matchbox'] },
      catalog,
    );
    expect(result['killers/the_nurse.yaml']).toBe('killer:\n  slug: the_nurse\n  power_addons:\n    blacklist:\n      - matchbox\n');
  });

  it.each([
    'survivor_perks',
    'killer_perks',
    'survivor_items',
    'survivor_item_addons',
    'killer_power_addons',
    'survivor_offerings',
    'killer_offerings',
  ] as const)('round-trips a %s ban through the compiler in every scope', (category) => {
    const slug = {
      survivor_perks: 'bond',
      killer_perks: 'enduring',
      survivor_items: 'flashlight',
      survivor_item_addons: 'battery',
      killer_power_addons: 'matchbox',
      survivor_offerings: 'vigo_s_shroud',
      killer_offerings: 'cut_coin',
    }[category];
    const start = workspace({ 'groups/assignment.yaml': GROUPS });
    for (const [scope, layer] of [
      // Power add-ons cannot be restricted in general.yaml.
      ...(category === 'killer_power_addons' ? [] : ([[general, 'general']] as const)),
      [{ kind: 'group', groupSlug: 's-tier' }, 'group'],
      [{ kind: 'killer', killerSlug: 'the_nurse' }, 'killer'],
    ] as const) {
      const banned = mutateEntityRule(start, { scope, category, action: 'ban', slugs: [slug] }, catalog);
      const { provenance } = compile(banned).killers.the_nurse!.rules[category];
      expect(provenance![slug]).toMatchObject({ status: 'banned', layer });
      const lifted = mutateEntityRule(banned, { scope, category, action: 'unban', slugs: [slug] }, catalog);
      expect(compile(lifted).killers.the_nurse!.rules[category].allowed).toContain(slug);
    }
  });

  it('refuses power add-on rules in the general scope', () => {
    for (const action of ['ban', 'unban'] as const) {
      expect(() => editGeneral({ category: 'killer_power_addons', action, slugs: ['matchbox'] })).toThrow(
        /general\.yaml; use a group or killer scope/,
      );
    }
  });

  it('rejects unknown slugs when adding, but lets typos be removed', () => {
    const attempt = () => editGeneral({ category: 'survivor_perks', action: 'ban', slugs: ['ded_hard'] });
    expect(attempt).toThrow('Did you mean "dead_hard"?');
    const start = workspace({ 'general.yaml': 'survivor:\n  perks:\n    blacklist: [ded_hard, bond]\n' });
    const result = mutateEntityRule(start, { scope: general, category: 'survivor_perks', action: 'unban', slugs: ['ded_hard'] }, catalog);
    expect(result['general.yaml']).toBe('survivor:\n  perks:\n    blacklist: [bond]\n');
  });

  it('refuses to remove what is neither listed nor known', () => {
    const attempt = (text: string, mutation: Pick<Parameters<typeof mutateEntityRule>[1], 'category' | 'action' | 'slugs'>) => () =>
      mutateEntityRule(workspace({ 'general.yaml': text }), { scope: general, ...mutation }, catalog);
    const whitelist = 'survivor:\n  perks:\n    whitelist: [ded_hard, bond]\n';
    expect(attempt(whitelist, { category: 'survivor_perks', action: 'ban', slugs: ['bondd'] })).toThrow('Did you mean "bond"?');
    expect(attempt(whitelist, { category: 'survivor_perks', action: 'ban', slugs: ['eruption'] })).toThrow(/not a known Survivor perk/);
    // One typo that is listed does not excuse another.
    expect(attempt(whitelist, { category: 'survivor_perks', action: 'ban', slugs: ['ded_hard', 'bondd'] })).toThrow(MutationError);
    expect(attempt(whitelist, { category: 'survivor_perks', action: 'ban', slugs: ['ded_hard'] })()['general.yaml']).toBe('survivor:\n  perks:\n    whitelist: [bond]\n');
    // Without any list, and for a known perk that is not on it.
    expect(attempt('notes: Text\n', { category: 'survivor_perks', action: 'unban', slugs: ['bondd'] })).toThrow(MutationError);
    expect(attempt('notes: Text\n', { category: 'survivor_perks', action: 'unban', slugs: ['bond'] })()['general.yaml']).toBe('notes: Text\n');
  });

  it('writes no file for a group that is not declared', () => {
    const ban = (groupSlug: string, assignment: string | undefined) => () =>
      mutateEntityRule(
        workspace(assignment === undefined ? {} : { 'groups/assignment.yaml': assignment }),
        { scope: { kind: 'group', groupSlug }, category: 'survivor_perks', action: 'ban', slugs: ['bond'] },
        catalog,
      );
    expect(ban('stier', GROUPS)).toThrow('Did you mean "s-tier"');
    expect(ban('S-Tier', GROUPS)).toThrow('Did you mean "s-tier"');
    expect(ban('s-tier', undefined)).toThrow(/not declared/);
    // Which groups there are is unknown while the file is broken.
    expect(ban('s-tier', 'groups: [\n')).toThrow('Fix groups/assignment.yaml first');
  });

  it('rejects slugs that would escape the workspace', () => {
    const scope = { kind: 'group', groupSlug: '../../etc' } as const;
    expect(() =>
      mutateEntityRule(files, { scope, category: 'survivor_perks', action: 'ban', slugs: ['bond'] }, catalog),
    ).toThrow(MutationError);
  });
});

describe('mutateRuleException', () => {
  const start = workspace({ 'general.yaml': GENERAL, 'groups/assignment.yaml': GROUPS });
  const exception = (
    mutation: Partial<Parameters<typeof mutateRuleException>[1]>,
    from = start,
  ) =>
    mutateRuleException(
      from,
      {
        scope: general,
        category: 'survivor_perks',
        restriction: { kind: 'blacklist', slug: 'unbreakable' },
        target: { killer: 'the_nurse' },
        action: 'add',
        ...mutation,
      },
      catalog,
    );

  it('records the exception on the ban it lifts, and withdraws it again', () => {
    const added = exception({});
    expect(changedLines(GENERAL, added['general.yaml']!)).toEqual([
      '- - "unbreakable"',
      '+ - slug: "unbreakable"',
      '+ except:',
      '+ - killer: the_nurse',
    ]);
    const ruleset = compile(added);
    expect(ruleset.killers.the_nurse!.rules.survivor_perks.allowed).toContain('unbreakable');
    expect(ruleset.killers.the_blight!.rules.survivor_perks.banned).toContain('unbreakable');
    const group = exception({ target: { group: 's-tier' } }, added);
    expect(compile(group).general.rules.survivor_perks!.blacklist[1]!.except).toEqual([{ killer: 'the_nurse' }, { group: 's-tier' }]);
    const withdrawn = exception({ action: 'remove' }, exception({ action: 'remove', target: { group: 's-tier' } }, group));
    expect(withdrawn['general.yaml']).toBe(GENERAL);
  });

  it('records whitelist and rarity exceptions', () => {
    const files = workspace({
      'general.yaml': 'survivor:\n  items:\n    whitelist: [flashlight]\n  item_addons:\n    ban_rarities: [ultra_rare]\n',
    });
    const whitelist = exception({ category: 'survivor_items', restriction: { kind: 'whitelist', slug: 'camping_aid_kit' } }, files);
    expect(whitelist['general.yaml']).toContain('except:\n      - slug: camping_aid_kit\n        killer: the_nurse\n');
    expect(compile(whitelist).killers.the_nurse!.rules.survivor_items.allowed).toEqual(['camping_aid_kit', 'flashlight']);
    const rarity = exception(
      { category: 'survivor_item_addons', restriction: { kind: 'rarity', rarity: 'ultra_rare', slug: 'gel_dressings' }, target: undefined },
      files,
    );
    expect(compile(rarity).baseline.rules.survivor_item_addons.provenance!.gel_dressings!.checks![0]).toMatchObject({ kind: 'rarity', outcome: 'exempt' });
    const back = exception(
      { action: 'remove', category: 'survivor_item_addons', restriction: { kind: 'rarity', rarity: 'ultra_rare', slug: 'gel_dressings' }, target: undefined },
      rarity,
    );
    expect(back['general.yaml']).toBe(files['general.yaml']);
  });

  it('only accepts exceptions a scope may record', () => {
    expect(() => exception({ target: { group: 'z-tier' } })).toThrow(/not declared/);
    expect(() => exception({ target: undefined })).toThrow(/Name the killer or group/);
    expect(() => exception({ scope: { kind: 'killer', killerSlug: 'the_nurse' } })).toThrow(/change its rule/);
    expect(() => exception({ scope: { kind: 'group', groupSlug: 's-tier' }, target: { group: 's-tier' } })).toThrow(/whole group/);
    expect(() => exception({ restriction: { kind: 'blacklist', slug: 'bond' } })).toThrow(/not listed/);
  });

  it('records exceptions on combination bans', () => {
    const mutation = { scope: general, role: 'survivor', combo: ['lithe', 'balanced_landing'], target: { killer: 'the_nurse' } } as const;
    const added = mutateComboRule(start, { ...mutation, action: 'add_exception' }, catalog);
    expect(compile(added).killers.the_nurse!.survivorCombos).toEqual([]);
    expect(compile(added).killers.the_blight!.survivorCombos).toHaveLength(1);
    const removed = mutateComboRule(added, { ...mutation, action: 'remove_exception' }, catalog);
    expect(removed['general.yaml']).toContain('- [lithe, balanced_landing] # Double exhaustion\n');
    expect(changedLines(GENERAL, removed['general.yaml']!)).toHaveLength(2);
  });
});

describe('mutateRuleList', () => {
  it('switches list kinds and carries exceptions over', () => {
    const start = workspace({
      'general.yaml': 'survivor:\n  perks:\n    blacklist:\n      - bond\n      - slug: lithe\n        except: [{ killer: the_nurse }]\n',
    });
    const scope = general;
    const whitelist = mutateRuleList(start, { scope, category: 'survivor_perks', list: 'whitelist', slugs: ['alert', 'kindred'] }, catalog);
    const rules = compile(whitelist).general.rules.survivor_perks!;
    expect(rules).toMatchObject({ list: 'whitelist', whitelist: ['alert', 'kindred'], whitelistExceptions: [{ slug: 'lithe', killer: 'the_nurse' }] });
    const back = mutateRuleList(whitelist, { scope, category: 'survivor_perks', list: 'blacklist', slugs: ['bond', 'lithe'] }, catalog);
    expect(compile(back).general.rules.survivor_perks!.blacklist).toEqual([
      { slug: 'bond', except: [] },
      { slug: 'lithe', except: [{ killer: 'the_nurse' }] },
    ]);
    const removed = mutateRuleList(back, { scope, category: 'survivor_perks', list: null }, catalog);
    expect(compile(removed).general.rules.survivor_perks).toMatchObject({ list: undefined });
  });
});

describe('mutateRuleList for a list that was on display', () => {
  const category = 'survivor_perks';
  const start = workspace({ 'general.yaml': 'survivor:\n  perks:\n    blacklist: [bond, lithe]\n' });
  const seen = { list: 'blacklist', slugs: ['lithe', 'bond'] } as const;

  it('replaces that list, in whatever order it was read', () => {
    const next = mutateRuleList(start, { scope: general, category, list: 'whitelist', slugs: ['alert'], replaces: seen }, catalog);
    expect(compile(next).general.rules.survivor_perks).toMatchObject({ list: 'whitelist', whitelist: ['alert'] });
    // Applied twice, for example after the answer to a save got lost.
    expect(mutateRuleList(next, { scope: general, category, list: 'whitelist', slugs: ['alert'], replaces: seen }, catalog)).toEqual(next);
  });

  it('refuses when somebody else changed it, and starts only where there is none', () => {
    const extended = mutateEntityRule(start, { scope: general, category, action: 'ban', slugs: ['kindred'] }, catalog);
    for (const list of ['whitelist', null] as const) {
      expect(() => mutateRuleList(extended, { scope: general, category, list, slugs: ['alert'], replaces: seen }, catalog)).toThrow(/not the one this edit was made for/);
    }
    const none = { list: null, slugs: [] };
    expect(() => mutateRuleList(start, { scope: general, category, list: 'whitelist', slugs: ['alert'], replaces: none }, catalog)).toThrow(MutationError);
    const fresh = mutateRuleList(workspace(), { scope: general, category, list: 'whitelist', slugs: ['alert'], replaces: none }, catalog);
    expect(compile(fresh).general.rules.survivor_perks!.whitelist).toEqual(['alert']);
    // Gone already: nothing is left to remove.
    expect(mutateRuleList(workspace(), { scope: general, category, list: null, replaces: seen }, catalog)).toEqual(workspace());
  });
});

describe('mutateCatalogVersion', () => {
  it('locks a new version and keeps the pool selection', () => {
    const versioned = { ...catalog, version: '2026.12.2', versions: ['2026.12.1', '2026.12.2'] };
    const result = mutateCatalogVersion(workspace(), '2026.12.2', versioned);
    expect(result['manifest.yaml']).toContain('catalog_version: "2026.12.2"');
    expect(result['pool.yaml']).toBe('selected_from_catalog: 2026.12.1\n');
    expect(() => mutateCatalogVersion(workspace(), '2031.1.1', versioned)).toThrow(/not available/);
  });

  it('decides which game data later edits know', () => {
    const lithe = { ...catalog.perks.lithe!, catalogSince: '2026.12.2' };
    const versioned = { ...catalog, version: '2026.12.2', versions: ['2026.12.1', '2026.12.2'], perks: { ...catalog.perks, lithe } };
    const knows = (files: BalancingFileMap) => Object.hasOwn(catalogOfFiles(files, versioned).perks, 'lithe');
    expect(knows(workspace())).toBe(false);
    expect(knows(mutateCatalogVersion(workspace(), '2026.12.2', versioned))).toBe(true);
    for (const manifest of ['', 'catalog_version: "2031.1.1"\n']) expect(catalogOfFiles({ 'manifest.yaml': manifest }, versioned)).toBe(versioned);
  });
});

describe('mutateGroup', () => {
  const start = workspace({
    'groups/assignment.yaml': `# Our tiers\n${GROUPS}\nexclusive:\n  - [s-tier, a-tier] # One tier each\n`,
  });
  const path = 'groups/assignment.yaml';
  const edit = (mutation: Omit<Parameters<typeof mutateGroup>[1], 'action'>, from = start, action: 'create' | 'update' = 'create') =>
    mutateGroup(from, { action, ...mutation }, catalog);

  it('declares a group without touching the rest of the file', () => {
    const files = edit({ groupSlug: 'stealth', name: { en: 'Stealth', ja: 'ステルス' }, color: '#a78bfa', notes: 'Hard to see', addKillers: ['the_nurse', 'the_wraith'] });
    const [before, after] = [start[path]!, files[path]!];
    const declaration = '  - slug: stealth\n    name:\n      en: Stealth\n      ja: ステルス\n    color: "#a78bfa"\n';
    expect(after).toContain(declaration);
    expect(after).toContain('  stealth:\n    - the_nurse\n    - the_wraith\n');
    expect(after.replace(declaration, '').replace('  stealth:\n    - the_nurse\n    - the_wraith\n', '')).toBe(before);
    expect(files['groups/stealth.yaml']).toBe('group: stealth\nnotes: Hard to see\n');
    const { killers, groups } = compile(files);
    expect(groups.at(-1)).toMatchObject({ slug: 'stealth', name: { en: 'Stealth', ja: 'ステルス' }, color: '#a78bfa', notes: 'Hard to see' });
    expect(killers.the_nurse!.groupSlugs).toEqual(['s-tier', 'stealth']);
  });

  it('starts from a workspace without groups', () => {
    const files = edit({ groupSlug: 'stealth', addKillers: ['the_wraith'] }, workspace());
    expect(files[path]).toBe('groups:\n  - slug: stealth\n\nassignments:\n  stealth:\n    - the_wraith\n');
    expect(compile(files).killers.the_wraith!.groupSlugs).toEqual(['stealth']);
  });

  it('treats constructor as a group with no members until a killer joins', () => {
    const files = edit({ groupSlug: 'constructor' });
    expect(compile(files).groups.at(-1)?.killerSlugs).toEqual([]);
    const joined = mutateKillerGroups(files, 'the_nurse', { add: ['constructor'] }, catalog);
    expect(compile(joined).killers.the_nurse!.groupSlugs).toEqual(['s-tier', 'constructor']);
  });

  it.each(['2026', 'true', 'null', '1e3'])('writes %s as a string in a new group file', (groupSlug) => {
    const files = edit({ groupSlug, notes: 'Test', addKillers: ['the_wraith'] });
    expect(parse(files[`groups/${groupSlug}.yaml`]!).group).toBe(groupSlug);
    expect(compile(files).groups.at(-1)).toMatchObject({ slug: groupSlug, notes: 'Test', killerSlugs: ['the_wraith'] });
  });

  it('extends the exclusive set of a new tier, and moves its killers there', () => {
    const files = edit({ groupSlug: 'b-tier', exclusiveWith: ['s-tier', 'a-tier'], addKillers: ['the_nurse'] });
    expect(files[path]).toContain('- [s-tier, a-tier, b-tier] # One tier each\n');
    expect(compile(files).killers.the_nurse!.groupSlugs).toEqual(['b-tier']);
  });

  it('keeps other groups combinable when only some are exclusive', () => {
    const loose = edit({ groupSlug: 'x' }, edit({ groupSlug: 'stealth', exclusiveWith: ['a-tier'] }));
    expect(loose[path]).toContain('  - [s-tier, a-tier] # One tier each\n  - [a-tier, stealth]\n');
    const replaced = edit({ groupSlug: 'stealth', exclusiveWith: ['x', 's-tier'] }, loose, 'update');
    expect(replaced[path]).toContain('  - [s-tier, a-tier] # One tier each\n  - [x, stealth]\n  - [s-tier, stealth]\n');
    const cleared = edit({ groupSlug: 'stealth', exclusiveWith: [] }, replaced, 'update');
    expect(cleared[path]).toBe(edit({ groupSlug: 'x' }, edit({ groupSlug: 'stealth' }))[path]);
    expect(edit({ groupSlug: 's-tier', exclusiveWith: ['a-tier'] }, start, 'update')).toEqual(start);
  });

  it('updates only what is passed', () => {
    const files = edit({ groupSlug: 's-tier', color: '#ef4444', notes: null }, start, 'update');
    expect(changedLines(start[path]!, files[path]!)).toEqual(['+ color: "#ef4444"']);
    expect(files).not.toHaveProperty(['groups/s-tier.yaml']);
    expect(edit({ groupSlug: 's-tier', color: null }, files, 'update')).toEqual(start);
  });

  it('refuses duplicates, typos and unusable slugs', () => {
    expect(() => edit({ groupSlug: 's-tier' })).toThrow(/already exists/);
    expect(() => edit({ groupSlug: 's-teir' }, start, 'update')).toThrow('Did you mean "s-tier"');
    expect(() => edit({ groupSlug: 'stealth', exclusiveWith: ['s-teir'] })).toThrow('Did you mean "s-tier"');
    expect(() => edit({ groupSlug: 'stealth', exclusiveWith: ['stealth'] })).toThrow(/exclusive with itself/);
    expect(() => edit({ groupSlug: 'stealth', addKillers: ['the_wrath'] })).toThrow('Did you mean "the_wraith"');
    for (const groupSlug of ['assignment', '../evil', 'High Mobility']) {
      expect(() => edit({ groupSlug })).toThrow(/not a valid group slug/);
    }
  });
});

describe('mutateKillerGroups', () => {
  const groups = GROUPS.replace('- the_nurse', '- the_nurse   # Blinks');
  const start = workspace({ 'groups/assignment.yaml': groups });
  const exclusive = workspace({ 'groups/assignment.yaml': `${groups}exclusive:\n  - [s-tier, a-tier]\n` });

  it('joins groups without leaving the others', () => {
    const files = mutateKillerGroups(start, 'the_nurse', { add: ['a-tier'] }, catalog);
    expect(files['groups/assignment.yaml']).toContain('s-tier:\n    - the_nurse   # Blinks\n');
    expect(compile(files).killers.the_nurse!.groupSlugs).toEqual(['s-tier', 'a-tier']);
  });

  it('moves the entry, with its comment, between exclusive groups', () => {
    const yaml = mutateKillerGroups(exclusive, 'the_nurse', { add: ['a-tier'] }, catalog)['groups/assignment.yaml']!;
    expect(yaml).toContain('a-tier:\n    - the_trapper\n    - the_nurse # Blinks\n');
    expect(yaml).toContain('name: { en: "S Tier", ja: "Sティア" }');
    const { groups: compiled } = compile({ ...exclusive, 'groups/assignment.yaml': yaml });
    expect(compiled.map((group) => group.killerSlugs)).toEqual([[], ['the_trapper', 'the_nurse']]);
    expect(() => mutateKillerGroups(exclusive, 'the_oni', { add: ['s-tier', 'a-tier'] }, catalog)).toThrow(/are exclusive/);
  });

  it('assigns new killers, leaves groups, and leaves a correct assignment alone', () => {
    const added = mutateKillerGroups(start, 'the_oni', { add: ['s-tier'] }, catalog);
    expect(compile(added).killers.the_oni!.groupSlugs).toEqual(['s-tier']);
    const removed = mutateKillerGroups(added, 'the_oni', { remove: ['s-tier'] }, catalog);
    expect(removed['groups/assignment.yaml']).toBe(groups);
    expect(mutateKillerGroups(start, 'the_nurse', { add: ['s-tier'] }, catalog)).toEqual(start);
  });

  it('rejects undeclared groups and contradictory or empty changes', () => {
    expect(() => mutateKillerGroups(start, 'the_oni', { add: ['stier'] }, catalog)).toThrow('Did you mean "s-tier"');
    expect(() => mutateKillerGroups(start, 'the_oni', { remove: ['stier'] }, catalog)).toThrow('Did you mean "s-tier"');
    expect(() => mutateKillerGroups(workspace(), 'the_oni', { add: ['s-tier'] }, catalog)).toThrow(/not declared/);
    expect(() => mutateKillerGroups(start, 'the_oni', { add: ['s-tier'], remove: ['s-tier'] }, catalog)).toThrow(/both added and removed/);
    expect(() => mutateKillerGroups(start, 'the_oni', {}, catalog)).toThrow(/at least one group/);
  });
});

describe('mutatePoolCutoff', () => {
  const start = workspace({
    'pool.yaml': 'until_chapter: chapter_35   # Latest\ndisabled_killers:\n  - the_oni      # Bug\n  - the_nurse\n',
  });

  it('updates cutoffs in place and syncs lists', () => {
    const result = mutatePoolCutoff(
      start,
      { untilChapter: 'chapter_34', untilDate: '2025-01-01', disabledKillers: ['the_oni', 'the_wraith'] },
      catalog,
    );
    expect(result['pool.yaml']).toBe(
      'until_chapter: chapter_34 # Latest\ndisabled_killers:\n  - the_oni      # Bug\n  - the_wraith\nuntil_date: 2025-01-01\n',
    );
    expect(compile(result).pool).toMatchObject({ untilChapter: 'chapter_34', untilDate: '2025-01-01' });
  });

  it('rejects a date that is not a real calendar date, keeping the file unchanged', () => {
    expect(() => mutatePoolCutoff(start, { untilDate: '2025-02-30' }, catalog)).toThrow(MutationError);
    expect(() => mutatePoolCutoff(start, { untilDate: '01/02/2025' }, catalog)).toThrow(MutationError);
    expect(() => mutatePoolCutoff(start, { untilChapter: 'chapter_999' }, catalog)).toThrow(MutationError);
  });

  it('clears a cutoff with null and creates pool.yaml when needed', () => {
    expect(mutatePoolCutoff(start, { untilChapter: null }, catalog)['pool.yaml']).not.toContain('until_chapter');
    const created = mutatePoolCutoff(workspace(), { excludeChapters: ['chapter_10'] }, catalog);
    expect(created['pool.yaml']).toBe('exclude_chapters:\n  - chapter_10\n');
  });
});

describe('mutateComboRule', () => {
  it('adds, deduplicates and removes combos regardless of order', () => {
    const add = (combo: [string, string], from = files) =>
      mutateComboRule(from, { scope: general, role: 'survivor', action: 'add', combo }, catalog);
    expect(add(['balanced_landing', 'lithe'])['general.yaml']).toBe(GENERAL);
    const added = add(['bond', 'kindred']);
    expect(changedLines(GENERAL, added['general.yaml']!)).toEqual(['+ - [bond, kindred]']);
    const removed = mutateComboRule(added, { scope: general, role: 'survivor', action: 'remove', combo: ['kindred', 'bond'] }, catalog);
    expect(removed['general.yaml']).toBe(GENERAL);
  });

  it('supports team-wide combos and killer files', () => {
    const team = mutateComboRule(files, { scope: general, role: 'survivor', teamWide: true, action: 'add', combo: ['bond', 'alert'] }, catalog);
    expect(compile(team).baseline.survivorTeamCombos.map((c) => c.perks)).toEqual([['bond', 'alert']]);
    const killer = mutateComboRule(
      files,
      { scope: { kind: 'killer', killerSlug: 'the_nurse' }, role: 'killer', action: 'add', combo: ['hex_ruin', 'hex_undying'] },
      catalog,
    );
    expect(killer['killers/the_nurse.yaml']).toBe('killer: the_nurse\n\nkiller_combo_perks_ban:\n  - [hex_ruin, hex_undying]\n');
    expect(compile(killer).killers.the_nurse!.killerCombos).toHaveLength(1);
  });

  it('rejects team-wide killer combos and one-perk combos', () => {
    const mutate = (extra: object) => () =>
      mutateComboRule(files, { scope: general, role: 'killer', action: 'add', combo: ['eruption', 'deadlock'], ...extra }, catalog);
    expect(mutate({ teamWide: true })).toThrow(MutationError);
    expect(mutate({ combo: ['eruption', 'eruption'] })).toThrow(MutationError);
    // Survivor perks for a killer combo, and more perks than one build holds.
    expect(mutate({ combo: ['eruption', 'bond'] })).toThrow(MutationError);
    expect(mutate({ combo: ['eruption', 'deadlock', 'hex_ruin', 'hex_undying', 'pop_goes_the_weasel'] })).toThrow(/at most 4 perks/);
  });

  it('writes each perk once and allows larger team-wide combos', () => {
    const repeated = mutateComboRule(files, { scope: general, role: 'survivor', action: 'add', combo: ['bond', 'kindred', 'bond'] }, catalog);
    expect(compile(repeated).baseline.survivorCombos.map((c) => c.perks)).toContainEqual(['bond', 'kindred']);
    expect(repeated['general.yaml']).toContain('[bond, kindred]');
    const five = ['bond', 'kindred', 'alert', 'lithe', 'balanced_landing'] as const;
    const team = mutateComboRule(files, { scope: general, role: 'survivor', teamWide: true, action: 'add', combo: five }, catalog);
    expect(compile(team).baseline.survivorTeamCombos).toHaveLength(1);
  });
});

describe('mutateTeamConstraints', () => {
  it('sets and clears individual limits', () => {
    const set = mutateTeamConstraints(
      files,
      { scope: general, patch: { maxPerkRepetition: 1, itemTypeCaps: { med_kit: 2 }, perkRepetitionOverrides: { bond: 2 } } },
      catalog,
    );
    expect(compile(set).baseline.teamConstraints).toMatchObject({
      maxPerkRepetition: 1,
      itemTypeCaps: { med_kit: 2 },
      perkRepetitionOverrides: { bond: 2 },
    });
    const cleared = mutateTeamConstraints(set, { scope: general, patch: { maxPerkRepetition: null, itemTypeCaps: { med_kit: null } } }, catalog);
    expect(compile(cleared).baseline.teamConstraints).toMatchObject({ maxPerkRepetition: 4, itemTypeCaps: {} });
  });

  it('does not create a file just to clear something', () => {
    const scope = { kind: 'killer', killerSlug: 'the_nurse' } as const;
    expect(mutateTeamConstraints(files, { scope, patch: { maxPerkRepetition: null } }, catalog)).toEqual(files);
  });
});

describe('mutateKillerSettings', () => {
  it('updates every setting and keeps comments', () => {
    const start = workspace({
      'killers/the_nurse.yaml': 'killer: the_nurse\nmaps:\n  - coal_tower   # Small\n  - blood_lodge\nnotes:\n  en: Old # english\n  ko: Gone\n',
    });
    const result = mutateKillerSettings(
      start,
      'the_nurse',
      {
        disabled: true,
        maps: ['coal_tower', 'wreckers_yard'],
        notes: { en: 'New', ja: '新' },
        antiFacecampPermitted: true,
        powerAddonBanRarities: ['rare', 'ultra_rare'],
      },
      catalog,
    );
    const yaml = result['killers/the_nurse.yaml']!;
    expect(yaml).toContain('  - coal_tower   # Small\n  - wreckers_yard\n');
    expect(yaml).toContain('en: New # english');
    expect(yaml).toContain('ban_rarities: [rare, ultra_rare]');
    expect(compile(result).killers.the_nurse).toMatchObject({
      status: 'banned',
      notes: { en: 'New', ja: '新' },
      antiFacecampPermitted: true,
      maps: { allowed: ['coal_tower', 'wreckers_yard'] },
      rules: { killer_power_addons: { banned: ['heavy_panting', 'matchbox'] } },
    });
  });

  it('clears settings with null', () => {
    const start = workspace({ 'killers/the_nurse.yaml': 'killer: the_nurse\ndisabled: true\nmaps: [coal_tower]\n' });
    const result = mutateKillerSettings(start, 'the_nurse', { disabled: null, maps: null }, catalog);
    expect(result['killers/the_nurse.yaml']).toBe('killer: the_nurse\n');
  });
});
