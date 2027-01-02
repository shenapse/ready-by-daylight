import type { SnapshotRow } from './types.js';

/**
 * Which versions of a project its history keeps. The history holds the versions without errors that were
 * written to the project, so neither broken ones nor baselines taken from a publication. What the project
 * points to (`source`, `good`, `previous_good`, `baseline`) is kept whatever this says: see `pruneSnapshots`.
 */
export const SNAPSHOT_HISTORY = {
  /** Versions per project. */
  personalMax: 20,
  orgMax: 40,
  /** The newest versions, which are never thinned out. */
  recent: 10,
  /** An agent's edits that follow each other faster than this are one piece of work: its result is kept. */
  mcpRunGapMs: 30 * 60_000,
} as const;

/** SQL for the rows of `project_snapshots` that make up the history. */
export const IN_HISTORY = `valid = 1 AND via <> 'baseline'`;

export const maxHistory = (project: { org_id: string | null }): number =>
  project.org_id === null ? SNAPSHOT_HISTORY.personalMax : SNAPSHOT_HISTORY.orgMax;

export type HistoryEntry = Pick<SnapshotRow, 'id' | 'revision' | 'via' | 'created_by_user_id' | 'created_at'>;

/**
 * Whether `next` carried on the edits of `entry`. It must be the very next write: a gap between the
 * revisions means that a version with errors, which may be anybody's, or a deleted one was in between.
 */
const isContinued = (entry: HistoryEntry, next: HistoryEntry): boolean =>
  entry.via === 'mcp' &&
  next.via === 'mcp' &&
  entry.created_by_user_id !== null &&
  entry.created_by_user_id === next.created_by_user_id &&
  next.revision === entry.revision + 1 &&
  next.created_at - entry.created_at < SNAPSHOT_HISTORY.mcpRunGapMs;

/** The IDs of the versions that the history lets go of. `history` is the whole history, newest first. */
export function expiredHistory(history: readonly HistoryEntry[], max: number): string[] {
  const kept = history.filter((entry, index) => index < SNAPSHOT_HISTORY.recent || !isContinued(entry, history[index - 1]!));
  const keptIds = new Set(kept.slice(0, max).map(({ id }) => id));
  return history.filter(({ id }) => !keptIds.has(id)).map(({ id }) => id);
}
