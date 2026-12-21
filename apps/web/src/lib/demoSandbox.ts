import { getCatalog } from '@rbd/catalog';
import {
  type BalancingFileMap,
  BUNDLE_LIMITS,
  type CompiledRuleset,
  type CompileResult,
  compileRuleset,
  diffCompiledRulesets,
  reviewPublication,
} from '@rbd/core';
import type { SandboxStateResponse } from './types';

/**
 * The browser-only demo sandbox: the sample league compiled in memory, editable by anyone, so
 * prospective organizers can try the authoring workflow without installing the local sandbox.
 */

export const DEMO_SANDBOX_STORAGE_KEY = 'rbd:demoSandbox:v1';
export const DEMO_WORKSPACE_LABEL = 'examples/sample-league';
export const DEMO_COMPILE_TIMEOUT_MS = 5_000;
export const DEMO_MAX_FILE_BYTES = BUNDLE_LIMITS.maxFileBytes;
export const DEMO_MAX_TOTAL_BYTES = 2 * 1024 * 1024;

export type DemoRestoreIssue = 'timeout' | 'failed' | 'oversized';
export type DemoStorageFailureReason = 'quota_exceeded' | 'storage_unavailable';
export type DemoStorageResult =
  | { ok: true }
  | { ok: false; reason: DemoStorageFailureReason };

export type DemoCompileRunner = (
  files: BalancingFileMap,
  options?: { timeoutMs?: number },
) => Promise<CompileResult>;

export type DemoSizeValidationResult =
  | { ok: true }
  | { ok: false; reason: 'file_too_large' | 'total_too_large'; path?: string };

export class DemoCompileTimeoutError extends Error {
  override readonly name = 'DemoCompileTimeoutError';

  constructor(timeoutMs = DEMO_COMPILE_TIMEOUT_MS) {
    super(`Demo compilation timed out after ${timeoutMs}ms`);
  }
}

export class DemoSizeLimitError extends Error {
  override readonly name = 'DemoSizeLimitError';

  constructor(
    readonly reason: 'file_too_large' | 'total_too_large',
    readonly path?: string,
  ) {
    super(
      reason === 'file_too_large'
        ? `File exceeds ${DEMO_MAX_FILE_BYTES} bytes${path ? `: ${path}` : ''}`
        : `Total edits exceed ${DEMO_MAX_TOTAL_BYTES} bytes`,
    );
  }
}

const UTF8_ENCODER = new TextEncoder();

export const utf8ByteLength = (text: string): number => UTF8_ENCODER.encode(text).byteLength;

export function validateDemoFileSizes(overrides: BalancingFileMap): DemoSizeValidationResult {
  let totalBytes = 0;
  for (const [path, content] of Object.entries(overrides)) {
    const bytes = utf8ByteLength(content);
    if (bytes > DEMO_MAX_FILE_BYTES) {
      return { ok: false, reason: 'file_too_large', path };
    }
    totalBytes += bytes;
    if (totalBytes > DEMO_MAX_TOTAL_BYTES) {
      return { ok: false, reason: 'total_too_large', path };
    }
  }
  return { ok: true };
}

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

interface PendingCompile {
  id: number;
  timer: ReturnType<typeof setTimeout>;
  resolve: (result: CompileResult) => void;
  reject: (error: Error) => void;
}

type WorkerReply = { id: number; result: CompileResult } | { id: number; error: string };

/** Runs `compileRuleset` in a dedicated module Worker so runaway compiles can be terminated. */
export function createWorkerDemoCompiler(): DemoCompileRunner {
  if (typeof Worker === 'undefined') {
    return async (files) => compileRuleset(files);
  }

  let worker: Worker | null = null;
  let nextId = 1;
  let pending: PendingCompile | null = null;

  const terminateWorker = () => {
    if (!worker) return;
    worker.terminate();
    worker = null;
  };

  const settleError = (error: Error, terminate: boolean) => {
    const current = pending;
    if (!current) return;
    pending = null;
    clearTimeout(current.timer);
    if (terminate) terminateWorker();
    current.reject(error);
  };

  const ensureWorker = (): Worker => {
    if (worker) return worker;
    const instance = new Worker(new URL('./demoCompileWorker.ts', import.meta.url), {
      type: 'module',
    });
    instance.onmessage = (event: MessageEvent<WorkerReply>) => {
      const current = pending;
      if (!current || event.data.id !== current.id) return;
      pending = null;
      clearTimeout(current.timer);
      if ('error' in event.data) {
        current.reject(new Error(event.data.error));
      } else {
        current.resolve(event.data.result);
      }
    };
    instance.onerror = (event) => {
      settleError(new Error(event.message || 'Demo compiler worker failed'), true);
    };
    instance.onmessageerror = () => {
      settleError(new Error('Demo compiler worker returned unreadable data'), true);
    };
    worker = instance;
    return instance;
  };

  return (files, { timeoutMs = DEMO_COMPILE_TIMEOUT_MS } = {}) => {
    if (pending) {
      settleError(new Error('Superseded by a newer compile request'), true);
    }
    const id = nextId++;
    return new Promise<CompileResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!pending || pending.id !== id) return;
        settleError(new DemoCompileTimeoutError(timeoutMs), true);
      }, timeoutMs);
      pending = { id, timer, resolve, reject };
      try {
        ensureWorker().postMessage({ id, files });
      } catch (error) {
        settleError(error instanceof Error ? error : new Error(String(error)), true);
      }
    });
  };
}

const KILLER_FILE = /^killers\/([a-z0-9_]+)\.yaml$/;

/**
 * Paths the demo accepts: the sample's own files, plus a killer file for a catalog killer the sample
 * has no file for, so that a killer-specific ban can be recorded. Nothing else can be created.
 */
export function isDemoPath(sample: Readonly<BalancingFileMap>, path: string): boolean {
  if (Object.hasOwn(sample, path)) return true;
  const killer = KILLER_FILE.exec(path)?.[1];
  return killer !== undefined && Object.hasOwn(getCatalog().killers, killer);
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
  const known = Object.entries(overrides).filter(([path]) => isDemoPath(sample, path));
  return known.length === 0 ? base : withFiles(base, { ...sample, ...Object.fromEntries(known) });
}

function applyCompileResult(
  workspace: DemoWorkspace,
  files: BalancingFileMap,
  compileResult: CompileResult,
): DemoWorkspace {
  return {
    ...workspace,
    files,
    compileResult,
    lastGoodRuleset: compileResult.ruleset ?? workspace.lastGoodRuleset,
    updatedAt: new Date().toISOString(),
  };
}

function withFiles(workspace: DemoWorkspace, files: BalancingFileMap): DemoWorkspace {
  return applyCompileResult(workspace, files, compileRuleset(files));
}

/**
 * Restores stored edits off the main thread. If overrides are oversized, fail, or time out, falls
 * back to the pristine sample and reports the issue so the UI can warn the user.
 */
export async function restoreDemoWorkspace(
  sample: Readonly<BalancingFileMap>,
  overrides: BalancingFileMap = {},
  runner: DemoCompileRunner = async (files) => compileRuleset(files),
  timeoutMs = DEMO_COMPILE_TIMEOUT_MS,
): Promise<{ workspace: DemoWorkspace; restoreIssue: DemoRestoreIssue | null }> {
  const pristine = await runner({ ...sample }, { timeoutMs });
  const base: DemoWorkspace = {
    sample,
    files: { ...sample },
    compileResult: pristine,
    lastGoodRuleset: pristine.ruleset,
    baselineRuleset: pristine.ruleset,
    updatedAt: new Date().toISOString(),
    snapshotAt: null,
  };
  const known = Object.fromEntries(
    Object.entries(overrides).filter(([path]) => isDemoPath(sample, path)),
  );
  if (Object.keys(known).length === 0) {
    return { workspace: base, restoreIssue: null };
  }
  if (!validateDemoFileSizes(known).ok) {
    return { workspace: base, restoreIssue: 'oversized' };
  }
  const files = { ...sample, ...known };
  try {
    const compiled = await runner(files, { timeoutMs });
    return { workspace: applyCompileResult(base, files, compiled), restoreIssue: null };
  } catch (error) {
    return {
      workspace: base,
      restoreIssue: error instanceof DemoCompileTimeoutError ? 'timeout' : 'failed',
    };
  }
}

/**
 * Replaces files and recompiles once. Paths the demo does not accept ({@link isDemoPath}) are
 * ignored, and nothing is recompiled when no content changes.
 */
export function applyDemoChanges(workspace: DemoWorkspace, changes: BalancingFileMap): DemoWorkspace {
  const effective = Object.entries(changes).filter(
    ([path, content]) => isDemoPath(workspace.sample, path) && workspace.files[path] !== content,
  );
  if (effective.length === 0) return workspace;
  return withFiles(workspace, { ...workspace.files, ...Object.fromEntries(effective) });
}

export async function applyDemoChangesAsync(
  workspace: DemoWorkspace,
  changes: BalancingFileMap,
  runner: DemoCompileRunner = async (files) => compileRuleset(files),
  timeoutMs = DEMO_COMPILE_TIMEOUT_MS,
): Promise<DemoWorkspace> {
  const effective = Object.entries(changes).filter(
    ([path, content]) => isDemoPath(workspace.sample, path) && workspace.files[path] !== content,
  );
  if (effective.length === 0) return workspace;
  const files = { ...workspace.files, ...Object.fromEntries(effective) };
  const overrides = Object.fromEntries(
    Object.entries(files).filter(([path, content]) => workspace.sample[path] !== content),
  );
  const sizeCheck = validateDemoFileSizes(overrides);
  if (!sizeCheck.ok) {
    throw new DemoSizeLimitError(sizeCheck.reason, sizeCheck.path);
  }
  const compileResult = await runner(files, { timeoutMs });
  return applyCompileResult(workspace, files, compileResult);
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
    review:
      baselineRuleset && current
        ? reviewPublication(baselineRuleset, current, { diagnostics: compileResult.diagnostics })
        : null,
    rawFiles: workspace.files,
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

function isQuotaExceededError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as { name?: unknown; code?: unknown };
  return (
    err.name === 'QuotaExceededError' ||
    err.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    err.code === 22 ||
    err.code === 1014
  );
}

export function storeDemoOverrides(overrides: BalancingFileMap): DemoStorageResult {
  if (typeof window === 'undefined') return { ok: true };
  try {
    if (Object.keys(overrides).length === 0) {
      window.localStorage.removeItem(DEMO_SANDBOX_STORAGE_KEY);
    } else {
      window.localStorage.setItem(DEMO_SANDBOX_STORAGE_KEY, JSON.stringify({ overrides }));
    }
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      reason: isQuotaExceededError(error) ? 'quota_exceeded' : 'storage_unavailable',
    };
  }
}
