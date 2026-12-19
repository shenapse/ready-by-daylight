import { describe, expect, it } from 'vitest';
import {
  MutationError,
  mutateComboRule,
  mutateEntityRule,
  mutateKillerSettings,
  mutateKillerTierAssignment,
  mutatePoolCutoff,
  mutateTeamConstraints,
} from '../src/index.js';
import { catalog, compile, TIERS, workspace } from './fixture.js';

/** Deliberately irregular formatting that a YAML serializer would normalize. */
const GENERAL = `# Header comment

notes: 'Single quoted'


survivor:
  perks:
    mode: delta                  # Everything else is allowed
    ban:
      # Endgame
      - adrenaline               # Too strong
      - "unbreakable"
      # Rescue
      - deliverance
    allow: []                    # None yet
  combo_perks_ban:
    - [lithe,   balanced_landing]   # Double exhaustion

killer:
    perks:
        ban: [eruption]   # Four-space indent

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
    const filled = editGeneral({ category: 'survivor_perks', action: 'allow', slugs: ['bond'] });
    expect(filled).toContain('# None yet');
    expect(compile({ ...files, 'general.yaml': filled }).general.rules.survivor_perks!.allow).toEqual(['bond']);
  });

  it('returns identical text when nothing changes, and never mutates its input', () => {
    const snapshot = { ...files };
    expect(editGeneral({ category: 'survivor_perks', action: 'ban', slugs: ['adrenaline'] })).toBe(GENERAL);
    editGeneral({ category: 'survivor_perks', action: 'ban', slugs: ['bond'] });
    expect(files).toEqual(snapshot);
  });

  it('keeps CRLF line endings and unindented lists', () => {
    const crlf = 'survivor:\r\n  perks:\r\n    ban:\r\n    - bond   # why\r\n';
    const result = mutateEntityRule(
      workspace({ 'general.yaml': crlf }),
      { scope: general, category: 'survivor_perks', action: 'ban', slugs: ['alert'] },
      catalog,
    );
    expect(result['general.yaml']).toBe(`${crlf}    - alert\r\n`);
  });

  it('keeps a comment on a key that has no value yet', () => {
    const result = mutateEntityRule(
      workspace({ 'general.yaml': 'survivor:\n  perks:\n    ban: # nothing yet\n' }),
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
    expect(edit('survivor:\n  perks:\n    ban: &shared [bond]\n    allow: *shared\n')).toThrow(/anchor/);
  });
});

describe('mutateEntityRule', () => {
  it('moves a slug between ban and allow so that the action takes effect', () => {
    const after = editGeneral({ category: 'survivor_perks', action: 'allow', slugs: ['adrenaline'] });
    const { baseline } = compile({ ...files, 'general.yaml': after });
    expect(baseline.rules.survivor_perks.allowed).toContain('adrenaline');
  });

  it('bans in whitelist mode by leaving the whitelist', () => {
    const start = workspace({ 'general.yaml': 'survivor:\n  items:\n    mode: whitelist\n    allow: [flashlight, camping_aid_kit]\n' });
    const result = mutateEntityRule(start, { scope: general, category: 'survivor_items', action: 'ban', slugs: ['flashlight'] }, catalog);
    expect(result['general.yaml']).toBe('survivor:\n  items:\n    mode: whitelist\n    allow: [camping_aid_kit]\n');
  });

  it('creates tier and killer files on demand', () => {
    const start = workspace({ 'tiers/assignment.yaml': TIERS });
    const withTier = mutateEntityRule(
      start,
      { scope: { kind: 'tier', tierSlug: 's-tier' }, category: 'killer_perks', action: 'ban', slugs: ['eruption'] },
      catalog,
    );
    const withKiller = mutateEntityRule(
      withTier,
      { scope: { kind: 'killer', killerSlug: 'the_nurse' }, category: 'killer_perks', action: 'allow', slugs: ['agitation'], mode: 'whitelist' },
      catalog,
    );
    expect(withKiller['tiers/s-tier.yaml']).toBe('tier: s-tier\n\nkiller:\n  perks:\n    ban:\n      - eruption\n');
    expect(withKiller['killers/the_nurse.yaml']).toBe('killer: the_nurse\n\nkiller_perks:\n  mode: whitelist\n  allow:\n    - agitation\n');
    expect(compile(withKiller).killers.the_nurse!.rules.killer_perks.allowed).toEqual(['agitation']);
  });

  it('writes into an existing killer block instead of the shorthand', () => {
    const start = workspace({ 'killers/the_nurse.yaml': 'killer:\n  slug: the_nurse\n' });
    const result = mutateEntityRule(
      start,
      { scope: { kind: 'killer', killerSlug: 'the_nurse' }, category: 'killer_power_addons', action: 'ban', slugs: ['matchbox'] },
      catalog,
    );
    expect(result['killers/the_nurse.yaml']).toBe('killer:\n  slug: the_nurse\n  power_addons:\n    ban:\n      - matchbox\n');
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
    const start = workspace({ 'tiers/assignment.yaml': TIERS });
    for (const [scope, layer] of [
      // Power add-ons cannot be restricted in general.yaml.
      ...(category === 'killer_power_addons' ? [] : ([[general, 'general']] as const)),
      [{ kind: 'tier', tierSlug: 's-tier' }, 'tier'],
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
    for (const action of ['ban', 'allow', 'unban', 'unallow'] as const) {
      expect(() => editGeneral({ category: 'killer_power_addons', action, slugs: ['matchbox'] })).toThrow(
        /general\.yaml; use a tier or killer scope/,
      );
    }
  });

  it('rejects unknown slugs when adding, but lets typos be removed', () => {
    const attempt = () => editGeneral({ category: 'survivor_perks', action: 'ban', slugs: ['ded_hard'] });
    expect(attempt).toThrow('Did you mean "dead_hard"?');
    const start = workspace({ 'general.yaml': 'survivor:\n  perks:\n    ban: [ded_hard, bond]\n' });
    const result = mutateEntityRule(start, { scope: general, category: 'survivor_perks', action: 'unban', slugs: ['ded_hard'] }, catalog);
    expect(result['general.yaml']).toBe('survivor:\n  perks:\n    ban: [bond]\n');
  });

  it('rejects slugs that would escape the workspace', () => {
    const scope = { kind: 'tier', tierSlug: '../../etc' } as const;
    expect(() =>
      mutateEntityRule(files, { scope, category: 'survivor_perks', action: 'ban', slugs: ['bond'] }, catalog),
    ).toThrow(MutationError);
  });
});

describe('mutateKillerTierAssignment', () => {
  const tiers = TIERS.replace('- the_nurse', '- the_nurse   # Blinks');
  const start = workspace({ 'tiers/assignment.yaml': tiers });

  it('moves the entry together with its comment', () => {
    const yaml = mutateKillerTierAssignment(start, 'the_nurse', 'a-tier', catalog)['tiers/assignment.yaml']!;
    expect(yaml).toContain('a-tier:\n    - the_trapper\n    - the_nurse # Blinks\n');
    expect(yaml).toContain('name: { en: "S Tier", ja: "Sティア" }');
    const { tiers: compiled } = compile({ ...start, 'tiers/assignment.yaml': yaml });
    expect(compiled.map((tier) => tier.killerSlugs)).toEqual([[], ['the_trapper', 'the_nurse']]);
  });

  it('assigns new killers, unassigns with null, and leaves a correct assignment alone', () => {
    const added = mutateKillerTierAssignment(start, 'the_oni', 's-tier', catalog);
    expect(compile(added).killers.the_oni!.tierSlug).toBe('s-tier');
    const removed = mutateKillerTierAssignment(added, 'the_oni', null, catalog);
    expect(removed['tiers/assignment.yaml']).toBe(tiers);
    expect(mutateKillerTierAssignment(start, 'the_nurse', 's-tier', catalog)).toEqual(start);
  });

  it('rejects undeclared tiers', () => {
    expect(() => mutateKillerTierAssignment(start, 'the_oni', 'stier', catalog)).toThrow('Did you mean "s-tier"');
    expect(() => mutateKillerTierAssignment(workspace(), 'the_oni', 's-tier', catalog)).toThrow(/not declared/);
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
