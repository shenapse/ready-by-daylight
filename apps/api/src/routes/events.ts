import {
  localizedDescriptionSchema,
  localizedNameSchema,
  normalizeFileMap,
  unpackBundleZip,
} from '@rbd/core';
import { Hono } from 'hono';
import { z } from 'zod';
import { decodeBase64 } from '../crypto.js';
import { auditStatement, ephemeralEffectiveStatus, ephemeralEventAdminJson } from '../db.js';
import {
  compileAndPackEphemeral,
  DAY_MS,
  defaultEphemeralVisibility,
  deleteEphemeralEvent,
  effectiveEphemeralVisibility,
  ephemeralLimits,
  findEphemeralEvent,
  generateEventId,
  loadEphemeralCompiled,
} from '../ephemeral.js';
import { acknowledgementSchema, requireReviewAcknowledged } from '../rulesets.js';
import { ApiError, notFound, readJson } from '../http.js';
import { requireEligible } from '../eligibility.js';
import { rateLimit, requireUser } from '../middleware.js';
import type { AppEnv, EphemeralRulesetRow } from '../types.js';

const HOUR_MS = 60 * 60_000;

const visibilityPatchSchema = z
  .object({
    showGeneralRules: z.boolean(),
    showTiers: z.boolean(),
    showTierAssignments: z.boolean(),
    showKillerOverrides: z.boolean(),
    allowDataDownload: z.boolean(),
  })
  .partial()
  .strict();

const bundleFieldsSchema = z.object({
  files: z.record(z.string()).optional(),
  zipBase64: z.string().optional(),
  /** Token of the publication review whose newly allowed list the owner acknowledged. */
  acknowledgeNewlyAllowed: acknowledgementSchema.optional(),
});

const createEventSchema = bundleFieldsSchema
  .extend({
    durationDays: z.number().positive().optional(),
    endsAt: z.number().int().positive().optional(),
    visibility: visibilityPatchSchema.optional(),
    allowDataDownload: z.boolean().optional(),
    name: localizedNameSchema.optional(),
    description: localizedDescriptionSchema.optional(),
  })
  .refine(({ files, zipBase64 }) => (files === undefined) !== (zipBase64 === undefined), {
    message: 'Provide either "files" or "zipBase64"',
  });

const updateEventBundleSchema = bundleFieldsSchema.refine(
  ({ files, zipBase64 }) => (files === undefined) !== (zipBase64 === undefined),
  { message: 'Provide either "files" or "zipBase64"' },
);

const settingsSchema = z
  .object({
    visibility: visibilityPatchSchema,
    allowDataDownload: z.boolean(),
    endsAt: z.number().int().positive(),
    archived: z.boolean(),
    name: localizedNameSchema,
    description: localizedDescriptionSchema,
  })
  .partial()
  .strict();

function isRemediationOnly(input: z.infer<typeof settingsSchema>): boolean {
  const { archived, allowDataDownload, visibility, ...rest } = input;
  return (
    Object.keys(rest).length === 0 &&
    (archived === undefined || archived) &&
    (allowDataDownload === undefined || !allowDataDownload) &&
    Object.values(visibility ?? {}).every((value) => value === false)
  );
}

function extractFiles(input: { files?: Record<string, string>; zipBase64?: string }) {
  if (input.zipBase64 !== undefined) {
    const bytes = decodeBase64(input.zipBase64);
    if (!bytes) throw new ApiError(400, 'invalid_request', 'zipBase64 is not valid base64');
    return unpackBundleZip(bytes);
  }
  try {
    return normalizeFileMap(input.files!);
  } catch (error) {
    throw new ApiError(400, 'invalid_bundle', (error as Error).message, { reason: 'unsafe_path' });
  }
}

function resolveEndsAt(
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

/** Mounted at `/api/events`. */
export const eventRoutes = new Hono<AppEnv>()
  .get('/mine', async (c) => {
    const user = await requireUser(c);
    const now = c.var.deps.now();
    const limits = ephemeralLimits(c.env);
    const { results } = await c.env.DB.prepare(
      'SELECT * FROM ephemeral_rulesets WHERE owner_user_id = ? AND purge_at > ? ORDER BY created_at DESC',
    )
      .bind(user.id, now)
      .all<EphemeralRulesetRow>();

    return c.json({
      events: results.map((row) => ephemeralEventAdminJson(row, now)),
      limits,
      usage: {
        activeCount: results.length,
      },
    });
  })

  .post('/', rateLimit('ephemeral-create', 5, HOUR_MS), async (c) => {
    const user = await requireUser(c);
    await requireEligible(c, user, 'temporary_event');
    const input = await readJson(c, createEventSchema);
    const now = c.var.deps.now();
    const limits = ephemeralLimits(c.env);

    const activeCount =
      (await c.env.DB.prepare(
        'SELECT COUNT(*) AS cnt FROM ephemeral_rulesets WHERE owner_user_id = ? AND purge_at > ?',
      )
        .bind(user.id, now)
        .first<number>('cnt')) ?? 0;
    if (activeCount >= limits.maxActivePerUser) {
      throw new ApiError(
        409,
        'event_quota_exceeded',
        `You can keep at most ${limits.maxActivePerUser} temporary events at a time. Delete an existing one to create another.`,
      );
    }

    const endsAt = resolveEndsAt(now, now, limits.maxDurationDays, {
      endsAt: input.endsAt,
      durationDays: input.durationDays,
      defaultDays: limits.defaultDurationDays,
    });
    const purgeAt = endsAt + limits.graceDays * DAY_MS;

    const eventId = generateEventId();
    const files = extractFiles(input);
    const { compiled, compiledJson, source, contentHash, diagnostics } =
      await compileAndPackEphemeral(files, eventId, 1, limits.maxBytes);
    const review = requireReviewAcknowledged(null, compiled, diagnostics, input.acknowledgeNewlyAllowed);

    const visibility = defaultEphemeralVisibility(
      compiled,
      input.visibility,
      input.allowDataDownload,
    );
    const name = input.name ?? compiled.name;
    const description = input.description ?? compiled.description ?? '';

    const prefix = `ephemeral/${eventId}/rev-1/${crypto.randomUUID()}`;
    const sourceKey = `${prefix}/source.zip`;
    const compiledKey = `${prefix}/compiled.json`;

    await Promise.all([
      c.env.STORAGE.put(sourceKey, source, {
        httpMetadata: { contentType: 'application/zip' },
      }),
      c.env.STORAGE.put(compiledKey, compiledJson, {
        httpMetadata: { contentType: 'application/json' },
      }),
    ]);

    let created: EphemeralRulesetRow;
    try {
      const [inserted] = await c.env.DB.batch<EphemeralRulesetRow>([
        c.env.DB.prepare(
          `INSERT INTO ephemeral_rulesets (
             id, owner_user_id, name_json, description_json, revision, content_hash,
             source_bundle_r2_key, compiled_ir_r2_key, visibility_config_json,
             allow_data_download, ends_at, purge_at, created_at, updated_at
           ) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
        ).bind(
          eventId,
          user.id,
          JSON.stringify(name),
          JSON.stringify(description),
          contentHash,
          sourceKey,
          compiledKey,
          JSON.stringify(visibility),
          Number(visibility.allowDataDownload),
          endsAt,
          purgeAt,
          now,
          now,
        ),
        auditStatement(c.env.DB, {
          actorUserId: user.id,
          action: 'ephemeral_event.create',
          targetType: 'ephemeral_ruleset',
          targetId: eventId,
          metadata: { endsAt, purgeAt },
          now,
        }),
      ]);
      created = inserted!.results[0]!;
    } catch (error) {
      await c.env.STORAGE.delete([sourceKey, compiledKey]);
      throw error;
    }

    return c.json(
      {
        ok: true,
        event: ephemeralEventAdminJson(created, now),
        diagnostics,
        review,
      },
      201,
    );
  })

  .put('/:eventId', async (c) => {
    const user = await requireUser(c);
    await requireEligible(c, user, 'temporary_event');
    const eventId = c.req.param('eventId');
    const now = c.var.deps.now();
    const limits = ephemeralLimits(c.env);

    const existing = await findEphemeralEvent(c.env.DB, eventId);
    if (!existing || existing.owner_user_id !== user.id || now >= existing.purge_at) {
      throw notFound('Event');
    }
    if (existing.moderation_status === 'hidden') {
      throw new ApiError(403, 'event_hidden', 'This event has been hidden by a moderator');
    }
    if (ephemeralEffectiveStatus(existing, now) !== 'active') {
      throw new ApiError(
        409,
        'event_archived',
        'Archived or ended events are read-only and cannot be updated',
      );
    }
    if (existing.revision - 1 >= limits.maxUpdates) {
      throw new ApiError(
        409,
        'update_limit_reached',
        `Temporary events can be updated at most ${limits.maxUpdates} times`,
      );
    }

    const input = await readJson(c, updateEventBundleSchema);
    const nextRevision = existing.revision + 1;
    const files = extractFiles(input);
    const { compiled, compiledJson, source, contentHash, diagnostics } =
      await compileAndPackEphemeral(files, eventId, nextRevision, limits.maxBytes);
    const review = requireReviewAcknowledged(
      await loadEphemeralCompiled(c.env.STORAGE, existing),
      compiled,
      diagnostics,
      input.acknowledgeNewlyAllowed,
    );

    const prefix = `ephemeral/${eventId}/rev-${nextRevision}/${crypto.randomUUID()}`;
    const sourceKey = `${prefix}/source.zip`;
    const compiledKey = `${prefix}/compiled.json`;

    await Promise.all([
      c.env.STORAGE.put(sourceKey, source, {
        httpMetadata: { contentType: 'application/zip' },
      }),
      c.env.STORAGE.put(compiledKey, compiledJson, {
        httpMetadata: { contentType: 'application/json' },
      }),
    ]);

    let updated: EphemeralRulesetRow;
    try {
      const [result] = await c.env.DB.batch<EphemeralRulesetRow>([
        c.env.DB.prepare(
          `UPDATE ephemeral_rulesets
           SET name_json = ?, description_json = ?, revision = ?, content_hash = ?,
               source_bundle_r2_key = ?, compiled_ir_r2_key = ?, updated_at = ?
           WHERE id = ? AND owner_user_id = ? RETURNING *`,
        ).bind(
          JSON.stringify(compiled.name),
          JSON.stringify(compiled.description ?? ''),
          nextRevision,
          contentHash,
          sourceKey,
          compiledKey,
          now,
          eventId,
          user.id,
        ),
        auditStatement(c.env.DB, {
          actorUserId: user.id,
          action: 'ephemeral_event.update',
          targetType: 'ephemeral_ruleset',
          targetId: eventId,
          metadata: { revision: nextRevision },
          now,
        }),
      ]);
      updated = result!.results[0]!;
    } catch (error) {
      await c.env.STORAGE.delete([sourceKey, compiledKey]);
      throw error;
    }

    // Best-effort cleanup of superseded revision objects to keep R2 footprint bounded.
    await c.env.STORAGE.delete([existing.source_bundle_r2_key, existing.compiled_ir_r2_key]).catch(
      () => undefined,
    );

    return c.json({
      ok: true,
      event: ephemeralEventAdminJson(updated, now),
      diagnostics,
      review,
    });
  })

  .patch('/:eventId/settings', async (c) => {
    const user = await requireUser(c);
    const eventId = c.req.param('eventId');
    const now = c.var.deps.now();
    const limits = ephemeralLimits(c.env);

    const existing = await findEphemeralEvent(c.env.DB, eventId);
    if (!existing || existing.owner_user_id !== user.id || now >= existing.purge_at) {
      throw notFound('Event');
    }
    if (existing.moderation_status === 'hidden') {
      throw new ApiError(403, 'event_hidden', 'This event has been hidden by a moderator');
    }

    const input = await readJson(c, settingsSchema);
    // Archiving and withdrawing downloads stay available to fix problems; anything else is a
    // protected write.
    if (!isRemediationOnly(input)) await requireEligible(c, user, 'temporary_event');
    const visibility = { ...effectiveEphemeralVisibility(existing), ...input.visibility };
    if (input.allowDataDownload !== undefined) {
      visibility.allowDataDownload = input.allowDataDownload;
    }

    const nextEndsAt =
      input.endsAt !== undefined
        ? resolveEndsAt(now, existing.created_at, limits.maxDurationDays, { endsAt: input.endsAt })
        : existing.ends_at;
    const nextPurgeAt =
      input.endsAt !== undefined ? nextEndsAt + limits.graceDays * DAY_MS : existing.purge_at;
    const nextArchivedAt =
      input.archived === undefined
        ? existing.archived_at
        : input.archived
          ? (existing.archived_at ?? now)
          : null;

    const [result] = await c.env.DB.batch<EphemeralRulesetRow>([
      c.env.DB.prepare(
        `UPDATE ephemeral_rulesets
         SET visibility_config_json = ?, allow_data_download = ?,
             ends_at = ?, purge_at = ?, archived_at = ?,
             name_json = ?, description_json = ?, updated_at = ?
         WHERE id = ? AND owner_user_id = ? RETURNING *`,
      ).bind(
        JSON.stringify(visibility),
        Number(visibility.allowDataDownload),
        nextEndsAt,
        nextPurgeAt,
        nextArchivedAt,
        input.name === undefined ? existing.name_json : JSON.stringify(input.name),
        input.description === undefined
          ? existing.description_json
          : JSON.stringify(input.description),
        now,
        eventId,
        user.id,
      ),
      auditStatement(c.env.DB, {
        actorUserId: user.id,
        action: 'ephemeral_event.settings',
        targetType: 'ephemeral_ruleset',
        targetId: eventId,
        metadata: { changes: input },
        now,
      }),
    ]);

    return c.json({ event: ephemeralEventAdminJson(result!.results[0]!, now) });
  })

  .delete('/:eventId', async (c) => {
    const user = await requireUser(c);
    const eventId = c.req.param('eventId');
    const now = c.var.deps.now();

    const existing = await findEphemeralEvent(c.env.DB, eventId);
    if (!existing || existing.owner_user_id !== user.id) {
      throw notFound('Event');
    }

    await deleteEphemeralEvent(c.env, existing, user.id, now, 'ephemeral_event.delete');
    return c.json({ ok: true });
  });
