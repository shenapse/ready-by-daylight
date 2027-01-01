import type { BalancingFileMap, CompiledRuleset, CompileResult, ValidationDiagnostic, VisibilityPolicy } from '@rbd/core';

/** A compiled view of a ruleset's files, wherever they are stored. */
export interface WorkspaceSnapshot {
  /**
   * Where the files live: a local directory for the sandbox, or an `rbd://projects/...` URI for
   * a project on the server.
   */
  dirPath: string;
  files: BalancingFileMap;
  compileResult: CompileResult;
  /** The newest ruleset that compiled, kept while the files have errors. */
  lastGoodRuleset: CompiledRuleset | null;
  /** The findings of that version, where the host keeps them. */
  lastGoodDiagnostics?: ValidationDiagnostic[];
  /**
   * What diffs compare against: locally the first ruleset that compiled (or the latest manual
   * snapshot); for a project on the server, the live published version, or for a personal one its baseline.
   */
  baselineRuleset: CompiledRuleset | null;
  /** ISO 8601, where the host keeps it: when the baseline was taken, and whether somebody asked for it. */
  baselineAt?: string;
  baselineChosen?: boolean;
  /**
   * What players may see, where the manifest does not decide it: a published ruleset has settings of
   * its own.
   */
  visibility?: VisibilityPolicy;
  /** Increases with every change. */
  revision: number;
  /** ISO 8601. */
  updatedAt: string;
}

export interface MutationOutcome {
  /** Files the mutation created, edited or deleted. */
  changedFiles: string[];
  snapshot: WorkspaceSnapshot;
}

/**
 * What the MCP tools need from a workspace. The local sandbox implements it over a directory on
 * disk; the Cloudflare Worker implements it over a draft stored in D1 and R2.
 */
export interface McpWorkspace {
  /** The latest state, including edits made a moment ago by other tools or people. */
  refresh(): Promise<WorkspaceSnapshot>;
  /** Runs a `@rbd/core` mutator against the latest files, saves the result and recompiles. */
  applyMutation(mutatorFn: (files: BalancingFileMap) => BalancingFileMap): Promise<MutationOutcome>;
}

export function changedPaths(before: BalancingFileMap, after: BalancingFileMap): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((path) => before[path] !== after[path])
    .sort();
}
