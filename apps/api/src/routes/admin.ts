import type { D1Result } from '@cloudflare/workers-types';
import { Hono } from 'hono';
import { z } from 'zod';
import { otherActiveAdmin } from '../accounts.js';
import {
  abuseReportJson,
  auditStatement,
  ephemeralEventAdminJson,
  isUniqueViolation,
  orgAdminJson,
  orgJson,
  orgRequestJson,
  rulesetModerationJson,
  userJson,
  versionJson,
} from '../db.js';
import { pauseLinks } from '../github/sync.js';
import {
  addCalendarMonths,
  CLEAR_PENDING,
  discordVerificationJson,
  evaluateEligibility,
  ownsSuspendedOrg,
  RECONFIRM_MONTHS,
} from '../eligibility.js';
import { deleteEphemeralEvent, findEphemeralEvent } from '../ephemeral.js';
import { ApiError, notFound, parseWith, readJson } from '../http.js';
import { requirePlatformRole } from '../middleware.js';
import { listVersions } from '../rulesets.js';
import type {
  AbuseReportRow,
  AppEnv,
  EphemeralRulesetRow,
  OrgRequestRow,
  OrgRow,
  RulesetRow,
  UserRow,
  VersionRow,
} from '../types.js';
import { watchOrgChanged, watchTargetChanged } from '../watch.js';

const reviewSchema = z
  .object({
    decision: z.enum(['approve', 'reject']),
    feedback: z.string().trim().max(4000).default(''),
  })
  .refine(({ decision, feedback }) => decision === 'approve' || feedback !== '', {
    path: ['feedback'],
    message: 'Tell the applicant why the request is rejected',
  });

const representativeReviewSchema = z
  .object({
    decision: z.enum(['confirm', 'reject']),
    feedback: z.string().trim().max(4000).default(''),
    /** The submission the reviewer looked at (`submittedAt`); a newer or withdrawn one is refused. */
    submittedAt: z.number().int(),
  })
  .refine(({ decision, feedback }) => decision === 'confirm' || feedback !== '', {
    path: ['feedback'],
    message: 'Tell the owner why the evidence is not enough',
  });

const roleSchema = z.object({ platformRole: z.enum(['user', 'reviewer', 'admin']) });

const suspendOrgSchema = z.object({
  reason: z.string().trim().min(1).max(2000),
});

const optionalReasonSchema = z.object({
  reason: z.string().trim().max(2000).default(''),
});

const rulesetModerationSchema = z
  .object({
    status: z.enum(['active', 'unlisted', 'hidden']),
    reason: z.string().trim().max(2000).default(''),
  })
  .refine(({ status, reason }) => status === 'active' || reason !== '', {
    path: ['reason'],
    message: 'Provide a reason when unlisting or hiding a ruleset',
  });

const versionModerationSchema = z
  .object({
    hidden: z.boolean(),
    reason: z.string().trim().max(2000).default(''),
  })
  .refine(({ hidden, reason }) => !hidden || reason !== '', {
    path: ['reason'],
    message: 'Provide a reason when hiding a version',
  });

const eventModerationSchema = z
  .object({
    status: z.enum(['active', 'hidden']),
    reason: z.string().trim().max(2000).default(''),
  })
  .refine(({ status, reason }) => status === 'active' || reason !== '', {
    path: ['reason'],
    message: 'Provide a reason when hiding a temporary event',
  });

const moderateGallerySchema = z
  .object({
    status: z.enum(['active', 'hidden']),
    reason: z.string().trim().max(2000).default(''),
  })
  .refine(({ status, reason }) => status === 'active' || reason !== '', {
    path: ['reason'],
    message: 'Provide a reason when hiding a gallery',
  });

const suspendUserSchema = z.object({
  reason: z.string().trim().min(1).max(2000),
  deleteEphemeralEvents: z.boolean().default(false),
});

const resolveReportSchema = z.object({
  status: z.enum(['open', 'resolved', 'dismissed']),
  resolutionNote: z.string().trim().max(2000).default(''),
});

/** Mounted at `/api/admin`. */
export const adminRoutes = new Hono<AppEnv>()
  .get('/org-requests', async (c) => {
    await requirePlatformRole(c, 'reviewer', 'admin');
    const { status } = parseWith(
      z.object({ status: z.enum(['pending', 'approved', 'rejected']).optional() }),
      c.req.query(),
    );
    const db = c.env.DB;
    const now = c.var.deps.now();
    const { results } = await db.prepare(
      `SELECT q.*, v.discord_username AS reviewer_username
       FROM org_registration_requests q
       LEFT JOIN users v ON v.id = q.reviewer_user_id
       WHERE ?1 IS NULL OR q.status = ?1
       ORDER BY q.created_at DESC`,
    )
      .bind(status ?? null)
      .all<OrgRequestRow & { reviewer_username: string | null }>();
    const applicants = new Map<string, UserRow>();
    for (const row of results) {
      if (applicants.has(row.applicant_user_id)) continue;
      const applicant = await db
        .prepare('SELECT * FROM users WHERE id = ?')
        .bind(row.applicant_user_id)
        .first<UserRow>();
      if (applicant) applicants.set(applicant.id, applicant);
    }
    const requests = [];
    for (const row of results) {
      const applicant = applicants.get(row.applicant_user_id)!;
      requests.push({
        ...orgRequestJson(row),
        applicant: {
          id: row.applicant_user_id,
          username: applicant.discord_username,
          displayName: applicant.discord_display_name,
          discord: discordVerificationJson(applicant, now),
          // What approval will check now, and what was checked when they applied.
          eligibilityNow:
            row.status === 'pending'
              ? evaluateEligibility(applicant, 'org_owner', {
                  now,
                  ownsSuspendedOrg: await ownsSuspendedOrg(db, applicant.id),
                })
              : null,
          eligibilityAtApplication:
            row.applicant_eligibility_json === null
              ? null
              : (JSON.parse(row.applicant_eligibility_json) as unknown),
        },
        reviewerUsername: row.reviewer_username,
      });
    }
    return c.json({ requests });
  })

  .post('/org-requests/:requestId/review', async (c) => {
    const reviewer = await requirePlatformRole(c, 'reviewer', 'admin');
    const { decision, feedback } = await readJson(c, reviewSchema);
    const db = c.env.DB;
    const now = c.var.deps.now();
    const requestId = c.req.param('requestId');
    const orgId = decision === 'approve' ? crypto.randomUUID() : null;

    if (decision === 'approve') {
      // Re-validated at approval: eligibility can lapse while a request waits.
      const pending = await db
        .prepare(`SELECT * FROM org_registration_requests WHERE id = ? AND status = 'pending'`)
        .bind(requestId)
        .first<OrgRequestRow>();
      if (pending) {
        const applicant = (await db
          .prepare('SELECT * FROM users WHERE id = ?')
          .bind(pending.applicant_user_id)
          .first<UserRow>())!;
        const eligibility = evaluateEligibility(applicant, 'org_owner', {
          now,
          ownsSuspendedOrg: await ownsSuspendedOrg(db, applicant.id),
        });
        if (!eligibility.eligible) {
          throw new ApiError(
            409,
            'applicant_ineligible',
            `The applicant no longer meets the owner requirements: ${eligibility.unmet.map((r) => r.code).join(', ')}`,
            { eligibility },
          );
        }
        const guildCheckExpired =
          pending.representative_method === 'discord_guild' &&
          (pending.representative_verified_at === null ||
            now >= addCalendarMonths(pending.representative_verified_at, RECONFIRM_MONTHS));
        if (pending.representative_method === null || guildCheckExpired) {
          throw new ApiError(
            409,
            'representative_evidence_missing',
            'The request has no current representative verification; reject it and ask the applicant to reapply',
          );
        }
      }
    }

    const statements = [
      db
        .prepare(
          `UPDATE org_registration_requests SET status = ?, reviewer_user_id = ?,
             review_feedback = ?, approved_org_id = ?, reviewed_at = ?, updated_at = ?
           WHERE id = ? AND status = 'pending' RETURNING *`,
        )
        .bind(
          decision === 'approve' ? 'approved' : 'rejected',
          reviewer.id,
          feedback,
          orgId,
          now,
          now,
          requestId,
        ),
    ];
    if (orgId) {
      // These select by the new organization's ID, so they do nothing when the update above did
      // not match a pending request.
      statements.push(
        db
          .prepare(
            `INSERT INTO organizations (id, slug, name, description, contact_url, owner_user_id,
               created_at, updated_at, representative_method, representative_guild_id,
               representative_guild_name, representative_basis, representative_verified_at,
               representative_verified_user_id, representative_reviewer_user_id)
             SELECT approved_org_id, proposed_slug, proposed_name, description, contact_url,
               applicant_user_id, ?2, ?2, representative_method, representative_guild_id,
               representative_guild_name, representative_basis,
               CASE WHEN representative_method = 'discord_guild'
                 THEN representative_verified_at ELSE ?2 END,
               applicant_user_id, ?3
             FROM org_registration_requests WHERE approved_org_id = ?1 RETURNING *`,
          )
          .bind(orgId, now, reviewer.id),
        db
          .prepare(
            `INSERT INTO org_members (org_id, user_id, role, joined_at)
             SELECT id, owner_user_id, 'owner', ?2 FROM organizations WHERE id = ?1`,
          )
          .bind(orgId, now),
      );
    }

    let results: D1Result[];
    try {
      results = await db.batch(statements);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      throw new ApiError(409, 'slug_taken', 'An organization with this slug already exists');
    }
    const request = results[0]!.results[0] as OrgRequestRow | undefined;
    if (!request) {
      const exists = await db
        .prepare('SELECT 1 FROM org_registration_requests WHERE id = ?')
        .bind(requestId)
        .first();
      if (!exists) throw notFound('Request');
      throw new ApiError(409, 'already_reviewed', 'This request has already been reviewed');
    }
    await auditStatement(db, {
      actorUserId: reviewer.id,
      action: `org_request.${decision}`,
      targetType: 'org_registration_request',
      targetId: requestId,
      metadata: { proposedSlug: request.proposed_slug, feedback, orgId },
      now,
    }).run();
    const org = results[1]?.results[0] as OrgRow | undefined;
    return c.json({ request: orgRequestJson(request), org: org ? orgJson(org) : null });
  })

  .get('/representative-rechecks', async (c) => {
    await requirePlatformRole(c, 'reviewer', 'admin');
    const db = c.env.DB;
    const now = c.var.deps.now();
    const { results } = await db
      .prepare(
        `SELECT o.*, u.discord_username AS owner_username FROM organizations o
         JOIN users u ON u.id = o.owner_user_id
         WHERE o.representative_pending_at IS NOT NULL ORDER BY o.representative_pending_at`,
      )
      .all<OrgRow & { owner_username: string }>();
    return c.json({
      rechecks: results.map((row) => ({
        org: orgAdminJson(row, now),
        ownerUsername: row.owner_username,
        /** False when the submission predates an ownership change: it can only be rejected. */
        submittedByOwner: row.representative_pending_user_id === row.owner_user_id,
        method: row.representative_pending_method,
        evidence: row.representative_pending_evidence,
        guild:
          row.representative_pending_method === 'discord_guild'
            ? {
                guildId: row.representative_pending_guild_id,
                guildName: row.representative_pending_guild_name,
                basis: row.representative_pending_basis,
                checkedAt: row.representative_pending_checked_at,
              }
            : null,
        approvedGuild:
          row.representative_guild_id === null
            ? null
            : { guildId: row.representative_guild_id, guildName: row.representative_guild_name },
        submittedAt: row.representative_pending_at,
      })),
    });
  })

  .post('/organizations/:orgId/representative/review', async (c) => {
    const reviewer = await requirePlatformRole(c, 'reviewer', 'admin');
    const { decision, feedback, submittedAt } = await readJson(c, representativeReviewSchema);
    const db = c.env.DB;
    const now = c.var.deps.now();
    const orgId = c.req.param('orgId');
    const org = await db
      .prepare('SELECT * FROM organizations WHERE id = ? AND representative_pending_at IS NOT NULL')
      .bind(orgId)
      .first<OrgRow>();
    if (!org) throw notFound('Pending representative re-check');
    const stale = () =>
      new ApiError(
        409,
        'representative_review_stale',
        'The re-check changed or the organization has a new owner since you loaded it; reload it',
      );
    if (org.representative_pending_at !== submittedAt) throw stale();
    let updated: OrgRow | null;
    if (decision === 'confirm') {
      // Evidence counts only for the owner who submitted it.
      if (org.representative_pending_user_id !== org.owner_user_id) throw stale();
      const owner = (await db
        .prepare('SELECT * FROM users WHERE id = ?')
        .bind(org.owner_user_id)
        .first<UserRow>())!;
      const eligibility = evaluateEligibility(owner, 'org_owner', {
        now,
        ownsSuspendedOrg: await ownsSuspendedOrg(db, owner.id),
      });
      if (!eligibility.eligible) {
        throw new ApiError(409, 'applicant_ineligible', 'The owner no longer meets the owner requirements', {
          eligibility,
        });
      }
      // A confirmed server check binds the organization to that server (later renewals of it are
      // automatic). Confirmed manual evidence keeps any approved server.
      updated = await db
        .prepare(
          `UPDATE organizations SET
             representative_method = representative_pending_method,
             representative_guild_id = CASE WHEN representative_pending_method = 'discord_guild'
               THEN representative_pending_guild_id ELSE representative_guild_id END,
             representative_guild_name = CASE WHEN representative_pending_method = 'discord_guild'
               THEN representative_pending_guild_name ELSE representative_guild_name END,
             representative_basis = CASE WHEN representative_pending_method = 'discord_guild'
               THEN representative_pending_basis ELSE NULL END,
             representative_verified_at = ?1, representative_verified_user_id = owner_user_id,
             representative_reviewer_user_id = ?2, representative_owner_changed_at = NULL,
             representative_review_feedback = ?3, ${CLEAR_PENDING}, updated_at = ?1
           WHERE id = ?4 AND representative_pending_at = ?5
             AND representative_pending_user_id = owner_user_id AND owner_user_id = ?6
           RETURNING *`,
        )
        .bind(now, reviewer.id, feedback || null, orgId, submittedAt, org.owner_user_id)
        .first<OrgRow>();
    } else {
      updated = await db
        .prepare(
          `UPDATE organizations SET ${CLEAR_PENDING}, representative_review_feedback = ?1,
             updated_at = ?2
           WHERE id = ?3 AND representative_pending_at = ?4 RETURNING *`,
        )
        .bind(feedback, now, orgId, submittedAt)
        .first<OrgRow>();
    }
    if (!updated) throw stale();
    await auditStatement(db, {
      actorUserId: reviewer.id,
      action: `org.representative.${decision}`,
      targetType: 'organization',
      targetId: orgId,
      metadata: {
        orgSlug: org.slug,
        method: org.representative_pending_method,
        guildId: org.representative_pending_guild_id,
        ownerUserId: org.owner_user_id,
        feedback,
      },
      now,
    }).run();
    return c.json({ org: orgAdminJson(updated, now) });
  })

  .get('/users', async (c) => {
    await requirePlatformRole(c, 'admin');
    const { results } = await c.env.DB.prepare(
      'SELECT * FROM users ORDER BY created_at DESC',
    ).all<UserRow>();
    return c.json({ users: results.map(userJson) });
  })

  .patch('/users/:userId/role', async (c) => {
    const admin = await requirePlatformRole(c, 'admin');
    const { platformRole } = await readJson(c, roleSchema);
    const db = c.env.DB;
    const userId = c.req.param('userId');
    const now = c.var.deps.now();
    const before = await db
      .prepare('SELECT * FROM users WHERE id = ?')
      .bind(userId)
      .first<UserRow>();
    if (!before) throw notFound('User');
    const updated = await db
      .prepare(
        `UPDATE users SET platform_role = ?1, updated_at = ?2
         WHERE id = ?3 AND (?1 = 'admin' OR platform_role != 'admin'
           OR EXISTS (${otherActiveAdmin(3)}))
         RETURNING *`,
      )
      .bind(platformRole, now, userId)
      .first<UserRow>();
    if (!updated) {
      throw new ApiError(409, 'last_admin', 'The last remaining admin cannot be demoted');
    }
    await auditStatement(db, {
      actorUserId: admin.id,
      action: 'user.role',
      targetType: 'user',
      targetId: userId,
      metadata: { from: before.platform_role, to: platformRole },
      now,
    }).run();
    return c.json({ user: userJson(updated) });
  })

  .post('/users/:userId/suspend', async (c) => {
    const admin = await requirePlatformRole(c, 'admin');
    const { reason, deleteEphemeralEvents } = await readJson(c, suspendUserSchema);
    const db = c.env.DB;
    const userId = c.req.param('userId');
    const now = c.var.deps.now();

    if (userId === admin.id) {
      throw new ApiError(409, 'cannot_suspend_self', 'You cannot suspend your own account');
    }
    const target = await db.prepare('SELECT * FROM users WHERE id = ?').bind(userId).first<UserRow>();
    if (!target) throw notFound('User');
    if (target.suspended_at !== null) {
      throw new ApiError(409, 'already_suspended', 'This user is already suspended');
    }
    if (target.platform_role === 'admin') {
      const adminCount =
        (await db
          .prepare("SELECT COUNT(*) AS cnt FROM users WHERE platform_role = 'admin' AND suspended_at IS NULL")
          .first<number>('cnt')) ?? 0;
      if (adminCount <= 1) {
        throw new ApiError(409, 'last_admin', 'The last active admin cannot be suspended');
      }
    }

    const updated = await db
      .prepare(
        `UPDATE users
         SET suspended_at = ?1, suspended_reason = ?2, suspended_by_user_id = ?3, updated_at = ?1
         WHERE id = ?4 RETURNING *`,
      )
      .bind(now, reason, admin.id, userId)
      .first<UserRow>();

    let deletedEvents = 0;
    if (deleteEphemeralEvents) {
      const { results: userEvents } = await db
        .prepare('SELECT * FROM ephemeral_rulesets WHERE owner_user_id = ?')
        .bind(userId)
        .all<EphemeralRulesetRow>();
      for (const ev of userEvents) {
        await deleteEphemeralEvent(c.env, ev, admin.id, now, 'ephemeral_event.admin_delete');
        deletedEvents += 1;
      }
    }

    await auditStatement(db, {
      actorUserId: admin.id,
      action: 'user.suspend',
      targetType: 'user',
      targetId: userId,
      metadata: { username: target.discord_username, reason, deletedEvents },
      now,
    }).run();
    return c.json({ user: userJson(updated!), deletedEvents });
  })

  .post('/users/:userId/restore', async (c) => {
    const admin = await requirePlatformRole(c, 'admin');
    const { reason } = await readJson(c, optionalReasonSchema);
    const db = c.env.DB;
    const userId = c.req.param('userId');
    const now = c.var.deps.now();

    const updated = await db
      .prepare(
        `UPDATE users
         SET suspended_at = NULL, suspended_reason = NULL, suspended_by_user_id = NULL, updated_at = ?1
         WHERE id = ?2 AND suspended_at IS NOT NULL RETURNING *`,
      )
      .bind(now, userId)
      .first<UserRow>();
    if (!updated) {
      const exists = await db.prepare('SELECT 1 FROM users WHERE id = ?').bind(userId).first();
      if (!exists) throw notFound('User');
      throw new ApiError(409, 'not_suspended', 'This user is not suspended');
    }
    await auditStatement(db, {
      actorUserId: admin.id,
      action: 'user.restore',
      targetType: 'user',
      targetId: userId,
      metadata: { username: updated.discord_username, reason },
      now,
    }).run();
    return c.json({ user: userJson(updated) });
  })

  .get('/events', async (c) => {
    await requirePlatformRole(c, 'admin');
    const now = c.var.deps.now();
    const { q } = parseWith(z.object({ q: z.string().trim().max(128).optional() }), c.req.query());
    const { results } = await c.env.DB.prepare(
      `SELECT e.*, u.discord_username AS owner_username,
              u.discord_display_name AS owner_display_name,
              u.suspended_at AS owner_suspended_at
       FROM ephemeral_rulesets e
       JOIN users u ON u.id = e.owner_user_id
       ORDER BY e.created_at DESC
       LIMIT 200`,
    ).all<
      EphemeralRulesetRow & {
        owner_username: string;
        owner_display_name: string | null;
        owner_suspended_at: number | null;
      }
    >();
    const needle = q?.toLowerCase();
    const events = results
      .map((row) => ({
        ...ephemeralEventAdminJson(row, now),
        owner: {
          id: row.owner_user_id,
          username: row.owner_username,
          displayName: row.owner_display_name,
          suspendedAt: row.owner_suspended_at,
        },
      }))
      .filter((item) => {
        if (!needle) return true;
        return (
          item.id.toLowerCase().includes(needle) ||
          item.owner.username.toLowerCase().includes(needle) ||
          JSON.stringify(item.name).toLowerCase().includes(needle)
        );
      });
    return c.json({ events });
  })

  .patch('/events/:eventId/moderation', async (c) => {
    const admin = await requirePlatformRole(c, 'admin');
    const { status, reason } = await readJson(c, eventModerationSchema);
    const eventId = c.req.param('eventId');
    const now = c.var.deps.now();

    const before = await findEphemeralEvent(c.env.DB, eventId);
    if (!before) throw notFound('Event');

    const updated = await c.env.DB.prepare(
      `UPDATE ephemeral_rulesets
       SET moderation_status = ?1, moderation_reason = ?2, moderated_by_user_id = ?3,
           moderated_at = ?4, updated_at = ?5
       WHERE id = ?6 RETURNING *`,
    )
      .bind(
        status,
        status === 'active' ? null : reason,
        status === 'active' ? null : admin.id,
        status === 'active' ? null : now,
        now,
        eventId,
      )
      .first<EphemeralRulesetRow>();

    await auditStatement(c.env.DB, {
      actorUserId: admin.id,
      action: 'ephemeral_event.moderation',
      targetType: 'ephemeral_ruleset',
      targetId: eventId,
      metadata: { from: before.moderation_status, to: status, reason },
      now,
    }).run();
    await watchTargetChanged(c, 'ephemeral_ruleset', eventId);
    return c.json({ event: ephemeralEventAdminJson(updated!, now) });
  })

  .delete('/events/:eventId', async (c) => {
    const admin = await requirePlatformRole(c, 'admin');
    const eventId = c.req.param('eventId');
    const now = c.var.deps.now();
    const existing = await findEphemeralEvent(c.env.DB, eventId);
    if (!existing) throw notFound('Event');
    await deleteEphemeralEvent(c.env, existing, admin.id, now, 'ephemeral_event.admin_delete');
    return c.json({ ok: true });
  })

  /** Hides a Build Gallery from everyone but its watchlist, or shows it again. */
  .patch('/galleries/:galleryId/moderation', async (c) => {
    const admin = await requirePlatformRole(c, 'admin');
    const { status, reason } = await readJson(c, moderateGallerySchema);
    const galleryId = c.req.param('galleryId');
    const now = c.var.deps.now();
    const updated = await c.env.DB.prepare(
      `UPDATE watch_galleries SET moderation_status = ?2, moderation_reason = ?3, moderated_by_user_id = ?4,
         moderated_at = ?5, epoch = epoch + 1 WHERE public_id = ?1 RETURNING watchlist_id`,
    )
      .bind(galleryId, status, status === 'hidden' ? reason : null, admin.id, now)
      .first<{ watchlist_id: string }>();
    if (!updated) throw notFound('Gallery');
    await auditStatement(c.env.DB, {
      actorUserId: admin.id,
      action: 'watchlist.gallery.moderate',
      targetType: 'watchlist',
      targetId: updated.watchlist_id,
      metadata: { galleryId, status, reason },
      now,
    }).run();
    return c.json({ galleryId, moderationStatus: status });
  })

  .get('/reports', async (c) => {
    await requirePlatformRole(c, 'reviewer', 'admin');
    const { status } = parseWith(
      z.object({ status: z.enum(['open', 'resolved', 'dismissed']).optional() }),
      c.req.query(),
    );
    const { results } = await c.env.DB.prepare(
      `SELECT r.*, rep.discord_username AS reporter_username,
              res.discord_username AS resolver_username,
              g.moderation_status AS gallery_status, go.slug AS gallery_org_slug,
              gu.id AS gallery_user_id, gu.discord_username AS gallery_username
       FROM abuse_reports r
       LEFT JOIN users rep ON rep.id = r.reporter_user_id
       LEFT JOIN users res ON res.id = r.resolver_user_id
       LEFT JOIN watch_galleries g ON r.target_type = 'build_gallery' AND g.public_id = r.target_id
       LEFT JOIN watchlists gw ON gw.id = g.watchlist_id
       LEFT JOIN users gu ON gu.id = gw.owner_user_id
       LEFT JOIN organizations go ON go.id = gw.org_id
       WHERE ?1 IS NULL OR r.status = ?1
       ORDER BY r.created_at DESC
       LIMIT 200`,
    )
      .bind(status ?? null)
      .all<
        AbuseReportRow & {
          reporter_username: string | null;
          resolver_username: string | null;
          gallery_status: 'active' | 'hidden' | null;
          gallery_org_slug: string | null;
          gallery_user_id: string | null;
          gallery_username: string | null;
        }
      >();
    return c.json({
      reports: results.map((row) => ({
        ...abuseReportJson(row),
        reporterUsername: row.reporter_username,
        resolverUsername: row.resolver_username,
        // Null for other targets, and once the gallery is gone.
        gallery: row.gallery_status && {
          moderationStatus: row.gallery_status,
          owner:
            row.gallery_org_slug === null
              ? { kind: 'user' as const, id: row.gallery_user_id, name: row.gallery_username }
              : { kind: 'org' as const, slug: row.gallery_org_slug },
        },
      })),
    });
  })

  .patch('/reports/:reportId', async (c) => {
    const admin = await requirePlatformRole(c, 'admin');
    const { status, resolutionNote } = await readJson(c, resolveReportSchema);
    const reportId = c.req.param('reportId');
    const now = c.var.deps.now();

    const updated = await c.env.DB.prepare(
      `UPDATE abuse_reports
       SET status = ?1, resolution_note = ?2,
           resolver_user_id = CASE WHEN ?1 = 'open' THEN NULL ELSE ?3 END,
           resolved_at = CASE WHEN ?1 = 'open' THEN NULL ELSE ?4 END
       WHERE id = ?5 RETURNING *`,
    )
      .bind(status, resolutionNote || null, admin.id, now, reportId)
      .first<AbuseReportRow>();
    if (!updated) throw notFound('Report');

    await auditStatement(c.env.DB, {
      actorUserId: admin.id,
      action: 'abuse_report.update',
      targetType: 'abuse_report',
      targetId: reportId,
      metadata: { status, resolutionNote },
      now,
    }).run();
    return c.json({ report: abuseReportJson(updated) });
  })

  .get('/organizations', async (c) => {
    await requirePlatformRole(c, 'admin');
    const db = c.env.DB;
    const now = c.var.deps.now();
    const [orgsRes, rulesetsRes] = await Promise.all([
      db
        .prepare(
          `SELECT o.*, u.discord_username AS owner_username,
                  u.discord_display_name AS owner_display_name,
                  (SELECT COUNT(*) FROM org_members m WHERE m.org_id = o.id) AS member_count,
                  (SELECT COUNT(*) FROM github_project_links l JOIN projects p ON p.id = l.project_id
                   WHERE p.org_id = o.id AND l.enabled = 1 AND l.deleted_at IS NULL)
                    AS active_github_link_count
           FROM organizations o
           JOIN users u ON u.id = o.owner_user_id
           ORDER BY o.created_at DESC`,
        )
        .all<
          OrgRow & {
            owner_username: string;
            owner_display_name: string | null;
            member_count: number;
            active_github_link_count: number;
          }
        >(),
      db
        .prepare(
          `SELECT r.*,
                  (SELECT v.version_tag FROM ruleset_versions v WHERE v.id = r.latest_version_id)
                    AS latest_version_tag,
                  (SELECT COUNT(*) FROM ruleset_versions v WHERE v.ruleset_id = r.id)
                    AS version_count,
                  (SELECT COUNT(*) FROM ruleset_versions v
                   WHERE v.ruleset_id = r.id AND v.hidden_at IS NOT NULL)
                    AS hidden_version_count
           FROM rulesets r
           ORDER BY r.updated_at DESC`,
        )
        .all<
          RulesetRow & {
            latest_version_tag: string | null;
            version_count: number;
            hidden_version_count: number;
          }
        >(),
    ]);
    const rulesetsByOrg = new Map<
      string,
      Array<
        ReturnType<typeof rulesetModerationJson> & {
          latestVersionTag: string | null;
          versionCount: number;
          hiddenVersionCount: number;
        }
      >
    >();
    for (const row of rulesetsRes.results) {
      const list = rulesetsByOrg.get(row.org_id) ?? [];
      list.push({
        ...rulesetModerationJson(row, now),
        latestVersionTag: row.latest_version_tag,
        versionCount: Number(row.version_count),
        hiddenVersionCount: Number(row.hidden_version_count),
      });
      rulesetsByOrg.set(row.org_id, list);
    }
    return c.json({
      organizations: orgsRes.results.map((row) => ({
        ...orgAdminJson(row, now),
        owner: {
          id: row.owner_user_id,
          username: row.owner_username,
          displayName: row.owner_display_name,
        },
        memberCount: Number(row.member_count),
        activeGithubLinkCount: Number(row.active_github_link_count),
        rulesets: rulesetsByOrg.get(row.id) ?? [],
      })),
    });
  })

  .post('/organizations/:orgId/suspend', async (c) => {
    const admin = await requirePlatformRole(c, 'admin');
    const { reason } = await readJson(c, suspendOrgSchema);
    const db = c.env.DB;
    const orgId = c.req.param('orgId');
    const now = c.var.deps.now();

    const results = await db.batch([
      db
        .prepare(
          `UPDATE organizations
           SET suspended_at = ?1, suspended_reason = ?2, suspended_by_user_id = ?3, updated_at = ?1
           WHERE id = ?4 AND suspended_at IS NULL
           RETURNING *`,
        )
        .bind(now, reason, admin.id, orgId),
      db
        .prepare(
          `UPDATE org_invites SET revoked_at = ?1
           WHERE org_id = ?2 AND revoked_at IS NULL
             AND EXISTS (SELECT 1 FROM organizations WHERE id = ?2 AND suspended_at = ?1)
           RETURNING id`,
        )
        .bind(now, orgId),
      db
        .prepare(
          `UPDATE project_invites SET revoked_at = ?1
           WHERE project_id IN (SELECT id FROM projects WHERE org_id = ?2) AND revoked_at IS NULL
             AND EXISTS (SELECT 1 FROM organizations WHERE id = ?2 AND suspended_at = ?1)`,
        )
        .bind(now, orgId),
    ]);
    const org = results[0]!.results[0] as OrgRow | undefined;
    if (!org) {
      const exists = await db.prepare('SELECT 1 FROM organizations WHERE id = ?').bind(orgId).first();
      if (!exists) throw notFound('Organization');
      throw new ApiError(409, 'already_suspended', 'This organization is already suspended');
    }
    const revokedInvites = results[1]!.results.length;
    // Automatic GitHub publications stop; restoring the organization does not resume them.
    const pausedGithubLinks = await pauseLinks(
      c,
      { sql: 'project_id IN (SELECT id FROM projects WHERE org_id = ?3)', params: [orgId] },
      'org_suspended',
      admin.id,
    );
    await auditStatement(db, {
      actorUserId: admin.id,
      action: 'org.suspend',
      targetType: 'organization',
      targetId: orgId,
      metadata: { orgSlug: org.slug, reason, revokedInvites, pausedGithubLinks },
      now,
    }).run();
    await watchOrgChanged(c, orgId);
    return c.json({ org: orgAdminJson(org, now), revokedInvites, pausedGithubLinks });
  })

  .post('/organizations/:orgId/restore', async (c) => {
    const admin = await requirePlatformRole(c, 'admin');
    const { reason } = await readJson(c, optionalReasonSchema);
    const db = c.env.DB;
    const orgId = c.req.param('orgId');
    const now = c.var.deps.now();

    const org = await db
      .prepare(
        `UPDATE organizations
         SET suspended_at = NULL, suspended_reason = NULL, suspended_by_user_id = NULL, updated_at = ?1
         WHERE id = ?2 AND suspended_at IS NOT NULL
         RETURNING *`,
      )
      .bind(now, orgId)
      .first<OrgRow>();
    if (!org) {
      const exists = await db.prepare('SELECT 1 FROM organizations WHERE id = ?').bind(orgId).first();
      if (!exists) throw notFound('Organization');
      throw new ApiError(409, 'not_suspended', 'This organization is not suspended');
    }
    await auditStatement(db, {
      actorUserId: admin.id,
      action: 'org.restore',
      targetType: 'organization',
      targetId: orgId,
      metadata: { orgSlug: org.slug, reason },
      now,
    }).run();
    await watchOrgChanged(c, orgId);
    return c.json({ org: orgAdminJson(org, now) });
  })

  .post('/organizations/:orgId/pause-github-sync', async (c) => {
    const admin = await requirePlatformRole(c, 'admin');
    const { reason } = await readJson(c, optionalReasonSchema);
    const db = c.env.DB;
    const orgId = c.req.param('orgId');
    const now = c.var.deps.now();

    const org = await db
      .prepare('SELECT * FROM organizations WHERE id = ?')
      .bind(orgId)
      .first<OrgRow>();
    if (!org) throw notFound('Organization');
    const pausedCount = await pauseLinks(
      c,
      { sql: 'project_id IN (SELECT id FROM projects WHERE org_id = ?3)', params: [orgId] },
      'paused_by_platform_admin',
      admin.id,
    );
    await auditStatement(db, {
      actorUserId: admin.id,
      action: 'org.github_sync.pause_all',
      targetType: 'organization',
      targetId: orgId,
      metadata: { orgSlug: org.slug, reason, pausedCount },
      now,
    }).run();
    return c.json({ ok: true, pausedCount });
  })

  .patch('/rulesets/:rulesetId/moderation', async (c) => {
    const admin = await requirePlatformRole(c, 'admin');
    const { status, reason } = await readJson(c, rulesetModerationSchema);
    const db = c.env.DB;
    const rulesetId = c.req.param('rulesetId');
    const now = c.var.deps.now();

    const before = await db
      .prepare(
        `SELECT r.*, o.slug AS org_slug FROM rulesets r
         JOIN organizations o ON o.id = r.org_id WHERE r.id = ?`,
      )
      .bind(rulesetId)
      .first<RulesetRow & { org_slug: string }>();
    if (!before) throw notFound('Ruleset');
    const updated = await db
      .prepare(
        `UPDATE rulesets
         SET moderation_status = ?1, moderation_reason = ?2, moderated_by_user_id = ?3,
             moderated_at = ?4, updated_at = ?5
         WHERE id = ?6
         RETURNING *`,
      )
      .bind(
        status,
        status === 'active' ? null : reason,
        status === 'active' ? null : admin.id,
        status === 'active' ? null : now,
        now,
        rulesetId,
      )
      .first<RulesetRow>();
    await auditStatement(db, {
      actorUserId: admin.id,
      action: 'ruleset.moderation',
      targetType: 'ruleset',
      targetId: rulesetId,
      metadata: {
        orgSlug: before.org_slug,
        rulesetSlug: before.slug,
        from: before.moderation_status,
        to: status,
        reason,
      },
      now,
    }).run();
    await watchTargetChanged(c, 'ruleset', rulesetId);
    return c.json({ ruleset: rulesetModerationJson(updated!, now) });
  })

  .get('/rulesets/:rulesetId/versions', async (c) => {
    await requirePlatformRole(c, 'admin');
    const db = c.env.DB;
    const rulesetId = c.req.param('rulesetId');
    const exists = await db.prepare('SELECT 1 FROM rulesets WHERE id = ?').bind(rulesetId).first();
    if (!exists) throw notFound('Ruleset');
    const versions = await listVersions(db, rulesetId);
    return c.json({ versions: versions.map(versionJson) });
  })

  .patch('/rulesets/:rulesetId/versions/:versionId/moderation', async (c) => {
    const admin = await requirePlatformRole(c, 'admin');
    const { hidden, reason } = await readJson(c, versionModerationSchema);
    const db = c.env.DB;
    const { rulesetId, versionId } = c.req.param();
    const now = c.var.deps.now();

    const meta = await db
      .prepare(
        `SELECT r.slug AS ruleset_slug, o.slug AS org_slug
         FROM rulesets r JOIN organizations o ON o.id = r.org_id WHERE r.id = ?`,
      )
      .bind(rulesetId)
      .first<{ ruleset_slug: string; org_slug: string }>();
    if (!meta) throw notFound('Ruleset');
    const updated = await db
      .prepare(
        `UPDATE ruleset_versions
         SET hidden_at = ?1, hidden_reason = ?2, hidden_by_user_id = ?3
         WHERE id = ?4 AND ruleset_id = ?5
         RETURNING *`,
      )
      .bind(hidden ? now : null, hidden ? reason : null, hidden ? admin.id : null, versionId, rulesetId)
      .first<VersionRow>();
    if (!updated) throw notFound('Version');
    await auditStatement(db, {
      actorUserId: admin.id,
      action: hidden ? 'version.hide' : 'version.restore',
      targetType: 'ruleset_version',
      targetId: versionId,
      metadata: {
        orgSlug: meta.org_slug,
        rulesetSlug: meta.ruleset_slug,
        versionTag: updated.version_tag,
        reason,
      },
      now,
    }).run();
    await watchTargetChanged(c, 'ruleset', rulesetId);
    return c.json({ version: versionJson(updated) });
  })

  .get('/audit-logs', async (c) => {
    await requirePlatformRole(c, 'reviewer', 'admin');
    const { limit } = parseWith(
      z.object({ limit: z.coerce.number().int().min(1).max(500).default(100) }),
      c.req.query(),
    );
    const { results } = await c.env.DB.prepare(
      `SELECT l.*, u.discord_username AS actor_username
       FROM audit_logs l LEFT JOIN users u ON u.id = l.actor_user_id
       ORDER BY l.created_at DESC, l.rowid DESC LIMIT ?`,
    )
      .bind(limit)
      .all<{
        id: string;
        actor_user_id: string | null;
        actor_username: string | null;
        action: string;
        target_type: string;
        target_id: string;
        metadata_json: string;
        created_at: number;
      }>();
    return c.json({
      auditLogs: results.map((row) => ({
        id: row.id,
        actorUserId: row.actor_user_id,
        actorUsername: row.actor_username,
        action: row.action,
        targetType: row.target_type,
        targetId: row.target_id,
        metadata: JSON.parse(row.metadata_json) as unknown,
        createdAt: row.created_at,
      })),
    });
  });
