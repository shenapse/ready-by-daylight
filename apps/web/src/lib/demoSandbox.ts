import {
  type BalancingFileMap,
  type CompiledRuleset,
  type CompileResult,
  compileRuleset,
  diffCompiledRulesets,
} from '@rbd/core';
import type { SandboxStateResponse } from './types';

/**
 * The browser-only demo sandbox: the sample league compiled in memory, editable by anyone, so
 * prospective organizers can try the authoring workflow without installing the local sandbox.
 */

export const DEMO_SANDBOX_STORAGE_KEY = 'rbd:demoSandbox:v1';
export const DEMO_WORKSPACE_LABEL = 'examples/sample-league';

export interface DemoWorkspace {
  /** The pristine sample, which edits are measured against. */
  sample: Readonly<BalancingFileMap>;
  files: BalancingFileMap;
  compileResult: CompileResult;
  /** The newest ruleset that compiled, kept while the files have errors. */
  lastGoodRuleset: CompiledRuleset | null;
  /** What diffs compare against: the sample, or the latest manual snapshot. */
  baselineRuleset: CompiledRuleset | null;
  updatedAt: string;
  snapshotAt: string | null;
}

export async function loadSampleLeague(): Promise<Readonly<BalancingFileMap>> {
  const { SAMPLE_LEAGUE_FILES } = await import('./sampleLeagueFiles');
  return SAMPLE_LEAGUE_FILES;
}

export function createDemoWorkspace(
  sample: Readonly<BalancingFileMap>,
  overrides: BalancingFileMap = {},
): DemoWorkspace {
  const pristine = compileRuleset({ ...sample });
  const base: DemoWorkspace = {
    sample,
    files: { ...sample },
    compileResult: pristine,
    lastGoodRuleset: pristine.ruleset,
    baselineRuleset: pristine.ruleset,
    updatedAt: new Date().toISOString(),
    snapshotAt: null,
  };
  const known = Object.entries(overrides).filter(([path]) => Object.hasOwn(sample, path));
  return known.length === 0 ? base : withFiles(base, { ...sample, ...Object.fromEntries(known) });
}

function withFiles(workspace: DemoWorkspace, files: BalancingFileMap): DemoWorkspace {
  const compileResult = compileRuleset(files);
  return {
    ...workspace,
    files,
    compileResult,
    lastGoodRuleset: compileResult.ruleset ?? workspace.lastGoodRuleset,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Replaces existing files and recompiles once. Paths the workspace does not hold are ignored, and
 * nothing is recompiled when no content changes.
 */
export function applyDemoChanges(workspace: DemoWorkspace, changes: BalancingFileMap): DemoWorkspace {
  const effective = Object.entries(changes).filter(
    ([path, content]) => Object.hasOwn(workspace.files, path) && workspace.files[path] !== content,
  );
  if (effective.length === 0) return workspace;
  return withFiles(workspace, { ...workspace.files, ...Object.fromEntries(effective) });
}

export const updateDemoFile = (workspace: DemoWorkspace, path: string, content: string): DemoWorkspace =>
  applyDemoChanges(workspace, { [path]: content });

/** Makes the current ruleset the one diffs compare against. */
export function snapshotDemoBaseline(workspace: DemoWorkspace): DemoWorkspace {
  const current = workspace.compileResult.ruleset ?? workspace.lastGoodRuleset;
  return { ...workspace, baselineRuleset: current, snapshotAt: new Date().toISOString() };
}

/** Files whose content differs from the sample. */
export function demoOverrides(workspace: DemoWorkspace): BalancingFileMap {
  return Object.fromEntries(
    Object.entries(workspace.files).filter(([path, content]) => workspace.sample[path] !== content),
  );
}

export function demoSandboxState(workspace: DemoWorkspace): SandboxStateResponse {
  const { compileResult, lastGoodRuleset, baselineRuleset } = workspace;
  const current = compileResult.ruleset ?? lastGoodRuleset;
  return {
    ok: compileResult.ok,
    workspaceDir: DEMO_WORKSPACE_LABEL,
    files: Object.keys(workspace.files),
    ruleset: current,
    diagnostics: compileResult.diagnostics,
    diff: baselineRuleset && current ? diffCompiledRulesets(baselineRuleset, current) : null,
    updatedAt: workspace.updatedAt,
    snapshotAt: workspace.snapshotAt,
  };
}

export function readStoredDemoOverrides(): BalancingFileMap {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(DEMO_SANDBOX_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as { overrides?: unknown };
    const overrides = parsed?.overrides;
    if (!overrides || typeof overrides !== 'object') return {};
    return Object.fromEntries(
      Object.entries(overrides).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
    );
  } catch {
    return {};
  }
}

export function storeDemoOverrides(overrides: BalancingFileMap): void {
  if (typeof window === 'undefined') return;
  try {
    if (Object.keys(overrides).length === 0) {
      window.localStorage.removeItem(DEMO_SANDBOX_STORAGE_KEY);
    } else {
      window.localStorage.setItem(DEMO_SANDBOX_STORAGE_KEY, JSON.stringify({ overrides }));
    }
  } catch {
    // ignore storage quota errors
  }
}
