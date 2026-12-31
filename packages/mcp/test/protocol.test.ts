import { getCatalog } from '@rbd/catalog';
import { type BalancingFileMap, compileRuleset, createStarterWorkspace, diffCompiledRulesets, normalizeFileMap, RBD_VERSION } from '@rbd/core';
import { afterEach, describe, expect, it } from 'vitest';
import {
  changedPaths,
  formatRulesetDiff,
  handleMcpJsonRpc,
  LOCAL_MCP_PROFILE,
  type McpServerProfile,
  type McpWorkspace,
  SCHEMA_REFERENCE,
  type WorkspaceSnapshot,
} from '../src/index.js';

/** The smallest host: files in memory. Shows that the tools need no file system or network. */
function memoryWorkspace(initial: BalancingFileMap): McpWorkspace & { files: () => BalancingFileMap } {
  let files = initial;
  let revision = 1;
  const baseline = compileRuleset(initial).ruleset;
  const snapshot = (): WorkspaceSnapshot => {
    const compileResult = compileRuleset(files);
    return {
      dirPath: 'memory://test',
      files,
      compileResult,
      lastGoodRuleset: compileResult.ruleset,
      baselineRuleset: baseline,
      revision,
      updatedAt: new Date(0).toISOString(),
    };
  };
  return {
    files: () => files,
    refresh: async () => snapshot(),
    applyMutation: async (mutator) => {
      const next = normalizeFileMap(mutator(files));
      const changedFiles = changedPaths(files, next);
      files = next;
      revision += 1;
      return { changedFiles, snapshot: snapshot() };
    },
  };
}

const READ_ONLY: McpServerProfile = {
  serverInfo: { name: 'test', title: 'Test', version: '0' },
  saves: 'nowhere',
  baseline: 'the test baseline',
  allowMutations: false,
  context: 'Context line for the test.',
};

async function rpc(workspace: McpWorkspace, method: string, params: unknown, profile?: McpServerProfile) {
  const response = (await handleMcpJsonRpc({ jsonrpc: '2.0', id: 1, method, params }, workspace, profile)) as any;
  return response;
}

describe('@rbd/mcp', () => {
  it('reports the version of the project', async () => {
    const { result } = await rpc(memoryWorkspace(createStarterWorkspace({ slug: 'memo' })), 'initialize', { protocolVersion: '2025-06-18' });
    expect(result.serverInfo).toMatchObject({ name: 'rbd-sandbox', version: RBD_VERSION });
  });

  it('edits any workspace implementation with the shared tools', async () => {
    const workspace = memoryWorkspace(createStarterWorkspace({ slug: 'memo' }));
    const { result } = await rpc(workspace, 'tools/call', {
      name: 'mutate_entity_rule',
      arguments: { scope: { kind: 'general' }, category: 'survivor_perks', action: 'ban', slugs: ['dead_hard'] },
    });
    expect(JSON.parse(result.content[0].text)).toMatchObject({ ok: true, changedFiles: ['general.yaml'], revision: 2 });
    expect(workspace.files()['general.yaml']).toContain('dead_hard');

    const diff = await rpc(workspace, 'tools/call', { name: 'diff_workspace', arguments: {} });
    expect(JSON.parse(diff.result.content[0].text).hasChanges).toBe(true);

    const tools = (await rpc(workspace, 'tools/list', {})).result.tools;
    const diffTool = tools.find((tool: { name: string }) => tool.name === 'diff_workspace');
    expect(diffTool.description).toContain(LOCAL_MCP_PROFILE.baseline);
  });

  it('edits and reports whitelists and blacklists of maps', async () => {
    const workspace = memoryWorkspace(createStarterWorkspace({ slug: 'memo' }));
    const call = async (name: string, args: unknown) => {
      const { result } = await rpc(workspace, 'tools/call', { name, arguments: args });
      return result.isError ? { error: result.content[0].text as string } : JSON.parse(result.content[0].text);
    };
    const maps = async () => (await call('explain_killer_rules', { killerSlug: 'the_nurse', category: 'maps' })).maps;
    const slugs = (list: { slug: string }[]) => list.map(({ slug }) => slug);
    expect((await call('workspace_status', {})).ruleset.pool.mapList).toBeNull();
    expect(await maps()).toMatchObject({ restricted: false, list: null, banned: [] });

    const whitelist = ['coal_tower_1', 'dead_dawg_saloon', 'family_residence'];
    expect(await call('mutate_pool', { maps: { whitelist } })).toMatchObject({ ok: true, changedFiles: ['pool.yaml'] });
    expect((await call('workspace_status', {})).ruleset.pool).toMatchObject({ mapList: { list: 'whitelist', slugs: whitelist }, disabled: { maps: [] } });
    expect(await call('mutate_killer_settings', { killerSlug: 'the_nurse', maps: { blacklist: ['family_residence'] } })).toMatchObject({ ok: true });
    const blacklisted = await maps();
    expect(blacklisted).toMatchObject({ restricted: true, list: { kind: 'blacklist', maps: [{ slug: 'family_residence' }] } });
    expect(slugs(blacklisted.allowed)).toEqual(['coal_tower_1', 'dead_dawg_saloon']);
    expect(slugs(blacklisted.banned)).toEqual(['family_residence']);

    await call('mutate_killer_settings', { killerSlug: 'the_nurse', maps: { whitelist: ['coal_tower_1'] } });
    expect(await maps()).toMatchObject({ list: { kind: 'whitelist' }, allowed: [{ slug: 'coal_tower_1' }] });
    await call('mutate_killer_settings', { killerSlug: 'the_nurse', maps: [] });
    expect(await maps()).toMatchObject({ restricted: false, list: null });

    expect(await call('mutate_pool', { maps: { blacklist: ['coal_tower_1'] } })).toMatchObject({ ok: true });
    expect((await call('workspace_status', {})).ruleset.pool).toMatchObject({ mapList: { list: 'blacklist' }, disabled: { maps: ['coal_tower_1'] } });
    expect(await call('mutate_pool', { maps: null })).toMatchObject({ ok: true });
    expect((await call('workspace_status', {})).ruleset.pool.mapList).toBeNull();

    const before = workspace.files();
    const both = await rpc(workspace, 'tools/call', { name: 'mutate_pool', arguments: { maps: { whitelist: [], blacklist: [] } } });
    expect(both.error ?? both.result.isError).toBeTruthy();
    expect(workspace.files()).toEqual(before);
  });

  describe('single entries, reasons and groups', () => {
    const open = (files = createStarterWorkspace({ slug: 'memo' })) => {
      const workspace = memoryWorkspace(files);
      const call = async (name: string, args: unknown) => {
        const { result } = await rpc(workspace, 'tools/call', { name, arguments: args });
        return result.isError ? { error: result.content[0].text as string } : JSON.parse(result.content[0].text);
      };
      return { workspace, call };
    };
    const general = { kind: 'general' };

    it('changes entries of the pool one by one and reports both kinds of list', async () => {
      const { workspace, call } = open();
      expect(await call('mutate_pool_entries', { add: { disabledKillers: ['the_twins', 'the_pig'], includePerks: ['dead_hard'] } })).toMatchObject({ ok: true, changedFiles: ['pool.yaml'] });
      expect(await call('mutate_pool_entries', { add: { disabledKillers: ['the_nurse'] }, remove: { disabledKillers: ['the_pig'] } })).toMatchObject({ ok: true });
      const { pool } = (await call('workspace_status', {})).ruleset;
      expect(pool.disabled.killers).toEqual(expect.arrayContaining(['the_twins', 'the_nurse']));
      expect(pool.disabled.killers).not.toContain('the_pig');
      expect(pool.included.perks).toContain('dead_hard');
      const before = workspace.files();
      expect(await call('mutate_pool_entries', { add: { disabledKiller: ['the_pig'] } })).toHaveProperty('error');
      expect(await call('mutate_pool_entries', { add: { disabledKillers: ['the_pigg'] } })).toHaveProperty('error');
      expect(workspace.files()).toEqual(before);
    });

    it('gives reasons to several entries of a file at once, or to none', async () => {
      const { workspace, call } = open();
      await call('mutate_entity_rule', { scope: general, category: 'survivor_perks', action: 'ban', slugs: ['dead_hard', 'lithe'] });
      const reason = (slug: string, text: string | null) => ({ entry: { kind: 'entry', category: 'survivor_perks', slug }, reason: text });
      expect(await call('mutate_reasons', { scope: general, reasons: [reason('dead_hard', 'Too strong'), reason('lithe', 'Too fast')] })).toMatchObject({ ok: true, changedFiles: ['general.yaml'] });
      expect(workspace.files()['general.yaml']).toMatch(/- dead_hard # Too strong\n[^]*- lithe # Too fast\n/);
      // Untrusted text stays marked as such.
      const explained = await call('explain_killer_rules', { killerSlug: 'the_nurse', category: 'survivor_perks', entitySlugs: ['dead_hard'] });
      expect(JSON.stringify(explained)).toContain('{"organizerText":"Too strong"}');

      const before = workspace.files();
      expect(await call('mutate_reasons', { scope: general, reasons: [reason('dead_hard', 'New'), reason('hope', 'Not banned')] })).toHaveProperty('error');
      expect(workspace.files()).toEqual(before);
      expect(await call('mutate_reasons', { scope: general, reasons: [reason('lithe', null)] })).toMatchObject({ ok: true });
      expect(workspace.files()['general.yaml']).not.toContain('Too fast');

      await call('mutate_pool_entries', { add: { disabledKillers: ['the_twins'] } });
      await call('mutate_reasons', { scope: { kind: 'pool' }, reasons: [{ entry: { kind: 'pool', list: 'disabledKillers', slug: 'the_twins' }, reason: 'Unstable' }] });
      expect(workspace.files()['pool.yaml']).toContain('- the_twins # Unstable');
    });

    it('bans rarities and sets the general notes', async () => {
      const { workspace, call } = open();
      const ban = (action: 'ban' | 'unban', rarities: string[], scope: object = general, category = 'survivor_item_addons') => call('mutate_rarity_ban', { scope, category, action, rarities });
      expect(await ban('ban', ['uncommon', 'rare'])).toMatchObject({ ok: true, changedFiles: ['general.yaml'] });
      const banned = compileRuleset(workspace.files()).ruleset!.general.rules.survivor_item_addons!.banRarities.map(({ rarity }) => rarity);
      expect(banned).toEqual(expect.arrayContaining(['uncommon', 'rare']));
      await ban('unban', ['uncommon']);
      expect(compileRuleset(workspace.files()).ruleset!.general.rules.survivor_item_addons!.banRarities.map(({ rarity }) => rarity)).toEqual(banned.filter((rarity) => rarity !== 'uncommon'));
      expect(await ban('ban', ['rare'], general, 'killer_power_addons')).toHaveProperty('error');
      expect(await ban('ban', ['rare'], { kind: 'killer', killerSlug: 'the_nurse' }, 'killer_power_addons')).toMatchObject({ ok: true, changedFiles: ['killers/the_nurse.yaml'] });

      expect(await call('mutate_general_notes', { notes: { en: 'Be on time', ja: '時間厳守' } })).toMatchObject({ ok: true, changedFiles: ['general.yaml'] });
      expect(compileRuleset(workspace.files()).ruleset!.general.notes).toEqual({ en: 'Be on time', ja: '時間厳守' });
      expect(await call('mutate_general_notes', {})).toHaveProperty('error');
    });

    it('deletes a group only once that is confirmed', async () => {
      const { workspace, call } = open();
      const start = workspace.files();
      const preview = await call('mutate_group_delete', { groupSlug: 's-tier' });
      expect(preview).toMatchObject({ deleted: false, wouldChange: expect.arrayContaining(['groups/assignment.yaml', 'groups/s-tier.yaml']) });
      const group = compileRuleset(start).ruleset!.groups.find(({ slug }) => slug === 's-tier')!;
      expect(preview.wouldDelete.killers).toEqual(group.killerSlugs);
      expect(preview.wouldDelete.rules).toBeGreaterThan(0);
      expect(workspace.files()).toEqual(start);
      expect(await call('mutate_group_delete', { groupSlug: 's-teir' })).toHaveProperty('error');

      expect(await call('mutate_group_delete', { groupSlug: 's-tier', confirm: true })).toMatchObject({ ok: true, changedFiles: preview.wouldChange });
      expect(workspace.files()).not.toHaveProperty('groups/s-tier.yaml');
      expect(compileRuleset(workspace.files()).ruleset!.groups.map(({ slug }) => slug)).not.toContain('s-tier');
    });
  });

  const open = (files = createStarterWorkspace({ slug: 'memo' })) => {
    const workspace = memoryWorkspace(files);
    const call = async (name: string, args: unknown, profile?: McpServerProfile) => {
      const { result, error } = await rpc(workspace, 'tools/call', { name, arguments: args }, profile);
      if (error) return { refused: error.message };
      const value = JSON.parse(result.content[0].text);
      return result.isError ? { error: value } : value;
    };
    return { workspace, call };
  };
  const general = { kind: 'general' };

  it('lets a whitelist of add-ons allow rarities', async () => {
    const { workspace, call } = open();
    const input = { scope: general, category: 'survivor_item_addons', list: 'whitelist', slugs: [] };
    const run = (rarities: object[]) => call('mutate_batch', { operations: [{ type: 'rule_list', input: { ...input, rarities } }] });
    expect(await run([{ rarity: 'common' }, { rarity: 'rare', itemType: 'toolbox' }])).toMatchObject({ ok: true });
    expect(compileRuleset(workspace.files()).ruleset!.general.rules.survivor_item_addons).toMatchObject({
      whitelistRarities: [{ rarity: 'common' }, { rarity: 'rare', itemType: 'toolbox' }],
    });
    expect(await run([{ rarity: 'shiny' }])).toHaveProperty('error');
  });

  describe('reasons of exceptions', () => {
    const target = { killer: 'the_nurse' };

    it('sets, explains and clears them on every kind of restriction', async () => {
      const { workspace, call } = open();
      const combo = ['vigil', 'overcome'];
      const setUp = [
        { type: 'rule_list', input: { scope: general, category: 'survivor_perks', list: 'blacklist', slugs: ['dead_hard'] } },
        { type: 'rule_list', input: { scope: general, category: 'survivor_items', list: 'whitelist', slugs: ['camping_aid_kit'] } },
        { type: 'rarity_ban', input: { scope: general, category: 'survivor_item_addons', action: 'ban', rarities: ['ultra_rare'] } },
        { type: 'rule_exception', input: { scope: general, category: 'survivor_perks', restriction: { kind: 'blacklist', slug: 'dead_hard' }, target, action: 'add' } },
        { type: 'rule_exception', input: { scope: general, category: 'survivor_items', restriction: { kind: 'whitelist', slug: 'emergency_med_kit' }, target, action: 'add' } },
        { type: 'rule_exception', input: { scope: general, category: 'survivor_item_addons', restriction: { kind: 'rarity', rarity: 'ultra_rare' }, target, action: 'add' } },
        { type: 'combo_rule', input: { scope: general, role: 'survivor', action: 'add', combo } },
        { type: 'combo_rule', input: { scope: general, role: 'survivor', action: 'add_exception', combo, target } },
      ];
      expect(await call('mutate_batch', { operations: setUp })).toMatchObject({ ok: true, appliedCount: 8 });
      const rules = () => compileRuleset(workspace.files()).ruleset!.general;
      const before = rules();
      const exceptions = [
        { category: 'survivor_perks', restriction: { kind: 'blacklist', slug: 'dead_hard' } },
        { category: 'survivor_items', restriction: { kind: 'whitelist', slug: 'emergency_med_kit' } },
        { category: 'survivor_item_addons', restriction: { kind: 'rarity', rarity: 'ultra_rare' } },
        { restriction: { kind: 'combo', combo: 'survivorCombos', perks: ['overcome', 'vigil'] } },
      ];
      const give = (reason: (index: number) => string | null) =>
        call('mutate_reasons', { scope: general, reasons: exceptions.map((exception, index) => ({ entry: { kind: 'exception', ...exception, target }, reason: reason(index) })) });
      expect(await give((index) => `Reason ${index}`)).toMatchObject({ ok: true, changedFiles: ['general.yaml'] });

      const reasons = async () => {
        const addon = Object.values(getCatalog().itemAddons).find(({ rarity }) => rarity === 'ultra_rare')!.slug;
        const { rules, comboBans } = await call('explain_killer_rules', { killerSlug: 'the_nurse', entitySlugs: ['dead_hard', 'emergency_med_kit', addon] });
        expect(comboBans.exempt).toMatchObject([{ kind: 'survivorCombos', status: 'allowed', provenance: { file: 'general.yaml' } }]);
        return [rules.survivor_perks.entities[0], rules.survivor_items.entities[0], rules.survivor_item_addons.entities[0], comboBans.exempt[0]].map(
          ({ provenance }) => provenance.checks.find(({ outcome }: { outcome: string }) => outcome === 'exempt').exception.reason,
        );
      };
      expect(await reasons()).toEqual([0, 1, 2, 3].map((index) => ({ organizerText: `Reason ${index}` })));
      expect((await call('explain_killer_rules', { killerSlug: 'the_trapper' })).comboBans.exempt).toEqual([]);

      expect(await give(() => null)).toMatchObject({ ok: true });
      expect(await reasons()).toEqual([undefined, undefined, undefined, undefined]);
      // A list that was written on one line stays open, but says the same.
      expect(workspace.files()['general.yaml']).not.toMatch(/# Reason/);
      expect(rules()).toEqual(before);
      expect(await call('mutate_reasons', { scope: general, reasons: [{ entry: { kind: 'exception', restriction: { kind: 'blacklist', slug: 'dead_hard' }, target }, reason: 'x' }] })).toHaveProperty('error');
    });

    it('still reports a combination as banned when another scope bans it', async () => {
      const { call } = open();
      const combo = ['vigil', 'overcome'];
      const rule = (scope: object, action: string, more = {}) => ({ type: 'combo_rule', input: { scope, role: 'survivor', action, combo, ...more } });
      await call('mutate_batch', { operations: [rule(general, 'add'), rule(general, 'add_exception', { target }), rule({ kind: 'killer', killerSlug: 'the_nurse' }, 'add')] });
      const { comboBans } = await call('explain_killer_rules', { killerSlug: 'the_nurse' });
      expect(comboBans.exempt).toMatchObject([{ status: 'banned' }]);
      expect(comboBans.survivor).toMatchObject([{ provenance: { file: 'killers/the_nurse.yaml' } }]);
    });
  });

  describe('mutate_repair_file', () => {
    const starter = createStarterWorkspace({ slug: 'memo' });
    const fixed = '# Rules\nsurvivor:\n  perks:\n    blacklist:\n      - dead_hard # Too strong\n';

    it.each([
      ['a syntax error', 'general.yaml', 'survivor: [\n', fixed],
      ['a root that is no mapping', 'general.yaml', '- dead_hard\n', fixed],
      ['an unknown key', 'general.yaml', 'survivor:\n  perks:\n    ban: [dead_hard]\n', fixed],
      ['a misplaced key', 'general.yaml', 'killer:\n  power_addons:\n    ban_rarities: [rare]\n', fixed],
      ['a schema violation', 'pool.yaml', 'until_date: soon\n', 'until_date: "2026-01-01"\n'],
      ['broken frontmatter', 'changelog/v9.md', '---\ntitle: [\n---\nText\n', '---\ntitle: Nine\n---\nText\n'],
    ])('repairs %s', async (_what, path, broken, text) => {
      const { workspace, call } = open({ ...starter, [path]: broken });
      expect(await call('workspace_validate', {})).toMatchObject({ ok: false });
      const { changedFiles, revision, ok } = await call('mutate_repair_file', { path: `./${path}`, text });
      expect({ changedFiles, revision, ok }).toEqual({ changedFiles: [path], revision: 2, ok: true });
      expect(workspace.files()).toEqual({ ...starter, [path]: text });
      // It is healthy now, so it cannot be written once more.
      expect(await call('mutate_repair_file', { path, text: `${text}# More\n` })).toMatchObject({ error: { error: 'invalid_argument' } });
    });

    it('repairs a file when others have used up the limit on diagnostics', async () => {
      const noise = Object.fromEntries(
        ['the_nurse', 'the_trapper', 'the_hag', 'the_pig'].map((slug) => [`killers/${slug}.yaml`, Array.from({ length: 120 }, (_, i) => `k${i}: 1\n`).join('')]),
      );
      const { call } = open({ ...starter, ...noise, 'killers/the_wraith.yaml': 'killer: [\n' });
      expect(await call('mutate_repair_file', { path: 'killers/the_wraith.yaml', text: 'killer: the_wraith\n' })).toMatchObject({ changedFiles: ['killers/the_wraith.yaml'] });
    });

    it('refuses healthy files, other paths and texts that are still broken', async () => {
      const wrongSlug = 'survivor:\n  perks:\n    blacklist: [dead_hrad]\n';
      const files = { ...starter, 'general.yaml': wrongSlug, 'groups/s-tier.yaml': 'group: [\n', 'notes.yaml': 'a: [\n' };
      const { workspace, call } = open(files);
      const refused: [string, string][] = [
        // An unknown slug is no structural error: mutate_entity_rule removes it.
        ['general.yaml', fixed],
        ['groups/assignment.yaml', 'groups: []\n'],
        ['groups/new.yaml', 'group: new\n'],
        ['notes.yaml', 'a: 1\n'],
        ['../general.yaml', fixed],
        ['/general.yaml', fixed],
        ['groups/s-tier.yaml', 'group: [s-tier\n'],
        ['groups/s-tier.yaml', '- s-tier\n'],
        ['groups/s-tier.yaml', 'group: s-tier\nban: []\n'],
        ['groups/s-tier.yaml', 'group: a-tier\n'],
        ['groups/s-tier.yaml', ' \n'],
        ['groups/s-tier.yaml', `group: s-tier # ${'x'.repeat(512 * 1024)}\n`],
        // Fewer characters than the limit, but more bytes.
        ['groups/s-tier.yaml', `group: s-tier # ${'あ'.repeat(200 * 1024)}\n`],
      ];
      for (const [path, text] of refused) expect(await call('mutate_repair_file', { path, text }), path).toHaveProperty('error');
      expect(workspace.files()).toEqual(files);
    });

    it('never touches the manifest, in whatever state and however it is named', async () => {
      const manifest = starter['manifest.yaml']!;
      const attack = `${manifest.replace('slug: memo', 'slug: other')}\nvisibility: { allow_data_download: true }\n`;
      for (const current of [manifest, `${manifest}\nbroken: [\n`, `${manifest}\nunknown: 1\n`]) {
        const { workspace, call } = open({ ...starter, 'manifest.yaml': current });
        for (const path of ['manifest.yaml', './manifest.yaml', '//manifest.yaml', 'manifest.yaml/', '.\\manifest.yaml', 'groups/../manifest.yaml', 'MANIFEST.yaml']) {
          for (const text of [attack, manifest]) expect(await call('mutate_repair_file', { path, text }), path).toHaveProperty('error');
        }
        expect(workspace.files()['manifest.yaml']).toBe(current);
      }
    });
  });

  describe('mutate_batch', () => {
    const disable = (killerSlug: string) => ({ type: 'killer_settings', input: { killerSlug, disabled: true } });

    it('applies edits of several files in order and saves once', async () => {
      const { workspace, call } = open();
      const operations = [
        { type: 'group', input: { action: 'create', groupSlug: 'stealth', addKillers: ['the_wraith'] } },
        { type: 'entity_rule', input: { scope: { kind: 'group', groupSlug: 'stealth' }, category: 'survivor_perks', action: 'ban', slugs: ['lithe'] } },
        { type: 'general_notes', input: { notes: 'Be on time' } },
        ...['the_nurse', 'the_hag'].map((killerSlug) => ({ type: 'killer_settings', input: { killerSlug, maps: { whitelist: ['coal_tower_1'] } } })),
      ];
      expect(await call('mutate_batch', { operations })).toMatchObject({
        ok: true,
        appliedCount: 5,
        revision: 2,
        changedFiles: ['general.yaml', 'groups/assignment.yaml', 'groups/stealth.yaml', 'killers/the_hag.yaml', 'killers/the_nurse.yaml'],
      });
      const { killers } = compileRuleset(workspace.files()).ruleset!;
      expect(killers.the_wraith!.rules.survivor_perks.banned).toContain('lithe');
      expect(killers.the_hag!.maps.allowed).toEqual(['coal_tower_1']);
    });

    it('saves nothing when an operation fails, and says which', async () => {
      const { workspace, call } = open();
      const before = workspace.files();
      const failing: [unknown, object][] = [
        [disable('the_nruse'), { error: 'unknown_slug', suggestions: expect.arrayContaining(['the_nurse']) }],
        [{ type: 'killer_settings', input: { killerSlug: 'the_nurse', disable: true } }, { error: 'invalid_request' }],
        [{ type: 'manifest', input: { slug: 'other' } }, { error: 'invalid_request' }],
      ];
      for (const [operation, expected] of failing) {
        const { error } = await call('mutate_batch', { operations: [disable('the_hag'), operation, disable('the_pig')] });
        expect(error).toMatchObject({ ...expected, operationIndex: 1, message: expect.stringContaining('operations[1]') });
      }
      expect(workspace.files()).toEqual(before);
      expect((await call('workspace_status', {})).revision).toBe(1);
    });

    it('refuses other operations, and too few or too many', async () => {
      const { workspace, call } = open();
      const before = workspace.files();
      for (const [type, input] of [
        ['group_delete', { groupSlug: 's-tier', confirm: true }],
        ['batch', { operations: [disable('the_nurse')] }],
        ['repair_file', { path: 'general.yaml', text: '{}' }],
        ['toString', {}],
      ] as const) {
        const { error } = await call('mutate_batch', { operations: [disable('the_hag'), { type, input }] });
        expect(error.message).toContain(`"${type}" cannot be part of a batch`);
        expect(error.message).toContain('operations[1]');
      }
      expect(await call('mutate_batch', { operations: [] })).toHaveProperty('error');
      expect(await call('mutate_batch', { operations: Array.from({ length: 51 }, () => disable('the_hag')) })).toHaveProperty('error');
      expect(workspace.files()).toEqual(before);
      for (const [name, args] of [['mutate_batch', { operations: [disable('the_hag')] }], ['mutate_repair_file', { path: 'general.yaml', text: '{}' }]] as const) {
        expect((await call(name, args, READ_ONLY)).refused).toMatch(/read-only/);
      }
      expect(workspace.files()).toEqual(before);
    });
  });

  describe('catalog discovery', () => {
    const catalog = getCatalog();
    const versions = [...catalog.versions!];
    afterEach(() => {
      catalog.versions = [...versions];
      delete catalog.perks.dead_hard!.catalogSince;
    });

    const open = (files = createStarterWorkspace({ slug: 'memo' })) => async (name: string, args: unknown) => {
      const { result } = await rpc(memoryWorkspace(files), 'tools/call', { name, arguments: args });
      return result.isError ? { error: JSON.parse(result.content[0].text) } : JSON.parse(result.content[0].text);
    };

    it('searches the catalog the workspace is locked to', async () => {
      // As if this perk had come with the newest version.
      catalog.versions = ['2026.1.1', ...versions];
      catalog.perks.dead_hard!.catalogSince = catalog.version;
      const starter = createStarterWorkspace({ slug: 'memo' });
      const older = { ...starter, 'manifest.yaml': starter['manifest.yaml']!.replace(catalog.version, '2026.1.1') };
      const slugs = async (files: BalancingFileMap) =>
        (await open(files)('catalog_search', { query: 'dead hard', category: 'perk' })).results.map(({ slug }: { slug: string }) => slug);
      expect((await slugs(starter))[0]).toBe('dead_hard');
      expect(await slugs(older)).not.toContain('dead_hard');
      expect(await open(older)('workspace_status', {})).toMatchObject({
        catalogVersion: '2026.1.1',
        catalogVersions: ['2026.1.1', ...versions],
      });
      // Files that cannot be read must not stop a search.
      expect((await slugs({ ...starter, 'manifest.yaml': 'name: *nothing\n' }))[0]).toBe('dead_hard');

      // Mutations also check slugs against the locked catalog, while catalog_version upgrades use the full catalog.
      const workspace = memoryWorkspace(older);
      const call = async (name: string, args: unknown) => {
        const { result } = await rpc(workspace, 'tools/call', { name, arguments: args });
        return result.isError ? { error: JSON.parse(result.content[0].text) } : JSON.parse(result.content[0].text);
      };
      expect(
        await call('mutate_entity_rule', {
          scope: { kind: 'general' },
          category: 'survivor_perks',
          action: 'ban',
          slugs: ['dead_hard'],
        }),
      ).toMatchObject({ error: { error: 'unknown_slug' } });
      // Within a batch, each step uses the catalog that the steps before it locked.
      const ban = { type: 'entity_rule', input: { scope: { kind: 'general' }, category: 'survivor_perks', action: 'ban', slugs: ['dead_hard'] } };
      const upgrade = { type: 'catalog_version', input: { version: catalog.version } };
      const locked = workspace.files();
      expect(await call('mutate_batch', { operations: [ban, upgrade] })).toMatchObject({ error: { error: 'unknown_slug', operationIndex: 0 } });
      expect(workspace.files()).toEqual(locked);
      const upgraded = memoryWorkspace(older);
      const batch = await rpc(upgraded, 'tools/call', { name: 'mutate_batch', arguments: { operations: [upgrade, ban] } });
      expect(JSON.parse(batch.result.content[0].text)).toMatchObject({ ok: true, appliedCount: 2 });
      expect(await call('mutate_catalog_version', { version: catalog.version })).toMatchObject({ ok: true });
      expect(
        await call('mutate_entity_rule', {
          scope: { kind: 'general' },
          category: 'survivor_perks',
          action: 'ban',
          slugs: ['dead_hard'],
        }),
      ).toMatchObject({ ok: true });
    });

    it('passes filters on and refuses those that name nothing', async () => {
      const call = open();
      const list = async (args: object) => (await call('catalog_search', { query: '', limit: 200, ...args })).results;
      expect(await list({ ownerSlug: 'the_nurse' })).toContainEqual(expect.objectContaining({ slug: 'a_nurse_s_calling', ownerSlug: 'the_nurse' }));
      expect(await list({ offeringCategory: 'mori' })).toContainEqual(expect.objectContaining({ slug: 'ebony_memento_mori', offeringCategory: 'mori' }));
      expect(await list({ realmSlug: 'ormond', locale: 'ja' })).toContainEqual(expect.objectContaining({ category: 'map', realmName: 'オーモンド' }));
      expect(await list({ chapterSlug: 'chapter_1', category: 'killer' })).toMatchObject([{ slug: 'the_nurse' }]);

      expect(await call('catalog_search', { query: '', offeringCategory: 'nope' })).toHaveProperty('error');
      expect(await call('catalog_search', { query: '', ownerSlug: 'wesker' })).toMatchObject({ error: { error: 'unknown_slug', suggestions: expect.arrayContaining(['the_mastermind']) } });
      expect(await call('catalog_search', { query: '', chapterSlug: 'chapter_1x' })).toMatchObject({ error: { error: 'unknown_slug' } });
      expect(await call('catalog_search', { query: '', realmSlug: 'x' })).toMatchObject({ error: { realms: expect.arrayContaining(['ormond']) } });
    });

    it('lists every chapter in order of release', async () => {
      const { results, total } = await open()('catalog_search', { query: '', category: 'chapter' });
      expect(results).toHaveLength(Object.keys(catalog.chapters).length);
      expect(total).toBe(results.length);
      expect(results[0]).toMatchObject({ slug: 'base_game', order: 0, releaseDate: '2016-06-14' });
      expect((await open()('catalog_search', { query: '', category: 'perk' })).results).toHaveLength(10);
    });
  });

  describe('manifest and changelog', () => {
    const open = () => {
      const workspace = memoryWorkspace(createStarterWorkspace({ slug: 'memo' }));
      const call = async (name: string, args: unknown) => {
        const { result } = await rpc(workspace, 'tools/call', { name, arguments: args });
        return result.isError ? { error: result.content[0].text as string } : JSON.parse(result.content[0].text);
      };
      return { workspace, call };
    };

    it('changes how the ruleset is described, but neither its slug nor its visibility', async () => {
      const { workspace, call } = open();
      expect(await call('mutate_manifest', { name: { en: 'Cup', ja: '杯' }, description: 'For all' })).toMatchObject({ ok: true, changedFiles: ['manifest.yaml'] });
      expect(compileRuleset(workspace.files()).ruleset).toMatchObject({ slug: 'memo', name: { en: 'Cup', ja: '杯' }, description: 'For all' });
      expect(await call('mutate_manifest', { description: null })).toMatchObject({ ok: true });
      expect(compileRuleset(workspace.files()).ruleset).toHaveProperty('description', undefined);

      const before = workspace.files();
      for (const refused of [{ slug: 'x' }, { allowDataDownload: true }, { visibility: { show_groups: true } }, { name: null }, { name: 'x'.repeat(101) }]) {
        expect(await call('mutate_manifest', refused)).toHaveProperty('error');
      }
      expect(workspace.files()).toEqual(before);
    });

    it('writes, changes and deletes changelog entries', async () => {
      const { workspace, call } = open();
      const entry = { version: 'v1.0.0', locale: 'ja' };
      const created = await call('mutate_changelog', { action: 'upsert', ...entry, date: '2026-12-25', title: '初版', body: '- SECRET-NOTE' });
      expect(created).toMatchObject({ ok: true, changedFiles: ['changelog/v1.0.0.ja.md'] });
      // The text is not repeated in the answer; reading it back marks it as organizer text.
      expect(JSON.stringify(created)).not.toContain('SECRET-NOTE');
      const read = await call('read_workspace_file', { path: 'changelog/v1.0.0.ja.md' });
      expect(read.organizerText).toContain('SECRET-NOTE');
      expect((await call('workspace_status', {})).ruleset.version).toBe('v1.0.0');

      await call('mutate_changelog', { action: 'upsert', ...entry, title: null });
      expect(compileRuleset(workspace.files()).ruleset!.changelog[0]).toMatchObject({ date: '2026-12-25', title: undefined, body: { ja: '- SECRET-NOTE' } });
      expect(await call('mutate_changelog', { action: 'upsert', version: '../evil', body: 'x' })).toHaveProperty('error');
      expect(await call('mutate_changelog', { action: 'upsert', version: 'v2', locale: 'xx', body: 'x' })).toHaveProperty('error');
      expect(await call('mutate_changelog', { action: 'delete', ...entry })).toMatchObject({ ok: true, changedFiles: ['changelog/v1.0.0.ja.md'] });
      expect(workspace.files()).not.toHaveProperty(['changelog/v1.0.0.ja.md']);
    });
  });

  describe('the schema reference', () => {
    it('is a resource, also for read-only access', async () => {
      const workspace = memoryWorkspace(createStarterWorkspace({ slug: 'memo' }));
      const { resources } = (await rpc(workspace, 'resources/list', {}, READ_ONLY)).result;
      expect(resources).toContainEqual(expect.objectContaining({ uri: 'rbd://reference/schema', mimeType: 'text/markdown' }));
      const { contents } = (await rpc(workspace, 'resources/read', { uri: 'rbd://reference/schema' }, READ_ONLY)).result;
      expect(contents[0]).toMatchObject({ mimeType: 'text/markdown', text: SCHEMA_REFERENCE });
      expect((await rpc(workspace, 'initialize', { protocolVersion: '2025-06-18' })).result.instructions).toContain('rbd://reference/schema');
    });

    it('has examples that compile together without errors', () => {
      const [manifest, pool, rules, assignment, killer] = [...SCHEMA_REFERENCE.matchAll(/```yaml\n([^]*?)```/g)].map(([, yaml]) =>
        yaml!.replaceAll('<version>', getCatalog().version),
      );
      const { ruleset, diagnostics } = compileRuleset({
        'manifest.yaml': manifest!,
        'pool.yaml': pool!,
        'general.yaml': rules!,
        'groups/assignment.yaml': assignment!,
        'killers/the_nurse.yaml': killer!,
      });
      expect(diagnostics.filter(({ severity }) => severity === 'error')).toEqual([]);
      expect(ruleset).not.toBeNull();
    });
  });

  it('hides and refuses mutations for a read-only profile', async () => {
    const workspace = memoryWorkspace(createStarterWorkspace({ slug: 'memo' }));
    const init = await rpc(workspace, 'initialize', { protocolVersion: '2025-06-18' }, READ_ONLY);
    expect(init.result.serverInfo.name).toBe('test');
    expect(init.result.instructions).toContain('Context line for the test.');
    expect(init.result.instructions).toMatch(/read-only/);

    const tools = (await rpc(workspace, 'tools/list', {}, READ_ONLY)).result.tools as { name: string; description: string }[];
    expect(tools.some((tool) => tool.name.startsWith('mutate_'))).toBe(false);
    expect(tools.find((tool) => tool.name === 'diff_workspace')!.description).toContain('the test baseline');

    const refused = await rpc(
      workspace,
      'tools/call',
      { name: 'mutate_killer_groups', arguments: { killerSlug: 'the_nurse', remove: ['s-tier'] } },
      READ_ONLY,
    );
    expect(refused.error.message).toMatch(/read-only/);
    expect(workspace.files()).toEqual(createStarterWorkspace({ slug: 'memo' }));
  });
});

describe('formatRulesetDiff', () => {
  it('shows the limit a perk falls back to, and "no limit" only for item caps', () => {
    const compiled = (limits: string) =>
      compileRuleset({
        ...createStarterWorkspace({ slug: 'memo' }),
        'general.yaml': `team_constraints: { max_perk_repetition: 1, ${limits} }\n`,
      }).ruleset!;
    const text = formatRulesetDiff(
      diffCompiledRulesets(
        compiled('perk_repetition_overrides: { borrowed_time: 2 }, item_type_caps: { med_kit: 1 }'),
        compiled('item_type_caps: { toolbox: 1 }'),
      ),
    );
    expect(text).toContain('perk_repetition_overrides.borrowed_time: 2 -> 1');
    expect(text).toContain('item_type_caps.med_kit: 1 -> no limit');
    expect(text).toContain('item_type_caps.toolbox: no limit -> 1');
  });

  it('mutates requirements, team limits, perk repetition exceptions, and killer slot limits over MCP', async () => {
    const workspace = memoryWorkspace(createStarterWorkspace({ slug: 'memo' }));
    const call = async (name: string, args: unknown) => {
      const { result } = await rpc(workspace, 'tools/call', { name, arguments: args });
      return result.isError ? { error: JSON.parse(result.content[0].text) } : JSON.parse(result.content[0].text);
    };

    expect(
      await call('mutate_requirement', {
        scope: { kind: 'general' },
        category: 'survivor_perks',
        action: 'set',
        slugs: ['borrowed_time'],
        count: 2,
      }),
    ).toMatchObject({ ok: true, changedFiles: ['general.yaml'] });

    expect(
      await call('mutate_requirement', {
        scope: { kind: 'general' },
        category: 'survivor_perks',
        action: 'add_exception',
        slugs: ['borrowed_time'],
        target: { killer: 'the_nurse' },
      }),
    ).toMatchObject({ ok: true, changedFiles: ['general.yaml'] });

    expect(
      await call('mutate_team_constraints', {
        scope: { kind: 'general' },
        maxSurvivors: 3,
        maxPerksPerSurvivor: 3,
        maxTotalPerks: 8,
        maxPerkRepetition: 1,
        perkRepetitionOverrides: { dead_hard: 2 },
        perkRepetitionExceptions: [
          { slug: 'borrowed_time', action: 'add', target: { killer: 'the_wraith' }, limit: 3 },
        ],
      }),
    ).toMatchObject({ ok: true, changedFiles: ['general.yaml'] });

    expect(
      await call('mutate_killer_constraints', {
        scope: { kind: 'killer', killerSlug: 'the_wraith' },
        maxPerks: 2,
        maxPowerAddons: 1,
      }),
    ).toMatchObject({ ok: true, changedFiles: ['killers/the_wraith.yaml'] });

    const wraithRules = await call('explain_killer_rules', { killerSlug: 'the_wraith' });
    expect(wraithRules.teamConstraints).toMatchObject({
      maxSurvivors: 3,
      maxPerksPerSurvivor: 3,
      maxTotalPerks: 8,
      maxPerkRepetition: 1,
      perkRepetitionOverrides: { dead_hard: 2, borrowed_time: 3 },
    });
    expect(wraithRules.killerConstraints).toMatchObject({ maxPerks: 2, maxPowerAddons: 1 });
    expect(wraithRules.requirements).toMatchObject({
      survivor_perks: [{ slugs: ['borrowed_time'], count: 2 }],
    });

    const nurseRules = await call('explain_killer_rules', { killerSlug: 'the_nurse' });
    expect(nurseRules.requirements).toBeUndefined();

    const codes = async (build: object): Promise<string[]> => {
      const { isValid, violations } = await call('check_build', { build });
      expect(isValid).toBe(false);
      return violations.map((v: any) => v.code);
    };
    const killer = { killerSlug: 'the_wraith', perks: ['agitation', 'brutal_strength', 'enduring'], addons: [] };
    expect(await codes({ mode: 'solo_killer', killer })).toContain('too_many_perks');
    const survivors = [['borrowed_time'], [], [], []].map((perks) => ({ perks, addons: [] }));
    expect(await codes({ mode: 'survivor_squad', againstKillerSlug: 'the_wraith', survivors })).toEqual(
      expect.arrayContaining(['too_many_survivors', 'survivor_required_missing']),
    );
  });

  it('rejects check_build for a team with no survivors, and for both sides in one build', async () => {
    const workspace = memoryWorkspace(createStarterWorkspace({ slug: 'memo' }));
    const survivors = [{ perks: ['kindred'], addons: [] }];
    for (const [build, message] of [
      [{ mode: 'survivor_squad', survivors: [] }, /at least one survivor/i],
      [{ mode: 'full_squad', killer: { killerSlug: 'the_nurse', perks: [], addons: [] }, survivors }, /mode/],
    ] as const) {
      const { result } = await rpc(workspace, 'tools/call', { name: 'check_build', arguments: { build } });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toMatch(message);
    }
  });
});
