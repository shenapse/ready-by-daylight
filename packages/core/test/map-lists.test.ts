import { describe, expect, it } from 'vitest';
import {
  analyzeChangeImpact,
  authoredReason,
  type BalancingFileMap,
  buildHealthReport,
  compiledPoolMapList,
  compileRuleset,
  diffCompiledRulesets,
  exportRulesetText,
  type KillerSettingsPatch,
  mutateKillerSettings,
  mutatePoolCutoff,
  mutatePoolEntries,
  type PoolEntriesPatch,
  type PoolPatch,
  projectPublicRuleset,
  reviewPublication,
  rulingSources,
} from '../src/index.js';
import { catalog, compile, workspace } from './fixture.js';

const ALL = Object.keys(catalog.maps).sort();
const without = (...slugs: string[]) => ALL.filter((slug) => !slugs.includes(slug));
const pool = (text: string, more: BalancingFileMap = {}) => workspace({ 'pool.yaml': text, ...more });
const nurse = (text: string, more: BalancingFileMap = {}) => workspace({ 'killers/the_nurse.yaml': text, ...more });
const diagnose = (files: BalancingFileMap) =>
  compileRuleset(files, { catalog }).diagnostics.map(({ severity, code, file, line, message }) => ({ severity, code, file, line, message }));

describe('maps in pool.yaml', () => {
  it('takes blacklisted maps out of the pool, like disabled_maps', () => {
    const { pool: compiled, killers } = compile(pool('maps:\n  blacklist:\n    - coal_tower # Bugged\n    - blood_lodge\n'));
    expect(compiled.outOfPool.maps).toEqual(['blood_lodge', 'coal_tower']);
    expect(compiled.disabled.maps).toEqual(['coal_tower', 'blood_lodge']);
    expect(compiled.mapList).toEqual({ list: 'blacklist', slugs: ['coal_tower', 'blood_lodge'] });
    const { provenance } = killers.the_trapper!.maps;
    expect(provenance!.coal_tower).toMatchObject({ status: 'out_of_pool', layer: 'pool', file: 'pool.yaml', reason: 'Bugged' });
    expect(provenance!.blood_lodge!.reason).toBe('Listed in maps.blacklist');
  });

  it('keeps only whitelisted maps in the pool', () => {
    const { pool: compiled, killers } = compile(pool('maps: { whitelist: [coal_tower, blood_lodge] }\n'));
    expect(compiled.outOfPool.maps).toEqual(without('coal_tower', 'blood_lodge'));
    expect(compiled.disabled.maps).toEqual([]);
    expect(compiled.mapList).toEqual({ list: 'whitelist', slugs: ['coal_tower', 'blood_lodge'] });
    expect(killers.the_trapper!.maps.allowed).toEqual(['blood_lodge', 'coal_tower']);
    expect(killers.the_trapper!.maps.provenance!.rotten_fields).toMatchObject({ status: 'out_of_pool', file: 'pool.yaml', reason: 'Not listed in maps.whitelist' });
  });

  it('warns about an empty whitelist, which leaves no map; an empty blacklist restricts nothing', () => {
    const files = pool('maps:\n  whitelist: []\n');
    expect(compile(files).pool.outOfPool.maps).toEqual(ALL);
    expect(diagnose(files)).toMatchObject([{ severity: 'warning', code: 'empty_whitelist', file: 'pool.yaml', line: 2 }]);
    for (const text of ['maps: { blacklist: [] }\n', 'maps: {}\n', 'maps:\n', 'maps:\n  whitelist:\n']) {
      expect(compile(pool(text)).pool.outOfPool.maps).toEqual([]);
      expect(diagnose(pool(text))).toEqual([]);
    }
  });

  it('records disabled_maps as a blacklist, also for rulesets compiled earlier', () => {
    const { pool: compiled } = compile(pool('disabled_maps: [coal_tower] # x\n'));
    expect(compiled.mapList).toEqual({ list: 'blacklist', slugs: ['coal_tower'] });
    expect(compiledPoolMapList({ ...compiled, mapList: undefined })).toEqual(compiled.mapList);
    expect(compile(pool('disabled_maps: []\n')).pool.mapList).toBeUndefined();
  });

  it.each([
    ['maps: { whitelist: [coal_tower], blacklist: [blood_lodge] }\n', 'conflicting_rule'],
    ['disabled_maps: [coal_tower]\nmaps: { blacklist: [blood_lodge] }\n', 'duplicate_definition'],
    ['disabled_maps: [coal_tower]\nmaps: { whitelist: [blood_lodge] }\n', 'conflicting_rule'],
    ['include_maps: [coal_tower]\nmaps: { blacklist: [coal_tower] }\n', 'conflicting_rule'],
    ['include_maps: [coal_tower]\nmaps: { whitelist: [blood_lodge] }\n', 'conflicting_rule'],
    ['maps: { blacklist: [nowhere] }\n', 'unknown_slug'],
    ['maps: { whitelist: [nowhere] }\n', 'unknown_slug'],
    ['maps: { only: [coal_tower] }\n', 'unknown_key'],
    ['maps: [coal_tower]\n', 'schema_violation'],
  ])('refuses %j', (text, code) => {
    expect(diagnose(pool(text))).toMatchObject([{ severity: 'error', code, file: 'pool.yaml' }]);
  });

  it('accepts an empty disabled_maps next to maps', () => {
    expect(diagnose(pool('disabled_maps: []\ninclude_maps: [coal_tower]\nmaps: { whitelist: [coal_tower] }\n'))).toEqual([]);
  });

  it('does not let the whitelist lift a cutoff: that takes include_maps', () => {
    const newer = {
      ...catalog,
      maps: { ...catalog.maps, coal_tower: { ...catalog.maps.coal_tower!, releaseDate: '2099-01-01' } },
    };
    const text = 'until_date: "2098-01-01"\nmaps:\n  whitelist:\n    - coal_tower\n    - blood_lodge\n';
    const result = compileRuleset(pool(text), { catalog: newer });
    expect(result.ruleset!.killers.the_trapper!.maps.allowed).toEqual(['blood_lodge']);
    expect(result.diagnostics).toMatchObject([{ severity: 'warning', code: 'out_of_pool_reference', file: 'pool.yaml', line: 4, affected: { entities: ['coal_tower'] } }]);
    const adopted = compileRuleset(pool(`${text}include_maps: [coal_tower]\n`), { catalog: newer });
    expect(adopted.ruleset!.killers.the_trapper!.maps.allowed).toEqual(['blood_lodge', 'coal_tower']);
    expect(adopted.diagnostics).toEqual([]);
  });
});

describe('maps in a killer file', () => {
  it('reads the plain list as a whitelist, and an empty one as no restriction', () => {
    const plain = compile(nurse('maps: [coal_tower]\n')).killers.the_nurse!;
    const block = compile(nurse('maps: { whitelist: [coal_tower] }\n')).killers.the_nurse!;
    for (const killer of [plain, block]) {
      expect(killer).toMatchObject({ mapsRestricted: true, mapList: { list: 'whitelist', slugs: ['coal_tower'] }, maps: { allowed: ['coal_tower'], banned: without('coal_tower') } });
    }
    expect(plain.maps.provenance!.blood_lodge).toMatchObject({ reason: 'Not listed in maps', checks: [{ path: ['maps'] }] });
    expect(block.maps.provenance!.blood_lodge).toMatchObject({ reason: 'Not listed in maps.whitelist', checks: [{ kind: 'maps', path: ['maps', 'whitelist'] }] });
    for (const text of ['maps: []\n', 'maps:\n', 'maps: {}\n', 'disabled: false\n']) {
      const killer = compile(nurse(text)).killers.the_nurse!;
      expect(killer).toMatchObject({ mapsRestricted: false, maps: { allowed: ALL } });
      expect(killer.mapList).toBeUndefined();
      expect(diagnose(nurse(text))).toEqual([]);
    }
  });

  it('bans only the maps of a blacklist', () => {
    const killer = compile(nurse('maps:\n  blacklist:\n    - coal_tower # Too strong\n    - blood_lodge\n')).killers.the_nurse!;
    expect(killer).toMatchObject({ mapsRestricted: true, mapList: { list: 'blacklist' }, maps: { banned: ['blood_lodge', 'coal_tower'], allowed: without('blood_lodge', 'coal_tower') } });
    expect(killer.maps.provenance!.coal_tower).toMatchObject({ layer: 'killer', reason: 'Too strong', checks: [{ outcome: 'banned', path: ['maps', 'blacklist', 0] }] });
    expect(killer.maps.provenance!.rotten_fields).toMatchObject({ layer: 'catalog', status: 'allowed' });
    expect(rulingSources(killer.maps.provenance!.blood_lodge)).toEqual([{ where: 'killers/the_nurse.yaml maps.blacklist' }]);
    expect(authoredReason('Not listed in maps.whitelist')).toBeUndefined();
  });

  it('bans every map with an empty whitelist block, and none with an empty blacklist', () => {
    const files = nurse('maps:\n  whitelist: []\n');
    const { ruleset, diagnostics } = compileRuleset(files, { catalog });
    expect(ruleset!.killers.the_nurse).toMatchObject({ mapsRestricted: true, maps: { allowed: [], banned: ALL } });
    expect(diagnostics).toMatchObject([{ severity: 'warning', code: 'empty_whitelist', file: 'killers/the_nurse.yaml', line: 2 }]);
    expect(buildHealthReport(ruleset, diagnostics).entries.find(({ code }) => code === 'no_maps_allowed')!.killers).toEqual(['the_nurse']);
    const open = compile(nurse('maps: { blacklist: [] }\n')).killers.the_nurse!;
    expect(open).toMatchObject({ mapsRestricted: false, maps: { allowed: ALL } });
    expect(diagnose(nurse('maps: { blacklist: [] }\n'))).toEqual([]);
  });

  it.each([
    ['maps: { whitelist: [coal_tower], blacklist: [blood_lodge] }\n', 'conflicting_rule'],
    ['maps: { blacklist: [nowhere] }\n', 'unknown_slug'],
    ['maps: { whitelist: [coal_tower], except: [{ killer: the_oni }] }\n', 'unknown_key'],
    ['maps: { whitelst: [coal_tower] }\n', 'unknown_key'],
    ['maps: coal_tower\n', 'schema_violation'],
  ])('refuses %j', (text, code) => {
    expect(diagnose(nurse(text))).toMatchObject([{ severity: 'error', code, file: 'killers/the_nurse.yaml' }]);
  });

  it('never allows a map outside the pool, and warns about naming it', () => {
    for (const poolText of ['maps: { blacklist: [coal_tower] }\n', `maps: { whitelist: [${without('coal_tower').join(', ')}] }\n`]) {
      for (const list of ['whitelist', 'blacklist']) {
        const files = nurse(`maps: { ${list}: [coal_tower, blood_lodge] }\n`, { 'pool.yaml': poolText });
        const { maps } = compile(files).killers.the_nurse!;
        expect(maps.outOfPool).toEqual(['coal_tower']);
        expect(maps.allowed).toEqual(list === 'whitelist' ? ['blood_lodge'] : without('coal_tower', 'blood_lodge'));
        expect(diagnose(files)).toMatchObject([{ severity: 'warning', code: 'out_of_pool_reference', file: 'killers/the_nurse.yaml' }]);
      }
    }
  });

  it('gives way to a hotfix in both modes', () => {
    for (const text of ['maps: { whitelist: [coal_tower, blood_lodge] }\n', 'maps: { blacklist: [rotten_fields] }\n']) {
      const { maps } = compile(nurse(text), { hotfix: { bannedMaps: ['coal_tower'] } }).killers.the_nurse!;
      expect(maps.banned).toContain('coal_tower');
      expect(maps.allowed).toContain('blood_lodge');
    }
  });
});

describe('consumers of map lists', () => {
  it('diffs and reviews the effect of either kind', () => {
    const before = compile(nurse('maps: { whitelist: [coal_tower] }\n'));
    const after = compile(nurse('maps: { blacklist: [coal_tower] }\n'));
    expect(diffCompiledRulesets(before, after, catalog).killers).toMatchObject([{ killerSlug: 'the_nurse', maps: { nowAllowed: without('coal_tower'), nowBanned: ['coal_tower'] } }]);
    const review = reviewPublication(before, after, { catalog });
    expect(review.newlyProhibited).toMatchObject([{ category: 'maps', slug: 'coal_tower', causes: ['Banned by killers/the_nurse.yaml maps.blacklist'] }]);
    expect(review.newlyAllowed).toHaveLength(ALL.length - 1);
    expect(review.newlyAllowed[0]!.causes).toEqual(['Was banned by killers/the_nurse.yaml maps.whitelist']);
    const pooled = reviewPublication(compile(workspace()), compile(pool('maps: { whitelist: [coal_tower] }\n')), { catalog });
    expect(pooled.newlyProhibited).toHaveLength(ALL.length - 1);
    expect(pooled.newlyProhibited[0]!.causes).toEqual(['Out of pool: Not listed in maps.whitelist']);
  });

  it('lists edits of a killer list by its kind', () => {
    const changes = (before: string, after: string, poolText = '') =>
      analyzeChangeImpact(compile(nurse(before, { 'pool.yaml': poolText })), compile(nurse(after, { 'pool.yaml': poolText })), { catalog });
    expect(changes('maps: { blacklist: [coal_tower] }\n', 'maps: { blacklist: [coal_tower, blood_lodge] }\n')).toMatchObject([
      { change: 'changed', rule: { kind: 'maps', list: 'blacklist' }, entries: { added: ['blood_lodge'], removed: [] }, impact: { restricted: ['the_nurse'], relaxed: [] } },
    ]);
    expect(changes('maps: [coal_tower]\n', 'maps: { blacklist: [coal_tower] }\n')).toMatchObject([
      { change: 'removed', rule: { kind: 'maps', list: 'whitelist' }, entries: { removed: ['coal_tower'] } },
      { change: 'added', rule: { kind: 'maps', list: 'blacklist' }, entries: { added: ['coal_tower'] }, impact: { restricted: ['the_nurse'] } },
    ]);
    // The same rule in another form, and lists that restrict nothing, are no edits.
    expect(changes('maps: [coal_tower]\n', 'maps: { whitelist: [coal_tower] }\n')).toEqual([]);
    expect(changes('disabled: false\n', 'maps: { blacklist: [] }\n')).toEqual([]);
    expect(changes('disabled: false\n', 'maps: { whitelist: [] }\n')).toMatchObject([{ change: 'added', rule: { kind: 'maps', list: 'whitelist' }, impact: { restricted: ['the_nurse'] } }]);
  });

  it('compares with a version compiled before the list was recorded', () => {
    const legacy = compile(nurse('maps: [coal_tower]\n'));
    delete legacy.killers.the_nurse!.mapList;
    expect(analyzeChangeImpact(legacy, compile(nurse('maps: [coal_tower]\n')), { catalog })).toEqual([]);
    expect(analyzeChangeImpact(legacy, compile(nurse('maps: [blood_lodge]\n')), { catalog })).toMatchObject([
      { change: 'changed', rule: { kind: 'maps', list: 'whitelist' }, entries: { added: ['blood_lodge'], removed: ['coal_tower'] } },
    ]);
  });

  it('writes both kinds in the rulebook', () => {
    const text = (files: BalancingFileMap) => exportRulesetText(compile(files), { catalog });
    expect(text(nurse('maps: { blacklist: [coal_tower] }\n'))).toContain('- **Banned maps:** Coal Tower');
    expect(text(nurse('maps: { whitelist: [coal_tower] }\n'))).toContain('- **Maps:** Coal Tower');
    expect(text(nurse('maps: { whitelist: [] }\n'))).toContain('- **Maps:** none');
    expect(text(pool('maps: { whitelist: [coal_tower] }\n'))).toContain('- **Only these maps are in the pool:** Coal Tower');
    expect(text(pool('maps: { blacklist: [coal_tower] }\n'))).toContain('- **Switched off:** Coal Tower');
  });

  it('publishes the kind of a killer list only with the killer rules', () => {
    const ruleset = compile(nurse('maps: { blacklist: [coal_tower] }\n'));
    expect(projectPublicRuleset(ruleset).killers.the_nurse!.mapList).toEqual({ list: 'blacklist', slugs: ['coal_tower'] });
    const hidden = projectPublicRuleset(ruleset, { showKillerOverrides: false }).killers.the_nurse!;
    expect(hidden.mapList).toBeUndefined();
    expect(hidden.maps.banned).toEqual(['coal_tower']);
  });
});

describe('editing the maps of the pool', () => {
  const set = (text: string, patch: PoolPatch) => mutatePoolCutoff(pool(text), patch, catalog)['pool.yaml'];
  const change = (text: string, patch: PoolEntriesPatch) => mutatePoolEntries(pool(text), patch, catalog)['pool.yaml'];

  it('starts, edits, switches and removes a list, keeping comments', () => {
    expect(set('# Pool\nuntil_chapter: chapter_34 # Latest\n', { maps: { whitelist: ['coal_tower'] } })).toBe(
      '# Pool\nuntil_chapter: chapter_34 # Latest\n\nmaps:\n  whitelist:\n    - coal_tower\n',
    );
    const listed = '# Pool\nmaps:\n  # Small ones\n  whitelist:\n    - coal_tower   # Fair\n    - blood_lodge\n\ndisabled_perks: [] # None\n';
    expect(set(listed, { maps: { whitelist: ['coal_tower', 'rotten_fields'] } })).toBe(listed.replace('blood_lodge', 'rotten_fields'));
    expect(set(listed, { maps: { blacklist: ['rotten_fields'] } })).toBe(
      '# Pool\nmaps:\n  # Small ones\n  blacklist:\n    - rotten_fields\n\ndisabled_perks: [] # None\n',
    );
    expect(compile(pool(set(listed, { maps: { whitelist: [] } })!)).pool.outOfPool.maps).toEqual(ALL);
    expect(set(listed, { maps: null })!.trim()).toBe('# Pool\ndisabled_perks: [] # None');
    expect(set(listed, {})).toBe(listed);
  });

  it('edits disabled_maps in place, and turns it into a whitelist where it stands', () => {
    const legacy = '# Off\ndisabled_maps:\n  - coal_tower   # Bugged\ndisabled_perks: [] # None\n';
    expect(set(legacy, { maps: { blacklist: ['coal_tower', 'blood_lodge'] } })).toBe(legacy.replace('# Bugged\n', '# Bugged\n  - blood_lodge\n'));
    expect(set(legacy, { maps: { whitelist: ['blood_lodge'] } })).toBe('# Off\nmaps:\n  whitelist:\n    - blood_lodge\ndisabled_perks: [] # None\n');
    expect(set(legacy, { maps: null })).toBe('# Off\ndisabled_perks: [] # None\n');
    expect(set('disabled_maps: []\n', { maps: { whitelist: ['coal_tower'] } })).toBe('disabled_maps: []\n\nmaps:\n  whitelist:\n    - coal_tower\n');
  });

  it('writes disabledMaps to the list the file uses', () => {
    const blacklist = 'maps:\n  blacklist:\n    - coal_tower # Bugged\n';
    expect(set(blacklist, { disabledMaps: ['coal_tower', 'blood_lodge'] })).toBe(`${blacklist}    - blood_lodge\n`);
    const whitelist = 'maps:\n  whitelist:\n    - coal_tower\n';
    expect(set(whitelist, { disabledMaps: [] })).toBe(whitelist);
    expect(() => set(whitelist, { disabledMaps: ['blood_lodge'] })).toThrow(/maps.whitelist/);
    expect(set(whitelist, { maps: null, disabledMaps: ['blood_lodge'] })).toBe('disabled_maps:\n  - blood_lodge\n');
  });

  it('switches single maps off and on in every kind of list', () => {
    const [off, on] = [{ add: { disabledMaps: ['coal_tower'] } }, { remove: { disabledMaps: ['coal_tower'] } }];
    expect(change('until_chapter: chapter_34\n', off)).toContain('disabled_maps:\n  - coal_tower\n');
    const blacklist = 'maps:\n  blacklist:\n    - blood_lodge # Bugged\n';
    expect(change(blacklist, off)).toBe(`${blacklist}    - coal_tower\n`);
    expect(change(`${blacklist}    - coal_tower\n`, on)).toBe(blacklist);
    const whitelist = 'maps:\n  whitelist:\n    - blood_lodge # Fair\n';
    expect(change(whitelist, on)).toBe(`${whitelist}    - coal_tower\n`);
    expect(change(`${whitelist}    - coal_tower\n`, off)).toBe(whitelist);
    expect(() => change(whitelist, { remove: { disabledMaps: ['nowhere'] } })).toThrow(/not a known map/);
  });

  it('refuses contradictions, unknown maps, and a list that somebody else changed', () => {
    expect(() => set('', { maps: { whitelist: [], blacklist: [] } })).toThrow(/either a whitelist or a blacklist/);
    expect(() => set('', { maps: {} })).toThrow(/either a whitelist or a blacklist/);
    expect(() => set('', { maps: { blacklist: [] }, disabledMaps: ['coal_tower'] })).toThrow(/pass only one/);
    expect(() => set('', { maps: { whitelist: ['nowhere'] } })).toThrow(/not a known map/);
    const guarded = { maps: { whitelist: ['blood_lodge'] }, replacesMaps: { list: 'blacklist', slugs: ['coal_tower'] } } as const;
    expect(set('disabled_maps: [coal_tower]\n', guarded)).toBe('maps:\n  whitelist:\n    - blood_lodge\n');
    expect(set('maps: { whitelist: [blood_lodge] }\n', guarded)).toBe('maps: { whitelist: [blood_lodge] }\n');
    expect(() => set('disabled_maps: [coal_tower, rotten_fields]\n', guarded)).toThrow(/not the one this edit was made for/);
  });
});

describe('editing the maps of a killer', () => {
  const file = 'killers/the_nurse.yaml';
  const set = (text: string, patch: KillerSettingsPatch) => mutateKillerSettings(nurse(text), 'the_nurse', patch, catalog)[file];

  it('keeps the plain list for the same kind, and nests it for another', () => {
    const plain = 'killer: the_nurse\n# Agreed\nmaps:\n  - coal_tower   # Small\n  - blood_lodge\nnotes: Hi # Text\n';
    expect(set(plain, { maps: { whitelist: ['coal_tower', 'rotten_fields'] } })).toBe(plain.replace('blood_lodge', 'rotten_fields'));
    expect(set(plain, { maps: { blacklist: ['rotten_fields'] } })).toBe('killer: the_nurse\n# Agreed\nmaps:\n  blacklist:\n    - rotten_fields\nnotes: Hi # Text\n');
    expect(set(plain, { maps: null })).toBe('killer: the_nurse\n# Agreed\nnotes: Hi # Text\n');
    // An empty plain list would allow every map.
    expect(compile(nurse(set(plain, { maps: { whitelist: [] } })!)).killers.the_nurse!.maps.banned).toEqual(ALL);
    expect(compile(nurse(set(plain, { maps: [] })!)).killers.the_nurse!.maps.allowed).toEqual(ALL);
  });

  it('edits a block, also from a plain list of slugs', () => {
    const block = 'killer: the_nurse\nmaps:\n  whitelist:\n    - coal_tower # Small\n';
    expect(set(block, { maps: ['coal_tower', 'blood_lodge'] })).toBe(`${block}    - blood_lodge\n`);
    expect(set(block, { maps: { blacklist: [] } })).toBe('killer: the_nurse\nmaps:\n  blacklist: []\n');
    expect(set(block, { maps: [] })).toBe('killer: the_nurse\n');
    expect(set('killer: the_nurse\nmaps:\n  blacklist: [coal_tower]\n', { maps: ['blood_lodge'] })).toMatch(/whitelist:.*blood_lodge/s);
    expect(set('killer: the_nurse\n', { maps: { blacklist: ['coal_tower'] } })).toBe('killer: the_nurse\n\nmaps:\n  blacklist:\n    - coal_tower\n');
  });

  it('allows and withdraws single maps in both kinds of list', () => {
    const blacklist = 'killer: the_nurse\nmaps:\n  blacklist:\n    - coal_tower # Strong\n';
    expect(set(blacklist, { removeMaps: ['blood_lodge'] })).toBe(`${blacklist}    - blood_lodge\n`);
    const lifted = set(blacklist, { addMaps: ['coal_tower'] })!;
    expect(compile(nurse(lifted)).killers.the_nurse).toMatchObject({ mapsRestricted: false, mapList: { list: 'blacklist', slugs: [] } });
    // An empty whitelist block bans every map, so its last entry may go; a plain list would allow them all.
    const none = set('maps: { whitelist: [coal_tower] }\n', { removeMaps: ['coal_tower'] })!;
    expect(compile(nurse(none)).killers.the_nurse!.maps.allowed).toEqual([]);
    expect(compile(nurse(set(none, { addMaps: ['coal_tower'] })!)).killers.the_nurse!.maps.allowed).toEqual(['coal_tower']);
    expect(() => set('maps: [coal_tower]\n', { removeMaps: ['coal_tower'] })).toThrow(/last allowed map/);
  });

  it('refuses a list that somebody else changed', () => {
    const patch = { maps: { blacklist: ['coal_tower'] }, replacesMaps: { list: null, slugs: [] } } as const;
    expect(set('killer: the_nurse\n', patch)).toContain('blacklist');
    expect(set('maps: { blacklist: [coal_tower] }\n', patch)).toBe('maps: { blacklist: [coal_tower] }\n');
    expect(() => set('maps: [blood_lodge]\n', patch)).toThrow(/killers\/the_nurse.yaml is not the one/);
  });

  it('refuses a list shared through a YAML anchor', () => {
    expect(() => set('maps: &m [coal_tower]\n', { maps: { blacklist: ['blood_lodge'] } })).toThrow(/anchor/);
  });
});
