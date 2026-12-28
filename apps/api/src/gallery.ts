import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';
import type { BuildLoadout, KillerBuildSlot, SurvivorBuildSlot } from '@rbd/core';
import { z } from 'zod';
import { randomToken } from './crypto.js';
import { auditStatement } from './db.js';
import { ApiError, notFound } from './http.js';
import type { ServiceContext, UserRow, WatchGalleryRow, WatchGallerySheetRow, WatchlistRow } from './types.js';
import {
  type AvailableTarget,
  checkBuild,
  type CheckResult,
  chunks,
  evaluateWatchlist,
  field,
  findTarget,
  listBuilds,
  loadTarget,
  storedViolations,
  WATCH_LIMITS,
} from './watch.js';

/**
 * Build Gallery: the part of a watchlist that anyone with the link can see.
 *
 * A gallery holds copies of builds. Only `publishGallery` makes or changes them, so an edit or a sync
 * never publishes anything. `evaluateWatchlist` checks the copies whenever the rules change, on their
 * own. `publicGallery` is the only way out to visitors: it names every field it lets through.
 */

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

/** About 200 KB of image. The website scales logos down before it sends them. */
const MAX_LOGO_LENGTH = 280_000;
/** PNG or WebP, by its first bytes as well. No SVG, which could carry a script. */
const LOGO = /^data:image\/(?:png;base64,iVBORw0KGgo|webp;base64,UklGR)[A-Za-z0-9+/]+={0,2}$/;

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .transform((value) => value || null);

const httpsUrl = (accepts: (url: URL) => boolean, message: string) =>
  z
    .string()
    .trim()
    .max(500)
    .refine((value) => {
      if (value === '') return true;
      if (!URL.canParse(value)) return false;
      const url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password && accepts(url);
    }, message)
    .transform((value) => (value === '' ? null : new URL(value).href))
    .nullable();

const isDiscordInvite = ({ hostname, pathname }: URL): boolean =>
  (hostname === 'discord.gg' && /^\/[\w-]+\/?$/.test(pathname)) ||
  (/^(?:www\.)?discord(?:app)?\.com$/.test(hostname) && /^\/invite\/[\w-]+\/?$/.test(pathname));

/**
 * Everything about the publisher is optional: a gallery may be anonymous. Unknown fields are dropped, so
 * that settings with one that no longer exists, such as `defaultGroup`, can still be published.
 */
export const gallerySettingsSchema = z.object({
  teamName: optionalText(80),
  logo: z.string().max(MAX_LOGO_LENGTH).regex(LOGO, 'Expected a PNG or WebP image as a data URL').nullable(),
  introduction: optionalText(1_000),
  websiteUrl: httpsUrl(() => true, 'Expected an https URL'),
  discordUrl: httpsUrl(isDiscordInvite, 'Expected a Discord invite link'),
  showPlayerNames: z.boolean(),
  showDates: z.boolean(),
  /** What happens to a sheet that breaks the current rules: `hide` leaves it out until it passes. */
  violationDisplay: z.enum(['warn', 'collapse', 'hide']),
});
export type GallerySettings = z.output<typeof gallerySettingsSchema>;

/** The whole gallery as it should be. Sheets that are not named are withdrawn. */
export const galleryContentSchema = z.object({
  settings: gallerySettingsSchema,
  sheets: z
    .array(
      z.object({
        buildId: z.string().min(1).max(128),
        /** Of the build that was reviewed: its current revision, or the published one to keep the copy. */
        revision: z.number().int().positive(),
        description: optionalText(500).default(null),
      }),
    )
    .min(1)
    .max(WATCH_LIMITS.org.builds)
    .refine((sheets) => new Set(sheets.map(({ buildId }) => buildId)).size === sheets.length, {
      message: 'Every build can be published once',
    }),
});
export type GalleryContent = z.output<typeof galleryContentSchema>;

export const publishGallerySchema = galleryContentSchema.extend({
  /** The gallery's revision when it was loaded; 0 when there was none. */
  expectedRevision: z.number().int().min(0),
});

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

export const findGallery = (db: D1Database, watchlistId: string): Promise<WatchGalleryRow | null> =>
  db.prepare('SELECT * FROM watch_galleries WHERE watchlist_id = ?').bind(watchlistId).first<WatchGalleryRow>();

const listSheets = async (db: D1Database, watchlistId: string): Promise<WatchGallerySheetRow[]> =>
  (
    await db
      .prepare('SELECT * FROM watch_gallery_sheets WHERE watchlist_id = ? ORDER BY position')
      .bind(watchlistId)
      .all<WatchGallerySheetRow>()
  ).results;

const settingsOf = (row: Pick<WatchGalleryRow, 'settings_json'>) => JSON.parse(row.settings_json) as GallerySettings;

export const galleryPath = (publicId: string): string => `/gallery/${publicId}`;

/** The watchlist behind a gallery's address, whatever the gallery's state. Only for those who may manage it. */
export const findGalleryWatchlist = (db: D1Database, publicId: string): Promise<WatchlistRow | null> =>
  db
    .prepare('SELECT w.* FROM watchlists w JOIN watch_galleries g ON g.watchlist_id = w.id WHERE g.public_id = ?')
    .bind(publicId)
    .first<WatchlistRow>();

/** For the people of the watchlist. */
export async function galleryJson(db: D1Database, watchlistId: string) {
  const row = await findGallery(db, watchlistId);
  if (!row) return null;
  const sheets = await listSheets(db, watchlistId);
  return {
    id: row.public_id,
    path: galleryPath(row.public_id),
    revision: row.revision,
    isPublished: row.is_published === 1,
    /** Since the last publication, because their builds were deleted. */
    endedSheets: row.ended_sheets,
    isHiddenByModerator: row.moderation_status === 'hidden',
    moderationReason: row.moderation_reason,
    settings: settingsOf(row),
    publishedAt: row.published_at,
    updatedAt: row.updated_at,
    sheets: sheets.map((sheet) => ({
      buildId: sheet.build_id,
      title: sheet.title,
      description: sheet.description,
      build: JSON.parse(sheet.build_json) as BuildLoadout,
      revision: sheet.source_revision,
      status: sheet.last_status,
      violationCount: sheet.last_violation_count,
      violations: storedViolations(sheet.last_violations_json),
      checkedVersionKey: sheet.last_checked_version_key,
      updatedAt: sheet.updated_at,
    })),
  };
}

// ---------------------------------------------------------------------------
// What visitors get
// ---------------------------------------------------------------------------

type PublicSheetSource = Pick<
  WatchGallerySheetRow,
  | 'public_id'
  | 'title'
  | 'description'
  | 'build_json'
  | 'last_status'
  | 'last_violation_count'
  | 'last_violations_json'
  | 'last_checked_version_key'
  | 'last_checked_at'
  | 'published_at'
  | 'updated_at'
>;

/** Copies the build field by field, so that nothing unknown in it gets out. */
function publicBuild(build: BuildLoadout, showPlayerNames: boolean): BuildLoadout | null {
  const label = (slot: { playerLabel?: string }) =>
    showPlayerNames && slot.playerLabel ? { playerLabel: slot.playerLabel } : {};
  const killer = (slot: KillerBuildSlot): KillerBuildSlot => ({
    killerSlug: slot.killerSlug,
    perks: slot.perks,
    addons: slot.addons,
    offering: slot.offering ?? null,
    ...label(slot),
  });
  const survivor = (slot: SurvivorBuildSlot): SurvivorBuildSlot => ({
    perks: slot.perks,
    item: slot.item ?? null,
    addons: slot.addons,
    offering: slot.offering ?? null,
    ...label(slot),
  });
  switch (build.mode) {
    case 'solo_killer':
      return { mode: build.mode, killer: killer(build.killer) };
    case 'solo_survivor':
      return {
        mode: build.mode,
        againstKillerSlug: build.againstKillerSlug ?? null,
        survivor: survivor(build.survivor),
      };
    case 'survivor_squad':
      return {
        mode: build.mode,
        againstKillerSlug: build.againstKillerSlug ?? null,
        survivors: build.survivors.map(survivor),
      };
    // Full matches are never published.
    case 'full_squad':
      return null;
  }
}

/** The answer to a visitor, and the publisher's preview of it. */
function publicGallery(
  gallery: { id: string | null; settings: GallerySettings; updatedAt: number },
  target: AvailableTarget,
  rows: PublicSheetSource[],
) {
  const { settings } = gallery;
  const sheets = rows.flatMap((row) => {
    const build = publicBuild(JSON.parse(row.build_json) as BuildLoadout, settings.showPlayerNames);
    if (!build) return [];
    // A result of an earlier version says nothing about this one.
    const status = row.last_checked_version_key === target.key ? row.last_status : ('checking' as const);
    if (settings.violationDisplay === 'hide' && status !== 'valid') return [];
    return [
      {
        id: row.public_id,
        title: row.title,
        description: row.description,
        build,
        status,
        violationCount: status === 'invalid' ? row.last_violation_count : 0,
        violations: status === 'invalid' ? storedViolations(row.last_violations_json) : [],
        dates: settings.showDates
          ? { publishedAt: row.published_at, updatedAt: row.updated_at, checkedAt: row.last_checked_at }
          : null,
      },
    ];
  });
  return {
    gallery: {
      id: gallery.id,
      teamName: settings.teamName,
      logo: settings.logo,
      introduction: settings.introduction,
      websiteUrl: settings.websiteUrl,
      discordUrl: settings.discordUrl,
      collapseViolations: settings.violationDisplay === 'collapse',
      updatedAt: settings.showDates ? gallery.updatedAt : null,
    },
    ruleset: {
      name: target.name,
      orgName: target.owner!.orgName,
      path: target.path,
      versionLabel: target.label,
    },
    sheets,
  };
}
export type PublicGallery = ReturnType<typeof publicGallery>;

/**
 * The gallery behind a link, or `null`: visitors do not learn whether it was withdrawn, hidden,
 * suspended with its owner, or has lost its rules, nor whether it ever existed.
 */
export async function findPublicGallery(c: ServiceContext, publicId: string): Promise<PublicGallery | null> {
  const db = c.env.DB;
  const row = await db
    .prepare(
      `SELECT g.*, w.target_type, w.ruleset_id, w.ephemeral_ruleset_id FROM watch_galleries g
       JOIN watchlists w ON w.id = g.watchlist_id
       LEFT JOIN users u ON u.id = w.owner_user_id LEFT JOIN organizations o ON o.id = w.org_id
       WHERE g.public_id = ? AND g.is_published = 1 AND g.moderation_status = 'active'
         AND u.suspended_at IS NULL AND o.suspended_at IS NULL`,
    )
    .bind(publicId)
    .first<WatchGalleryRow & Pick<WatchlistRow, 'target_type' | 'ruleset_id' | 'ephemeral_ruleset_id'>>();
  if (!row || row.target_type !== 'ruleset') return null;
  const target = await findTarget(c, row);
  if (!target.available) return null;
  return publicGallery(
    { id: row.public_id, settings: settingsOf(row), updatedAt: row.updated_at },
    target,
    await listSheets(db, row.watchlist_id),
  );
}

// ---------------------------------------------------------------------------
// Publishing
// ---------------------------------------------------------------------------

const galleryChanged = () =>
  new ApiError(409, 'gallery_changed', 'The gallery or one of its builds changed meanwhile; load it again and review it');

type NextSheet = PublicSheetSource & {
  build_id: string;
  source_revision: number;
  /** An unchanged copy, whose build may have moved on. */
  isKept: boolean;
  check: CheckResult;
};

/** The sheets as they would be published now, checked against the live version. */
async function prepareSheets(
  c: ServiceContext,
  list: WatchlistRow,
  sheets: GalleryContent['sheets'],
): Promise<{ target: AvailableTarget; next: NextSheet[] }> {
  if (list.target_type !== 'ruleset') {
    throw new ApiError(409, 'gallery_unsupported', 'Builds for a temporary event cannot be published');
  }
  const target = await loadTarget(c, list);
  if (!target.available) {
    throw new ApiError(409, 'target_unavailable', 'The ruleset is not available', { reason: target.reason });
  }
  const db = c.env.DB;
  const now = c.var.deps.now();
  const builds = new Map((await listBuilds(db, list.id)).map((row) => [row.id, row]));
  const published = new Map((await listSheets(db, list.id)).map((row) => [row.build_id, row]));
  const next: NextSheet[] = [];
  for (const { buildId, revision, description } of sheets) {
    const build = builds.get(buildId);
    const before = published.get(buildId);
    const source =
      build?.revision === revision ? build : build && before?.source_revision === revision ? before : undefined;
    if (!source) throw galleryChanged();
    const loadout = JSON.parse(source.build_json) as BuildLoadout;
    if (loadout.mode === 'full_squad') {
      throw new ApiError(400, 'gallery_full_match', 'Full match builds cannot be published', { buildId });
    }
    const isSame =
      before !== undefined &&
      before.title === source.title &&
      before.build_json === source.build_json &&
      before.description === description;
    const check = await checkBuild(loadout, target.ruleset);
    next.push({
      build_id: buildId,
      public_id: before?.public_id ?? randomToken(9),
      title: source.title,
      description,
      build_json: source.build_json,
      source_revision: revision,
      isKept: source === before,
      check,
      last_status: check.status === 'invalid' ? 'invalid' : 'valid',
      last_violation_count: check.count,
      last_violations_json: check.violations,
      last_checked_version_key: target.key,
      last_checked_at: now,
      published_at: before?.published_at ?? now,
      updated_at: isSame ? before.updated_at : now,
    });
  }
  return { target, next };
}

/** Exactly what visitors would get, without storing anything. */
export async function previewGallery(
  c: ServiceContext,
  list: WatchlistRow,
  { settings, sheets }: GalleryContent,
): Promise<{ preview: PublicGallery; hiddenSheets: number }> {
  const { target, next } = await prepareSheets(c, list, sheets);
  const existing = await findGallery(c.env.DB, list.id);
  const preview = publicGallery(
    { id: existing?.public_id ?? null, settings, updatedAt: c.var.deps.now() },
    target,
    next,
  );
  return { preview, hiddenSheets: next.length - preview.sheets.length };
}

/** Replaces the gallery's settings and sheets in one transaction, and opens it. */
export async function publishGallery(
  c: ServiceContext,
  list: WatchlistRow,
  { settings, sheets, expectedRevision }: z.output<typeof publishGallerySchema>,
  user: Pick<UserRow, 'id'>,
): Promise<void> {
  const db = c.env.DB;
  const now = c.var.deps.now();
  const existing = await findGallery(db, list.id);
  if (existing?.moderation_status === 'hidden') {
    throw new ApiError(403, 'gallery_hidden', 'A moderator has hidden this gallery');
  }
  if ((existing?.revision ?? 0) !== expectedRevision) throw galleryChanged();
  const { target, next } = await prepareSheets(c, list, sheets);

  const writeId = crypto.randomUUID();
  const mine = 'EXISTS (SELECT 1 FROM watch_galleries WHERE watchlist_id = ?1 AND write_id = ?2)';
  const settingsJson = JSON.stringify(settings);
  const written = next.map((sheet, position) => ({
    buildId: sheet.build_id,
    publicId: sheet.public_id,
    position,
    title: sheet.title,
    description: sheet.description,
    build: sheet.build_json,
    revision: sheet.source_revision,
    isKept: Number(sheet.isKept),
    snapshotId: crypto.randomUUID(),
    status: sheet.last_status,
    count: sheet.last_violation_count,
    violations: sheet.last_violations_json,
    hash: sheet.check.hash,
    publishedAt: sheet.published_at,
    updatedAt: sheet.updated_at,
  }));
  const statements: D1PreparedStatement[] = [
    existing
      ? db
          .prepare(
            `UPDATE watch_galleries SET settings_json = ?3, write_id = ?2, revision = revision + 1, is_published = 1,
               ended_sheets = 0,
               published_at = CASE is_published WHEN 1 THEN published_at ELSE ?4 END, updated_at = ?4
             WHERE watchlist_id = ?1 AND revision = ?5 AND moderation_status = 'active' RETURNING revision`,
          )
          .bind(list.id, writeId, settingsJson, now, expectedRevision)
      : db
          .prepare(
            `INSERT INTO watch_galleries (watchlist_id, write_id, settings_json, published_at, updated_at, public_id)
             VALUES (?1, ?2, ?3, ?4, ?4, ?5) ON CONFLICT (watchlist_id) DO NOTHING RETURNING revision`,
          )
          .bind(list.id, writeId, settingsJson, now, randomToken(16)),
    db
      .prepare(
        `DELETE FROM watch_gallery_sheets WHERE watchlist_id = ?1 AND ${mine}
           AND build_id NOT IN (SELECT value FROM json_each(?3))`,
      )
      .bind(list.id, writeId, JSON.stringify(next.map(({ build_id }) => build_id))),
    ...chunks(written).map((chunk) =>
      db
        .prepare(
          // Joined with the build: one that was deleted or edited meanwhile adds no row (see below).
          `INSERT INTO watch_gallery_sheets (watchlist_id, build_id, public_id, position, title, description,
             build_json, source_revision, snapshot_id, last_status, last_violation_count, last_violations_json,
             last_violations_hash, last_checked_version_key, last_checked_at, published_at, updated_at)
           SELECT ?1, b.id, ${field('publicId')}, ${field('position')}, ${field('title')}, ${field('description')},
             ${field('build')}, ${field('revision')}, ${field('snapshotId')}, ${field('status')}, ${field('count')},
             ${field('violations')}, ${field('hash')}, ?4, ?5, ${field('publishedAt')}, ${field('updatedAt')}
           FROM json_each(?3) j JOIN watchlist_builds b ON b.id = ${field('buildId')} AND b.watchlist_id = ?1
             AND (${field('isKept')} = 1 OR b.revision = ${field('revision')})
           WHERE ${mine}
           ON CONFLICT (watchlist_id, build_id) DO UPDATE SET
             position = excluded.position, title = excluded.title, description = excluded.description,
             build_json = excluded.build_json, source_revision = excluded.source_revision,
             snapshot_id = excluded.snapshot_id, last_status = excluded.last_status,
             last_violation_count = excluded.last_violation_count,
             last_violations_json = excluded.last_violations_json,
             last_violations_hash = excluded.last_violations_hash,
             last_checked_version_key = excluded.last_checked_version_key,
             last_checked_at = excluded.last_checked_at, updated_at = excluded.updated_at`,
        )
        .bind(list.id, writeId, JSON.stringify(chunk), target.key, now),
    ),
    // Setting the address to NULL violates its constraint, which rolls everything back unless every
    // sheet is there as it was reviewed.
    db
      .prepare(
        `UPDATE watch_galleries SET public_id = CASE WHEN
             (SELECT COUNT(*) FROM watch_gallery_sheets WHERE watchlist_id = ?1
                AND snapshot_id IN (SELECT value FROM json_each(?3))) = ?4 THEN public_id END
         WHERE watchlist_id = ?1 AND write_id = ?2`,
      )
      .bind(list.id, writeId, JSON.stringify(written.map(({ snapshotId }) => snapshotId)), written.length),
    auditStatement(
      db,
      {
        actorUserId: user.id,
        action: 'watchlist.gallery.publish',
        targetType: 'watchlist',
        targetId: list.id,
        metadata: { sheets: next.length },
        now,
      },
      { sql: 'SELECT 1 FROM watch_galleries WHERE watchlist_id = ?8 AND write_id = ?9', params: [list.id, writeId] },
    ),
  ];
  let results;
  try {
    results = await db.batch(statements);
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (/NOT NULL constraint failed: watch_galleries\.public_id/i.test(message)) throw galleryChanged();
    if (/FOREIGN KEY constraint failed/i.test(message)) throw notFound('Watchlist');
    throw error;
  }
  // Somebody else published first, or a moderator hid the gallery.
  if (results[0]!.results.length === 0) throw galleryChanged();

  // A version that went live meanwhile was checked without these sheets.
  const current = await findTarget(c, list);
  if (!current.available || current.key !== target.key) {
    await evaluateWatchlist(c, list.id).catch((error: unknown) =>
      console.error('Build Watch check after a publication failed', list.id, error),
    );
  }
}

/** Closes the gallery. Its address and sheets stay, so that it can be opened again. */
export async function withdrawGallery(c: ServiceContext, watchlistId: string, user: Pick<UserRow, 'id'>): Promise<void> {
  const db = c.env.DB;
  const writeId = crypto.randomUUID();
  const now = c.var.deps.now();
  await db.batch([
    db
      .prepare(
        `UPDATE watch_galleries SET is_published = 0, revision = revision + 1, write_id = ?2, updated_at = ?3
         WHERE watchlist_id = ?1 AND is_published = 1`,
      )
      .bind(watchlistId, writeId, now),
    auditStatement(
      db,
      { actorUserId: user.id, action: 'watchlist.gallery.withdraw', targetType: 'watchlist', targetId: watchlistId, now },
      { sql: 'SELECT 1 FROM watch_galleries WHERE watchlist_id = ?8 AND write_id = ?9', params: [watchlistId, writeId] },
    ),
  ]);
  if (!(await findGallery(db, watchlistId))) throw notFound('Gallery');
}
