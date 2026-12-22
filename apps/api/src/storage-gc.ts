import type { D1Database } from '@cloudflare/workers-types';
import type { Env } from './types.js';

/**
 * R2 objects that D1 no longer needs, deleted by the hourly cron (`r2_pending_deletions`).
 *
 * D1 triggers list a project snapshot's zip whenever its row is deleted: because newer snapshots
 * replaced it, or by the cascade of a project, organization or account deletion, however it was made.
 * Writers list a new object before uploading it and take it off in the same transaction that commits
 * the row using it, so an upload whose commit fails, loses a race or never happens is deleted too.
 * Deleting is idempotent, and an object that a snapshot still uses is never deleted.
 *
 * Times in the table come from D1's clock (the triggers cannot see the app's), so the cron compares
 * them with the real time.
 */

/** How long a write in progress has to commit the object it uploaded. */
export const PENDING_WRITE_GRACE_MS = 60 * 60_000;
/** R2 accepts up to 1000 keys per delete call. */
const DELETE_CHUNK = 1000;

const DB_NOW_MS = `CAST(unixepoch('subsec') * 1000 AS INTEGER)`;

/** Lists `key` for deletion `delayMs` from now, unless it is listed already. */
export const listForDeletion = (db: D1Database, key: string, reason: string, delayMs: number) =>
  db
    .prepare(
      `INSERT INTO r2_pending_deletions (r2_key, reason, not_before, created_at)
       VALUES (?1, ?2, ${DB_NOW_MS} + ?3, ${DB_NOW_MS})
       ON CONFLICT (r2_key) DO NOTHING`,
    )
    .bind(key, reason, delayMs);

/** Takes `key` off the list once a snapshot uses it; part of the transaction that commits that row. */
export const keepIfCommitted = (db: D1Database, key: string) =>
  db
    .prepare(
      `DELETE FROM r2_pending_deletions
       WHERE r2_key = ?1 AND EXISTS (SELECT 1 FROM project_snapshots WHERE source_r2_key = ?1)`,
    )
    .bind(key);

/** Objects still used by a row, which must never be deleted. */
const REFERENCED = `EXISTS (SELECT 1 FROM project_snapshots s WHERE s.source_r2_key = p.r2_key)`;

/**
 * Deletes listed objects now, for prompt cleanup in a request. Failures are left to the cron, so this
 * never throws.
 */
export async function deleteListedNow(env: Pick<Env, 'DB' | 'STORAGE'>, keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  try {
    const { results } = await env.DB.prepare(
      `SELECT p.r2_key FROM r2_pending_deletions p
       WHERE p.r2_key IN (SELECT value FROM json_each(?)) AND NOT ${REFERENCED}`,
    )
      .bind(JSON.stringify(keys))
      .all<{ r2_key: string }>();
    const deletable = results.map((row) => row.r2_key);
    if (deletable.length === 0) return;
    await env.STORAGE.delete(deletable);
    await env.DB.prepare('DELETE FROM r2_pending_deletions WHERE r2_key IN (SELECT value FROM json_each(?))')
      .bind(JSON.stringify(deletable))
      .run();
  } catch (error) {
    console.error('Deferred R2 cleanup to the cron', error);
  }
}

export interface R2CleanupReport {
  deleted: number;
  failed: number;
  /** Entries dropped because a row uses the object again. */
  kept: number;
}

/**
 * Deletes due objects in batches. Failed ones stay listed, with the error, for the next run. `now` is
 * the real time in epoch milliseconds (see above).
 */
export async function drainPendingDeletions(
  env: Pick<Env, 'DB' | 'STORAGE'>,
  now: number,
  limit = 2000,
): Promise<R2CleanupReport> {
  const db = env.DB;
  const report: R2CleanupReport = { deleted: 0, failed: 0, kept: 0 };
  const kept = await db
    .prepare(`DELETE FROM r2_pending_deletions AS p WHERE ${REFERENCED} RETURNING r2_key`)
    .all<{ r2_key: string }>();
  report.kept = kept.results.length;

  const { results } = await db
    .prepare(
      `SELECT p.r2_key FROM r2_pending_deletions p
       WHERE p.not_before <= ? AND NOT ${REFERENCED}
       ORDER BY p.not_before LIMIT ?`,
    )
    .bind(now, limit)
    .all<{ r2_key: string }>();
  for (let start = 0; start < results.length; start += DELETE_CHUNK) {
    const keys = results.slice(start, start + DELETE_CHUNK).map((row) => row.r2_key);
    try {
      await env.STORAGE.delete(keys);
      await db
        .prepare('DELETE FROM r2_pending_deletions WHERE r2_key IN (SELECT value FROM json_each(?))')
        .bind(JSON.stringify(keys))
        .run();
      report.deleted += keys.length;
    } catch (error) {
      report.failed += keys.length;
      const message = error instanceof Error ? error.message : String(error);
      await db
        .prepare(
          `UPDATE r2_pending_deletions SET attempts = attempts + 1, last_error = ?
           WHERE r2_key IN (SELECT value FROM json_each(?))`,
        )
        .bind(message.slice(0, 500), JSON.stringify(keys))
        .run();
      console.error('R2 cleanup failed; will retry', error);
    }
  }
  return report;
}
