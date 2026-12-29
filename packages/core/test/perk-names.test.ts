import { getCatalog, PERK_NAMES, perkNameKey, resolvePerkName } from '@rbd/catalog';
import { describe, expect, it } from 'vitest';
import { compileRuleset, mutateComboRule, mutateEntityRule, mutateRuleException, mutateTeamConstraints, validateWorkspace, withCurrentPerks } from '../src/index.js';

const catalog = getCatalog();

const files = (general: string) => ({
  'manifest.yaml': `schema_version: 3\nslug: names\nname: Names\ncatalog_version: "${catalog.version}"\n`,
  'general.yaml': general,
});
const compile = (general: string) => {
  const result = compileRuleset(files(general));
  expect(result.diagnostics.filter((d: { severity: string }) => d.severity === 'error')).toEqual([]);
  return result;
};

describe('recorded perk names', () => {
  it('record the slug and current name of every perk, so that a later rename keeps them', () => {
    for (const perk of Object.values(catalog.perks)) {
      expect(PERK_NAMES[perk.slug], perk.slug).toEqual(expect.arrayContaining([perk.slug, perk.names.en]));
    }
  });

  it('each mean exactly the perk they are recorded for', () => {
    for (const [slug, names] of Object.entries(PERK_NAMES)) {
      expect(catalog.perks[slug], slug).toBeDefined();
      for (const name of names) expect(resolvePerkName(catalog, name), name).toBe(slug);
    }
  });

  it('ignore case, spacing and punctuation, and accept only English', () => {
    for (const text of ['better than new', 'BETTER-THAN-NEW', 'betterthannew']) {
      expect(resolvePerkName(catalog, text)).toBe('better_than_new');
    }
    expect(resolvePerkName(catalog, 'decisive strike')).toBe('will_to_live');
    expect(resolvePerkName(catalog, 'DS')).toBe('will_to_live');
    expect(resolvePerkName(catalog, catalog.perks.will_to_live!.names.ja!)).toBeUndefined();
    expect(perkNameKey('DS決死')).toBe('');
  });
});

describe('perk names in balancing files', () => {
  const general = `team_constraints:
  perk_repetition_overrides:
    decisive strike: 1
survivor:
  perks:
    blacklist:
      - better than new   # reason
      - Boon: Circle of Healing
      - slug: DS
        except: [{ killer: the_nurse }]
  combo_perks_ban:
    - [dead hard, "Object of Obsession"]
killer:
  perks:
    whitelist: [Hex: Ruin, deadlock]
`;

  it('compile to slugs', () => {
    const { ruleset } = compile(general);
    const survivor = ruleset!.baseline.rules.survivor_perks;
    expect(survivor.banned).toEqual(['better_than_new', 'boon_circle_of_healing', 'will_to_live']);
    expect(survivor.provenance!.better_than_new?.reason).toBe('reason');
    expect(ruleset!.baseline.rules.killer_perks.allowed).toEqual(['hex_ruin', 'no_holds_barred']);
    expect(ruleset!.baseline.survivorCombos.map((c: { perks: string[] }) => c.perks)).toEqual([['dead_hard', 'bound_by_obsession']]);
    expect(ruleset!.baseline.teamConstraints.perkRepetitionOverrides).toEqual({ will_to_live: 1 });
  });

  it('report unknown names as written, and two limits for one perk', () => {
    const messages = (text: string) => validateWorkspace(files(text)).map((d) => d.message).join('\n');
    expect(messages('survivor:\n  perks:\n    blacklist: [Hex: Ruinn]\n')).toContain('"Hex: Ruinn"');
    expect(messages('team_constraints:\n  perk_repetition_overrides: { DS: 1, will to live: 2 }\n')).toContain('keep only one');
    expect(messages('survivor:\n  perks:\n    blacklist:\n      - slug: Hex: Ruin\n')).toContain('in quotes');
    expect(messages('survivor:\n  combo_perks_ban:\n    - [DS, decisive strike]\n')).toContain('two different perks');
  });

  it('are matched by edits however they are written', () => {
    const scope = { kind: 'general' } as const;
    const text = (next: Record<string, string>) => next['general.yaml']!;

    const same = mutateEntityRule(files(general), { scope, category: 'killer_perks', action: 'unban', slugs: ['No Holds Barred'] });
    expect(text(same)).toBe(general);

    const unbanned = mutateEntityRule(files(general), {
      scope,
      category: 'survivor_perks',
      action: 'unban',
      slugs: ['Better Than New', 'boon_circle_of_healing'],
    });
    expect(text(unbanned)).not.toMatch(/better than new|Circle of Healing/);
    // Neither a name of the perk nor written in the file.
    expect(() => mutateEntityRule(files(general), { scope, category: 'survivor_perks', action: 'unban', slugs: ['circle healing'] })).toThrow(/boon_circle_of_healing/);

    const excepted = mutateRuleException(files(general), {
      scope,
      category: 'survivor_perks',
      restriction: { kind: 'blacklist', slug: 'boon_circle_of_healing' },
      target: { killer: 'the_nurse' },
      action: 'add',
    });
    expect(text(excepted)).toContain('slug: "Boon: Circle of Healing"');
    compile(text(excepted));

    const lifted = mutateComboRule(files(general), { scope, role: 'survivor', action: 'remove', combo: ['bound_by_obsession', 'dead_hard'] });
    expect(text(lifted)).not.toContain('dead hard');

    const limited = mutateTeamConstraints(files(general), { scope, patch: { perkRepetitionOverrides: { will_to_live: 2 } } });
    expect(text(limited)).toContain('decisive strike: 2');
  });
});

describe('a ruleset stored before a perk was renamed', () => {
  const league = [
    'survivor:',
    '  perks: { blacklist: [adrenaline, { slug: will_to_live, except: [{ killer: the_nurse }] }] }',
    '  combo_perks_ban: [{ perks: [will_to_live, dead_hard] }]',
    'killer: { perks: { blacklist: [gaining_steam] }, combo_perks_ban: [{ perks: [one_track_mind, eruption] }] }',
    'team_constraints: { perk_repetition_overrides: { will_to_live: 2 } }',
    '',
  ].join('\n');
  const old: Record<string, string> = {
    gaining_steam: 'batteries_included',
    one_track_mind: 'friends_til_the_end',
    will_to_live: 'decisive_strike',
  };
  const workspace = {
    ...files(league),
    'pool.yaml': 'disabled_perks: [one_track_mind]\n',
    'groups/assignment.yaml': 'groups: [{ slug: a, name: A }]\nassignments: { a: [the_nurse] }\n',
    'groups/a.yaml': 'survivor: { perks: { blacklist: [will_to_live] } }\n',
    'killers/the_nurse.yaml': 'killer: { perks: { whitelist: [gaining_steam, eruption] } }\n',
  };

  it('reads with the current slugs, wherever it holds a perk', () => {
    const { ruleset, diagnostics } = compileRuleset(workspace, { hotfix: { bannedKillerPerks: ['batteries_included'] } });
    expect(diagnostics.filter(({ severity }) => severity === 'error')).toEqual([]);
    const current = JSON.parse(JSON.stringify(ruleset));
    let stored = JSON.stringify(ruleset);
    for (const [slug, former] of Object.entries(old)) stored = stored.replaceAll(slug, former);
    expect(stored).not.toContain('gaining_steam');
    // Generated reasons are texts and stay as they were written.
    const texts = (json: unknown) => JSON.parse(JSON.stringify(json, (key, value) => (key === 'reason' ? undefined : value)));
    expect(texts(withCurrentPerks(JSON.parse(stored)))).toEqual(texts(current));
    expect(withCurrentPerks(current)).toEqual(current);
  });
});

describe('the names a list uses', () => {
  const diagnose = (general: string, more: Record<string, string> = {}) =>
    compileRuleset({ ...files(general), ...more }).diagnostics.filter(({ code }) => code !== 'catalog_update_available');

  it('warns when one list names a perk twice, and says under which names', () => {
    const found = diagnose('killer:\n  perks:\n    whitelist:\n      - Deadlock\n      - No Holds Barred\n      - no_holds_barred\n');
    expect(found.filter(({ code }) => code === 'duplicate_entry')).toMatchObject([
      { severity: 'warning', file: 'general.yaml', line: 5, message: expect.stringContaining('"No Holds Barred" and "Deadlock"'), affected: { entities: ['no_holds_barred'] } },
      { line: 6, message: expect.stringContaining('"no_holds_barred" and "Deadlock"') },
    ]);
  });

  it('warns about repeated entries of every kind of list', () => {
    const codes = (general: string, more?: Record<string, string>) => diagnose(general, more).map(({ code, line }) => [code, line]);
    expect(codes('survivor:\n  perks:\n    blacklist:\n      - bond\n      - { slug: bond, except: [{ killer: the_nurse }] }\n')).toContainEqual(['duplicate_entry', 5]);
    expect(codes('survivor:\n  items:\n    whitelist: [flashlight, flashlight]\n')).toEqual([['duplicate_entry', 3]]);
    expect(codes('{}\n', { 'pool.yaml': 'disabled_perks: [bond, Bond]\n' })).toEqual([['duplicate_entry', 1]]);
  });

  it('notes a former name, but no alias and no current name', () => {
    expect(diagnose('killer:\n  perks:\n    blacklist: [Deadlock]\n')).toMatchObject([
      { severity: 'info', code: 'former_name', line: 3, column: 17, message: '"Deadlock" is now "No Holds Barred" (no_holds_barred).', affected: { killers: [] } },
    ]);
    expect(diagnose('survivor:\n  perks:\n    blacklist: [DS, Will to Live, bond]\n').filter(({ code }) => code === 'former_name')).toEqual([]);
    expect(diagnose('team_constraints:\n  perk_repetition_overrides:\n    Decisive Strike: 1\n')).toMatchObject([{ code: 'former_name', line: 3 }]);
  });
});
