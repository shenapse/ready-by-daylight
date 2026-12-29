import { afterEach, describe, expect, it, vi } from 'vitest';
import { MUTATIONS } from '../../../packages/mcp/src/mutations.js';
import { DEMO_EXAMPLE, demoSandboxState, loadDemoFiles } from '../src/lib/demoSandbox.js';

const files = await loadDemoFiles();
const state = demoSandboxState(files);

afterEach(() => vi.unstubAllGlobals());

describe('review demo', () => {
  it('compiles the edited sample league without errors or warnings', () => {
    expect(state.ok).toBe(true);
    expect(state.diagnostics.filter(({ severity }) => severity !== 'info')).toEqual([]);
    expect(state.files).toEqual(Object.keys(files.before));
    expect(state.rawFiles).toEqual(files.after);
  });

  it('demonstrates the pool, the tiers and team limits in the bundled league', () => {
    const { killers, pool } = state.ruleset!;
    expect(pool.untilChapter).toBe('chorus_of_sin');
    expect(killers.the_wraith!.status).toBe('allowed');
    expect(killers.the_hillbilly!.status).toBe('out_of_pool');
    expect(killers.the_slasher!.rules.killer_power_addons.banned).toContain('sauna_rock');
    expect(killers.the_nurse!.teamConstraints.itemTypeCaps.med_kit).toBe(1);
    expect(killers.the_dredge!.teamConstraints.itemTypeCaps.med_kit).toBe(0);
    expect(killers.the_nurse!.teamConstraints.maxPerkRepetition).toBe(1);
  });

  it('shows exactly what the MCP tools produce for the example instruction', () => {
    const { allowedPerk, allowedAgainst, allowedGroup, bannedPerk } = DEMO_EXAMPLE;
    const category = 'survivor_perks';
    const call = (type: 'rule_exception' | 'entity_rule', from: Record<string, string>, input: unknown) =>
      MUTATIONS[type].apply(from, MUTATIONS[type].schema.parse(input) as never);
    const lifted = call('rule_exception', { ...files.before }, {
      scope: { kind: 'group', groupSlug: allowedGroup },
      category,
      restriction: { kind: 'blacklist', slug: allowedPerk },
      target: { killer: allowedAgainst },
      action: 'add',
    });
    expect(call('entity_rule', lifted, { scope: { kind: 'general' }, category, action: 'ban', slugs: [bannedPerk] })).toEqual(files.after);
  });

  it('reviews the example edit against the original sample, with provenance', () => {
    const { allowedPerk, allowedAgainst, bannedPerk } = DEMO_EXAMPLE;
    expect(state.diff?.hasChanges).toBe(true);
    expect(state.review?.newlyAllowed).toMatchObject([
      { slug: allowedPerk, from: 'banned', to: 'allowed', killers: [allowedAgainst], baseline: false },
    ]);
    expect(state.review?.newlyProhibited).toMatchObject([{ slug: bannedPerk, from: 'allowed', to: 'banned', baseline: true }]);
    const rules = state.ruleset!.killers[allowedAgainst]!.rules.survivor_perks;
    expect(rules.provenance?.[allowedPerk]?.checks).toMatchObject([
      { outcome: 'exempt', file: 'groups/tier-5.yaml', exception: { killer: allowedAgainst } },
    ]);
    expect(rules.provenance?.[bannedPerk]).toMatchObject({ status: 'banned', file: 'general.yaml' });
  });

  it('ignores edits that the former editable demo left in localStorage', async () => {
    const getItem = vi.fn(() => JSON.stringify({ overrides: { 'general.yaml': 'broken: [' } }));
    const stub = { getItem, setItem: vi.fn(), removeItem: vi.fn() };
    vi.stubGlobal('localStorage', stub);
    vi.stubGlobal('window', { localStorage: stub });
    const loaded = demoSandboxState(await loadDemoFiles());
    expect(loaded.rawFiles).toEqual(files.after);
    for (const method of Object.values(stub)) expect(method).not.toHaveBeenCalled();
  });
});
