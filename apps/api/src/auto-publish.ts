import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';
import { auditStatement } from './db.js';
import { representativeJson } from './eligibility.js';
import type { OrgRow, WatchGalleryRow, WatchGallerySheetRow, WatchlistRow } from './types.js';

/**
 * Auto-publish: the one way into a published gallery besides `publishGallery`. Once a manager turned it
 * on, `writeBuilds` copies the builds that a manager or the Sync API adds, and edits of builds that are
 * published already. It never touches the gallery's settings, and never keeps a build from being saved.
 *
 * What stops it for a while is derived here and not stored, so that it goes on by itself afterwards.
 */

export type AutoPublishPause = 'hidden' | 'withdrawn' | 'target_unavailable' | 'representative' | 'enabler_lost';
/** Why builds were saved without being published. */
export type AutoPublishSkip = AutoPublishPause | 'off' | 'guest' | 'opted_out';

/** What the request says: `guest` is anybody who could not publish by hand either. */
export type AutoPublishIntent = 'allowed' | 'guest' | 'opted_out';

/** SQL: whoever turned it on for gallery `g` still manages watchlist `w`. */
export const enablerManages = `(w.org_id IS NULL OR EXISTS (SELECT 1 FROM org_members em JOIN users eu ON eu.id = em.user_id
  WHERE em.org_id = w.org_id AND em.user_id = g.auto_publish_enabled_by AND em.role IN ('owner', 'admin')
    AND eu.suspended_at IS NULL))`;

type GalleryState = Pick<WatchGalleryRow, 'auto_publish' | 'is_published' | 'moderation_status'>;

/** Visitors cannot be shown anything, then the organization, and last what another manager can take over. */
export function autoPublishPause(
  gallery: GalleryState,
  context: { org: OrgRow | null; isTargetAvailable: boolean; isEnablerManager: boolean; now: number },
): AutoPublishPause | null {
  if (gallery.moderation_status === 'hidden') return 'hidden';
  if (gallery.is_published !== 1) return 'withdrawn';
  if (!context.isTargetAvailable) return 'target_unavailable';
  if (context.org && representativeJson(context.org, context.now).status !== 'verified') return 'representative';
  return context.isEnablerManager ? null : 'enabler_lost';
}

export function autoPublishJson(gallery: GalleryState, context: Parameters<typeof autoPublishPause>[1]) {
  const enabled = gallery.auto_publish === 1;
  const pauseReason = enabled ? autoPublishPause(gallery, context) : null;
  return {
    enabled,
    status: !enabled ? ('off' as const) : pauseReason ? ('paused' as const) : ('active' as const),
    pauseReason,
  };
}

export type GalleryWithEnabler = WatchGalleryRow & { is_enabler_manager: number };

export const findGalleryWithEnabler = (db: D1Database, watchlistId: string): Promise<GalleryWithEnabler | null> =>
  db
    .prepare(
      `SELECT g.*, ${enablerManages} AS is_enabler_manager FROM watch_galleries g
       JOIN watchlists w ON w.id = g.watchlist_id WHERE g.watchlist_id = ?`,
    )
    .bind(watchlistId)
    .first<GalleryWithEnabler>();

export const findOwnerOrg = async (db: D1Database, { org_id }: Pick<WatchlistRow, 'org_id'>): Promise<OrgRow | null> =>
  org_id === null ? null : db.prepare('SELECT * FROM organizations WHERE id = ?').bind(org_id).first<OrgRow>();

/** The copies of these builds, also in a withdrawn gallery. */
export const findSheets = async (db: D1Database, watchlistId: string, buildIds: string[]): Promise<WatchGallerySheetRow[]> =>
  (
    await db
      .prepare('SELECT * FROM watch_gallery_sheets WHERE watchlist_id = ? AND build_id IN (SELECT value FROM json_each(?))')
      .bind(watchlistId, JSON.stringify(buildIds))
      .all<WatchGallerySheetRow>()
  ).results;

/** What became of the builds of one write in the gallery. */
export interface AutoPublishResult {
  added: number;
  /** Published builds that visitors now see as they were saved. */
  updated: number;
  /** Published builds of which visitors see the same as before. */
  unchanged: number;
  /** New builds and edits of published ones that the gallery does not show. */
  skipped: number;
  reason?: AutoPublishSkip;
}

/** SQL: the gallery of watchlist `?1` takes builds right now, whatever it did when it was read. */
const isOpen = `EXISTS (SELECT 1 FROM watch_galleries g JOIN watchlists w ON w.id = g.watchlist_id
  WHERE g.watchlist_id = ?1 AND g.auto_publish = 1 AND g.is_published = 1 AND g.moderation_status = 'active'
    AND ${enablerManages})`;

const CHECKS = [
  ['last_status', 'status'],
  ['last_violation_count', 'count'],
  ['last_violations_json', 'violations'],
  ['last_violations_hash', 'hash'],
  ['last_checked_version_key', 'checkedKey'],
  ['last_checked_at', 'checkedAt'],
] as const;

export interface SheetUpdate {
  /** Of the build. */
  id: string;
  /** The build's revision before this write. */
  expected: number;
  revision: number;
  title: string;
  build: string;
  /** The copy that was compared. If it was replaced meanwhile, the change counts as visible. */
  before: string;
  isVisible: boolean;
  /** Nothing that rules are about differs from the copy, which keeps its own result. */
  keepsCheck: boolean;
}

const value = (name: string) => `j.value ->> '${name}'`;

/**
 * Counts one write in the gallery. Goes before every other statement of this file, and before the builds
 * change: a build that somebody else changed first is not counted, and is not copied either.
 */
export const touchGallery = (
  db: D1Database,
  watchlistId: string,
  writeId: string,
  now: number,
  updates: SheetUpdate[],
  hasCreates: boolean,
): D1PreparedStatement =>
  db
    .prepare(
      `UPDATE watch_galleries SET revision = revision + 1, write_id = ?2, updated_at = ?3
       WHERE watchlist_id = ?1 AND ${isOpen} AND (?5 = 1 OR EXISTS (
         SELECT 1 FROM json_each(?4) j
         JOIN watchlist_builds b ON b.id = ${value('id')} AND b.watchlist_id = ?1 AND b.revision = ${value('expected')}
         JOIN watch_gallery_sheets p ON p.watchlist_id = ?1 AND p.build_id = b.id
         WHERE ${value('isVisible')} = 1 OR p.snapshot_id != ${value('before')}))`,
    )
    .bind(
      watchlistId,
      writeId,
      now,
      JSON.stringify(updates.map(({ id, expected, before, isVisible }) => ({ id, expected, before, isVisible }))),
      Number(hasCreates),
    );

/** Goes before the update of the builds. Returns the IDs of the builds whose copies were written. */
export function updateSheets(
  db: D1Database,
  watchlistId: string,
  now: number,
  /** With the result of the check as `CHECKS` names it. */
  updates: Array<SheetUpdate & Record<(typeof CHECKS)[number][1], unknown>>,
): D1PreparedStatement {
  const isSameCopy = `watch_gallery_sheets.snapshot_id = ${value('before')}`;
  return db
    .prepare(
      `UPDATE watch_gallery_sheets SET title = ${value('title')}, build_json = ${value('build')},
         source_revision = ${value('revision')}, snapshot_id = ${value('snapshotId')},
         ${CHECKS.map(
           ([column, name]) =>
             `${column} = CASE WHEN ${value('keepsCheck')} = 1 AND ${isSameCopy} THEN watch_gallery_sheets.${column} ELSE ${value(name)} END`,
         ).join(', ')},
         updated_at = CASE WHEN ${value('isVisible')} = 0 AND ${isSameCopy} THEN watch_gallery_sheets.updated_at ELSE ?3 END
       FROM json_each(?2) j
       JOIN watchlist_builds b ON b.id = ${value('id')} AND b.watchlist_id = ?1 AND b.revision = ${value('expected')}
       WHERE watch_gallery_sheets.watchlist_id = ?1 AND watch_gallery_sheets.build_id = b.id AND ${isOpen}
       RETURNING build_id AS id`,
    )
    .bind(watchlistId, JSON.stringify(updates.map((update) => ({ ...update, snapshotId: crypto.randomUUID() }))), now);
}

/** Goes after the insertion of the builds, and copies them from there to the end of the gallery. */
export const insertSheets = (
  db: D1Database,
  watchlistId: string,
  now: number,
  sheets: Array<{ id: string; publicId: string }>,
): D1PreparedStatement =>
  db
    .prepare(
      `INSERT INTO watch_gallery_sheets (watchlist_id, build_id, public_id, position, title, description,
         build_json, source_revision, snapshot_id, ${CHECKS.map(([column]) => column).join(', ')}, published_at, updated_at)
       SELECT ?1, b.id, ${value('publicId')},
         (SELECT COALESCE(MAX(position), -1) FROM watch_gallery_sheets WHERE watchlist_id = ?1) + 1 + j.key,
         b.title, NULL, b.build_json, b.revision, ${value('snapshotId')}, ${CHECKS.map(([column]) => `b.${column}`).join(', ')}, ?3, ?3
       FROM json_each(?2) j JOIN watchlist_builds b ON b.id = ${value('id')} AND b.watchlist_id = ?1
       WHERE ${isOpen}
       RETURNING build_id AS id`,
    )
    .bind(watchlistId, JSON.stringify(sheets.map((sheet) => ({ ...sheet, snapshotId: crypto.randomUUID() }))), now);

/** Only if `touchGallery` of the same write counted something. */
export const auditAutoPublish = (
  db: D1Database,
  watchlistId: string,
  writeId: string,
  now: number,
  actorUserId: string | null,
  metadata: Record<string, unknown>,
): D1PreparedStatement =>
  auditStatement(
    db,
    { actorUserId, action: 'watchlist.gallery.auto_publish', targetType: 'watchlist', targetId: watchlistId, metadata, now },
    { sql: 'SELECT 1 FROM watch_galleries WHERE watchlist_id = ?8 AND write_id = ?9', params: [watchlistId, writeId] },
  );
