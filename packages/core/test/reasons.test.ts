import { describe, expect, it } from 'vitest';
import {
  type BalancingFileMap,
  entryReasons,
  compileProjectFiles,
  createStarterWorkspace,
  deleteGroup,
  mutateReason,
  mutateComboRule,
  mutateEntityRule,
  mutateGeneralNotes,
  mutateGroup,
  MutationError,
  mutatePoolEntries,
  mutateRuleException,
  mutateTeamConstraints,
  type MutationScope,
  type ReasonedEntry,
  type ReasonScope,
  reasonKey,
} from '../src/index.js';

const GENERAL: MutationScope = { kind: 'general' };
const entry = (slug: string): ReasonedEntry => ({ kind: 'entry', category: 'survivor_perks', slug });

const general = `# Rules for everyone
survivor:
  perks:
    # Exhaustion
    blacklist:
      - dead_hard      # Too strong in chases
      - slug: unbreakable   # Ends slugging
        except:
          - killer: the_twins
      - { slug: adrenaline }
      - lithe
  combo_perks_ban:
    - [sprint_burst, vigil]
    - perks: [overcome, vigil]   # Endless speed
      except:
        - group: slow
`;

const files: BalancingFileMap = { 'general.yaml': general };
const edited = (ban: ReasonedEntry, reason: string | null, from = files, scope: MutationScope = GENERAL) => mutateReason(from, { scope, entry: ban, reason });
const reasonIn = (from: BalancingFileMap, ban: ReasonedEntry, scope: MutationScope = GENERAL) => entryReasons(from).get(reasonKey(scope, ban));

describe('entryReasons', () => {
  it('reads the comment beside each form of an entry', () => {
    expect(Object.fromEntries(entryReasons(files))).toEqual({
      'general|survivor_perks|dead_hard': 'Too strong in chases',
      'general|survivor_perks|unbreakable': 'Ends slugging',
      'general|survivorCombos|overcome+vigil': 'Endless speed',
    });
  });

  it('has nothing for files that cannot be read', () => {
    expect(entryReasons({ 'general.yaml': 'survivor: [ # broken', 'killers/the_nurse.yaml': '- a # list' }).size).toBe(0);
  });
});

describe('mutateReason', () => {
  it('adds, changes and removes the comment of one entry only', () => {
    const added = edited(entry('lithe'), 'Stacks with\n Dead Hard');
    expect(added['general.yaml']).toBe(general.replace('- lithe\n', '- lithe # Stacks with Dead Hard\n'));
    const changed = edited(entry('dead_hard'), 'New');
    expect(changed['general.yaml']).toBe(general.replace('- dead_hard      # Too strong in chases', '- dead_hard # New'));
    expect(edited(entry('lithe'), null, added)['general.yaml']).toBe(general);
    expect(edited(entry('dead_hard'), null)['general.yaml']).toBe(general.replace('      # Too strong in chases', ''));
  });

  it('writes the reason where the compiler reads it, for every form', () => {
    const bans: ReasonedEntry[] = [
      entry('dead_hard'),
      entry('unbreakable'),
      entry('adrenaline'),
      entry('lithe'),
      { kind: 'combo', combo: 'survivorCombos', perks: ['vigil', 'sprint_burst'] },
      { kind: 'combo', combo: 'survivorCombos', perks: ['overcome', 'vigil'] },
    ];
    for (const ban of bans) {
      const next = edited(ban, 'A reason: with #marks "quoted"');
      expect(reasonIn(next, ban)).toBe('A reason: with #marks "quoted"');
      expect(entryReasons(edited(ban, null, next)).has(reasonKey(GENERAL, ban))).toBe(false);
    }
  });

  it('changes a reason that differs in its spaces only', () => {
    expect(reasonIn(edited(entry('dead_hard'), 'Too strong inchases'), entry('dead_hard'))).toBe('Too strong inchases');
  });

  it('changes nothing for the same reason, and refuses a ban that is not there or a long text', () => {
    expect(edited(entry('dead_hard'), 'Too strong in chases')).toEqual(files);
    expect(edited(entry('hope'), null)).toEqual(files);
    expect(() => edited(entry('hope'), 'Why')).toThrow(MutationError);
    expect(() => edited(entry('lithe'), 'x'.repeat(301))).toThrow(MutationError);
  });

  it('opens a list on one line, and knows the short forms of killer files', () => {
    const scope: MutationScope = { kind: 'killer', killerSlug: 'the_nurse' };
    const killer = {
      'killers/the_nurse.yaml': 'killer: the_nurse\ndisabled: true\nkiller_perks:\n  blacklist: [lethal_pursuer, corrupt_intervention]\npower_addons:\n  ban_rarities: [ultra_rare]\nkiller_combo_perks_ban:\n  - [barbecue_and_chilli, corrupt_intervention]\nmaps:\n  blacklist: [haddonfield]\n',
    };
    const bans: ReasonedEntry[] = [
      { kind: 'killer' },
      { kind: 'entry', category: 'killer_perks', slug: 'lethal_pursuer' },
      { kind: 'rarity', category: 'killer_power_addons', rarity: 'ultra_rare' },
      { kind: 'combo', combo: 'killerCombos', perks: ['barbecue_and_chilli', 'corrupt_intervention'] },
      { kind: 'entry', category: 'maps', slug: 'haddonfield' },
    ];
    const all = bans.reduce((current, ban, index) => edited(ban, `Reason ${index}`, current, scope), killer as BalancingFileMap);
    expect([...entryReasons(all).values()].sort()).toEqual(['Reason 0', 'Reason 1', 'Reason 2', 'Reason 3', 'Reason 4']);
    expect(all['killers/the_nurse.yaml']).toContain('  blacklist:\n    - lethal_pursuer # Reason 1\n    - corrupt_intervention\n');
  });

  it('covers whitelists and every list of the pool', () => {
    const killer: MutationScope = { kind: 'killer', killerSlug: 'the_nurse' };
    const start: BalancingFileMap = {
      'general.yaml': 'survivor:\n  items:\n    whitelist: [commodious_toolbox, sport_flashlight]\n',
      'killers/the_nurse.yaml': 'killer: the_nurse\nmaps: [haddonfield, dead_dawg_saloon]\n',
      'pool.yaml': 'exclude_chapters: [chapter_1]\ndisabled_killers:\n  - the_trapper # Too weak\ndisabled_perks:\n  - Hex: Ruin # Old name\ninclude_perks:\n  - lithe\ndisabled_maps:\n  - haddonfield\n',
    };
    const pool: ReasonScope = { kind: 'pool' };
    expect(Object.fromEntries(entryReasons(start))).toEqual({ 'pool|disabledKillers|the_trapper': 'Too weak', 'pool|disabledPerks|hex_ruin': 'Old name' });
    const entries: [ReasonScope, ReasonedEntry][] = [
      [GENERAL, { kind: 'entry', category: 'survivor_items', slug: 'sport_flashlight' }],
      [killer, { kind: 'entry', category: 'maps', slug: 'haddonfield' }],
      [pool, { kind: 'pool', list: 'excludeChapters', slug: 'chapter_1' }],
      [pool, { kind: 'pool', list: 'disabledKillers', slug: 'the_trapper' }],
      [pool, { kind: 'pool', list: 'disabledPerks', slug: 'hex_ruin' }],
      [pool, { kind: 'pool', list: 'includePerks', slug: 'lithe' }],
      [pool, { kind: 'entry', category: 'maps', slug: 'haddonfield' }],
    ];
    const all = entries.reduce((files, [scope, entry], index) => mutateReason(files, { scope, entry, reason: `Reason ${index}` }), start);
    expect(entries.map(([scope, entry]) => entryReasons(all).get(reasonKey(scope, entry)))).toEqual(entries.map((_, index) => `Reason ${index}`));
    expect(all['pool.yaml']).toContain('  - Hex: Ruin # Reason 4\n');
    const none = entries.reduce((files, [scope, entry]) => mutateReason(files, { scope, entry, reason: null }), all);
    expect(entryReasons(none).size).toBe(0);
    for (const list of ['whitelist', 'blacklist']) {
      const maps = mutateReason({ 'pool.yaml': `maps:\n  ${list}: [haddonfield]\n` }, { scope: pool, entry: { kind: 'entry', category: 'maps', slug: 'haddonfield' }, reason: 'Why' });
      expect(maps['pool.yaml']).toBe(`maps:\n  ${list}:\n    - haddonfield # Why\n`);
    }
  });

  it('keeps the other reasons of the pool while its lists change', () => {
    const reasoned = mutateReason({ 'pool.yaml': 'disabled_killers:\n  - the_trapper\n  - the_pig\n' }, { scope: { kind: 'pool' }, entry: { kind: 'pool', list: 'disabledKillers', slug: 'the_trapper' }, reason: 'Why' });
    const next = mutatePoolEntries(reasoned, { add: { disabledKillers: ['the_twins'] }, remove: { disabledKillers: ['the_pig'] } });
    expect(next['pool.yaml']).toBe('disabled_killers:\n  - the_trapper # Why\n  - the_twins\n');
  });

  it('is quoted by the compiled ruleset', () => {
    const start = createStarterWorkspace({ slug: 'cup', name: 'Cup' });
    const banned = mutateEntityRule(start, { scope: GENERAL, category: 'survivor_perks', action: 'ban', slugs: ['dead_hard'] });
    const { ruleset } = compileProjectFiles({ slug: 'cup', personal: true }, edited(entry('dead_hard'), 'Too strong', banned));
    expect(ruleset!.baseline.rules.survivor_perks.provenance!.dead_hard!.checks![0]!.reason).toBe('Too strong');
  });

  it('stays with the entry while exceptions come and go', () => {
    const edit = (from: BalancingFileMap, slug: string, action: 'add' | 'remove') =>
      mutateRuleException(from, { scope: GENERAL, category: 'survivor_perks', restriction: { kind: 'blacklist', slug }, target: { killer: 'the_nurse' }, action });
    for (const slug of ['dead_hard', 'adrenaline']) {
      const start = edited(entry(slug), 'Kept');
      const excepted = edit(start, slug, 'add');
      expect(reasonIn(excepted, entry(slug))).toBe('Kept');
      expect(reasonIn(edit(excepted, slug, 'remove'), entry(slug))).toBe('Kept');
    }
  });
});

describe('the reasons of team limits', () => {
  const limit = (key: Extract<ReasonedEntry, { kind: 'team_constraint' }>['key']): ReasonedEntry => ({ kind: 'team_constraint', key });
  const limits = [limit('max_perk_repetition'), limit('perk_repetition_overrides.will_to_live'), limit('item_type_caps.med_kit')];
  const read = (from: BalancingFileMap) => limits.map((entry) => reasonIn(from, entry));

  it.each([
    ['block', 'team_constraints:\n  max_perk_repetition: 1\n  perk_repetition_overrides:\n    DS: 2\n  item_type_caps:\n    med_kit: 0\n    key: 0\nnotes: Text\n'],
    ['flow', 'team_constraints: { max_perk_repetition: 1, perk_repetition_overrides: { DS: 2 }, item_type_caps: { med_kit: 0, key: 0 } }\nnotes: Text\n'],
  ])('are written, read and removed (%s)', (_style, yaml) => {
    const start: BalancingFileMap = { 'general.yaml': yaml };
    expect(entryReasons(start).size).toBe(0);
    const all = limits.reduce((current, entry, index) => edited(entry, `Reason ${index}`, current), start);
    expect(read(all)).toEqual(['Reason 0', 'Reason 1', 'Reason 2']);
    expect(entryReasons(all).size).toBe(3);
    // The perk by its slug, though the file writes a former name.
    expect(all['general.yaml']).toMatch(/DS: 2 # Reason 1\n/);
    expect(entryReasons(limits.reduce((current, entry) => edited(entry, null, current), all)).size).toBe(0);
    // Another name of the perk finds it too, and changing the limit keeps the reason.
    expect(reasonIn(edited(limit('perk_repetition_overrides.Decisive Strike'), 'New', all), limits[1]!)).toBe('New');
    const changed = mutateTeamConstraints(all, { scope: GENERAL, patch: { maxPerkRepetition: 2 } });
    expect(read(changed)).toEqual(['Reason 0', 'Reason 1', 'Reason 2']);
  });

  it('needs a limit that is set', () => {
    expect(() => edited(limits[2]!, 'Why')).toThrow(MutationError);
    expect(edited(limits[2]!, null)).toEqual(files);
  });
});

describe('the reasons of exceptions', () => {
  const nurse = { killer: 'the_nurse' };
  const exceptions: ReasonedEntry[] = [
    { kind: 'exception', category: 'killer_perks', restriction: { kind: 'blacklist', slug: 'lethal_pursuer' }, target: nurse },
    { kind: 'exception', category: 'survivor_perks', restriction: { kind: 'blacklist', slug: 'Hex: Ruin' }, target: { group: 'slow' } },
    { kind: 'exception', category: 'survivor_items', restriction: { kind: 'whitelist', slug: 'emergency_med_kit' }, target: nurse },
    { kind: 'exception', category: 'survivor_item_addons', restriction: { kind: 'rarity', rarity: 'rare', slug: 'odd_bulb' } },
    { kind: 'exception', category: 'survivor_item_addons', restriction: { kind: 'rarity', rarity: 'rare', slug: 'odd_bulb' }, target: nurse },
    { kind: 'exception', category: 'survivor_item_addons', restriction: { kind: 'rarity', rarity: 'rare' }, target: nurse },
    { kind: 'exception', restriction: { kind: 'combo', combo: 'survivorCombos', perks: ['vigil', 'overcome'] }, target: nurse },
  ];
  const block = `# Rules
survivor:
  perks:
    blacklist:
      - slug: hex_ruin   # The ban
        except:
          - group: slow
          - killer: the_nurse   # Another one
  items:
    whitelist: [flashlight]
    except:
      - slug: emergency_med_kit
        killer: the_nurse
      - { slug: emergency_med_kit, group: slow }
  item_addons:
    ban_rarities:
      - uncommon
      - rarity: rare
        except:
          - slug: odd_bulb
          - { slug: odd_bulb, killer: the_nurse }
          - killer: the_nurse
  combo_perks_ban:
    - perks: [overcome, vigil]   # Endless speed
      except:
        - killer: the_nurse
killer:
  perks:
    blacklist:
      - slug: lethal_pursuer
        except:
          - { killer: the_nurse }
`;
  const start: BalancingFileMap = { 'general.yaml': block };

  it('are written beside their exception only, and removed without a trace', () => {
    let all = start;
    for (const [index, exception] of exceptions.entries()) {
      const one = edited(exception, `Reason ${index}`, start);
      const [before, after] = [block.split('\n'), one['general.yaml']!.split('\n')];
      expect(after).toHaveLength(before.length);
      const changed = after.flatMap((line, at) => (line === before[at] ? [] : [[before[at], line]]));
      expect(changed).toEqual([[expect.any(String), `${changed[0]![0]} # Reason ${index}`]]);
      expect(edited(exception, null, one)).toEqual(start);
      all = edited(exception, `Reason ${index}`, all);
    }
    const texts = [...entryReasons(all).values()];
    expect(texts).toEqual(expect.arrayContaining(['The ban', 'Another one', 'Endless speed', ...exceptions.map((_, index) => `Reason ${index}`)]));
    expect(texts).toHaveLength(exceptions.length + 3);
  });

  it('open lists written on one line, and keep the comments around them', () => {
    const flow = `killer:
  perks:
    blacklist:
      - { slug: lethal_pursuer, except: [{ killer: the_nurse }, { group: slow }] } # The ban
  offerings: { whitelist: [putrid_oak], except: [{ slug: black_ward, killer: the_nurse }] } # Offerings
`;
    const ban = edited(exceptions[0]!, 'Why', { 'general.yaml': flow });
    expect(Object.fromEntries(entryReasons(ban))).toEqual({
      'general|killer_perks|lethal_pursuer': 'The ban',
      [reasonKey(GENERAL, exceptions[0]!)]: 'Why',
    });
    const offering: ReasonedEntry = { kind: 'exception', category: 'killer_offerings', restriction: { kind: 'whitelist', slug: 'black_ward' }, target: nurse };
    const both = edited(offering, 'Fair', ban);
    expect(reasonIn(both, offering)).toBe('Fair');
    expect(reasonIn(both, exceptions[0]!)).toBe('Why');
    expect(both['general.yaml']).toContain('# Offerings');
  });

  it('need an exception that is there and named completely', () => {
    const [first] = exceptions as [Extract<ReasonedEntry, { kind: 'exception' }>];
    expect(edited({ ...first, target: { group: 'fast' } }, null, start)).toEqual(start);
    expect(() => edited({ ...first, target: { group: 'fast' } }, 'Why', start)).toThrow(MutationError);
    expect(() => edited({ ...first, category: undefined }, 'Why', start)).toThrow(/category/);
    expect(() => edited({ ...first, target: undefined }, 'Why', start)).toThrow(/killer or group/);
    expect(() => edited({ ...first, target: { killer: 'the_nurse', group: 'slow' } }, 'Why', start)).toThrow(/not both/);
  });
});

describe('mutateGeneralNotes', () => {
  it('sets, translates and removes the notes', () => {
    const set = mutateGeneralNotes(files, 'Be on time');
    expect(set['general.yaml']).toBe(`${general}notes: Be on time\n`);
    expect(mutateGeneralNotes(set, { en: 'Be on time', ja: '時間厳守' })['general.yaml']).toContain('ja: 時間厳守');
    expect(mutateGeneralNotes(set, null)['general.yaml']).toBe(general);
    expect(mutateGeneralNotes({}, null)).toEqual({});
  });
});

describe('a comment beside the key of a list', () => {
  it('stays there while something else changes', () => {
    const text = 'survivor:   # For survivors\n  # Own line\n  perks:\n    blacklist:   # Too strong\n      # Exhaustion\n      - lithe\n';
    const set = mutateGeneralNotes({ 'general.yaml': text }, 'Hi');
    expect(set['general.yaml']).toBe(`${text}notes: Hi\n`);
    expect(mutateGeneralNotes(set, null)['general.yaml']).toBe(text);
  });
});

describe('deleteGroup', () => {
  /** The starter comes with these. */
  const TIERS = ['s-tier', 'a-tier', 'b-tier'];
  const start = createStarterWorkspace({ slug: 'cup', name: 'Cup' });
  const create = (from: BalancingFileMap, groupSlug: string, killers: string[], exclusiveWith: string[] = []) =>
    mutateGroup(from, { groupSlug, action: 'create', addKillers: killers, exclusiveWith });
  const target = { group: 'slow' };
  let before = create(start, 'fast', ['the_nurse']);
  before = create(before, 'slow', ['the_trapper'], ['fast']);
  before = create(before, 'late', ['the_trapper']);
  const plain = before;
  before = mutateEntityRule(before, { scope: { kind: 'group', groupSlug: 'slow' }, category: 'survivor_perks', action: 'ban', slugs: ['lithe'] });
  before = mutateEntityRule(before, { scope: GENERAL, category: 'survivor_perks', action: 'ban', slugs: ['dead_hard', 'adrenaline'] });
  before = mutateEntityRule(before, { scope: { kind: 'group', groupSlug: 'late' }, category: 'survivor_perks', action: 'ban', slugs: ['hope'] });
  before = mutateComboRule(before, { scope: GENERAL, role: 'survivor', action: 'add', combo: ['vigil', 'overcome'] });
  const bare = before;
  before = mutateReason(before, { scope: GENERAL, entry: entry('dead_hard'), reason: 'Too strong' });
  before = mutateRuleException(before, { scope: GENERAL, category: 'survivor_perks', restriction: { kind: 'blacklist', slug: 'dead_hard' }, target, action: 'add' });
  before = mutateRuleException(before, { scope: { kind: 'group', groupSlug: 'late' }, category: 'survivor_perks', restriction: { kind: 'blacklist', slug: 'hope' }, target, action: 'add' });
  before = mutateComboRule(before, { scope: GENERAL, role: 'survivor', action: 'add_exception', combo: ['vigil', 'overcome'], target });

  it('leaves no trace of the group, and the files compile', () => {
    const after = deleteGroup(before, 'slow');
    expect(Object.entries(after).filter(([path, text]) => path.startsWith('groups/') && text.includes('slow'))).toEqual([]);
    expect(after['groups/slow.yaml']).toBeUndefined();
    expect(before['groups/slow.yaml']).toBeDefined();
    // Entries go back to their short form, with their reasons.
    expect(after['general.yaml']).toBe(mutateReason(bare, { scope: GENERAL, entry: entry('dead_hard'), reason: 'Too strong' })['general.yaml']);
    const { ruleset, diagnostics } = compileProjectFiles({ slug: 'cup', personal: true }, after);
    expect(diagnostics.filter(({ severity }) => severity === 'error')).toEqual([]);
    expect(ruleset!.groups.map(({ slug }) => slug)).toEqual([...TIERS, 'fast', 'late']);
    expect(ruleset!.killers.the_trapper!.groupSlugs).toEqual(['late']);
  });

  it('can remove every group, and refuses an unknown one', () => {
    const none = [...TIERS, 'fast', 'slow', 'late'].reduce((current, slug) => deleteGroup(current, slug), plain);
    expect(compileProjectFiles({ slug: 'cup', personal: true }, none).ruleset!.groups).toEqual([]);
    expect(() => deleteGroup(plain, 'slwo')).toThrow(MutationError);
  });
});
