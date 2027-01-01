import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  analyzeChangeImpact,
  authoredReason,
  buildHealthReport,
  collectExceptions,
  COMPARE_CATEGORIES,
  type CompareTarget,
  compareTargets,
  type CompiledRuleset,
  compileRuleset,
  composeGroupStack,
  differenceSources,
  exclusiveGroupConflicts,
  formatTargetComparison,
  groupDetail,
  killerDelta,
  groupHealth,
  killerHealth,
  listExceptions,
  lookupEntity,
  projectPublicRuleset,
  splitComparison,
  validateBuild,
  withoutProvenance,
} from '../src/index.js';
import { catalog, compile, realCatalog, workspace } from './fixture.js';

const root = fileURLToPath(new URL('../../../examples/sample-league/', import.meta.url));
const sample = Object.fromEntries(
  readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((path) => /\.(yaml|md)$/.test(path))
    .map((path) => [path.replaceAll('\\', '/'), readFileSync(root + path, 'utf8')]),
);

const ASSIGNMENT = `groups:
  - { slug: strong, name: { en: Strong, ja: 強 } }
  - { slug: weak, name: { en: Weak, ja: 弱 } }
  - { slug: mobile, name: { en: Mobile, ja: 機動 } }
  - { slug: empty, name: Empty }
exclusive:
  - [strong, weak]
assignments:
  strong: [the_nurse, the_blight]
  weak: [the_trapper]
  mobile: [the_nurse, the_wraith]
`;

const FILES = workspace({
  'groups/assignment.yaml': ASSIGNMENT,
  'general.yaml': `survivor:
  perks:
    blacklist:
      - { slug: dead_hard, except: [{ group: weak }, { killer: the_nurse }] }   # Too strong
      - adrenaline # Late game
  item_addons:
    ban_rarities: [{ rarity: ultra_rare, except: [{ slug: gel_dressings, group: weak }] }]
  combo_perks_ban:
    - { perks: [lithe, sprint_burst], except: [{ group: weak }] } # Exhaustion
killer:
  perks:
    blacklist: [eruption]
team_constraints:
  max_perk_repetition: 3 # Variety
  perk_repetition_overrides: { bond: 1 }
`,
  'groups/strong.yaml': `survivor:
  team_combo_perks_ban: [[bond, kindred]]
killer:
  perks:
    blacklist: [deadlock, { slug: hex_ruin, except: [{ group: mobile }] }]
team_constraints:
  max_perk_repetition: 2
`,
  'groups/weak.yaml': `killer:
  offerings:
    whitelist: [cut_coin]
`,
  'groups/mobile.yaml': `survivor:
  items: { blacklist: [flashlight] }
killer:
  perks: { blacklist: [deadlock] }
`,
  'killers/the_nurse.yaml': `
maps: [coal_tower]
killer_perks: { blacklist: [grim_embrace] }
power_addons: { blacklist: [matchbox] }
`,
});
const ruleset = compile(FILES);
const killer = (killerSlug: string): CompareTarget => ({ kind: 'killer', killerSlug });
const groups = (...groupSlugs: string[]): CompareTarget => ({ kind: 'groups', groupSlugs });

describe('exclusiveGroups', () => {
  it('is compiled for authors and never projected', () => {
    expect(ruleset.exclusiveGroups).toEqual([['strong', 'weak']]);
    expect(compile(workspace())).not.toHaveProperty('exclusiveGroups');
    for (const show of [true, false]) {
      const open = { ...ruleset, visibility: { showGeneralRules: show, showGroups: show, showKillerOverrides: show, showNotesInCrafter: show, allowTextExport: show, allowDataDownload: show } };
      expect(projectPublicRuleset(open)).not.toHaveProperty('exclusiveGroups');
    }
  });

  it('names the groups that cannot be held together', () => {
    expect(exclusiveGroupConflicts(ruleset, ['weak', 'mobile', 'strong'])).toEqual([['strong', 'weak']]);
    expect(exclusiveGroupConflicts(ruleset, ['weak', 'mobile'])).toEqual([]);
    expect(exclusiveGroupConflicts({}, ['weak', 'strong'])).toEqual([]);
  });
});

describe('composeGroupStack', () => {
  /** Killers whose rules come from their groups alone. */
  const plain = (compiled: CompiledRuleset) => {
    const named = new Set(collectExceptions(compiled).map((exception) => exception.killer));
    return Object.values(compiled.killers).filter(({ killerSlug, overrides, status }) => status === 'allowed' && !overrides && !named.has(killerSlug));
  };

  // The sample league gives every killer a file of its own, so only the test workspace has such killers.
  it.each([['the test workspace', FILES]])('gives killers without rules of their own exactly what they compile to in %s', (_, files) => {
    const compiled = compile(files);
    const killers = plain(compiled);
    expect(killers.length).toBeGreaterThan(3);
    expect(killers.some(({ groupSlugs }) => groupSlugs!.length > 0)).toBe(true);
    for (const real of killers) {
      const stack = composeGroupStack(compiled, real.groupSlugs!, catalog);
      const { killer_power_addons: _own, ...rules } = real.rules;
      expect(stack.rules).toMatchObject(rules);
      for (const field of ['maps', 'survivorCombos', 'survivorTeamCombos', 'killerCombos', 'teamConstraints'] as const) {
        expect(stack[field]).toEqual(real[field]);
      }
    }
  });

  it('is the General rules without groups, whatever the ruleset went through', () => {
    const restored = JSON.parse(JSON.stringify(ruleset)) as CompiledRuleset;
    const { maps: _, ...stack } = composeGroupStack(restored, [], catalog);
    expect(stack).toEqual(ruleset.baseline);
  });

  it('applies exceptions for its groups but never those that name a killer', () => {
    expect(composeGroupStack(ruleset, ['weak'], catalog).rules.survivor_perks.provenance!.dead_hard).toMatchObject({ status: 'allowed' });
    // The Nurse is exempt by name; her groups are not.
    expect(ruleset.killers.the_nurse!.rules.survivor_perks.allowed).toContain('dead_hard');
    expect(composeGroupStack(ruleset, ['strong', 'mobile'], catalog).rules.survivor_perks.banned).toContain('dead_hard');
    const both = composeGroupStack(ruleset, ['mobile', 'strong', 'strong'], catalog);
    expect(both.rules.killer_perks.allowed).toContain('hex_ruin');
    expect(both.rules.killer_perks.provenance!.deadlock!.checks).toHaveLength(2);
    expect(both.teamConstraints).toMatchObject({ maxPerkRepetition: 2, perkRepetitionOverrides: { bond: 1 } });
  });

  it('composes sets no killer has, including the hotfix', () => {
    const fixed = compile(FILES, { hotfix: { bannedKillerPerks: ['hex_undying'], bannedMaps: ['coal_tower'], reason: 'Bug' } });
    const stack = composeGroupStack(fixed, ['weak', 'mobile'], catalog);
    expect(stack.rules.killer_perks.provenance!.hex_undying).toMatchObject({ status: 'banned', layer: 'hotfix', reason: 'Bug' });
    expect(stack.maps.banned).toEqual(['coal_tower']);
    expect(stack.rules.killer_offerings.allowed).toEqual(['cut_coin']);
  });

  it('keeps out-of-pool content out, with its reason', () => {
    const pooled = compile({ ...FILES, 'pool.yaml': 'disabled_perks: [lithe]\ndisabled_maps: [coal_tower]\n' });
    const stack = composeGroupStack(pooled, ['weak'], catalog);
    expect(stack.rules.survivor_perks.provenance!.lithe).toEqual(pooled.baseline.rules.survivor_perks.provenance!.lithe);
    expect(stack.maps.outOfPool).toEqual(['coal_tower']);
  });

  it('rejects groups the ruleset does not have', () => {
    expect(() => composeGroupStack(ruleset, ['weak', 'nope'], catalog)).toThrow('Unknown group: nope');
  });
});

describe('compareTargets', () => {
  const slugs = (pair: { entities: { slug: string }[] }) => pair.entities.map(({ slug }) => slug);

  it('lists what differs from the base, without power add-ons and maps', () => {
    const { pairs } = compareTargets(ruleset, killer('the_trapper'), [killer('the_nurse')], { catalog });
    for (const category of ['killer_power_addons', 'maps'] as const) {
      expect(COMPARE_CATEGORIES).not.toContain(category);
      expect(pairs[0]!.entities.map((difference) => difference.category)).not.toContain(category);
    }
    expect(pairs[0]!.entities).toContainEqual(
      expect.objectContaining({ category: 'killer_perks', slug: 'grim_embrace', from: expect.objectContaining({ status: 'allowed' }), to: expect.objectContaining({ status: 'banned', provenance: expect.objectContaining({ layer: 'killer' }) }) }),
    );
    expect(pairs[0]!.combos.map(({ kind, from, to }) => [kind, !!from, !!to])).toEqual([
      ['survivorCombos', false, true],
      ['survivorTeamCombos', false, true],
    ]);
    expect(pairs[0]!.limits).toEqual([
      expect.objectContaining({ limit: 'max_perk_repetition', from: expect.objectContaining({ value: 3 }), to: expect.objectContaining({ value: 2 }), sharedWith: [] }),
    ]);
  });

  it('marks the differences targets share', () => {
    const { pairs } = compareTargets(ruleset, groups(), [killer('the_blight'), groups('mobile'), groups('weak')], { catalog });
    const deadlock = pairs.map(({ entities }) => entities.find(({ slug }) => slug === 'deadlock')?.sharedWith);
    expect(deadlock).toEqual([[1], [0], undefined]);
    expect(pairs[0]!.entities.find(({ slug }) => slug === 'hex_ruin')!.sharedWith).toEqual([]);
    expect(slugs(pairs[1]!)).toEqual(['deadlock', 'flashlight', 'battery', 'broken_bulb']);
  });

  it('groups entities by who allows them', () => {
    const { patterns } = compareTargets(ruleset, groups(), [killer('the_blight'), groups('mobile'), groups('weak')], { catalog });
    expect(patterns.entities).toContainEqual({
      statuses: ['allowed', 'banned', 'banned', 'allowed'],
      entities: [{ category: 'killer_perks', slug: 'deadlock' }],
    });
    expect(patterns.combos).toContainEqual({ kind: 'survivorCombos', perks: ['lithe', 'sprint_burst'], banned: [true, true, true, false] });
    expect(patterns.limits).toEqual([{ limit: 'max_perk_repetition', values: [3, 2, 3, 3] }]);
  });

  it('accepts one to three known targets', () => {
    expect(() => compareTargets(ruleset, groups(), [], { catalog })).toThrow('1 to 3');
    expect(() => compareTargets(ruleset, groups(), Array(4).fill(groups()), { catalog })).toThrow('1 to 3');
    expect(() => compareTargets(ruleset, groups(), [killer('the_nobody')], { catalog })).toThrow('Unknown killer');
    const same = compareTargets(ruleset, groups(), [groups()], { catalog });
    expect(same.pairs[0]).toMatchObject({ entities: [], combos: [], limits: [] });
    expect(formatTargetComparison(ruleset, same, { catalog })).toContain('No differences.');
  });

  it('writes a message with the rules behind each difference', () => {
    const comparison = compareTargets(ruleset, groups('weak'), [killer('the_blight'), groups('mobile')], { catalog });
    const text = formatTargetComparison(ruleset, comparison, { catalog });
    expect(text).toContain('Comparison: General rules + Weak → The Blight / General rules + Mobile');
    expect(text).toContain('Power add-ons and maps are excluded from the comparison.');
    expect(text).toContain('exceptions that name a killer');
    expect(text.split('■ Common to every target')[1]!.split('■')[0]).toContain('- Banned: Dead Hard [general.yaml survivor.perks.blacklist: Too strong]');
    expect(text.split('■')).toHaveLength(4);
    const ja = formatTargetComparison(ruleset, comparison, { catalog, locale: 'ja', view: 'patterns' });
    expect(ja).toContain('パターン別');
    expect(ja).toContain('デッド・ハード');
    expect(ja).toContain('共通ルール + 弱');
    expect(formatTargetComparison(ruleset, comparison, { catalog, locale: 'ja-JP', view: 'patterns' })).toBe(ja);
    expect(formatTargetComparison(ruleset, comparison, { catalog, locale: 'fr', entityLocale: 'en' })).toBe(text);
  });

  it('names every rule behind a difference that all targets share', () => {
    // Both ban Deadlock, each in its own file.
    const comparison = compareTargets(ruleset, groups(), [groups('strong'), groups('mobile')], { catalog });
    const { common, own } = splitComparison(comparison);
    expect(common.entities.map(({ slug, sides }) => [slug, sides.map(({ to }) => to.provenance?.file)])).toEqual([
      ['deadlock', ['groups/strong.yaml', 'groups/mobile.yaml']],
    ]);
    expect(own.flatMap(({ entities }) => entities.map(({ slug }) => slug))).toEqual(['hex_ruin', 'flashlight', 'battery', 'broken_bulb']);
    expect(formatTargetComparison(ruleset, comparison, { catalog })).toContain(
      '- Banned: Deadlock [General rules + Strong → groups/strong.yaml killer.perks.blacklist / General rules + Mobile → groups/mobile.yaml killer.perks.blacklist]',
    );
    // A single target has nothing in common with others.
    expect(splitComparison(compareTargets(ruleset, groups(), [groups('strong')], { catalog })).common.entities).toEqual([]);
  });

  it('tells an exception from a ban that only the base has', () => {
    const sources = (base: CompareTarget, target: CompareTarget, slug: string) =>
      differenceSources(compareTargets(ruleset, base, [target], { catalog }).pairs[0]!.entities.find((difference) => difference.slug === slug)!);
    const general = 'general.yaml survivor.perks.blacklist';
    expect(sources(groups(), killer('the_nurse'), 'dead_hard')).toMatchObject([{ kind: 'exception', where: general }]);
    expect(sources(groups('strong'), groups(), 'deadlock')).toMatchObject([{ kind: 'base', where: 'groups/strong.yaml killer.perks.blacklist' }]);
    expect(sources(killer('the_nurse'), groups(), 'dead_hard')).toMatchObject([{ kind: 'rule', where: general, reason: 'Too strong' }]);
  });

  it('quotes comments, not generated explanations', () => {
    expect(authoredReason('Listed in survivor.perks.blacklist')).toBeUndefined();
    expect(authoredReason('Not on the killer.offerings whitelist')).toBeUndefined();
    expect(authoredReason('Too strong')).toBe('Too strong');
  });
});

describe('killerDelta', () => {
  it('is what the killer file and exceptions by name add to the groups', () => {
    const delta = killerDelta(ruleset, 'the_nurse', catalog);
    const changes = delta.entities.map(({ slug, to }) => [slug, to.status]);
    expect(changes).toEqual([
      ['grim_embrace', 'banned'],
      ['dead_hard', 'allowed'],
    ]);
    expect(killerDelta(ruleset, 'the_blight', catalog)).toEqual({ entities: [], combos: [], limits: [] });
  });
});

describe('buildHealthReport', () => {
  it('groups diagnostics by cause with everything they affect', () => {
    const { ruleset: compiled, diagnostics } = compileRuleset(
      { ...FILES, 'groups/strong.yaml': 'survivor:\n  perks:\n    blacklist: [{ slug: adrenaline, except: [{ group: mobile }] }]\n', 'pool.yaml': 'disabled_perks: [eruption]\n' },
      { catalog },
    );
    const report = buildHealthReport(compiled, diagnostics);
    expect(report.errors).toBe(0);
    expect(report.entries.find(({ code }) => code === 'ineffective_exception')).toMatchObject({
      severity: 'warning',
      killers: ['the_nurse'],
      items: [{ file: 'groups/strong.yaml', line: 3, scope: { kind: 'group', slug: 'strong' }, entities: ['adrenaline'], category: 'survivor_perks', blockedBy: ['general.yaml survivor.perks.blacklist'] }],
    });
    // A General rule concerns every killer in the pool.
    expect(report.entries.find(({ code }) => code === 'out_of_pool_reference')).toMatchObject({ items: [{ entities: ['eruption'], category: 'killer_perks' }] });
    expect(report.entries.find(({ code }) => code === 'out_of_pool_reference')!.killers).toHaveLength(Object.keys(catalog.killers).length);
    expect(killerHealth(report, 'the_nurse').map(({ code }) => code)).toEqual(['ineffective_exception', 'out_of_pool_reference']);
    // Only what its own file causes, not what the General rules do for its killers.
    expect(groupHealth(report, 'strong').map(({ code }) => code)).toEqual(['ineffective_exception']);
    expect(groupHealth(report, 'mobile')).toEqual([]);
  });

  it('names the perks of a combination whose exception does nothing', () => {
    const { ruleset: compiled, diagnostics } = compileRuleset(
      { ...FILES, 'general.yaml': 'killer:\n  combo_perks_ban:\n    - { perks: [deadlock, eruption], except: [{ group: empty }] }\n' },
      { catalog },
    );
    const unused = buildHealthReport(compiled, diagnostics).entries.find(({ code }) => code === 'unused_exception')!;
    expect(unused.items).toContainEqual(expect.objectContaining({ file: 'general.yaml', category: 'killer_perks', entities: ['deadlock', 'eruption'] }));
  });

  it('notices killers without rules, maps or choices', () => {
    const files = {
      ...FILES,
      'killers/the_oni.yaml': 'maps: [coal_tower]\nkiller_offerings: { whitelist: [cut_coin] }\n',
      'general.yaml': 'killer:\n  offerings:\n    blacklist: [cut_coin]\n',
    };
    const { ruleset: compiled, diagnostics } = compileRuleset(files, { catalog, hotfix: { bannedMaps: ['coal_tower'] } });
    const report = buildHealthReport(compiled, diagnostics);
    const notice = (code: string) => report.entries.find((entry) => entry.code === code);
    expect(notice('no_maps_allowed')!.killers).toEqual(['the_nurse', 'the_oni']);
    expect(notice('killer_without_rules')!.killers).toContain('the_artist');
    expect(notice('killer_without_rules')!.killers).not.toContain('the_oni');
    // Already a warning of the compiler.
    expect(report.entries.find(({ code }) => code === 'category_fully_banned')!.killers).toEqual(['the_oni', 'the_trapper']);
    expect(notice('category_empty')).toBeUndefined();
    const empty = compile({ ...FILES, 'general.yaml': 'survivor: { items: { whitelist: [flashlight] } }\n' });
    expect(buildHealthReport(empty, []).entries.find(({ code }) => code === 'category_empty')).toMatchObject({
      killers: ['the_nurse', 'the_wraith'],
      items: [{ category: 'survivor_items' }],
    });
  });

  it('reports a workspace that does not compile', () => {
    const { ruleset: none, diagnostics } = compileRuleset({ ...FILES, 'killers/the_oni.yaml': 'killer_perks: { blacklist: [nope] }\n' }, { catalog });
    expect(none).toBeNull();
    expect(buildHealthReport(none, diagnostics)).toMatchObject({ errors: 1, notices: 0, entries: [{ code: 'unknown_slug', killers: ['the_oni'] }] });
  });
});

describe('lookupEntity', () => {
  it('lists the ruling of every killer in the pool', () => {
    const { verdicts, baseline } = lookupEntity(ruleset, 'survivor_perks', 'dead_hard');
    const allowed = verdicts.filter(({ status }) => status === 'allowed').map(({ killerSlug }) => killerSlug);
    expect(verdicts).toHaveLength(Object.keys(catalog.killers).length);
    expect(allowed).toEqual(['the_nurse', 'the_trapper']);
    expect(verdicts.find(({ killerSlug }) => killerSlug === 'the_nurse')).toMatchObject({ groupSlugs: ['strong', 'mobile'], provenance: { checks: [{ outcome: 'exempt' }] } });
    expect(baseline).toMatchObject({ status: 'banned', provenance: { reason: 'Too strong' } });
  });

  it('covers maps and power add-ons', () => {
    const maps = lookupEntity(ruleset, 'maps', 'blood_lodge');
    expect(maps.verdicts.filter(({ status }) => status === 'banned').map(({ killerSlug }) => killerSlug)).toEqual(['the_nurse']);
    expect(maps.baseline).toBeUndefined();
    expect(lookupEntity(ruleset, 'killer_power_addons', 'matchbox').verdicts.map(({ killerSlug }) => killerSlug)).toEqual(['the_nurse']);
  });

  it('includes combination bans and whom they spare', () => {
    expect(lookupEntity(ruleset, 'survivor_perks', 'lithe').combos).toEqual([
      expect.objectContaining({ kind: 'survivorCombos', perks: ['lithe', 'sprint_burst'], baseline: true, liftedFor: ['the_trapper'] }),
    ]);
    const [team] = lookupEntity(ruleset, 'survivor_perks', 'bond').combos;
    expect(team).toMatchObject({ kind: 'survivorTeamCombos', baseline: false, killers: ['the_blight', 'the_nurse'], sources: [{ provenance: { file: 'groups/strong.yaml' } }] });
    expect(lookupEntity(ruleset, 'killer_perks', 'deadlock').combos).toEqual([]);
  });
});

describe('groupDetail', () => {
  it('finds exceptions for the group in other files', () => {
    const { exceptions, overlaps, exclusive } = groupDetail(ruleset, 'mobile');
    expect(exceptions).toEqual([
      { file: 'groups/strong.yaml', layer: 'group', owner: 'strong', restriction: { kind: 'blacklist', category: 'killer_perks', slug: 'hex_ruin' }, slug: 'hex_ruin', group: 'mobile' },
    ]);
    expect(overlaps).toEqual([{ groupSlug: 'strong', killers: ['the_nurse'] }]);
    expect(exclusive).toEqual([]);
    const weak = groupDetail(ruleset, 'weak');
    expect(weak.exceptions.map(({ restriction }) => restriction.kind)).toEqual(['blacklist', 'rarity', 'combo']);
    expect(weak.exclusive).toEqual([['strong']]);
    expect(weak.group.rules.killer_offerings!.whitelist).toEqual(['cut_coin']);
    expect(() => groupDetail(ruleset, 'nope')).toThrow('Unknown group');
  });

  it('reads the same exceptions as the publication review', () => {
    const compiled = compile(sample, { catalog: realCatalog });
    expect(listExceptions(compiled)).toHaveLength(collectExceptions(compiled).length);
  });
});

describe('analyzeChangeImpact', () => {
  const edit = (path: string, from: string, to: string) => {
    expect(FILES[path]).toContain(from);
    return compile({ ...FILES, [path]: FILES[path]!.replace(from, to) });
  };

  it('separates a new ban from killers already banned or exempt', () => {
    const next = edit('general.yaml', 'blacklist: [eruption]', 'blacklist: [eruption, { slug: deadlock, except: [{ killer: the_oni }] }]');
    const changes = analyzeChangeImpact(withoutProvenance(ruleset), next, { catalog });
    const ban = changes.find(({ rule }) => rule.kind === 'blacklist')!;
    expect(ban).toMatchObject({ file: 'general.yaml', layer: 'general', change: 'added', rule: { slug: 'deadlock' } });
    expect(ban.impact.stillProhibited).toEqual(['the_blight', 'the_nurse', 'the_wraith']);
    expect(ban.impact.stillAllowed).toEqual(['the_oni']);
    expect(ban.impact.restricted).toHaveLength(Object.keys(catalog.killers).length - 4);
    expect(changes.find(({ rule }) => rule.kind === 'exception')).toMatchObject({ rule: { target: { killer: 'the_oni' } }, impact: { stillAllowed: ['the_oni'] } });
    expect(changes).toHaveLength(2);
  });

  it('shows that lifting one of two bans changes nothing', () => {
    const next = edit('groups/mobile.yaml', 'blacklist: [deadlock]', 'blacklist: [enduring]');
    const changes = analyzeChangeImpact(ruleset, next, { catalog });
    expect(changes.map(({ change, rule, impact }) => [change, rule.kind === 'blacklist' && rule.slug, impact.restricted, impact.relaxed, impact.stillProhibited])).toEqual([
      ['added', 'enduring', ['the_nurse', 'the_wraith'], [], []],
      ['removed', 'deadlock', [], ['the_wraith'], ['the_nurse']],
    ]);
  });

  it('covers whitelists, rarities, combinations and limits', () => {
    const listed = analyzeChangeImpact(ruleset, edit('groups/weak.yaml', '[cut_coin]', '[cut_coin, ebony_memento_mori]'), { catalog });
    expect(listed).toEqual([expect.objectContaining({ change: 'changed', entries: { added: ['ebony_memento_mori'], removed: [] }, impact: expect.objectContaining({ relaxed: ['the_trapper'] }) })]);

    const introduced = analyzeChangeImpact(ruleset, edit('groups/mobile.yaml', 'blacklist: [flashlight]', 'whitelist: [flashlight]'), { catalog });
    expect(introduced.map(({ change, rule }) => [change, rule.kind])).toEqual([['removed', 'blacklist'], ['added', 'whitelist']]);
    expect(introduced[1]!.impact.restricted).toEqual(['the_nurse', 'the_wraith']);

    const limits = analyzeChangeImpact(ruleset, edit('general.yaml', 'max_perk_repetition: 3', 'max_perk_repetition: 2'), { catalog });
    expect(limits[0]).toMatchObject({ change: 'changed', values: { before: 3, after: 2 }, impact: { stillProhibited: ['the_blight', 'the_nurse'] } });
    expect(limits[0]!.impact.restricted).toContain('the_trapper');

    const combo = analyzeChangeImpact(ruleset, edit('groups/strong.yaml', '[[bond, kindred]]', '[]'), { catalog });
    expect(combo).toEqual([expect.objectContaining({ change: 'removed', rule: { kind: 'combo', comboKind: 'survivorTeamCombos', perks: ['bond', 'kindred'] }, impact: expect.objectContaining({ relaxed: ['the_blight', 'the_nurse'] }) })]);

    const rarity = analyzeChangeImpact(ruleset, edit('general.yaml', 'rarity: ultra_rare', 'rarity: event'), { catalog });
    expect(rarity.filter(({ rule }) => rule.kind === 'rarity').map(({ change }) => change)).toEqual(['added', 'removed']);
  });

  it('lists a killer under both when one edit bans one thing and allows another', () => {
    const [swap, ...rest] = analyzeChangeImpact(ruleset, edit('groups/weak.yaml', '[cut_coin]', '[ebony_memento_mori]'), { catalog });
    expect(rest).toEqual([]);
    expect(swap).toMatchObject({
      entries: { added: ['ebony_memento_mori'], removed: ['cut_coin'] },
      impact: { restricted: ['the_trapper'], relaxed: ['the_trapper'], stillProhibited: [], stillAllowed: [] },
    });
  });

  it('covers the group assignment', () => {
    const next = edit('groups/assignment.yaml', 'mobile: [the_nurse, the_wraith]', 'mobile: [the_nurse, the_oni]');
    expect(analyzeChangeImpact(withoutProvenance(ruleset), next, { catalog })).toEqual([
      {
        file: 'groups/assignment.yaml',
        layer: 'assignment',
        change: 'changed',
        rule: { kind: 'assignment', group: 'mobile' },
        entries: { added: ['the_oni'], removed: ['the_wraith'] },
        impact: { restricted: ['the_oni'], relaxed: ['the_wraith'], stillProhibited: [], stillAllowed: [] },
      },
    ]);
    // A group without rules moves nobody's.
    const idle = edit('groups/assignment.yaml', 'mobile:', 'empty: [the_oni]\n  mobile:');
    expect(analyzeChangeImpact(ruleset, idle, { catalog })).toMatchObject([{ rule: { group: 'empty' }, impact: { restricted: [], relaxed: [] } }]);
  });

  it('covers what a killer file says about maps and the killer itself', () => {
    const before = withoutProvenance(ruleset);
    const maps = analyzeChangeImpact(before, edit('killers/the_nurse.yaml', 'maps: [coal_tower]', 'maps: [blood_lodge]'), { catalog });
    expect(maps).toMatchObject([
      { file: 'killers/the_nurse.yaml', owner: 'the_nurse', change: 'changed', rule: { kind: 'maps' }, entries: { added: ['blood_lodge'], removed: ['coal_tower'] }, impact: { restricted: ['the_nurse'], relaxed: ['the_nurse'] } },
    ]);
    const lifted = analyzeChangeImpact(before, edit('killers/the_nurse.yaml', 'maps: [coal_tower]\n', ''), { catalog });
    expect(lifted).toMatchObject([{ change: 'removed', rule: { kind: 'maps' }, impact: { restricted: [], relaxed: ['the_nurse'] } }]);

    const disabled = analyzeChangeImpact(before, edit('killers/the_nurse.yaml', 'maps:', 'disabled: true\nmaps:'), { catalog });
    expect(disabled).toMatchObject([{ change: 'added', rule: { kind: 'killer_disabled' }, impact: { restricted: ['the_nurse'] } }]);
  });

  it('never takes a hotfix for something the files say', () => {
    const hotfix = { disabledKillers: ['the_nurse'], bannedMaps: ['coal_tower'], reason: 'Bug' };
    expect(analyzeChangeImpact(withoutProvenance(compile(FILES, { hotfix })), ruleset, { catalog })).toEqual([]);
  });

  it('covers the pool, apart from content the reference could not know', () => {
    const pool = (text: string) => compile({ ...FILES, 'pool.yaml': text });
    const changes = analyzeChangeImpact(pool('disabled_perks: [lithe]\n'), pool('disabled_perks: [dead_hard]\ndisabled_killers: [the_oni]\n'), { catalog });
    expect(changes.map(({ file, layer, change, rule, entries }) => [file, layer, change, rule, entries])).toEqual([
      ['pool.yaml', 'pool', 'removed', { kind: 'pool', category: 'killers' }, { added: [], removed: ['the_oni'] }],
      ['pool.yaml', 'pool', 'added', { kind: 'pool', category: 'perks' }, { added: ['lithe'], removed: [] }],
      ['pool.yaml', 'pool', 'removed', { kind: 'pool', category: 'perks' }, { added: [], removed: ['dead_hard'] }],
    ]);
    expect(changes[0]!.impact.restricted).toEqual(['the_oni']);
    // Most killers had it banned already.
    expect(changes[2]!.impact.restricted).toEqual(['the_nurse', 'the_trapper']);
    expect(changes[2]!.impact.stillProhibited).toContain('the_blight');

    const newer = { ...catalog, perks: { ...catalog.perks, lithe: { ...catalog.perks.lithe!, catalogSince: '9999.12' } } };
    const old = { ...ruleset };
    expect(analyzeChangeImpact(old, pool('disabled_perks: [lithe]\n'), { catalog: newer })).toEqual([]);
  });

  it('is empty for the same rules', () => {
    expect(analyzeChangeImpact(ruleset, ruleset, { catalog })).toEqual([]);
    const compiled = compile(sample, { catalog: realCatalog });
    expect(analyzeChangeImpact(withoutProvenance(compiled), compiled, { catalog: realCatalog })).toEqual([]);
  });
});

describe('withoutProvenance', () => {
  it('keeps every ruling and drops the reasons', () => {
    const light = withoutProvenance(ruleset);
    expect(JSON.stringify(light)).not.toContain('"provenance"');
    expect(light.killers.the_nurse!.rules.killer_perks.banned).toEqual(ruleset.killers.the_nurse!.rules.killer_perks.banned);
    expect(ruleset.killers.the_nurse!.provenance).toBeDefined();
    const build = { mode: 'solo_killer' as const, killer: { killerSlug: 'the_nurse', perks: ['grim_embrace'], addons: [] } };
    expect(validateBuild(build, light, catalog).violations.map(({ code }) => code)).toEqual(['perk_banned']);
  });
});
