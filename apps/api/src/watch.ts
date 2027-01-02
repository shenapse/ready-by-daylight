import type { D1Database, D1PreparedStatement, D1Result } from '@cloudflare/workers-types';
import type { LocalizedText } from '@rbd/catalog';
import { type BuildLoadout, type PublicRulesetProjection, validateBuild } from '@rbd/core';
import { z } from 'zod';
import {
  auditAutoPublish,
  type AutoPublishIntent,
  type AutoPublishPause,
  autoPublishPause,
  type AutoPublishResult,
  type AutoPublishSkip,
  findGalleryWithEnabler,
  findOwnerOrg,
  findSheets,
  insertSheets,
  type SheetUpdate,
  touchGallery,
  updateSheets,
} from './auto-publish.js';
import { randomToken, sha256Hex } from './crypto.js';
import { effectiveVisibility, ephemeralEffectiveStatus, isUniqueViolation, rulesetEffectiveStatus } from './db.js';
import { effectiveEphemeralVisibility, loadEphemeralCompiled, projectEphemeral } from './ephemeral.js';
import { ApiError, notFound } from './http.js';
import { loadCompiled, projectVersion } from './rulesets.js';
import { readCurrent } from './stored-reads.js';
import type {
  EphemeralRulesetRow,
  QueueMessage,
  RulesetRow,
  ServiceContext,
  VersionRow,
  WatchBuildStatus,
  WatchEvaluateMessage,
  WatchGallerySheetRow,
  WatchlistBuildRow,
  WatchlistRow,
  WatchTargetType,
} from './types.js';
import { type EndedSheet, type NotifiedBuild, notify, type WatchNotification, type WatchViolation } from './watch-webhooks.js';

/**
 * Build Watch: checks stored builds again whenever their ruleset or temporary event changes.
 *
 * Every publication, hotfix, settings change and moderation decision calls `watchTargetChanged`, which
 * queues a check of the watchlists of that target. The hourly cron (`sweepWatchlists`) catches lost
 * messages and changes that no request makes, such as an event that ended.
 *
 * Builds are checked only against the public projection, and provenance is dropped, so neither the
 * stored results nor the notifications can reveal private groups.
 */

/** `editors`: people who joined by an invite link. An organization's own members need no such seat. */
export const WATCH_LIMITS = {
  personal: { watchlists: 10, builds: 50, totalBuilds: 200, webhooks: 2, members: 12, editors: 11, tokens: 5 },
  org: { watchlists: 30, builds: 300, totalBuilds: null, webhooks: 5, members: null, editors: 20, tokens: 10 },
} as const;

export const limitsOf = (list: Pick<WatchlistRow, 'org_id'>) =>
  list.org_id === null ? WATCH_LIMITS.personal : WATCH_LIMITS.org;

/** History entries kept for each build, and for each watchlist including deleted builds. */
export const HISTORY_PER_BUILD = 20;
const HISTORY_PER_WATCHLIST = WATCH_LIMITS.org.builds * HISTORY_PER_BUILD;
/** Violations stored for each build. The count and the comparison cover all of them. */
const MAX_STORED_VIOLATIONS = 50;
/** Builds in one statement's JSON parameter, well below D1's 2 MB limit. */
const CHUNK = 40;
const MAX_ATTEMPTS = 4;
/** Queues accept up to 100 messages per call. */
const QUEUE_CHUNK = 100;
const SWEEP_BATCH = 500;

// ---------------------------------------------------------------------------
// Builds
// ---------------------------------------------------------------------------

const slugSchema = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/, 'Expected a catalog slug');
const slotsSchema = (max: number) => z.array(slugSchema.nullable()).max(max);
const playerLabelSchema = z.string().max(40).optional();
const killerSlotSchema = z.object({
  killerSlug: slugSchema,
  perks: slotsSchema(4),
  addons: slotsSchema(2),
  offering: slugSchema.nullable().optional(),
  playerLabel: playerLabelSchema,
});
const survivorSlotSchema = z.object({
  perks: slotsSchema(4),
  item: slugSchema.nullable().optional(),
  addons: slotsSchema(2),
  offering: slugSchema.nullable().optional(),
  playerLabel: playerLabelSchema,
});
const survivorsSchema = z.array(survivorSlotSchema).min(1).max(4);

/** The shape of a build. Whether its content exists and is legal is for `validateBuild` to say. */
export const buildLoadoutSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('solo_killer'), killer: killerSlotSchema }),
  z.object({
    mode: z.literal('solo_survivor'),
    againstKillerSlug: slugSchema.nullable().optional(),
    survivor: survivorSlotSchema,
  }),
  z.object({
    mode: z.literal('survivor_squad'),
    againstKillerSlug: slugSchema.nullable().optional(),
    survivors: survivorsSchema,
  }),
]);

export interface CheckResult {
  status: WatchBuildStatus;
  count: number;
  /** JSON of `WatchViolation[]`, or `null` when there are none. */
  violations: string | null;
  hash: string | null;
}

const UNCHECKED: CheckResult = { status: 'unchecked', count: 0, violations: null, hash: null };

export async function checkBuild(build: BuildLoadout, ruleset: PublicRulesetProjection): Promise<CheckResult> {
  const { violations } = validateBuild(build, ruleset);
  if (violations.length === 0) return { status: 'valid', count: 0, violations: null, hash: null };
  const stored = violations
    .slice(0, MAX_STORED_VIOLATIONS)
    .map(({ provenance: _, ...violation }): WatchViolation => violation);
  // What is wrong and where, not how it is worded: a renamed perk is not another violation.
  const identities = violations
    .map(({ code, slotRef, entitySlugs, i18nParams }) =>
      JSON.stringify([
        code,
        slotRef.role,
        slotRef.survivorIndex ?? null,
        slotRef.slotType,
        slotRef.slotIndex ?? null,
        entitySlugs,
        i18nParams.limit ?? null,
      ]),
    )
    .sort();
  return {
    status: 'invalid',
    count: violations.length,
    violations: JSON.stringify(stored),
    hash: await sha256Hex(identities.join('\n')),
  };
}

export const storedViolations = (json: string | null): WatchViolation[] =>
  json === null ? [] : (JSON.parse(json) as WatchViolation[]);

// ---------------------------------------------------------------------------
// Targets
// ---------------------------------------------------------------------------

export type TargetUnavailableReason =
  | 'target_deleted'
  | 'target_hidden'
  | 'target_archived'
  | 'target_ended'
  | 'org_suspended'
  | 'not_published';

export interface AvailableTarget {
  available: true;
  type: WatchTargetType;
  id: string;
  name: LocalizedText;
  path: string;
  /** Identifies the live version; the same as `currentKeySql`. */
  key: string;
  label: string;
  /** Who the rules belong to, and whether the site lists them. Null for events. */
  owner: { orgName: string; isListed: boolean } | null;
  load: () => Promise<PublicRulesetProjection>;
}
export type WatchTarget = AvailableTarget | { available: false; reason: TargetUnavailableReason };
export type LoadedTarget =
  | (AvailableTarget & { ruleset: PublicRulesetProjection })
  | { available: false; reason: TargetUnavailableReason };

type TargetRef = Pick<WatchlistRow, 'target_type' | 'ruleset_id' | 'ephemeral_ruleset_id'>;

/**
 * SQL for the version key of watchlist `w`'s target as the public sees it now, or NULL while it is not
 * available. It must agree with `findTarget`.
 */
const currentKeySql = (now: number) => `(CASE w.target_type
  WHEN 'ruleset' THEN (
    SELECT v.id FROM rulesets r
    JOIN organizations o ON o.id = r.org_id
    JOIN ruleset_versions v ON v.ruleset_id = r.id AND v.hidden_at IS NULL
    WHERE r.id = w.ruleset_id AND r.moderation_status != 'hidden' AND o.suspended_at IS NULL
      AND r.archived_at IS NULL
      AND NOT (r.lifecycle_mode = 'event' AND r.ends_at IS NOT NULL AND r.ends_at <= ${Math.trunc(now)})
    ORDER BY v.version_number DESC LIMIT 1)
  ELSE (
    SELECT e.id || ':rev-' || e.revision FROM ephemeral_rulesets e
    WHERE e.id = w.ephemeral_ruleset_id AND e.moderation_status = 'active' AND e.archived_at IS NULL
      AND e.ends_at > ${Math.trunc(now)})
END)`;

/** The live, public version of a target. Unlisted rulesets count as public, as they do on the site. */
export async function findTarget(c: ServiceContext, ref: TargetRef): Promise<WatchTarget> {
  const { DB: db, STORAGE: storage } = c.env;
  const now = c.var.deps.now();
  const unavailable = (reason: TargetUnavailableReason) => ({ available: false as const, reason });

  if (ref.target_type === 'ephemeral_ruleset') {
    const event =
      ref.ephemeral_ruleset_id === null
        ? null
        : await db
            .prepare('SELECT * FROM ephemeral_rulesets WHERE id = ?')
            .bind(ref.ephemeral_ruleset_id)
            .first<EphemeralRulesetRow>();
    if (!event) return unavailable('target_deleted');
    if (event.moderation_status === 'hidden') return unavailable('target_hidden');
    if (event.archived_at !== null) return unavailable('target_archived');
    if (ephemeralEffectiveStatus(event, now) !== 'active') return unavailable('target_ended');
    return {
      available: true,
      type: 'ephemeral_ruleset',
      id: event.id,
      name: JSON.parse(event.name_json) as LocalizedText,
      path: `/e/${event.id}`,
      key: `${event.id}:rev-${event.revision}`,
      label: `rev-${event.revision}`,
      owner: null,
      load: async () => projectEphemeral(await loadEphemeralCompiled(storage, event), effectiveEphemeralVisibility(event)),
    };
  }

  const ruleset =
    ref.ruleset_id === null
      ? null
      : await db
          .prepare(
            `SELECT r.*, o.slug AS org_slug, o.name AS org_name, o.suspended_at AS org_suspended_at
             FROM rulesets r JOIN organizations o ON o.id = r.org_id WHERE r.id = ?`,
          )
          .bind(ref.ruleset_id)
          .first<RulesetRow & { org_slug: string; org_name: string; org_suspended_at: number | null }>();
  if (!ruleset) return unavailable('target_deleted');
  if (ruleset.org_suspended_at !== null) return unavailable('org_suspended');
  if (ruleset.moderation_status === 'hidden') return unavailable('target_hidden');
  if (ruleset.archived_at !== null) return unavailable('target_archived');
  if (rulesetEffectiveStatus(ruleset, now) !== 'active') return unavailable('target_ended');
  const version = await db
    .prepare(
      `SELECT * FROM ruleset_versions WHERE ruleset_id = ? AND hidden_at IS NULL
       ORDER BY version_number DESC LIMIT 1`,
    )
    .bind(ruleset.id)
    .first<VersionRow>();
  if (!version) return unavailable('not_published');
  return {
    available: true,
    type: 'ruleset',
    id: ruleset.id,
    name: JSON.parse(ruleset.name_json) as LocalizedText,
    path: `/rules/${ruleset.org_slug}/${ruleset.slug}`,
    key: version.id,
    label: version.version_tag,
    owner: { orgName: ruleset.org_name, isListed: ruleset.is_listed === 1 && ruleset.moderation_status === 'active' },
    load: async () =>
      projectVersion(await loadCompiled(storage, version), version, effectiveVisibility(ruleset)).projection,
  };
}

/** Finds a target and loads its public projection, both of the same version. */
export const loadTarget = (c: ServiceContext, ref: TargetRef): Promise<LoadedTarget> =>
  readCurrent<WatchTarget, LoadedTarget>(
    () => findTarget(c, ref),
    (target) => (target.available ? target.key : null),
    async (target) => (target.available ? { ...target, ruleset: await target.load() } : target),
  );

/** What people call the version behind a stored key. */
export async function versionLabel(db: D1Database, type: WatchTargetType, key: string | null): Promise<string | null> {
  if (key === null) return null;
  if (type === 'ephemeral_ruleset') return key.slice(key.lastIndexOf(':') + 1);
  return db.prepare('SELECT version_tag FROM ruleset_versions WHERE id = ?').bind(key).first<string>('version_tag');
}

// ---------------------------------------------------------------------------
// Writing builds
// ---------------------------------------------------------------------------

export interface BuildInput {
  title: string;
  build: BuildLoadout;
  externalId: string | null;
  externalUrl: string | null;
  note: string | null;
}

export interface BuildChanges {
  creates?: BuildInput[];
  updates?: Array<{ row: WatchlistBuildRow; next: BuildInput }>;
  deletes?: WatchlistBuildRow[];
}

/** Who made a change: a person, or an API token by its name. */
export type BuildActor = { userId: string } | { label: string };

export interface BuildChangeResult {
  created: WatchlistBuildRow[];
  updated: WatchlistBuildRow[];
  deleted: number;
  /** What left the published gallery with the deleted builds. */
  endedSheets: EndedSheet[];
  /** Updates and deletions left out because the build changed meanwhile. */
  conflicts: number;
  /** What auto-publish did with the new and updated builds. */
  gallery: AutoPublishResult;
}

export const chunks = <T>(items: T[]): T[][] =>
  Array.from({ length: Math.ceil(items.length / CHUNK) }, (_, i) => items.slice(i * CHUNK, (i + 1) * CHUNK));

/** A property of the JSON objects in `json_each(…) j`. */
export const field = (name: string) => `j.value ->> '${name}'`;
const EDITED = ['title', 'build', 'externalId', 'externalUrl', 'note'] as const;
const CHECKED = ['status', 'count', 'violations', 'hash', 'checkedKey', 'checkedAt'] as const;

/** No rule is about the names of players, so a build that differs only in them needs no new check. */
const loadoutJson = (buildJson: string): string =>
  JSON.stringify(JSON.parse(buildJson), (key, value: unknown) => (key === 'playerLabel' ? undefined : value));
const sameLoadout = (a: string, b: string): boolean => a === b || loadoutJson(a) === loadoutJson(b);

/**
 * Writes builds with their history in one transaction. New and changed builds are checked against the
 * live version first, and the result is what later versions are compared with: whoever saves a build
 * sees its violations at once, so only later changes are worth a notification. Changing only the title,
 * the note or the names of players keeps the previous result.
 *
 * If the gallery publishes by itself and `intent` allows it, the same transaction copies new builds and
 * edits of published ones. Whatever speaks against that only leaves the gallery as it is.
 */
export async function writeBuilds(
  c: ServiceContext,
  list: WatchlistRow,
  { creates = [], updates = [], deletes = [] }: BuildChanges,
  actor: BuildActor,
  intent: AutoPublishIntent = 'guest',
): Promise<BuildChangeResult> {
  const db = c.env.DB;
  const now = c.var.deps.now();
  const actorId = 'userId' in actor ? actor.userId : null;
  const actorLabel = 'label' in actor ? actor.label : null;

  const needsCheck = creates.length > 0 || updates.some(({ row, next }) => !sameLoadout(JSON.stringify(next.build), row.build_json));
  const target = needsCheck ? await loadTarget(c, list) : null;
  const check = async (build: BuildLoadout) => ({
    ...(target?.available ? await checkBuild(build, target.ruleset) : UNCHECKED),
    checkedKey: target?.available ? target.key : null,
    checkedAt: target?.available ? now : null,
  });

  const created = [];
  for (const { build, ...input } of creates) {
    created.push({ id: crypto.randomUUID(), revision: 1, ...input, build: JSON.stringify(build), ...(await check(build)) });
  }
  const updated = [];
  for (const { row, next } of updates) {
    const build = JSON.stringify(next.build);
    const result =
      sameLoadout(build, row.build_json)
        ? {
            status: row.last_status,
            count: row.last_violation_count,
            violations: row.last_violations_json,
            hash: row.last_violations_hash,
            checkedKey: row.last_checked_version_key,
            checkedAt: row.last_checked_at,
          }
        : await check(next.build);
    updated.push({ id: row.id, expected: row.revision, revision: row.revision + 1, ...next, build, ...result });
  }
  const deleted = deletes.map((row) => ({ id: row.id, expected: row.revision }));
  const plan = await planAutoPublish(c, list, { created, updated, isTargetAvailable: target?.available }, intent);

  const history = (action: 'created' | 'updated' | 'deleted', select: string) =>
    `INSERT INTO watchlist_build_history (id, watchlist_id, build_id, revision, action, title, build_json,
       actor_user_id, actor_label, created_at)
     SELECT lower(hex(randomblob(16))), ?1, ${field('id')}, ${select}, ?3, ?4, ?5
     FROM json_each(?2) j ${
       // Written before the build itself changes, and only if it is still the expected revision.
       action === 'created' ? '' : `JOIN watchlist_builds b ON b.id = ${field('id')} AND b.watchlist_id = ?1 AND b.revision = ${field('expected')}`
     }`;
  const statements: D1PreparedStatement[] = [];
  const rowsOf: Record<'created' | 'updated' | 'deleted' | 'ended' | 'sheetsAdded' | 'sheetsUpdated', number[]> = {
    created: [],
    updated: [],
    deleted: [],
    ended: [],
    sheetsAdded: [],
    sheetsUpdated: [],
  };
  const ending = `FROM json_each(?2) j
     JOIN watchlist_builds b ON b.id = ${field('id')} AND b.watchlist_id = ?1 AND b.revision = ${field('expected')}
     JOIN watch_gallery_sheets p ON p.build_id = b.id
     JOIN watch_galleries g ON g.watchlist_id = p.watchlist_id AND g.is_published = 1`;
  const push = (sql: string, params: unknown[], kind?: keyof typeof rowsOf) => {
    if (kind) rowsOf[kind].push(statements.length);
    statements.push(db.prepare(sql).bind(...params));
  };
  const pushSheets = (statement: D1PreparedStatement, kind: 'sheetsAdded' | 'sheetsUpdated') => {
    rowsOf[kind].push(statements.length);
    statements.push(statement);
  };
  const galleryWriteId = crypto.randomUUID();
  const publishes = plan.adds.length + plan.edits.length > 0;

  for (const chunk of chunks(deleted)) {
    const json = JSON.stringify(chunk);
    push(history('deleted', "b.revision + 1, 'deleted', b.title, b.build_json"), [list.id, json, actorId, actorLabel, now]);
    // Read and counted before the foreign key deletes them, in the same transaction: exactly the sheets
    // that end, whoever publishes or withdraws at the same time.
    push(
      `SELECT p.build_id AS id, p.title, b.external_id AS externalId, b.external_url AS externalUrl ${ending}
       ORDER BY p.position`,
      [list.id, json],
      'ended',
    );
    push(
      `UPDATE watch_galleries SET ended_sheets = ended_sheets + (SELECT COUNT(*) ${ending})
       WHERE watchlist_id = ?1 AND is_published = 1`,
      [list.id, json],
    );
    push(
      `DELETE FROM watchlist_builds WHERE watchlist_id = ?1 AND EXISTS (SELECT 1 FROM json_each(?2) j
         WHERE ${field('id')} = watchlist_builds.id AND ${field('expected')} = watchlist_builds.revision)
       RETURNING id`,
      [list.id, json],
      'deleted',
    );
  }
  if (publishes) {
    statements.push(touchGallery(db, list.id, galleryWriteId, now, plan.edits, plan.adds.length > 0));
    for (const chunk of chunks(plan.edits)) pushSheets(updateSheets(db, list.id, now, chunk), 'sheetsUpdated');
  }
  for (const chunk of chunks(updated)) {
    const json = JSON.stringify(chunk);
    push(history('updated', `${field('revision')}, 'updated', ${field('title')}, ${field('build')}`), [list.id, json, actorId, actorLabel, now]);
    push(
      `UPDATE watchlist_builds SET revision = ${field('revision')}, title = ${field('title')},
         build_json = ${field('build')}, external_id = ${field('externalId')},
         external_url = ${field('externalUrl')}, note = ${field('note')}, last_status = ${field('status')},
         last_violation_count = ${field('count')}, last_violations_json = ${field('violations')},
         last_violations_hash = ${field('hash')}, last_checked_version_key = ${field('checkedKey')},
         last_checked_at = ${field('checkedAt')},
         updated_by_user_id = ?3, updated_by_label = ?4, updated_at = ?5
       FROM json_each(?2) j
       WHERE watchlist_builds.id = ${field('id')} AND watchlist_builds.watchlist_id = ?1
         AND watchlist_builds.revision = ${field('expected')}
       RETURNING *`,
      [list.id, json, actorId, actorLabel, now],
      'updated',
    );
  }
  for (const chunk of chunks(created)) {
    const json = JSON.stringify(chunk);
    push(
      `INSERT INTO watchlist_builds (id, watchlist_id, revision, title, build_json, external_id, external_url,
         note, last_status, last_violation_count, last_violations_json, last_violations_hash,
         last_checked_version_key, last_checked_at, created_by_user_id, updated_by_user_id,
         updated_by_label, created_at, updated_at)
       SELECT ${field('id')}, ?1, ${field('revision')}, ${[...EDITED, ...CHECKED].map(field).join(', ')},
         ?3, ?3, ?4, ?5, ?5
       FROM json_each(?2) j WHERE 1 ORDER BY j.key RETURNING *`,
      [list.id, json, actorId, actorLabel, now],
      'created',
    );
    push(history('created', `${field('revision')}, 'created', ${field('title')}, ${field('build')}`), [list.id, json, actorId, actorLabel, now]);
  }
  if (publishes) {
    for (const chunk of chunks(plan.adds)) pushSheets(insertSheets(db, list.id, now, chunk), 'sheetsAdded');
    statements.push(
      auditAutoPublish(db, list.id, galleryWriteId, now, actorId, {
        added: plan.adds.length,
        updated: plan.edits.filter(({ isVisible }) => isVisible).length,
        ...(actorLabel !== null && { token: actorLabel }),
      }),
    );
  }
  if (updated.length > 0) {
    push(
      `DELETE FROM watchlist_build_history WHERE rowid IN (
         SELECT rowid FROM (
           SELECT rowid, ROW_NUMBER() OVER (PARTITION BY build_id ORDER BY revision DESC, rowid DESC) AS n
           FROM watchlist_build_history
           WHERE watchlist_id = ?1 AND build_id IN (SELECT value FROM json_each(?2))
         ) WHERE n > ${HISTORY_PER_BUILD})`,
      [list.id, JSON.stringify(updated.map(({ id }) => id))],
    );
  }
  push(
    `DELETE FROM watchlist_build_history WHERE watchlist_id = ?1 AND rowid NOT IN (
       SELECT rowid FROM watchlist_build_history WHERE watchlist_id = ?1
       ORDER BY created_at DESC, rowid DESC LIMIT ${HISTORY_PER_WATCHLIST})`,
    [list.id],
  );
  // Setting the name to NULL violates its constraint, which rolls back the whole transaction when the
  // new builds do not fit, however many requests add builds at once.
  const limits = limitsOf(list);
  const tooMany =
    `(SELECT COUNT(*) FROM watchlist_builds WHERE watchlist_id = ?1) > ${limits.builds}` +
    (limits.totalBuilds === null
      ? ''
      : ` OR (SELECT COUNT(*) FROM watchlist_builds b JOIN watchlists o ON o.id = b.watchlist_id
              WHERE o.owner_user_id = watchlists.owner_user_id) > ${limits.totalBuilds}`);
  push(
    created.length > 0
      ? `UPDATE watchlists SET updated_at = ?2, name = CASE WHEN ${tooMany} THEN NULL ELSE name END WHERE id = ?1`
      : 'UPDATE watchlists SET updated_at = ?2 WHERE id = ?1',
    [list.id, now],
  );

  let results: D1Result<unknown>[];
  try {
    results = await db.batch(statements);
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (/NOT NULL constraint failed: watchlists\.name/i.test(message)) {
      throw new ApiError(
        409,
        'build_limit_exceeded',
        `A watchlist can hold ${limits.builds} builds${limits.totalBuilds === null ? '' : `, and your personal watchlists ${limits.totalBuilds} together`}`,
        { maxBuilds: limits.builds, maxTotalBuilds: limits.totalBuilds },
      );
    }
    if (isUniqueViolation(error)) {
      throw new ApiError(409, 'external_id_exists', 'A build with this externalId is already in the watchlist');
    }
    if (/FOREIGN KEY constraint failed/i.test(message)) throw notFound('Watchlist');
    throw error;
  }
  const collect = <T = WatchlistBuildRow>(kind: keyof typeof rowsOf) =>
    rowsOf[kind].flatMap((index) => results[index]!.results as T[]);
  const changed = {
    created: collect('created'),
    updated: collect('updated'),
    deleted: collect('deleted').length,
    endedSheets: collect<EndedSheet>('ended'),
  };
  const idsOf = (kind: 'sheetsAdded' | 'sheetsUpdated') => new Set(collect<{ id: string }>(kind).map(({ id }) => id));
  return {
    ...changed,
    conflicts: updated.length + deleted.length - changed.updated.length - changed.deleted,
    gallery: await plan.outcome(changed, { added: idsOf('sheetsAdded'), updated: idsOf('sheetsUpdated') }),
  };
}

type WrittenBuild = { id: string; title: string; build: string; checkedKey: string | null } & CheckResult;

/** Decides which builds of a write go to the gallery, and afterwards says what became of them. */
async function planAutoPublish(
  c: ServiceContext,
  list: WatchlistRow,
  {
    created,
    updated,
    isTargetAvailable,
  }: {
    created: WrittenBuild[];
    updated: Array<WrittenBuild & { expected: number; revision: number; checkedAt: number | null }>;
    /** If the builds needed the rules. */
    isTargetAvailable: boolean | undefined;
  },
  intent: AutoPublishIntent,
) {
  const db = c.env.DB;
  const now = c.var.deps.now();
  const gallery = created.length + updated.length > 0 ? await findGalleryWithEnabler(db, list.id) : null;
  const sheets = new Map(
    gallery && updated.length > 0 ? (await findSheets(db, list.id, updated.map(({ id }) => id))).map((row) => [row.build_id, row]) : [],
  );
  const { showPlayerNames } = gallery ? (JSON.parse(gallery.settings_json) as { showPlayerNames: boolean }) : { showPlayerNames: false };
  const edits = updated.flatMap((build) => {
    const sheet = sheets.get(build.id);
    // Nobody misses an update in a gallery that is closed and does not publish by itself.
    if (!sheet || (gallery!.is_published !== 1 && gallery!.auto_publish !== 1)) return [];
    const keepsCheck = sameLoadout(build.build, sheet.build_json);
    const isVisible = build.title !== sheet.title || (showPlayerNames ? build.build !== sheet.build_json : !keepsCheck);
    const { id, expected, revision, title, build: json, status, count, violations, hash, checkedKey, checkedAt } = build;
    return [
      {
        ...({ id, expected, revision, title, build: json, before: sheet.snapshot_id, isVisible, keepsCheck } satisfies SheetUpdate),
        ...{ status, count, violations, hash, checkedKey, checkedAt },
      },
    ];
  });

  const pauseOf = async (row: NonNullable<typeof gallery>, isAvailable: boolean): Promise<AutoPublishPause | null> =>
    autoPublishPause(row, {
      org: await findOwnerOrg(db, list),
      isTargetAvailable: isAvailable,
      isEnablerManager: row.is_enabler_manager === 1,
      now,
    });
  let reason: AutoPublishSkip | null = null;
  if (created.length + edits.length > 0) {
    if (gallery?.auto_publish !== 1) reason = 'off';
    else if (intent !== 'allowed') reason = intent;
    else reason = await pauseOf(gallery, isTargetAvailable ?? (await findTarget(c, list)).available);
  }
  // A copy always has a result: one without it waits for the manager.
  const isChecked = ({ status, checkedKey }: Pick<WrittenBuild, 'status' | 'checkedKey'>) => status !== 'unchecked' && checkedKey !== null;
  const hasUnchecked = [...created, ...edits].some((build) => !isChecked(build));

  return {
    adds: reason ? [] : created.filter(isChecked).map(({ id }) => ({ id, publicId: randomToken(9) })),
    edits: reason ? [] : edits.filter(isChecked),
    /** Builds that somebody else changed first were not saved, so they do not count. */
    outcome: async (
      saved: { created: WatchlistBuildRow[]; updated: WatchlistBuildRow[] },
      written: { added: ReadonlySet<string>; updated: ReadonlySet<string> },
    ): Promise<AutoPublishResult> => {
      const savedIds = new Set(saved.updated.map(({ id }) => id));
      const savedEdits = edits.filter(({ id }) => savedIds.has(id));
      const result: AutoPublishResult = {
        added: written.added.size,
        updated: savedEdits.filter(({ id, isVisible }) => isVisible && written.updated.has(id)).length,
        // Also where nothing was written: visitors already see what was saved.
        unchanged: savedEdits.filter(({ isVisible }) => !isVisible).length,
        skipped: 0,
      };
      const missing = saved.created.length + savedEdits.length - result.added - result.updated - result.unchanged;
      if (missing === 0) return result;
      let why = reason ?? (hasUnchecked ? ('target_unavailable' as const) : null);
      if (!why) {
        // Stopped between the decision and the transaction, or a manager just took the sheet out.
        const latest = await findGalleryWithEnabler(db, list.id);
        why = latest?.auto_publish === 1 ? await pauseOf(latest, true) : 'off';
      }
      return why ? { ...result, skipped: missing, reason: why } : result;
    },
  };
}

export const listBuilds = async (db: D1Database, watchlistId: string): Promise<WatchlistBuildRow[]> =>
  (
    await db
      .prepare('SELECT * FROM watchlist_builds WHERE watchlist_id = ? ORDER BY created_at, rowid')
      .bind(watchlistId)
      .all<WatchlistBuildRow>()
  ).results;

/** The copies that the public sees, under the IDs of their builds. */
const listPublishedSheets = async (db: D1Database, watchlistId: string) =>
  (
    await db
      .prepare(
        `SELECT p.*, p.build_id AS id, b.external_id, b.external_url FROM watch_gallery_sheets p
         JOIN watch_galleries g ON g.watchlist_id = p.watchlist_id AND g.is_published = 1
         JOIN watchlist_builds b ON b.id = p.build_id
         WHERE p.watchlist_id = ? ORDER BY p.position`,
      )
      .bind(watchlistId)
      .all<WatchGallerySheetRow & Pick<WatchlistBuildRow, 'id' | 'external_id' | 'external_url'>>()
  ).results;

export const notifiedBuild = (
  row: Pick<WatchlistBuildRow, 'id' | 'title' | 'external_id' | 'external_url'>,
  result: Pick<CheckResult, 'status' | 'count' | 'violations'>,
): NotifiedBuild => ({
  id: row.id,
  title: row.title,
  externalId: row.external_id,
  externalUrl: row.external_url,
  status: result.status,
  violationCount: result.count,
  violations: storedViolations(result.violations),
});

// ---------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------

export type EvaluationOutcome =
  | { status: 'evaluated'; regressions: number; resolved: number }
  | { status: 'target_unavailable'; reason: TargetUnavailableReason }
  /** The owner or organization is suspended: nothing is checked or sent. */
  | { status: 'suspended' }
  | { status: 'deleted' };

/** Remembers the last loaded target: messages of one queue batch are often about the same one. */
export interface TargetCache {
  last?: { id: string; target: Promise<LoadedTarget> };
}

/** The site's origin for links, when it is known. */
export function siteOrigin(c: ServiceContext, fallback?: string): string | undefined {
  if (c.env.PUBLIC_BASE_URL) return new URL(c.env.PUBLIC_BASE_URL).origin;
  // In a request, `c` is its Hono context.
  const url = (c as { req?: { url?: string } }).req?.url;
  return url ? new URL(url).origin : fallback;
}

/**
 * Checks every build of a watchlist against its target's live version, stores the results, and notifies
 * the watchlist's webhooks of what changed since the last check.
 *
 * Of two evaluations running at once only one commits, and only while the version it checked is still
 * the live one, so each change is notified once and an old version never overwrites a newer result.
 */
export async function evaluateWatchlist(
  c: ServiceContext,
  watchlistId: string,
  { origin, cache }: { origin?: string; cache?: TargetCache } = {},
): Promise<EvaluationOutcome> {
  const db = c.env.DB;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const list = await db
      .prepare(
        `SELECT w.*, COALESCE(u.suspended_at, o.suspended_at) AS owner_suspended_at FROM watchlists w
         LEFT JOIN users u ON u.id = w.owner_user_id LEFT JOIN organizations o ON o.id = w.org_id
         WHERE w.id = ?`,
      )
      .bind(watchlistId)
      .first<WatchlistRow & { owner_suspended_at: number | null }>();
    if (!list) return { status: 'deleted' };
    if (list.owner_suspended_at !== null) return { status: 'suspended' };

    const now = c.var.deps.now();
    const targetId = list.ruleset_id ?? list.ephemeral_ruleset_id;
    let target: LoadedTarget;
    if (cache && targetId && attempt === 1) {
      if (cache.last?.id !== targetId) cache.last = { id: targetId, target: loadTarget(c, list) };
      target = await cache.last.target;
    } else {
      target = await loadTarget(c, list);
    }

    if (!target.available) {
      const marked = await db
        .prepare(
          `UPDATE watchlists AS w SET status = 'target_unavailable', status_reason = ?2
           WHERE w.id = ?1 AND ${currentKeySql(now)} IS NULL RETURNING id`,
        )
        .bind(list.id, target.reason)
        .first();
      if (marked) return { status: 'target_unavailable', reason: target.reason };
      continue;
    }

    const builds = await listBuilds(db, list.id);
    const checks = [];
    for (const row of builds) {
      checks.push({ row, ...(await checkBuild(JSON.parse(row.build_json) as BuildLoadout, target.ruleset)) });
    }
    // Published copies are checked on their own: a build that was fixed says nothing about its older copy.
    const sheets = await listPublishedSheets(db, list.id);
    const sheetChecks = [];
    for (const row of sheets) {
      sheetChecks.push({ row, ...(await checkBuild(JSON.parse(row.build_json) as BuildLoadout, target.ruleset)) });
    }
    const evaluationId = crypto.randomUUID();
    const buildChunks = chunks(checks);
    const [claimed, ...written] = await db.batch<{ id: string }>([
      db
        .prepare(
          `UPDATE watchlists AS w SET status = 'active', status_reason = NULL, target_name_json = ?2,
             last_evaluated_version_key = ?3, last_evaluated_at = ?4, last_evaluation_id = ?5
           WHERE w.id = ?1 AND w.last_evaluation_id IS ?6 AND ${currentKeySql(now)} = ?3 RETURNING id`,
        )
        .bind(list.id, JSON.stringify(target.name), target.key, now, evaluationId, list.last_evaluation_id),
      ...buildChunks.map((chunk) =>
        db
          .prepare(
            `UPDATE watchlist_builds SET last_status = ${field('status')},
               last_violation_count = ${field('count')}, last_violations_json = ${field('violations')},
               last_violations_hash = ${field('hash')}, last_checked_version_key = ?3, last_checked_at = ?4
             FROM json_each(?2) j
             WHERE watchlist_builds.id = ${field('id')} AND watchlist_builds.watchlist_id = ?1
               AND watchlist_builds.revision = ${field('revision')}
               AND EXISTS (SELECT 1 FROM watchlists WHERE id = ?1 AND last_evaluation_id = ?5)
             RETURNING id`,
          )
          .bind(
            list.id,
            JSON.stringify(chunk.map(({ row, ...result }) => ({ id: row.id, revision: row.revision, ...result }))),
            target.key,
            now,
            evaluationId,
          ),
      ),
      ...chunks(sheetChecks).map((chunk) =>
        db
          .prepare(
            `UPDATE watch_gallery_sheets SET last_status = ${field('status')},
               last_violation_count = ${field('count')}, last_violations_json = ${field('violations')},
               last_violations_hash = ${field('hash')}, last_checked_version_key = ?3, last_checked_at = ?4
             FROM json_each(?2) j
             WHERE watch_gallery_sheets.watchlist_id = ?1 AND watch_gallery_sheets.snapshot_id = ${field('snapshotId')}
               AND EXISTS (SELECT 1 FROM watchlists WHERE id = ?1 AND last_evaluation_id = ?5)
             RETURNING snapshot_id AS id`,
          )
          .bind(
            list.id,
            JSON.stringify(chunk.map(({ row, ...result }) => ({ snapshotId: row.snapshot_id, ...result }))),
            target.key,
            now,
            evaluationId,
          ),
      ),
    ]);
    if (claimed!.results.length === 0) continue;

    // Builds edited meanwhile were checked by that edit.
    const current = new Set(written.flatMap(({ results }) => results.map(({ id }) => id)));
    const changes = <R extends Pick<WatchlistBuildRow, 'last_status' | 'last_violations_hash'>>(
      compared: Array<{ row: R } & CheckResult>,
    ) => ({
      regressions: compared.filter(
        ({ row, status, hash }) =>
          status === 'invalid' && (row.last_status !== 'invalid' || row.last_violations_hash !== hash),
      ),
      resolved: compared.filter(({ row, status }) => status === 'valid' && row.last_status === 'invalid'),
    });
    const { regressions, resolved } = changes(checks.filter(({ row }) => current.has(row.id)));
    const gallery = changes(sheetChecks.filter(({ row }) => current.has(row.snapshot_id)));
    const isNewVersion = list.last_evaluated_version_key !== target.key;

    const type: WatchNotification['type'] | null =
      list.notify_mode === 'ruleset_updates' && isNewVersion
        ? 'ruleset_updated'
        : regressions.length + gallery.regressions.length > 0
          ? 'build_regression'
          : list.notify_mode === 'all_changes' && resolved.length + gallery.resolved.length > 0
            ? 'build_resolved'
            : null;
    if (type) {
      await notify(
        c,
        {
          type,
          watchlist: { id: list.id, name: list.name },
          target: {
            type: target.type,
            id: target.id,
            name: target.name,
            path: target.path,
            versionKey: target.key,
            versionLabel: target.label,
            previousVersionLabel: await versionLabel(db, target.type, list.last_evaluated_version_key),
          },
          regressions: regressions.map(({ row, ...result }) => notifiedBuild(row, result)),
          resolved: list.notify_mode === 'regression' ? [] : resolved.map(({ row, ...result }) => notifiedBuild(row, result)),
          ...(sheets.length > 0 && {
            gallery: {
              regressions: gallery.regressions.map(({ row, ...result }) => notifiedBuild(row, result)),
              resolved:
                list.notify_mode === 'regression'
                  ? []
                  : gallery.resolved.map(({ row, ...result }) => notifiedBuild(row, result)),
            },
          }),
          totals: { builds: checks.length, invalid: checks.filter(({ status }) => status === 'invalid').length },
        },
        siteOrigin(c, origin),
      );
    }
    return { status: 'evaluated', regressions: regressions.length, resolved: resolved.length };
  }
  throw new ApiError(409, 'evaluation_conflict', 'The ruleset or watchlist is changing right now; try again');
}

// ---------------------------------------------------------------------------
// Triggers: publications, the queue and the cron
// ---------------------------------------------------------------------------

type Work =
  | { targetType: WatchTargetType; targetId: string }
  | { watchlistId: string };

/** Queues work, or does it right away where no queue is bound (tests, minimal setups). */
async function dispatch(c: ServiceContext, work: Work[]): Promise<void> {
  const queue = c.env.GITHUB_SYNC_QUEUE;
  const origin = siteOrigin(c);
  const messages = work.map(
    (item): WatchEvaluateMessage => ({ kind: 'watch_evaluate', ...item, ...(origin && { origin }) }),
  );
  if (!queue) {
    const cache: TargetCache = {};
    for (const message of messages) {
      await processWatchMessage(c, message, cache).catch((error: unknown) =>
        console.error('Build Watch check failed', message, error),
      );
    }
    return;
  }
  for (let start = 0; start < messages.length; start += QUEUE_CHUNK) {
    const batch = messages.slice(start, start + QUEUE_CHUNK);
    if (batch.length === 1) await queue.send(batch[0]!);
    else await queue.sendBatch(batch.map((body) => ({ body })));
  }
}

/**
 * Call after anything that may change what the public sees of a ruleset or event. Never throws: the
 * change itself has happened, and the cron finds watchlists that were missed.
 */
export async function watchTargetChanged(c: ServiceContext, targetType: WatchTargetType, targetId: string): Promise<void> {
  try {
    const column = targetType === 'ruleset' ? 'ruleset_id' : 'ephemeral_ruleset_id';
    const watched = await c.env.DB.prepare(`SELECT 1 FROM watchlists WHERE ${column} = ? LIMIT 1`).bind(targetId).first();
    if (watched) await dispatch(c, [{ targetType, targetId }]);
  } catch (error) {
    console.error('Could not schedule Build Watch checks', targetType, targetId, error);
  }
}

/** The same for every ruleset of an organization, after it was suspended or restored. */
export async function watchOrgChanged(c: ServiceContext, orgId: string): Promise<void> {
  try {
    const { results } = await c.env.DB.prepare(
      `SELECT r.id FROM rulesets r WHERE r.org_id = ? AND EXISTS (SELECT 1 FROM watchlists w WHERE w.ruleset_id = r.id)`,
    )
      .bind(orgId)
      .all<{ id: string }>();
    await dispatch(c, results.map(({ id }) => ({ targetType: 'ruleset', targetId: id })));
  } catch (error) {
    console.error('Could not schedule Build Watch checks of organization', orgId, error);
  }
}

export const isWatchMessage = (body: QueueMessage | undefined): body is WatchEvaluateMessage =>
  typeof body === 'object' && body !== null && 'kind' in body && body.kind === 'watch_evaluate';

/** Processes one message. Throws when it should be retried. */
export async function processWatchMessage(
  c: ServiceContext,
  message: WatchEvaluateMessage,
  cache: TargetCache = {},
): Promise<void> {
  const { origin } = message;
  if ('watchlistId' in message) {
    await evaluateWatchlist(c, message.watchlistId, { origin, cache });
    return;
  }
  const column = message.targetType === 'ruleset' ? 'ruleset_id' : 'ephemeral_ruleset_id';
  const { results } = await c.env.DB.prepare(`SELECT id FROM watchlists WHERE ${column} = ? ORDER BY id`)
    .bind(message.targetId)
    .all<{ id: string }>();
  const queue = c.env.GITHUB_SYNC_QUEUE;
  if (queue && results.length > 1) {
    // One message each, so that a slow or failing watchlist does not hold up or repeat the others.
    for (let start = 0; start < results.length; start += QUEUE_CHUNK) {
      await queue.sendBatch(
        results.slice(start, start + QUEUE_CHUNK).map(({ id }) => ({
          body: { kind: 'watch_evaluate' as const, watchlistId: id, ...(origin && { origin }) },
        })),
      );
    }
    return;
  }
  let failure: unknown;
  for (const { id } of results) {
    try {
      await evaluateWatchlist(c, id, { origin, cache });
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure) throw failure;
}

export interface WatchQueueMessage {
  readonly body: WatchEvaluateMessage;
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
}

export async function handleWatchBatch(c: ServiceContext, messages: readonly WatchQueueMessage[]): Promise<void> {
  const cache: TargetCache = {};
  for (const message of messages) {
    try {
      await processWatchMessage(c, message.body, cache);
      message.ack();
    } catch (error) {
      console.error('Build Watch check failed; will retry', message.body, error);
      cache.last = undefined;
      message.retry({ delaySeconds: 60 });
    }
  }
}

/**
 * Hourly: finds watchlists whose stored state does not match their target any more. That is an event that
 * ended by itself, a lost queue message, or a build saved or published just as a new version went live.
 */
export async function sweepWatchlists(c: ServiceContext, limit = SWEEP_BATCH): Promise<number> {
  const key = currentKeySql(c.var.deps.now());
  const { results } = await c.env.DB.prepare(
    `SELECT id FROM (
       SELECT w.id, w.status, w.last_evaluated_version_key AS seen, ${key} AS live FROM watchlists w
       LEFT JOIN users u ON u.id = w.owner_user_id LEFT JOIN organizations o ON o.id = w.org_id
       WHERE u.suspended_at IS NULL AND o.suspended_at IS NULL
     ) s
     WHERE (live IS NULL AND status = 'active')
       OR (live IS NOT NULL AND (status != 'active' OR seen IS NOT live OR EXISTS (
         SELECT 1 FROM watchlist_builds b WHERE b.watchlist_id = s.id AND b.last_checked_version_key IS NOT live)
         OR EXISTS (SELECT 1 FROM watch_gallery_sheets p JOIN watch_galleries g ON g.watchlist_id = p.watchlist_id
           WHERE p.watchlist_id = s.id AND g.is_published = 1 AND p.last_checked_version_key IS NOT live)))
     ORDER BY RANDOM() LIMIT ?`,
  )
    .bind(limit)
    .all<{ id: string }>();
  await dispatch(c, results.map(({ id }) => ({ watchlistId: id })));
  return results.length;
}

