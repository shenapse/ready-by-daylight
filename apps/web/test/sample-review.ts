import { type BalancingFileMap, compileRuleset, diffCompiledRulesets, reviewPublication, withoutProvenance } from '@rbd/core';
import { runOperations } from '../src/lib/draftOperations.js';
import { SAMPLE_LEAGUE_FILES } from '../src/lib/sampleLeagueFiles.js';
import type { SandboxStateResponse } from '../src/lib/types.js';

/** A change of the sample league to test reviews with: one perk is allowed for one killer, another banned for all. */
export const SAMPLE_EDIT = {
  /** Banned by the Tier 5 rules; the edit records an exception for one killer. */
  allowedPerk: 'dead_hard',
  allowedAgainst: 'the_wraith',
  allowedGroup: 'tier-5',
  /** The edit bans it in the General rules. */
  bannedPerk: 'iron_will',
} as const;

const category = 'survivor_perks';

export const sampleFiles: { before: Readonly<BalancingFileMap>; after: Readonly<BalancingFileMap> } = {
  before: SAMPLE_LEAGUE_FILES,
  after: runOperations({ ...SAMPLE_LEAGUE_FILES }, [
    {
      op: 'ruleException',
      args: {
        scope: { kind: 'group', groupSlug: SAMPLE_EDIT.allowedGroup },
        category,
        restriction: { kind: 'blacklist', slug: SAMPLE_EDIT.allowedPerk },
        target: { killer: SAMPLE_EDIT.allowedAgainst },
        action: 'add',
      },
    },
    { op: 'entityRule', args: { scope: { kind: 'general' }, category, action: 'ban', slugs: [SAMPLE_EDIT.bannedPerk] } },
  ]),
};

/** What a local sandbox server reports for the edited sample, with the original as its baseline. */
export function sampleSandboxState(): SandboxStateResponse {
  const { before, after } = sampleFiles;
  const baseline = compileRuleset({ ...before }).ruleset!;
  const { ok, ruleset, diagnostics } = compileRuleset({ ...after });
  return {
    ok,
    workspaceDir: 'examples/sample-league',
    files: Object.keys(after),
    ruleset,
    diagnostics,
    baseline: withoutProvenance(baseline),
    diff: diffCompiledRulesets(baseline, ruleset!),
    review: reviewPublication(baseline, ruleset!, { diagnostics }),
    rawFiles: { ...after },
    updatedAt: new Date().toISOString(),
    snapshotAt: null,
  };
}
