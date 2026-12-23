import {
  type BalancingFileMap,
  compileRuleset,
  diffCompiledRulesets,
  reviewPublication,
} from '@rbd/core';
import type { SandboxStateResponse } from './types';

/**
 * The browser-only review demo: the sample league before and after one example MCP edit, compiled in
 * memory. Nothing here is editable or stored, and no agent is connected.
 */

export const DEMO_WORKSPACE_LABEL = 'examples/sample-league';

/** What the example instruction asks for. The edited files are fixed in `mcpExample/`. */
export const DEMO_EXAMPLE = {
  /** Banned by the Tier 5 rules; the edit records an exception for one killer. */
  allowedPerk: 'dead_hard',
  allowedAgainst: 'the_wraith',
  allowedGroup: 'tier-5',
  /** The edit bans it in the General rules. */
  bannedPerk: 'iron_will',
} as const;

export interface DemoFiles {
  before: Readonly<BalancingFileMap>;
  after: Readonly<BalancingFileMap>;
}

export async function loadDemoFiles(): Promise<DemoFiles> {
  const { MCP_EXAMPLE_FILES, SAMPLE_LEAGUE_FILES } = await import('./sampleLeagueFiles');
  return { before: SAMPLE_LEAGUE_FILES, after: { ...SAMPLE_LEAGUE_FILES, ...MCP_EXAMPLE_FILES } };
}

/** The state the local sandbox server would report for the edited sample, with the original as baseline. */
export function demoSandboxState({ before, after }: DemoFiles): SandboxStateResponse {
  const baseline = compileRuleset({ ...before }).ruleset;
  const { ok, ruleset, diagnostics } = compileRuleset({ ...after });
  return {
    ok,
    workspaceDir: DEMO_WORKSPACE_LABEL,
    files: Object.keys(after),
    ruleset,
    diagnostics,
    diff: baseline && ruleset ? diffCompiledRulesets(baseline, ruleset) : null,
    review: baseline && ruleset ? reviewPublication(baseline, ruleset, { diagnostics }) : null,
    rawFiles: { ...after },
    updatedAt: new Date().toISOString(),
    snapshotAt: null,
  };
}
