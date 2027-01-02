import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';
import { type BuildLoadout, isPublisherName, type KillerBuildSlot, PUBLISHER_NAME_MAX, type SurvivorBuildSlot } from '@rbd/core';
import { z } from 'zod';
import { autoPublishJson, findGalleryWithEnabler } from './auto-publish.js';
import { randomToken } from './crypto.js';
import { auditStatement } from './db.js';
import { ApiError, notFound } from './http.js';
import type { OrgRow, ServiceContext, UserRow, WatchGalleryRow, WatchGallerySheetRow, WatchlistRow } from './types.js';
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
 * A gallery holds copies of builds. `publishGallery` makes and changes them, so an edit or a sync
 * publishes nothing, unless a manager turned on auto-publish (`auto-publish.ts`). `evaluateWatchlist` checks the copies whenever the rules change, on their
 * own. `publicGallery` is the only way out to visitors: it names every field it lets through.
 */

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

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
 * Everything about the publisher is optional: a gallery may be anonymous. What may be set depends on who
 * owns the watchlist, see `restrictSettings`. Unknown fields are dropped, so that settings with one that
 * no longer exists, such as `defaultGroup`, can still be published.
 */
export const gallerySettingsSchema = z.object({
  /** As long as the name of an organization can be. */
  teamName: optionalText(100),
  /** Nobody can show a logo any more. The key stays for those who read or send it. */
  logo: z.null('Logos are no longer supported').default(null),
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
// Who may show what
// ---------------------------------------------------------------------------

/** The reviewed organization that owns the watchlist, or `null` for a person, also one who has a team. */
type Publisher = { name: string } | null;

/** As it was stored, perhaps before the rules below. */
type StoredSettings = Omit<GallerySettings, 'logo'> & { logo?: string | null };

/**
 * The settings without what this publisher may not show. A person can give a short name, which nobody
 * has verified. A reviewed organization can add texts and links, but no name other than its registered
 * one. A gallery that was anonymous or had another name does not get that name by itself.
 *
 * If an organization is ever renamed, its galleries under the old name become anonymous as well, until a
 * manager turns the new name on and publishes. That is on purpose: nobody agreed to publish the new one.
 */
function restrictSettings(stored: StoredSettings, publisher: Publisher): GallerySettings {
  const { teamName, introduction, websiteUrl, discordUrl, showPlayerNames, showDates, violationDisplay } = stored;
  const isNameAllowed = teamName !== null && (publisher ? teamName === publisher.name : isPublisherName(teamName));
  return {
    teamName: isNameAllowed ? teamName : null,
    logo: null,
    introduction: publisher && introduction,
    websiteUrl: publisher && websiteUrl,
    discordUrl: publisher && discordUrl,
    showPlayerNames,
    showDates,
    violationDisplay,
  };
}

const restrictDescription = (description: string | null, publisher: Publisher): string | null => publisher && description;

const PROFILE_FIELDS = ['teamName', 'logo', 'introduction', 'websiteUrl', 'discordUrl'] as const;
type WithheldField = (typeof PROFILE_FIELDS)[number] | 'description';

/** What is there, but may not be shown. */
function withheldFields(
  settings: StoredSettings,
  sheets: ReadonlyArray<{ description: string | null }>,
  publisher: Publisher,
): WithheldField[] {
  const allowed = restrictSettings(settings, publisher);
  return [
    ...PROFILE_FIELDS.filter((field) => (settings[field] ?? null) !== allowed[field]),
    ...(sheets.some(({ description }) => description !== restrictDescription(description, publisher))
      ? (['description'] as const)
      : []),
  ];
}

/** Refuses instead of leaving something out silently, so that a script learns about it as well. */
function requireAllowed({ settings, sheets }: GalleryContent, publisher: Publisher): void {
  const fields = withheldFields(settings, sheets, publisher);
  if (fields.length === 0) return;
  throw new ApiError(
    400,
    'gallery_field_not_allowed',
    publisher
      ? 'An organization can only be named as it is registered'
      : `A personal gallery can only have a visible publisher name of one line, up to ${PUBLISHER_NAME_MAX} characters, without links`,
    { fields },
  );
}

async function findPublisher(db: D1Database, { org_id }: Pick<WatchlistRow, 'org_id'>): Promise<Publisher> {
  if (org_id === null) return null;
  const org = await db.prepare('SELECT name FROM organizations WHERE id = ?').bind(org_id).first<{ name: string }>();
  if (!org) throw notFound('Organization');
  return org;
}

/** How far the name can be trusted. An anonymous gallery does not tell whether an organization is behind it. */
const publisherType = ({ teamName }: GallerySettings, publisher: Publisher) =>
  teamName === null ? ('anonymous' as const) : publisher ? ('organization' as const) : ('unverified' as const);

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

const settingsOf = (row: Pick<WatchGalleryRow, 'settings_json'>) => JSON.parse(row.settings_json) as StoredSettings;

export const galleryPath = (publicId: string): string => `/gallery/${publicId}`;

/** The watchlist behind a gallery's address, whatever the gallery's state. Only for those who may manage it. */
export const findGalleryWatchlist = (db: D1Database, publicId: string): Promise<WatchlistRow | null> =>
  db
    .prepare('SELECT w.* FROM watchlists w JOIN watch_galleries g ON g.watchlist_id = w.id WHERE g.public_id = ?')
    .bind(publicId)
    .first<WatchlistRow>();

/** For the people of the watchlist: what visitors may see of it, whatever else is still stored. */
export async function galleryJson(
  db: D1Database,
  list: Pick<WatchlistRow, 'id' | 'org_id'>,
  context: { org: OrgRow | null; isTargetAvailable: boolean; canAutoPublish: boolean; now: number },
) {
  const row = await findGalleryWithEnabler(db, list.id);
  if (!row) return null;
  const [sheets, publisher] = await Promise.all([listSheets(db, list.id), findPublisher(db, list)]);
  const stored = settingsOf(row);
  const settings = restrictSettings(stored, publisher);
  return {
    id: row.public_id,
    path: galleryPath(row.public_id),
    revision: row.revision,
    epoch: row.epoch,
    autoPublish: autoPublishJson(row, { ...context, isEnablerManager: row.is_enabler_manager === 1 }),
    /** Whether what this person saves is published by it. */
    canAutoPublish: context.canAutoPublish,
    isPublished: row.is_published === 1,
    /** Since the last publication, because their builds were deleted. */
    endedSheets: row.ended_sheets,
    isHiddenByModerator: row.moderation_status === 'hidden',
    moderationReason: row.moderation_reason,
    settings,
    publisherType: publisherType(settings, publisher),
    /** Published before it was ruled out. It stays stored until the next publication, but nobody sees it. */
    withheld: withheldFields(stored, sheets, publisher),
    publishedAt: row.published_at,
    updatedAt: row.updated_at,
    sheets: sheets.map((sheet) => ({
      buildId: sheet.build_id,
      title: sheet.title,
      description: restrictDescription(sheet.description, publisher),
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
function publicBuild(build: BuildLoadout, showPlayerNames: boolean): BuildLoadout {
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
  }
}

/** The answer to a visitor, and the publisher's preview of it. */
function publicGallery(
  gallery: { id: string | null; settings: StoredSettings; updatedAt: number },
  publisher: Publisher,
  target: AvailableTarget,
  rows: PublicSheetSource[],
) {
  // Here and not only when it is published: earlier galleries have to follow the rules as well.
  const settings = restrictSettings(gallery.settings, publisher);
  const sheets = rows.flatMap((row) => {
    const build = publicBuild(JSON.parse(row.build_json) as BuildLoadout, settings.showPlayerNames);
    // A result of an earlier version says nothing about this one.
    const status = row.last_checked_version_key === target.key ? row.last_status : ('checking' as const);
    if (settings.violationDisplay === 'hide' && status !== 'valid') return [];
    return [
      {
        id: row.public_id,
        title: row.title,
        description: restrictDescription(row.description, publisher),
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
      publisherType: publisherType(settings, publisher),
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
      `SELECT g.*, w.org_id, o.name AS org_name, w.target_type, w.ruleset_id, w.ephemeral_ruleset_id FROM watch_galleries g
       JOIN watchlists w ON w.id = g.watchlist_id
       LEFT JOIN users u ON u.id = w.owner_user_id LEFT JOIN organizations o ON o.id = w.org_id
       WHERE g.public_id = ? AND g.is_published = 1 AND g.moderation_status = 'active'
         AND u.suspended_at IS NULL AND o.suspended_at IS NULL`,
    )
    .bind(publicId)
    .first<
      WatchGalleryRow &
        Pick<WatchlistRow, 'org_id' | 'target_type' | 'ruleset_id' | 'ephemeral_ruleset_id'> & { org_name: string | null }
    >();
  if (!row || row.target_type !== 'ruleset') return null;
  const target = await findTarget(c, row);
  if (!target.available) return null;
  return publicGallery(
    { id: row.public_id, settings: settingsOf(row), updatedAt: row.updated_at },
    row.org_id === null ? null : { name: row.org_name! },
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
  content: GalleryContent,
): Promise<{ target: AvailableTarget; publisher: Publisher; published: WatchGallerySheetRow[]; next: NextSheet[] }> {
  if (list.target_type !== 'ruleset') {
    throw new ApiError(409, 'gallery_unsupported', 'Builds for a temporary event cannot be published');
  }
  const target = await loadTarget(c, list);
  if (!target.available) {
    throw new ApiError(409, 'target_unavailable', 'The ruleset is not available', { reason: target.reason });
  }
  const db = c.env.DB;
  const now = c.var.deps.now();
  const publisher = await findPublisher(db, list);
  requireAllowed(content, publisher);
  const builds = new Map((await listBuilds(db, list.id)).map((row) => [row.id, row]));
  const publishedRows = await listSheets(db, list.id);
  const published = new Map(publishedRows.map((row) => [row.build_id, row]));
  const next: NextSheet[] = [];
  for (const { buildId, revision, description } of content.sheets) {
    const build = builds.get(buildId);
    const before = published.get(buildId);
    const source =
      build?.revision === revision ? build : build && before?.source_revision === revision ? before : undefined;
    if (!source) throw galleryChanged();
    const loadout = JSON.parse(source.build_json) as BuildLoadout;
    const isSame =
      before !== undefined &&
      before.title === source.title &&
      before.build_json === source.build_json &&
      restrictDescription(before.description, publisher) === description;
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
  return { target, publisher, published: publishedRows, next };
}

/** Names a sheet in a list of changes. Killer and side are those that it is found under. */
interface SheetRef {
  /** As in the preview, which lacks sheets that are hidden now. */
  id: string;
  title: string;
  kind: 'killer' | 'survivor';
  /** Who is played or faced. `null` for common rules only. */
  killer: string | null;
}
interface SheetContent {
  title: string;
  description: string | null;
  build: BuildLoadout;
}
const SETTING_FIELDS = [
  'teamName',
  'introduction',
  'websiteUrl',
  'discordUrl',
  'showPlayerNames',
  'showDates',
  'violationDisplay',
] as const satisfies ReadonlyArray<keyof GallerySettings>;

/** What a publication changes for visitors, who see nothing yet unless it is an `update`. */
export interface GalleryChanges {
  /** `republish` opens a gallery that was withdrawn. */
  mode: 'first' | 'republish' | 'update';
  added: SheetRef[];
  updated: Array<SheetRef & { before: SheetContent; after: SheetContent }>;
  removed: SheetRef[];
  unchangedCount: number;
  settings: Array<{
    field: (typeof SETTING_FIELDS)[number];
    before: string | boolean | null;
    after: string | boolean | null;
    /** Only where `showPlayerNames` is turned on: the names that become public. */
    playerNames?: string[];
  }>;
  /** The ruleset is unlisted, which the gallery has not revealed yet. */
  newlyUnlisted: boolean;
}

const playersOf = (build: BuildLoadout): Array<{ playerLabel?: string }> =>
  build.mode === 'solo_killer' ? [build.killer] : build.mode === 'solo_survivor' ? [build.survivor] : build.survivors;

function sheetRef({ public_id, title, build_json }: Pick<WatchGallerySheetRow, 'public_id' | 'title' | 'build_json'>): SheetRef {
  const build = JSON.parse(build_json) as BuildLoadout;
  return build.mode === 'solo_killer'
    ? { id: public_id, title, kind: 'killer', killer: build.killer.killerSlug || null }
    : { id: public_id, title, kind: 'survivor', killer: build.againstKillerSlug || null };
}

function describeChanges(
  existing: WatchGalleryRow | null,
  settings: GallerySettings,
  { target, publisher, published, next }: Awaited<ReturnType<typeof prepareSheets>>,
): GalleryChanges {
  const isUnlisted = !target.owner!.isListed;
  if (existing?.is_published !== 1) {
    return {
      mode: existing ? 'republish' : 'first',
      added: next.map(sheetRef),
      updated: [],
      removed: [],
      unchangedCount: 0,
      settings: [],
      newlyUnlisted: isUnlisted,
    };
  }
  const [before, after] = [restrictSettings(settingsOf(existing), publisher), restrictSettings(settings, publisher)];
  // Turning names on or off is one change of the settings, and not one of every sheet.
  const comparesNames = before.showPlayerNames && after.showPlayerNames;
  const contentOf = (row: Pick<WatchGallerySheetRow, 'title' | 'description' | 'build_json'>): SheetContent => ({
    title: row.title,
    description: restrictDescription(row.description, publisher),
    build: publicBuild(JSON.parse(row.build_json) as BuildLoadout, comparesNames),
  });
  const old = new Map(published.map((row) => [row.build_id, row]));
  const kept = new Set(next.map(({ build_id }) => build_id));
  const added: GalleryChanges['added'] = [];
  const updated: GalleryChanges['updated'] = [];
  for (const sheet of next) {
    const copy = old.get(sheet.build_id);
    if (!copy) {
      added.push(sheetRef(sheet));
      continue;
    }
    const [was, is] = [contentOf(copy), contentOf(sheet)];
    if (JSON.stringify(was) !== JSON.stringify(is)) updated.push({ ...sheetRef(sheet), before: was, after: is });
  }
  const playerNames = () => [
    ...new Set(next.flatMap(({ build_json }) => playersOf(JSON.parse(build_json) as BuildLoadout).flatMap(({ playerLabel }) => playerLabel || []))),
  ];
  return {
    mode: 'update',
    added,
    updated,
    removed: published.filter(({ build_id }) => !kept.has(build_id)).map(sheetRef),
    unchangedCount: next.length - added.length - updated.length,
    settings: SETTING_FIELDS.filter((field) => before[field] !== after[field]).map((field) => ({
      field,
      before: before[field],
      after: after[field],
      ...(field === 'showPlayerNames' && after.showPlayerNames && { playerNames: playerNames() }),
    })),
    newlyUnlisted: isUnlisted && existing.published_unlisted !== 1,
  };
}

/** Exactly what visitors would get and what that changes, without storing anything. */
export async function previewGallery(
  c: ServiceContext,
  list: WatchlistRow,
  content: GalleryContent,
): Promise<{ preview: PublicGallery; hiddenSheets: number; changes: GalleryChanges }> {
  const prepared = await prepareSheets(c, list, content);
  const existing = await findGallery(c.env.DB, list.id);
  const preview = publicGallery(
    { id: existing?.public_id ?? null, settings: content.settings, updatedAt: c.var.deps.now() },
    prepared.publisher,
    prepared.target,
    prepared.next,
  );
  return {
    preview,
    hiddenSheets: prepared.next.length - preview.sheets.length,
    changes: describeChanges(existing, content.settings, prepared),
  };
}

/** Replaces the gallery's settings and sheets in one transaction, and opens it. */
export async function publishGallery(
  c: ServiceContext,
  list: WatchlistRow,
  { expectedRevision, ...content }: z.output<typeof publishGallerySchema>,
  user: Pick<UserRow, 'id'>,
): Promise<void> {
  const db = c.env.DB;
  const now = c.var.deps.now();
  const existing = await findGallery(db, list.id);
  if (existing?.moderation_status === 'hidden') {
    throw new ApiError(403, 'gallery_hidden', 'A moderator has hidden this gallery');
  }
  if ((existing?.revision ?? 0) !== expectedRevision) throw galleryChanged();
  const { target, next } = await prepareSheets(c, list, content);

  const writeId = crypto.randomUUID();
  const mine = 'EXISTS (SELECT 1 FROM watch_galleries WHERE watchlist_id = ?1 AND write_id = ?2)';
  const settingsJson = JSON.stringify(content.settings);
  const isUnlisted = Number(!target.owner!.isListed);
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
            `UPDATE watch_galleries SET settings_json = ?3, write_id = ?2, revision = revision + 1, epoch = epoch + 1, is_published = 1,
               ended_sheets = 0, published_unlisted = ?6,
               published_at = CASE is_published WHEN 1 THEN published_at ELSE ?4 END, updated_at = ?4
             WHERE watchlist_id = ?1 AND revision = ?5 AND moderation_status = 'active' RETURNING revision`,
          )
          .bind(list.id, writeId, settingsJson, now, expectedRevision, isUnlisted)
      : db
          .prepare(
            `INSERT INTO watch_galleries (watchlist_id, write_id, settings_json, published_at, updated_at, public_id, published_unlisted)
             VALUES (?1, ?2, ?3, ?4, ?4, ?5, ?6) ON CONFLICT (watchlist_id) DO NOTHING RETURNING revision`,
          )
          .bind(list.id, writeId, settingsJson, now, randomToken(16), isUnlisted),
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
        `UPDATE watch_galleries SET is_published = 0, revision = revision + 1, epoch = epoch + 1, write_id = ?2, updated_at = ?3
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

/**
 * Turns auto-publish on or off. Drafts do not depend on it, so neither the revision nor the epoch changes.
 * Off always works. On needs a public gallery, and makes this manager the one it depends on.
 */
export async function setAutoPublish(
  c: ServiceContext,
  watchlistId: string,
  enabled: boolean,
  user: Pick<UserRow, 'id'>,
): Promise<void> {
  const db = c.env.DB;
  const isPublic = "is_published = 1 AND moderation_status = 'active'";
  const changes = enabled
    ? `auto_publish = 1, auto_publish_enabled_by = ?2 WHERE watchlist_id = ?1 AND ${isPublic}`
    : 'auto_publish = 0, auto_publish_enabled_by = NULL WHERE watchlist_id = ?1';
  const isSet = enabled ? `auto_publish = 1 AND auto_publish_enabled_by = ?9 AND ${isPublic}` : 'auto_publish = 0';
  const [written] = await db.batch([
    db.prepare(`UPDATE watch_galleries SET ${changes} RETURNING watchlist_id`).bind(watchlistId, ...(enabled ? [user.id] : [])),
    auditStatement(
      db,
      {
        actorUserId: user.id,
        action: 'watchlist.gallery.auto_publish_setting',
        targetType: 'watchlist',
        targetId: watchlistId,
        metadata: { enabled },
        now: c.var.deps.now(),
      },
      { sql: `SELECT 1 FROM watch_galleries WHERE watchlist_id = ?8 AND ${isSet}`, params: [watchlistId, ...(enabled ? [user.id] : [])] },
    ),
  ]);
  if (written!.results.length > 0) return;
  const gallery = await findGallery(db, watchlistId);
  if (!gallery && !enabled) throw notFound('Gallery');
  if (gallery?.moderation_status === 'hidden') {
    throw new ApiError(403, 'gallery_hidden', 'A moderator has hidden this gallery');
  }
  throw new ApiError(409, 'gallery_not_published', 'Publish the gallery first; the first publication takes a preview');
}
