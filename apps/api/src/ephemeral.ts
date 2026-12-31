import type { D1Database, R2Bucket } from '@cloudflare/workers-types';
import type { z } from 'zod';
import {
  type CompiledRuleset,
  compileRuleset,
  completeVisibility,
  exportRulesetText,
  packBundleZip,
  projectPublicRuleset,
  type PublicRulesetProjection,
  type ValidationDiagnostic,
  type VisibilityPolicy,
  type BalancingFileMap,
  diffHotfix,
  type HotfixLogEntry,
  type HotfixOverlay,
  unpackBundleZip,
  withCurrentPerks,
  withoutDormantRulings,
} from '@rbd/core';
import type { LocalizedText } from '@rbd/catalog';
import { randomToken, sha256Hex } from './crypto.js';
import { auditStatement, changeVisibility, effectiveVisibility, ephemeralEffectiveStatus } from './db.js';
import { type hotfixInputSchema, hotfixToJson, parseHotfix, requestedHotfix } from './hotfixes.js';
import { ApiError, notFound } from './http.js';
import { requireReviewAcknowledged } from './rulesets.js';
import { deleteListedNow } from './storage-gc.js';
import { isStorageError, readCurrent } from './stored-reads.js';
import type { AppContext, Env, EphemeralRulesetRow, ServiceContext, UserRow } from './types.js';
import { watchTargetChanged } from './watch.js';

export const DAY_MS = 24 * 60 * 60_000;
/** Formal updates of one event are at least this far apart; hotfixes are not limited by it. */
export const UPDATE_INTERVAL_MS = 5 * 60_000;
/** Compiled IR expands every killer against the full catalog (~3-5 MB even for starter bundles). */
const MAX_COMPILED_IR_BYTES = 10 * 1024 * 1024;

export interface EphemeralLimits {
  maxActivePerUser: number;
  maxDurationDays: number;
  defaultDurationDays: number;
  graceDays: number;
  maxBytes: number;
  /** Formal updates are at least this far apart. Hotfixes have their own, separate limit. */
  updateIntervalMs: number;
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function ephemeralLimits(env: Env): EphemeralLimits {
  const maxDurationDays = parsePositiveInt(env.EPHEMERAL_MAX_DURATION_DAYS, 30);
  const defaultDurationDays = Math.min(
    parsePositiveInt(env.EPHEMERAL_DEFAULT_DURATION_DAYS, 14),
    maxDurationDays,
  );
  return {
    maxActivePerUser: parsePositiveInt(env.EPHEMERAL_MAX_ACTIVE_PER_USER, 3),
    maxDurationDays,
    defaultDurationDays,
    graceDays: parsePositiveInt(env.EPHEMERAL_GRACE_DAYS, 14),
    maxBytes: parsePositiveInt(env.EPHEMERAL_MAX_BYTES, 2 * 1024 * 1024),
    updateIntervalMs: UPDATE_INTERVAL_MS,
  };
}

/** 16-char URL-safe random event identifier (96 bits of entropy). */
export function generateEventId(): string {
  return randomToken(12);
}

export function findEphemeralEvent(
  db: D1Database,
  eventId: string,
): Promise<EphemeralRulesetRow | null> {
  return db
    .prepare('SELECT * FROM ephemeral_rulesets WHERE id = ?')
    .bind(eventId)
    .first<EphemeralRulesetRow>();
}

export async function loadEphemeralCompiled(
  storage: R2Bucket,
  event: EphemeralRulesetRow,
): Promise<CompiledRuleset> {
  const object = await storage.get(event.compiled_ir_r2_key);
  if (!object) throw new ApiError(500, 'storage_error', 'The stored event data is missing');
  return withCurrentPerks(await object.json<CompiledRuleset>());
}

/**
 * Reads what belongs to an event's current revision, see `readCurrent`. The keys of its objects are new with
 * every revision, and differ between events when `find` looks for the newest of several.
 */
export const readCurrentEvent = <E extends EphemeralRulesetRow | null, T>(
  find: () => Promise<E>,
  read: (event: E) => Promise<T>,
  found?: E,
): Promise<T> => readCurrent(find, (event) => event?.compiled_ir_r2_key ?? null, read, found);

export async function loadEphemeralSourceZip(
  storage: R2Bucket,
  event: EphemeralRulesetRow,
): Promise<Uint8Array<ArrayBuffer>> {
  const object = await storage.get(event.source_bundle_r2_key);
  if (!object) throw new ApiError(500, 'storage_error', 'The stored event bundle is missing');
  return new Uint8Array(await object.arrayBuffer());
}

export function projectEphemeral(
  compiled: CompiledRuleset,
  visibility: VisibilityPolicy,
): PublicRulesetProjection {
  return projectPublicRuleset(compiled, visibility);
}

export async function compileAndPackEphemeral(
  files: BalancingFileMap,
  eventId: string,
  revision: number,
  maxBytes: number,
  hotfix?: HotfixOverlay,
): Promise<{
  compiled: CompiledRuleset;
  compiledJson: string;
  source: Uint8Array<ArrayBuffer>;
  contentHash: string;
  sourceHash: string;
  hotfixJson: string | null;
  diagnostics: ValidationDiagnostic[];
}> {
  const { ruleset: compiled, diagnostics } = compileRuleset(files, { hotfix });
  if (!compiled) {
    throw new ApiError(400, 'invalid_ruleset', 'The ruleset has errors', {
      ok: false,
      diagnostics,
    });
  }
  const versionTag = `rev-${revision}`;
  const next: CompiledRuleset = { ...compiled, slug: eventId, version: versionTag };
  const source = packBundleZip(files) as Uint8Array<ArrayBuffer>;
  if (source.byteLength > maxBytes) {
    throw new ApiError(
      413,
      'event_too_large',
      `The source bundle exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB limit`,
    );
  }
  const compiledJson = JSON.stringify(next);
  if (new TextEncoder().encode(compiledJson).byteLength > MAX_COMPILED_IR_BYTES) {
    throw new ApiError(
      413,
      'event_too_large',
      'The compiled event ruleset exceeds the maximum allowed size',
    );
  }
  const hotfixJson = hotfixToJson(hotfix);
  const sourceHash = await sha256Hex(source);
  const contentHash = hotfixJson ? await sha256Hex(`${sourceHash}:${hotfixJson}`) : sourceHash;
  return { compiled: next, compiledJson, source, contentHash, sourceHash, hotfixJson, diagnostics };
}

// ---------------------------------------------------------------------------
// Publishing: creation, formal updates and hotfixes
// ---------------------------------------------------------------------------

type PackedEvent = Awaited<ReturnType<typeof compileAndPackEphemeral>>;

/** The project state that an event is published from, pinned by its snapshot. */
export interface EventProjectSource {
  id: string;
  revision: number;
  snapshotId: string;
}

/** True while the project still has exactly the reviewed files, and they compile. Two parameters. */
const PROJECT_UNCHANGED = `EXISTS (SELECT 1 FROM projects WHERE id = ? AND source_snapshot_id = ?
  AND good_snapshot_id = source_snapshot_id)`;

const projectChanged = () =>
  new ApiError(409, 'project_changed', 'The project changed meanwhile; review it again and retry');

export function resolveEndsAt(
  now: number,
  createdAt: number,
  maxDurationDays: number,
  requested: { endsAt?: number; durationDays?: number; defaultDays?: number },
): number {
  const maxEndsAt = createdAt + maxDurationDays * DAY_MS;
  let endsAt: number;
  if (requested.endsAt !== undefined) {
    endsAt = requested.endsAt;
  } else if (requested.durationDays !== undefined) {
    endsAt = now + Math.round(requested.durationDays * DAY_MS);
  } else {
    endsAt = now + (requested.defaultDays ?? maxDurationDays) * DAY_MS;
  }
  if (endsAt <= now) {
    throw new ApiError(400, 'invalid_ends_at', 'Event end time must be in the future');
  }
  if (endsAt > maxEndsAt) {
    throw new ApiError(
      400,
      'duration_exceeds_limit',
      `Temporary events cannot run for more than ${maxDurationDays} days from creation`,
    );
  }
  return endsAt;
}

/** Uploads one revision's objects, runs `commit`, and removes the objects when it does not commit. */
async function storeEventRevision(
  c: ServiceContext,
  eventId: string,
  revision: number,
  packed: PackedEvent,
  commit: (sourceKey: string, compiledKey: string) => Promise<EphemeralRulesetRow | null>,
): Promise<EphemeralRulesetRow | null> {
  const prefix = `ephemeral/${eventId}/rev-${revision}/${crypto.randomUUID()}`;
  const sourceKey = `${prefix}/source.zip`;
  const compiledKey = `${prefix}/compiled.json`;
  await Promise.all([
    c.env.STORAGE.put(sourceKey, packed.source, { httpMetadata: { contentType: 'application/zip' } }),
    c.env.STORAGE.put(compiledKey, packed.compiledJson, {
      httpMetadata: { contentType: 'application/json' },
    }),
  ]);
  let row: EphemeralRulesetRow | null = null;
  try {
    row = await commit(sourceKey, compiledKey);
    return row;
  } finally {
    if (!row) await c.env.STORAGE.delete([sourceKey, compiledKey]).catch(() => undefined);
  }
}

export interface CreateEventInput {
  files: BalancingFileMap;
  project?: EventProjectSource;
  acknowledgement?: string;
  durationDays?: number;
  endsAt?: number;
  visibility?: Partial<VisibilityPolicy>;
  allowDataDownload?: boolean;
  name?: LocalizedText;
  description?: LocalizedText;
}

const quotaExceeded = (max: number) =>
  new ApiError(
    409,
    'event_quota_exceeded',
    `You can keep at most ${max} temporary events at a time. Delete an existing one to create another.`,
  );

/** Publishes a new temporary event with its own copy of the files. The caller checks eligibility. */
export async function createEvent(c: ServiceContext, user: UserRow, input: CreateEventInput) {
  const db = c.env.DB;
  const now = c.var.deps.now();
  const limits = ephemeralLimits(c.env);
  const active = 'SELECT COUNT(*) AS cnt FROM ephemeral_rulesets WHERE owner_user_id = ? AND purge_at > ?';
  const activeCount = (await db.prepare(active).bind(user.id, now).first<number>('cnt')) ?? 0;
  if (activeCount >= limits.maxActivePerUser) throw quotaExceeded(limits.maxActivePerUser);

  const endsAt = resolveEndsAt(now, now, limits.maxDurationDays, {
    endsAt: input.endsAt,
    durationDays: input.durationDays,
    defaultDays: limits.defaultDurationDays,
  });
  const purgeAt = endsAt + limits.graceDays * DAY_MS;
  const eventId = generateEventId();
  const packed = await compileAndPackEphemeral(input.files, eventId, 1, limits.maxBytes);
  const { compiled, diagnostics } = packed;
  const review = requireReviewAcknowledged(null, compiled, diagnostics, input.acknowledgement);
  const visibility = defaultEphemeralVisibility(compiled, input.visibility, input.allowDataDownload);
  const { project } = input;

  const event = await storeEventRevision(c, eventId, 1, packed, async (sourceKey, compiledKey) => {
    const [inserted] = await db.batch<EphemeralRulesetRow>([
      db
        .prepare(
          `INSERT INTO ephemeral_rulesets (
             id, owner_user_id, name_json, description_json, project_id, project_revision, revision,
             content_hash, source_hash, source_bundle_r2_key, compiled_ir_r2_key,
             visibility_config_json, allow_data_download, ends_at, purge_at, created_at, updated_at
           ) SELECT ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
           WHERE (${active}) < ?${project ? ` AND ${PROJECT_UNCHANGED}` : ''} RETURNING *`,
        )
        .bind(
          eventId,
          user.id,
          JSON.stringify(input.name ?? compiled.name),
          JSON.stringify(input.description ?? compiled.description ?? ''),
          project?.id ?? null,
          project?.revision ?? null,
          packed.contentHash,
          packed.sourceHash,
          sourceKey,
          compiledKey,
          JSON.stringify(visibility),
          Number(visibility.allowDataDownload),
          endsAt,
          purgeAt,
          now,
          now,
          user.id,
          now,
          limits.maxActivePerUser,
          ...(project ? [project.id, project.snapshotId] : []),
        ),
      auditStatement(
        db,
        {
          actorUserId: user.id,
          action: 'ephemeral_event.create',
          targetType: 'ephemeral_ruleset',
          targetId: eventId,
          metadata: { endsAt, purgeAt, ...(project && { projectId: project.id, projectRevision: project.revision }) },
          now,
        },
        { sql: 'SELECT 1 FROM ephemeral_rulesets WHERE id = ?8', params: [eventId] },
      ),
    ]);
    return inserted!.results[0] ?? null;
  });
  if (!event) {
    // Either the project moved on or another request took the last slot.
    const count = (await db.prepare(active).bind(user.id, now).first<number>('cnt')) ?? 0;
    throw count >= limits.maxActivePerUser ? quotaExceeded(limits.maxActivePerUser) : projectChanged();
  }
  return { event, diagnostics, review };
}

/** The caller's event when it can still be changed: neither hidden, ended nor archived. */
export async function requireWritableEvent(
  c: ServiceContext,
  user: UserRow,
  eventId: string,
): Promise<EphemeralRulesetRow> {
  const now = c.var.deps.now();
  const event = await findEphemeralEvent(c.env.DB, eventId);
  if (!event || event.owner_user_id !== user.id || now >= event.purge_at) throw notFound('Event');
  if (event.moderation_status === 'hidden') {
    throw new ApiError(403, 'event_hidden', 'This event has been hidden by a moderator');
  }
  if (ephemeralEffectiveStatus(event, now) !== 'active') {
    throw new ApiError(
      409,
      'event_archived',
      'Archived or ended events are read-only and cannot be updated',
    );
  }
  return event;
}

export const eventConflict = (event?: EphemeralRulesetRow | null) =>
  new ApiError(409, 'event_conflict', 'The event changed meanwhile; review the changes again and retry', {
    ...(event && { revision: event.revision }),
  });

/**
 * Reads the revision that a write builds on. When its objects are gone because a newer one replaced it, that is
 * the same conflict that the write itself would find: it never goes on with a revision that nobody reviewed.
 */
async function readReplaced<T>(
  c: ServiceContext,
  user: UserRow,
  event: EphemeralRulesetRow,
  read: (storage: R2Bucket, event: EphemeralRulesetRow) => Promise<T>,
): Promise<T> {
  try {
    return await read(c.env.STORAGE, event);
  } catch (error) {
    if (!isStorageError(error)) throw error;
    const current = await requireWritableEvent(c, user, event.id);
    if (current.revision !== event.revision) throw eventConflict(current);
    throw error;
  }
}

const nextUpdateAt = (event: EphemeralRulesetRow): number =>
  event.last_formal_update_at === null ? 0 : event.last_formal_update_at + UPDATE_INTERVAL_MS;

const updateTooSoon = (event: EphemeralRulesetRow, now: number) => {
  const seconds = Math.max(1, Math.ceil((nextUpdateAt(event) - now) / 1000));
  return new ApiError(
    429,
    'update_too_soon',
    `Formal updates are at least five minutes apart; retry in ${seconds} seconds`,
    { retryAfterSeconds: seconds, nextUpdateAt: nextUpdateAt(event) },
    { 'Retry-After': String(seconds) },
  );
};

type EventWrite = {
  acknowledgement?: string;
  /** The revision the caller reviewed; any other one is a conflict. Defaults to the one read now. */
  expectedRevision?: number;
};

/** Replaces an event's public revision, unless it changed since `event` was read. */
async function writeEventRevision(
  c: ServiceContext,
  user: UserRow,
  event: EphemeralRulesetRow,
  packed: PackedEvent,
  change:
    | { kind: 'update'; project: EventProjectSource | undefined }
    | { kind: 'hotfix'; cleared: boolean; hotfixChanges: HotfixLogEntry[] },
): Promise<EphemeralRulesetRow> {
  const db = c.env.DB;
  const now = c.var.deps.now();
  const revision = event.revision + 1;
  const formal = change.kind === 'update';
  const project = formal ? change.project : undefined;
  const updated = await storeEventRevision(c, event.id, revision, packed, async (sourceKey, compiledKey) => {
    const [result] = await db.batch<EphemeralRulesetRow>([
      db
        .prepare(
          `UPDATE ephemeral_rulesets
           SET name_json = COALESCE(?, name_json), description_json = COALESCE(?, description_json),
               revision = ?, content_hash = ?, source_hash = ?, hotfix_json = ?, hotfix_at = ?,
               last_formal_update_at = ?, project_id = ?, project_revision = ?,
               source_bundle_r2_key = ?, compiled_ir_r2_key = ?, updated_at = ?
           WHERE id = ? AND owner_user_id = ? AND revision = ? AND moderation_status = 'active'
             AND archived_at IS NULL AND ends_at > ?
             ${formal ? `AND COALESCE(last_formal_update_at, 0) <= ${Math.trunc(now - UPDATE_INTERVAL_MS)}` : ''}
             ${project ? `AND ${PROJECT_UNCHANGED}` : ''} RETURNING *`,
        )
        .bind(
          formal ? JSON.stringify(packed.compiled.name) : null,
          formal ? JSON.stringify(packed.compiled.description ?? '') : null,
          revision,
          packed.contentHash,
          packed.sourceHash,
          packed.hotfixJson,
          packed.hotfixJson === null ? null : formal ? event.hotfix_at : now,
          formal ? now : event.last_formal_update_at,
          formal ? (project?.id ?? null) : event.project_id,
          formal ? (project?.revision ?? null) : event.project_revision,
          sourceKey,
          compiledKey,
          now,
          event.id,
          user.id,
          event.revision,
          now,
          ...(project ? [project.id, project.snapshotId] : []),
        ),
      auditStatement(
        db,
        {
          actorUserId: user.id,
          action: formal
            ? 'ephemeral_event.update'
            : change.cleared
              ? 'ephemeral_event.hotfix_clear'
              : 'ephemeral_event.hotfix',
          targetType: 'ephemeral_ruleset',
          targetId: event.id,
          metadata: {
            revision,
            ...(project && { projectId: project.id, projectRevision: project.revision }),
            ...(formal && event.hotfix_json && { hotfix: 'keep' }),
            ...(!formal && { hotfixChanges: change.hotfixChanges }),
          },
          now,
        },
        {
          sql: 'SELECT 1 FROM ephemeral_rulesets WHERE id = ?8 AND compiled_ir_r2_key = ?9',
          params: [event.id, compiledKey],
        },
      ),
    ]);
    return result!.results[0] ?? null;
  });
  if (!updated) {
    const current = await requireWritableEvent(c, user, event.id);
    if (current.revision !== event.revision) throw eventConflict(current);
    if (formal && nextUpdateAt(current) > now) throw updateTooSoon(current, now);
    throw project ? projectChanged() : eventConflict(current);
  }
  // Best-effort cleanup of superseded revision objects to keep the R2 footprint bounded.
  await c.env.STORAGE.delete([event.source_bundle_r2_key, event.compiled_ir_r2_key]).catch(
    () => undefined,
  );
  await watchTargetChanged(c, 'ephemeral_ruleset', event.id);
  return updated;
}

/**
 * A formal update: new files, at least five minutes after the last one. A live hotfix stays in force on
 * top of the new files; only a hotfix request withdraws it.
 */
export async function updateEvent(
  c: ServiceContext,
  user: UserRow,
  event: EphemeralRulesetRow,
  input: EventWrite & {
    files: BalancingFileMap;
    project?: EventProjectSource;
  },
) {
  const now = c.var.deps.now();
  if (input.expectedRevision !== undefined && input.expectedRevision !== event.revision) {
    throw eventConflict(event);
  }
  if (nextUpdateAt(event) > now) throw updateTooSoon(event, now);
  const packed = await compileAndPackEphemeral(
    input.files,
    event.id,
    event.revision + 1,
    ephemeralLimits(c.env).maxBytes,
    parseHotfix(event.hotfix_json) ?? undefined,
  );
  const review = requireReviewAcknowledged(
    await readReplaced(c, user, event, loadEphemeralCompiled),
    packed.compiled,
    packed.diagnostics,
    input.acknowledgement,
  );
  const updated = await writeEventRevision(c, user, event, packed, {
    kind: 'update',
    project: input.project,
  });
  return { event: updated, diagnostics: packed.diagnostics, review };
}

/**
 * Changes the temporary rulings on the published files. Neither the project's draft nor its GitHub
 * repository changes.
 */
export async function hotfixEvent(
  c: ServiceContext,
  user: UserRow,
  event: EphemeralRulesetRow,
  input: EventWrite & z.infer<typeof hotfixInputSchema>,
) {
  if (input.expectedRevision !== undefined && input.expectedRevision !== event.revision) {
    throw eventConflict(event);
  }
  const live = parseHotfix(event.hotfix_json);
  const overlay = requestedHotfix(live, input);
  const packed = await compileAndPackEphemeral(
    unpackBundleZip(await readReplaced(c, user, event, loadEphemeralSourceZip)),
    event.id,
    event.revision + 1,
    ephemeralLimits(c.env).maxBytes,
    overlay ?? undefined,
  );
  const review = requireReviewAcknowledged(
    await readReplaced(c, user, event, loadEphemeralCompiled),
    packed.compiled,
    packed.diagnostics,
    input.acknowledgement,
  );
  const updated = await writeEventRevision(c, user, event, packed, {
    kind: 'hotfix',
    cleared: overlay === null,
    hotfixChanges: diffHotfix(live, overlay),
  });
  return { event: updated, diagnostics: packed.diagnostics, review };
}

/**
 * Deletes an event with the objects of whatever revision it has by now. The row goes first, so that nobody
 * finds an event whose objects are gone; objects that cannot be deleted right away are left to the cron.
 */
export async function deleteEphemeralEvent(
  env: Pick<Env, 'DB' | 'STORAGE'>,
  event: EphemeralRulesetRow,
  actorUserId: string | null,
  now: number,
  action: 'ephemeral_event.delete' | 'ephemeral_event.admin_delete' | 'ephemeral_event.purge',
): Promise<void> {
  const [listed] = await env.DB.batch<{ r2_key: string }>([
    env.DB.prepare(
      `INSERT INTO r2_pending_deletions (r2_key, reason, not_before, created_at)
       SELECT key, 'event_deleted', 0, ?2 FROM (
         SELECT source_bundle_r2_key AS key FROM ephemeral_rulesets WHERE id = ?1
         UNION SELECT compiled_ir_r2_key FROM ephemeral_rulesets WHERE id = ?1
       ) WHERE 1
       ON CONFLICT (r2_key) DO UPDATE SET not_before = 0 RETURNING r2_key`,
    ).bind(event.id, now),
    auditStatement(
      env.DB,
      {
        actorUserId,
        action,
        targetType: 'ephemeral_ruleset',
        targetId: event.id,
        metadata: { ownerUserId: event.owner_user_id, revision: event.revision },
        now,
      },
      { sql: 'SELECT 1 FROM ephemeral_rulesets WHERE id = ?8', params: [event.id] },
    ),
    env.DB.prepare('DELETE FROM ephemeral_rulesets WHERE id = ?').bind(event.id),
  ]);
  await deleteListedNow(env, listed!.results.map((row) => row.r2_key));
}

/**
 * Deletes expired temporary events (where `purge_at <= now`). An event whose deletion fails keeps its row and
 * its objects, so the next scheduled run retries safely.
 */
export async function purgeExpiredEphemeralRulesets(
  env: Pick<Env, 'DB' | 'STORAGE'>,
  now: number,
  batchSize = 100,
): Promise<{ scanned: number; purged: number; failed: number }> {
  const { results } = await env.DB.prepare(
    'SELECT * FROM ephemeral_rulesets WHERE purge_at <= ? ORDER BY purge_at ASC LIMIT ?',
  )
    .bind(now, batchSize)
    .all<EphemeralRulesetRow>();

  let purged = 0;
  let failed = 0;
  for (const event of results) {
    try {
      await deleteEphemeralEvent(env, event, null, now, 'ephemeral_event.purge');
      purged += 1;
    } catch (error) {
      failed += 1;
      console.error(`Failed to purge ephemeral ruleset ${event.id}:`, error);
    }
  }
  return { scanned: results.length, purged, failed };
}

export async function exportEphemeralResponse(
  c: AppContext,
  {
    format,
    locale,
    event,
    filename,
    visibility,
  }: {
    format: 'markdown' | 'text' | 'json' | 'zip';
    locale: string;
    event: EphemeralRulesetRow;
    filename: string;
    visibility?: VisibilityPolicy;
  },
): Promise<Response> {
  const send = (body: string | Uint8Array<ArrayBuffer>, type: string, extension: string) =>
    c.body(body, 200, {
      'Content-Type': type,
      'Content-Disposition': `attachment; filename="${filename}.${extension}"`,
    });

  if (format === 'zip') {
    return send(await loadEphemeralSourceZip(c.env.STORAGE, event), 'application/zip', 'zip');
  }
  const compiled = await loadEphemeralCompiled(c.env.STORAGE, event);
  if (format === 'json') {
    return send(JSON.stringify(visibility ? withoutDormantRulings(compiled) : compiled), 'application/json; charset=utf-8', 'json');
  }
  const ruleset = visibility ? projectEphemeral(compiled, visibility) : compiled;
  const audience = visibility ? 'public' : 'author';
  return format === 'markdown'
    ? send(
        exportRulesetText(ruleset, { audience, format: 'discord_markdown', locale }),
        'text/markdown; charset=utf-8',
        'md',
      )
    : send(
        exportRulesetText(ruleset, { audience, format: 'plain_text', locale }),
        'text/plain; charset=utf-8',
        'txt',
      );
}

export const defaultEphemeralVisibility = (
  compiled: CompiledRuleset,
  override?: Partial<VisibilityPolicy>,
  allowDataDownload?: boolean,
): VisibilityPolicy => changeVisibility(completeVisibility(compiled.visibility), override, allowDataDownload);

export const effectiveEphemeralVisibility = (event: EphemeralRulesetRow): VisibilityPolicy =>
  effectiveVisibility(event);
