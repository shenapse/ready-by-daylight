import { afterEach, describe, expect, it, vi } from 'vitest';
import { MUTATIONS } from '../../../packages/mcp/src/mutations.js';
import { DEMO_EXAMPLE, demoSandboxState, loadDemoFiles } from '../src/lib/demoSandbox.js';

const files = await loadDemoFiles();
const state = demoSandboxState(files);

afterEach(() => vi.unstubAllGlobals());

describe('review demo', () => {
  it('compiles the edited sample league without diagnostics', () => {
    expect(state.ok).toBe(true);
    expect(state.diagnostics).toEqual([]);
    expect(state.files).toEqual(Object.keys(files.before));
    expect(state.rawFiles).toEqual(files.after);
  });

  it('demonstrates pool, combination and team limits in the bundled league', () => {
    const { killers, pool } = state.ruleset!;
    expect(pool.untilChapter).toBe('chapter_34');
    expect(killers.the_ghoul!.status).toBe('allowed');
    expect(killers.the_ghoul!.rules.killer_power_addons.outOfPool.length).toBeGreaterThan(0);
    const pair = { perks: ['bond', 'kindred'] };
    expect(killers.the_oni!.survivorTeamCombos).toContainEqual(expect.objectContaining(pair));
    expect(killers.the_ghoul!.survivorTeamCombos).not.toContainEqual(expect.objectContaining(pair));
    const copies = (slug: string) => {
      const limits = killers[slug]!.teamConstraints;
      return limits.perkRepetitionOverrides.borrowed_time ?? limits.maxPerkRepetition;
    };
    expect(copies('the_oni')).toBe(2);
    expect(copies('the_trapper')).toBe(1);
  });

  it('shows exactly what the MCP tools produce for the example instruction', () => {
    const { allowedPerk, allowedAgainst, bannedPerk } = DEMO_EXAMPLE;
    const scope = { kind: 'general' };
    const category = 'survivor_perks';
    const call = (type: 'rule_exception' | 'entity_rule', from: Record<string, string>, input: unknown) =>
      MUTATIONS[type].apply(from, MUTATIONS[type].schema.parse(input) as never);
    const lifted = call('rule_exception', { ...files.before }, {
      scope,
      category,
      restriction: { kind: 'blacklist', slug: allowedPerk },
      target: { killer: allowedAgainst },
      action: 'add',
    });
    expect(call('entity_rule', lifted, { scope, category, action: 'ban', slugs: [bannedPerk] })).toEqual(files.after);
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
      { outcome: 'exempt', file: 'general.yaml', exception: { killer: allowedAgainst } },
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
