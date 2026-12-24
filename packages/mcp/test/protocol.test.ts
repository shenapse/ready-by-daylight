import { type BalancingFileMap, compileRuleset, createStarterWorkspace, diffCompiledRulesets, normalizeFileMap } from '@rbd/core';
import { describe, expect, it } from 'vitest';
import {
  changedPaths,
  formatRulesetDiff,
  handleMcpJsonRpc,
  LOCAL_MCP_PROFILE,
  type McpServerProfile,
  type McpWorkspace,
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
});
