import { chown, lstat, mkdir, readdir, readFile, realpath, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  type BalancingFileMap,
  type CompiledRuleset,
  type CompileResult,
  compileRuleset,
  normalizeFileMap,
} from '@rbd/core';
import { type FSWatcher, watch } from 'chokidar';
import { SandboxError } from './errors.js';

const WATCH_DEBOUNCE_MS = 50;

// ---------------------------------------------------------------------------
// Disk access
// ---------------------------------------------------------------------------

const isWorkspaceFile = (path: string): boolean => /\.(?:ya?ml|md)$/i.test(path);
const isIgnoredName = (name: string): boolean => name.startsWith('.') || name === 'node_modules';

/** The path of `target` relative to `root`, or `null` when it lies outside. */
function relativeInside(root: string, target: string): string | null {
  const path = relative(root, target);
  return path === '..' || path.startsWith(`..${sep}`) || isAbsolute(path) ? null : path;
}

const hasErrorCode = (error: unknown, ...codes: string[]): boolean =>
  codes.includes((error as NodeJS.ErrnoException | undefined)?.code ?? '');

/** Files may vanish between listing and reading them while an editor or Git is at work. */
async function unlessMissing<T>(promise: Promise<T>): Promise<T | undefined> {
  try {
    return await promise;
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT', 'ELOOP')) return undefined;
    throw error;
  }
}

async function resolveWorkspaceRoot(dirPath: string): Promise<string> {
  const root = await unlessMissing(realpath(dirPath));
  if (!root || !(await stat(root)).isDirectory()) {
    throw new SandboxError(404, 'workspace_not_found', `${dirPath} is not a directory`);
  }
  return root;
}

/**
 * Reads every YAML and Markdown file below `dirPath`, keyed by relative POSIX path. Dotfiles,
 * `node_modules` and symlinks that lead out of the workspace (or into an ignored folder) are skipped.
 */
export async function readWorkspaceFromDisk(dirPath: string): Promise<BalancingFileMap> {
  const root = await resolveWorkspaceRoot(dirPath);
  const found: [string, string][] = [];

  const visit = async (directory: string, prefix: string, ancestors: string[]): Promise<void> => {
    const entries = (await unlessMissing(readdir(directory, { withFileTypes: true }))) ?? [];
    await Promise.all(
      entries.map(async (entry) => {
        if (isIgnoredName(entry.name)) return;
        const path = prefix + entry.name;
        let target = join(directory, entry.name);
        let kind: { isFile(): boolean; isDirectory(): boolean } = entry;
        if (entry.isSymbolicLink()) {
          const real = await unlessMissing(realpath(target));
          const inside = real === undefined ? null : relativeInside(root, real);
          if (!real || inside === null || inside.split(sep).some(isIgnoredName)) return;
          const info = await unlessMissing(stat(real));
          if (!info) return;
          target = real;
          kind = info;
        }
        if (kind.isDirectory()) {
          // A link to a parent folder would otherwise recurse forever.
          if (!ancestors.includes(target)) await visit(target, `${path}/`, [...ancestors, target]);
        } else if (kind.isFile() && isWorkspaceFile(entry.name)) {
          const content = await unlessMissing(readFile(target, 'utf8'));
          if (content !== undefined) found.push([path, content]);
        }
      }),
    );
  };

  await visit(root, '', [root]);
  return Object.fromEntries(found.sort(([a], [b]) => (a < b ? -1 : 1)));
}

/**
 * Writes the files that differ from `previousFiles` and deletes those missing from `nextFiles`.
 * Every path is checked before the first write.
 */
export async function writeWorkspaceToDisk(
  dirPath: string,
  nextFiles: BalancingFileMap,
  previousFiles: BalancingFileMap = {},
): Promise<void> {
  const next = normalizeFileMap(nextFiles);
  const previous = normalizeFileMap(previousFiles);
  for (const path of [...Object.keys(next), ...Object.keys(previous)]) {
    if (!isWorkspaceFile(path) || path.split('/').some(isIgnoredName)) {
      throw new SandboxError(400, 'unsafe_path', `${path} is not a workspace YAML or Markdown file`);
    }
  }

  await mkdir(dirPath, { recursive: true });
  const root = await resolveWorkspaceRoot(dirPath);
  const changes = [
    ...Object.entries(next).filter(([path, content]) => previous[path] !== content),
    ...Object.keys(previous).flatMap((path) =>
      Object.hasOwn(next, path) ? [] : [[path, null] as const],
    ),
  ];
  const targets = await Promise.all(
    changes.map(async ([path, content]) => ({
      content,
      target: await resolveInside(root, path),
    })),
  );

  const adopt = await ownerAdopter(root);
  for (const { target, content } of targets) {
    if (content === null) {
      await unlessMissing(unlink(target));
      continue;
    }
    const firstCreated = await mkdir(dirname(target), { recursive: true });
    const isNew = (await unlessMissing(lstat(target))) === undefined;
    // Written in place rather than renamed over, so that links, modes and owners survive.
    await writeFile(target, content, 'utf8');
    if (isNew) await adopt(target);
    for (let dir = dirname(target); firstCreated && relativeInside(firstCreated, dir) !== null; dir = dirname(dir)) {
      await adopt(dir);
    }
  }
}

/** Resolves a workspace path, refusing to follow a symlink out of the workspace. */
async function resolveInside(root: string, path: string): Promise<string> {
  const target = resolve(root, path);
  for (let existing = target; existing !== root; existing = dirname(existing)) {
    if ((await unlessMissing(lstat(existing))) === undefined) continue;
    const real = await unlessMissing(realpath(existing));
    if (real === undefined || relativeInside(root, real) === null) {
      throw new SandboxError(400, 'unsafe_path', `${path} leads outside the workspace`);
    }
    break;
  }
  return target;
}

/** In Docker the server runs as root; give new files to whoever owns the mounted workspace. */
async function ownerAdopter(root: string): Promise<(path: string) => Promise<void>> {
  if (process.getuid?.() !== 0) return async () => {};
  const { uid, gid } = await stat(root);
  return async (path) => {
    // Not every mounted file system supports ownership, and the content is already saved.
    await chown(path, uid, gid).catch(() => {});
  };
}

function changedPaths(before: BalancingFileMap, after: BalancingFileMap): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((path) => before[path] !== after[path])
    .sort();
}

// ---------------------------------------------------------------------------
// Live workspace
// ---------------------------------------------------------------------------

export interface WorkspaceSnapshot {
  dirPath: string;
  files: BalancingFileMap;
  compileResult: CompileResult;
  /** The newest ruleset that compiled, kept while the files on disk have errors. */
  lastGoodRuleset: CompiledRuleset | null;
  /** What diffs compare against: the first ruleset that compiled, or the latest manual snapshot. */
  baselineRuleset: CompiledRuleset | null;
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

export type WorkspaceListener = (snapshot: WorkspaceSnapshot) => void;

/**
 * Keeps a compiled view of a workspace directory. Files on disk are the source of truth: mutations
 * start from a fresh read, so they never overwrite an edit the watcher has not delivered yet.
 */
export class SandboxWorkspaceManager {
  #snapshot: WorkspaceSnapshot;
  readonly #listeners = new Set<WorkspaceListener>();
  #watcher: FSWatcher | undefined;
  #debounce: NodeJS.Timeout | undefined;
  #queue: Promise<unknown> = Promise.resolve();

  private constructor(dirPath: string, files: BalancingFileMap) {
    const compileResult = compileRuleset(files);
    this.#snapshot = {
      dirPath,
      files,
      compileResult,
      lastGoodRuleset: compileResult.ruleset,
      baselineRuleset: compileResult.ruleset,
      revision: 1,
      updatedAt: new Date().toISOString(),
    };
  }

  static async open(dirPath: string): Promise<SandboxWorkspaceManager> {
    const absolute = resolve(dirPath);
    return new SandboxWorkspaceManager(absolute, await readWorkspaceFromDisk(absolute));
  }

  /** Immutable; a new object replaces it on every change. */
  get snapshot(): WorkspaceSnapshot {
    return this.#snapshot;
  }

  /** Re-reads the directory. Listeners hear about it only if something changed. */
  refresh(): Promise<WorkspaceSnapshot> {
    return this.#exclusive(async () => {
      this.#accept(await readWorkspaceFromDisk(this.#snapshot.dirPath));
      return this.#snapshot;
    });
  }

  /** Runs a `@rbd/core` mutator, saves the result, recompiles and notifies listeners. */
  applyMutation(mutatorFn: (files: BalancingFileMap) => BalancingFileMap): Promise<MutationOutcome> {
    return this.#exclusive(async () => {
      const { dirPath } = this.#snapshot;
      const current = await readWorkspaceFromDisk(dirPath);
      const next = normalizeFileMap(mutatorFn(current));
      try {
        await writeWorkspaceToDisk(dirPath, next, current);
      } catch (error) {
        // Some files may have been written before the failure.
        this.#accept(await readWorkspaceFromDisk(dirPath));
        throw error;
      }
      // The watcher will report these writes too; by then they match and are ignored.
      this.#accept(next);
      return { changedFiles: changedPaths(current, next), snapshot: this.#snapshot };
    });
  }

  /** Makes the current ruleset the one later diffs compare against. */
  snapshotBaseline(): Promise<WorkspaceSnapshot> {
    return this.#exclusive(async () => {
      const { ruleset, diagnostics } = this.#snapshot.compileResult;
      if (!ruleset) {
        throw new SandboxError(409, 'invalid_ruleset', 'Fix the workspace errors before taking a snapshot', {
          diagnostics,
        });
      }
      this.#publish({ baselineRuleset: ruleset });
      return this.#snapshot;
    });
  }

  /** Returns a function that removes the listener. */
  onUpdate(listener: WorkspaceListener): () => void {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  }

  /** Resolves once changes are being watched. */
  async startWatching(): Promise<void> {
    if (this.#watcher) return;
    const { dirPath } = this.#snapshot;
    const watcher = watch(dirPath, {
      ignoreInitial: true,
      ignored: (path) => path !== dirPath && isIgnoredName(basename(path)),
    });
    this.#watcher = watcher;
    watcher.on('all', () => {
      clearTimeout(this.#debounce);
      this.#debounce = setTimeout(() => this.refresh().catch(logWatchError), WATCH_DEBOUNCE_MS);
    });
    watcher.on('error', logWatchError);
    await new Promise<void>((ready) => watcher.once('ready', ready));
    // Catches edits made while the watcher was still starting.
    await this.refresh();
  }

  async close(): Promise<void> {
    clearTimeout(this.#debounce);
    const watcher = this.#watcher;
    this.#watcher = undefined;
    this.#listeners.clear();
    await watcher?.close();
    await this.#queue;
  }

  /** Runs reads and writes one at a time, in call order. */
  #exclusive<T>(task: () => Promise<T>): Promise<T> {
    const result = this.#queue.then(task);
    this.#queue = result.catch(() => {});
    return result;
  }

  #accept(files: BalancingFileMap): void {
    if (changedPaths(this.#snapshot.files, files).length === 0) return;
    const compileResult = compileRuleset(files);
    const { ruleset } = compileResult;
    this.#publish({
      files,
      compileResult,
      lastGoodRuleset: ruleset ?? this.#snapshot.lastGoodRuleset,
      baselineRuleset: this.#snapshot.baselineRuleset ?? ruleset,
    });
  }

  #publish(changes: Partial<WorkspaceSnapshot>): void {
    this.#snapshot = {
      ...this.#snapshot,
      ...changes,
      revision: this.#snapshot.revision + 1,
      updatedAt: new Date().toISOString(),
    };
    for (const listener of this.#listeners) {
      try {
        listener(this.#snapshot);
      } catch (error) {
        console.error('[rbd] Update listener failed:', error);
      }
    }
  }
}

// stderr only: stdout belongs to the protocol when serving MCP over stdio.
function logWatchError(error: unknown): void {
  console.error(`[rbd] Could not read the workspace: ${error instanceof Error ? error.message : error}`);
}
