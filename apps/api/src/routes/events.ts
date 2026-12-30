import {
  localizedDescriptionSchema,
  localizedNameSchema,
  normalizeFileMap,
  unpackBundleZip,
} from '@rbd/core';
import { Hono } from 'hono';
import { z } from 'zod';
import { decodeBase64 } from '../crypto.js';
import { auditStatement, changeVisibility, ephemeralEventAdminJson } from '../db.js';
import {
  createEvent,
  DAY_MS,
  deleteEphemeralEvent,
  effectiveEphemeralVisibility,
  exportEphemeralResponse,
  ephemeralLimits,
  findEphemeralEvent,
  hotfixEvent,
  requireWritableEvent,
  resolveEndsAt,
  updateEvent,
} from '../ephemeral.js';
import {
  acknowledgementSchema,
  effectiveHotfixSchema,
  hotfixResolutionSchema,
  readDumpAudience,
  readExportQuery,
} from '../rulesets.js';
import { ApiError, notFound, readJson } from '../http.js';
import { requireEligible } from '../eligibility.js';
import { accountRateLimit, rateLimit, requireUser } from '../middleware.js';
import type { AppEnv, EphemeralRulesetRow } from '../types.js';
import { watchTargetChanged } from '../watch.js';

const HOUR_MS = 60 * 60_000;

export const visibilityPatchSchema = z
  .object({
    showGeneralRules: z.boolean(),
    showGroups: z.boolean(),
    showKillerOverrides: z.boolean(),
    showNotesInCrafter: z.boolean(),
    allowTextExport: z.boolean(),
    allowDataDownload: z.boolean(),
  })
  .partial()
  .strict();

const bundleFieldsSchema = z.object({
  files: z.record(z.string(), z.string()).optional(),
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

const updateEventBundleSchema = bundleFieldsSchema
  .extend({
    /** The event revision that was reviewed. */
    expectedRevision: z.number().int().positive().optional(),
    hotfixResolution: hotfixResolutionSchema.optional(),
  })
  .refine(({ files, zipBase64 }) => (files === undefined) !== (zipBase64 === undefined), {
    message: 'Provide either "files" or "zipBase64"',
  });

const HOTFIXES_PER_HOUR = 20;

const eventHotfixSchema = z.object({
  /** `null` withdraws the live hotfix. */
  hotfix: effectiveHotfixSchema.nullable(),
  expectedRevision: z.number().int().positive().optional(),
  acknowledgeNewlyAllowed: acknowledgementSchema.optional(),
});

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
    const { files, zipBase64, acknowledgeNewlyAllowed, ...options } = await readJson(c, createEventSchema);
    const { event, diagnostics, review } = await createEvent(c, user, {
      ...options,
      files: extractFiles({ files, zipBase64 }),
      acknowledgement: acknowledgeNewlyAllowed,
    });
    return c.json(
      { ok: true, event: ephemeralEventAdminJson(event, c.var.deps.now()), diagnostics, review },
      201,
    );
  })

  /** A formal update by direct upload, for events that no project manages. */
  .put('/:eventId', async (c) => {
    const user = await requireUser(c);
    await requireEligible(c, user, 'temporary_event');
    const event = await requireWritableEvent(c, user, c.req.param('eventId'));
    if (event.project_id !== null) {
      throw new ApiError(
        409,
        'event_managed_by_project',
        'This event is published from a project; update the project and publish it to the event',
        { projectId: event.project_id },
      );
    }
    await accountRateLimit(c, 'event-update', user.id, 60);
    const input = await readJson(c, updateEventBundleSchema);
    const { event: updated, diagnostics, review } = await updateEvent(c, user, event, {
      files: extractFiles(input),
      acknowledgement: input.acknowledgeNewlyAllowed,
      expectedRevision: input.expectedRevision,
      hotfixResolution: input.hotfixResolution,
    });
    return c.json({ ok: true, event: ephemeralEventAdminJson(updated, c.var.deps.now()), diagnostics, review });
  })

  /** An emergency overlay on the published files; it has its own limit and no waiting time. */
  .post('/:eventId/hotfix', async (c) => {
    const user = await requireUser(c);
    await requireEligible(c, user, 'temporary_event');
    const event = await requireWritableEvent(c, user, c.req.param('eventId'));
    await accountRateLimit(c, 'event-hotfix', user.id, HOTFIXES_PER_HOUR);
    const input = await readJson(c, eventHotfixSchema);
    const { event: updated, diagnostics, review } = await hotfixEvent(c, user, event, {
      hotfix: input.hotfix,
      acknowledgement: input.acknowledgeNewlyAllowed,
      expectedRevision: input.expectedRevision,
    });
    return c.json({ ok: true, event: ephemeralEventAdminJson(updated, c.var.deps.now()), diagnostics, review });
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
    const visibility = changeVisibility(effectiveEphemeralVisibility(existing), input.visibility, input.allowDataDownload);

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

    // What is visible, or whether the event has ended, may differ now.
    await watchTargetChanged(c, 'ephemeral_ruleset', eventId);
    return c.json({ event: ephemeralEventAdminJson(result!.results[0]!, now) });
  })

  /** The creator's own export, which the export policy does not limit. */
  .get('/:eventId/dump', async (c) => {
    const user = await requireUser(c);
    const event = await findEphemeralEvent(c.env.DB, c.req.param('eventId'));
    if (!event || event.owner_user_id !== user.id || c.var.deps.now() >= event.purge_at) {
      throw notFound('Event');
    }
    if (event.moderation_status === 'hidden') {
      throw new ApiError(403, 'event_hidden', 'This event has been hidden by a moderator');
    }
    const audience = readDumpAudience(c);
    return exportEphemeralResponse(c, {
      ...readExportQuery(c),
      event,
      filename: `event-${event.id}-rev-${event.revision}`,
      ...(audience === 'public' && { visibility: effectiveEphemeralVisibility(event) }),
    });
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
