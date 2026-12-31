import {
  localizedDescriptionSchema,
  localizedNameSchema,
  normalizeFileMap,
  unpackBundleZip,
} from '@rbd/core';
import { Hono } from 'hono';
import { z } from 'zod';
import { decodeBase64 } from '../crypto.js';
import { changeVisibility, ephemeralEventAdminJson } from '../db.js';
import {
  createEvent,
  DAY_MS,
  deleteEphemeralEvent,
  effectiveEphemeralVisibility,
  exportEphemeralResponse,
  ephemeralLimits,
  findEphemeralEvent,
  hotfixEvent,
  loadEphemeralCompiled,
  readCurrentEvent,
  requireWritableEvent,
  resolveEndsAt,
  updateEvent,
} from '../ephemeral.js';
import {
  acknowledgementSchema,
  hotfixResolutionSchema,
  refuseHotfixDiscard,
  readDumpAudience,
  readExportQuery,
} from '../rulesets.js';
import { eventHotfixSteps, hasOneHotfixInput, hotfixInputSchema, hotfixManagementJson, ONE_HOTFIX_INPUT, parseHotfix } from '../hotfixes.js';
import { ApiError, notFound, readJson } from '../http.js';
import { requireEligible } from '../eligibility.js';
import { accountRateLimit, rateLimit, requireUser } from '../middleware.js';
import {
  eventSettingsVersion,
  expectedSettings,
  requireSameSettings,
  requireSettingsVersion,
  untilWritten,
  updateColumns,
  writeIfUnchanged,
} from '../settings.js';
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

/** One request can hold many edits, but one that allows something takes two (409, then the acknowledgement). */
const HOTFIXES_PER_HOUR = 60;

const eventHotfixSchema = hotfixInputSchema
  .extend({
    expectedRevision: z.number().int().positive().optional(),
    acknowledgeNewlyAllowed: acknowledgementSchema.optional(),
  })
  .refine(hasOneHotfixInput, ONE_HOTFIX_INPUT);

const settingsSchema = z
  .object({
    ...expectedSettings,
    visibility: visibilityPatchSchema,
    allowDataDownload: z.boolean(),
    endsAt: z.number().int().positive(),
    archived: z.boolean(),
    name: localizedNameSchema,
    description: localizedDescriptionSchema,
  })
  .partial()
  .strict();

function isRemediationOnly(input: Omit<z.infer<typeof settingsSchema>, 'expectedSettingsVersion'>): boolean {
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
    refuseHotfixDiscard(input.hotfixResolution);
    const { event: updated, diagnostics, review } = await updateEvent(c, user, event, {
      files: extractFiles(input),
      acknowledgement: input.acknowledgeNewlyAllowed,
      expectedRevision: input.expectedRevision,
    });
    return c.json({ ok: true, event: ephemeralEventAdminJson(updated, c.var.deps.now()), diagnostics, review });
  })

  /** The temporary rulings in force, what they change, and their history. For the creator only. */
  .get('/:eventId/hotfix', async (c) => {
    const user = await requireUser(c);
    const find = async () => {
      const event = await findEphemeralEvent(c.env.DB, c.req.param('eventId'));
      if (!event || event.owner_user_id !== user.id || c.var.deps.now() >= event.purge_at) throw notFound('Event');
      return event;
    };
    return c.json(
      await readCurrentEvent(find, async (event) => {
        const [compiled, steps] = await Promise.all([loadEphemeralCompiled(c.env.STORAGE, event), eventHotfixSteps(c.env.DB, event)]);
        return { revision: event.revision, ...hotfixManagementJson(compiled, parseHotfix(event.hotfix_json), steps) };
      }),
    );
  })

  /** Temporary rulings on the published files; they have their own limit and no waiting time. */
  .post('/:eventId/hotfix', async (c) => {
    const user = await requireUser(c);
    await requireEligible(c, user, 'temporary_event');
    const event = await requireWritableEvent(c, user, c.req.param('eventId'));
    await accountRateLimit(c, 'event-hotfix', user.id, HOTFIXES_PER_HOUR);
    const input = await readJson(c, eventHotfixSchema);
    const { event: updated, diagnostics, review } = await hotfixEvent(c, user, event, {
      hotfix: input.hotfix,
      change: input.change,
      acknowledgement: input.acknowledgeNewlyAllowed,
      expectedRevision: input.expectedRevision,
    });
    return c.json({ ok: true, event: ephemeralEventAdminJson(updated, c.var.deps.now()), diagnostics, review });
  })

  .patch('/:eventId/settings', async (c) => {
    const user = await requireUser(c);
    const eventId = c.req.param('eventId');
    const now = c.var.deps.now();
    const db = c.env.DB;
    const limits = ephemeralLimits(c.env);
    const find = async () => {
      const event = await findEphemeralEvent(db, eventId);
      if (!event || event.owner_user_id !== user.id || now >= event.purge_at) throw notFound('Event');
      if (event.moderation_status === 'hidden') {
        throw new ApiError(403, 'event_hidden', 'This event has been hidden by a moderator');
      }
      return event;
    };
    await find();
    const { expectedSettingsVersion, ...input } = await readJson(c, settingsSchema);
    // Archiving and withdrawing downloads stay available to fix problems, and build on whatever the settings
    // are by now; anything else is a protected write.
    const withdraws = isRemediationOnly(input);
    if (!withdraws) await requireEligible(c, user, 'temporary_event');
    const setsTexts = input.name !== undefined || input.description !== undefined;

    const updated = await untilWritten(async () => {
      const row = await find();
      if (!withdraws) requireSameSettings(eventSettingsVersion(row), expectedSettingsVersion, { texts: setsTexts });
      const visibility = changeVisibility(effectiveEphemeralVisibility(row), input.visibility, input.allowDataDownload);
      if (!withdraws) requireSettingsVersion(expectedSettingsVersion);
      const endsAt =
        input.endsAt === undefined
          ? undefined
          : resolveEndsAt(now, row.created_at, limits.maxDurationDays, { endsAt: input.endsAt });
      const values: Partial<EphemeralRulesetRow> = {
        visibility_config_json: JSON.stringify(visibility),
        allow_data_download: Number(visibility.allowDataDownload),
        ...(endsAt !== undefined && { ends_at: endsAt, purge_at: endsAt + limits.graceDays * DAY_MS }),
        ...(input.archived !== undefined && { archived_at: input.archived ? (row.archived_at ?? now) : null }),
        // Left alone otherwise: an update published meanwhile may have changed them.
        ...(input.name !== undefined && { name_json: JSON.stringify(input.name) }),
        ...(input.description !== undefined && { description_json: JSON.stringify(input.description) }),
        updated_at: now,
      };
      return writeIfUnchanged(
        db,
        'ephemeral_rulesets',
        row,
        [
          'visibility_config_json',
          'allow_data_download',
          'ends_at',
          'purge_at',
          'archived_at',
          'moderation_status',
          ...(setsTexts ? (['name_json', 'description_json'] as const) : []),
        ],
        {
          actorUserId: user.id,
          action: 'ephemeral_event.settings',
          targetType: 'ephemeral_ruleset',
          targetId: eventId,
          metadata: { changes: input },
          now,
        },
        (onlyIf) => [updateColumns<EphemeralRulesetRow>(db, 'ephemeral_rulesets', eventId, values, onlyIf)],
      );
    });

    // What is visible, or whether the event has ended, may differ now.
    await watchTargetChanged(c, 'ephemeral_ruleset', eventId);
    return c.json({ event: ephemeralEventAdminJson(updated, now) });
  })

  /** The creator's own export, which the export policy does not limit. */
  .get('/:eventId/dump', async (c) => {
    const user = await requireUser(c);
    const find = async () => {
      const event = await findEphemeralEvent(c.env.DB, c.req.param('eventId'));
      if (!event || event.owner_user_id !== user.id || c.var.deps.now() >= event.purge_at) {
        throw notFound('Event');
      }
      if (event.moderation_status === 'hidden') {
        throw new ApiError(403, 'event_hidden', 'This event has been hidden by a moderator');
      }
      return event;
    };
    return readCurrentEvent(find, async (event) => {
      const audience = readDumpAudience(c);
      return exportEphemeralResponse(c, {
        ...readExportQuery(c),
        event,
        filename: `event-${event.id}-rev-${event.revision}`,
        ...(audience === 'public' && { visibility: effectiveEphemeralVisibility(event) }),
      });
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
