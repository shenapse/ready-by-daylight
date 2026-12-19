import type { D1Result } from '@cloudflare/workers-types';
import { Hono } from 'hono';
import { z } from 'zod';
import { auditStatement, isUniqueViolation, orgJson, orgRequestJson, userJson } from '../db.js';
import { ApiError, notFound, parseWith, readJson } from '../http.js';
import { requirePlatformRole } from '../middleware.js';
import type { AppEnv, OrgRequestRow, OrgRow, UserRow } from '../types.js';

const reviewSchema = z
  .object({
    decision: z.enum(['approve', 'reject']),
    feedback: z.string().trim().max(4000).default(''),
  })
  .refine(({ decision, feedback }) => decision === 'approve' || feedback !== '', {
    path: ['feedback'],
    message: 'Tell the applicant why the request is rejected',
  });

const roleSchema = z.object({ platformRole: z.enum(['user', 'reviewer', 'admin']) });

/** Mounted at `/api/admin`. */
export const adminRoutes = new Hono<AppEnv>()
  .get('/org-requests', async (c) => {
    await requirePlatformRole(c, 'reviewer', 'admin');
    const { status } = parseWith(
      z.object({ status: z.enum(['pending', 'approved', 'rejected']).optional() }),
      c.req.query(),
    );
    const { results } = await c.env.DB.prepare(
      `SELECT q.*, a.discord_username AS applicant_username,
              a.discord_display_name AS applicant_display_name,
              v.discord_username AS reviewer_username
       FROM org_registration_requests q
       JOIN users a ON a.id = q.applicant_user_id
       LEFT JOIN users v ON v.id = q.reviewer_user_id
       WHERE ?1 IS NULL OR q.status = ?1
       ORDER BY q.created_at DESC`,
    )
      .bind(status ?? null)
      .all<
        OrgRequestRow & {
          applicant_username: string;
          applicant_display_name: string | null;
          reviewer_username: string | null;
        }
      >();
    return c.json({
      requests: results.map((row) => ({
        ...orgRequestJson(row),
        applicant: {
          id: row.applicant_user_id,
          username: row.applicant_username,
          displayName: row.applicant_display_name,
        },
        reviewerUsername: row.reviewer_username,
      })),
    });
  })

  .post('/org-requests/:requestId/review', async (c) => {
    const reviewer = await requirePlatformRole(c, 'reviewer', 'admin');
    const { decision, feedback } = await readJson(c, reviewSchema);
    const db = c.env.DB;
    const now = c.var.deps.now();
    const requestId = c.req.param('requestId');
    const orgId = decision === 'approve' ? crypto.randomUUID() : null;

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
               created_at, updated_at)
             SELECT approved_org_id, proposed_slug, proposed_name, description, contact_url,
               applicant_user_id, ?2, ?2
             FROM org_registration_requests WHERE approved_org_id = ?1 RETURNING *`,
          )
          .bind(orgId, now),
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
           OR (SELECT COUNT(*) FROM users WHERE platform_role = 'admin') > 1)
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
