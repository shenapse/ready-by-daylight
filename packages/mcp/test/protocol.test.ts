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
