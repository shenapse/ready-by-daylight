import { Hono } from 'hono';
import { z } from 'zod';
import { randomToken, sha256Hex } from '../crypto.js';
import { auditStatement, avatarUrl, ifAudited, isUniqueViolation } from '../db.js';
import { requireEligible } from '../eligibility.js';
import { ApiError, notFound, readJson } from '../http.js';
import { accountRateLimit, currentUser, membershipRole, rateLimit, requireActiveOrg, requireUser } from '../middleware.js';
import {
  findProject,
  managesProject,
  type ProjectAccess,
  projectAccess,
  requireAuthoring,
  requireProject,
  revokeProjectMemberStatements,
} from '../projects.js';
import type { AppContext, AppEnv, OrgRow, ProjectInviteRow, UserRow } from '../types.js';

/**
 * Editors invited to one project, without becoming members of the organization that owns it. Only the
 * owner of a personal project, or an organization's owner and managers, invite and remove them.
 */

const HOUR_MS = 60 * 60_000;
/** Invited editors of one project. The owner and an organization's members do not count. */
export const MAX_PROJECT_EDITORS = 10;

const inviteSchema = z.object({
  expiresInHours: z.number().positive().max(168).default(72),
  maxUses: z.number().int().min(1).max(MAX_PROJECT_EDITORS).default(1),
});

/** SQL: `m` of `project_members` counts. Whoever belongs to the organization has access through it. */
const isInvitedEditor = `NOT EXISTS (SELECT 1 FROM projects p JOIN org_members o ON o.org_id = p.org_id
  WHERE p.id = m.project_id AND o.user_id = m.user_id)`;

/** SQL: whether an invite `i` can still admit people. It ends with the rights of the person who made it. */
const inviterCanManage = `EXISTS (SELECT 1 FROM projects p JOIN users u ON u.id = i.created_by_user_id
  WHERE p.id = i.project_id AND u.suspended_at IS NULL AND (p.owner_user_id = u.id OR EXISTS (
    SELECT 1 FROM org_members o WHERE o.org_id = p.org_id AND o.user_id = u.id AND o.role IN ('owner', 'admin'))))`;

type PersonRow = Pick<UserRow, 'id' | 'discord_id' | 'discord_username' | 'discord_display_name' | 'discord_avatar'>;

const personJson = (row: PersonRow) => ({
  id: row.id,
  username: row.discord_username,
  displayName: row.discord_display_name,
  avatarUrl: avatarUrl(row),
});

const inviteJson = (row: ProjectInviteRow) => ({
  id: row.id,
  expiresAt: row.expires_at,
  maxUses: row.max_uses,
  useCount: row.use_count,
  createdAt: row.created_at,
});

async function requireProjectManager(c: AppContext): Promise<ProjectAccess> {
  const access = await requireProject(c, c.req.param('projectId')!);
  if (!managesProject(access)) {
    throw new ApiError(403, 'forbidden', "Only the project's owner or an organization manager can do this");
  }
  return access;
}

/** Mounted at `/api/projects`. */
export const projectMemberRoutes = new Hono<AppEnv>()
  /** The invited editors, for everyone in the project; the open invites, for those who manage it. */
  .get('/:projectId/members', async (c) => {
    const access = await requireProject(c, c.req.param('projectId'));
    const { project } = access;
    const canManage = managesProject(access);
    const db = c.env.DB;
    const [members, invites] = await Promise.all([
      db
        .prepare(
          `SELECT u.*, m.joined_at FROM project_members m JOIN users u ON u.id = m.user_id
           WHERE m.project_id = ? AND ${isInvitedEditor} ORDER BY m.joined_at`,
        )
        .bind(project.id)
        .all<UserRow & { joined_at: number }>(),
      canManage
        ? db
            .prepare(
              `SELECT i.* FROM project_invites i WHERE i.project_id = ? AND i.revoked_at IS NULL AND i.expires_at > ?
                 AND i.use_count < i.max_uses AND ${inviterCanManage} ORDER BY i.created_at DESC`,
            )
            .bind(project.id, c.var.deps.now())
            .all<ProjectInviteRow>()
        : null,
    ]);
    return c.json({
      canManage,
      limit: MAX_PROJECT_EDITORS,
      members: members.results.map((row) => ({ ...personJson(row), joinedAt: row.joined_at })),
      invites: invites?.results.map(inviteJson) ?? [],
    });
  })

  /** The link is shown once, in this response; only the token's hash is kept. */
  .post('/:projectId/invites', async (c) => {
    const access = await requireProjectManager(c);
    const { project, user } = access;
    await requireAuthoring(c, access);
    const input = await readJson(c, inviteSchema);
    await accountRateLimit(c, 'project-invite', user.id, 30);
    const db = c.env.DB;
    const now = c.var.deps.now();
    const inviteToken = randomToken();
    const id = crypto.randomUUID();
    const [inserted] = await db.batch<ProjectInviteRow>([
      db
        .prepare(
          `INSERT INTO project_invites (id, project_id, token_hash, created_by_user_id, expires_at, max_uses, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *`,
        )
        .bind(
          id,
          project.id,
          await sha256Hex(inviteToken),
          user.id,
          now + Math.round(input.expiresInHours * HOUR_MS),
          input.maxUses,
          now,
        ),
      auditStatement(db, {
        actorUserId: user.id,
        action: 'project.invite.create',
        targetType: 'project',
        targetId: project.id,
        metadata: { inviteId: id, maxUses: input.maxUses },
        now,
      }),
    ]);
    return c.json({ inviteToken, invite: inviteJson(inserted!.results[0]!) }, 201);
  })

  .delete('/:projectId/invites/:inviteId', async (c) => {
    const { project, user } = await requireProjectManager(c);
    const db = c.env.DB;
    const now = c.var.deps.now();
    const inviteId = c.req.param('inviteId');
    const revoked = await db
      .prepare(
        'UPDATE project_invites SET revoked_at = ? WHERE id = ? AND project_id = ? AND revoked_at IS NULL RETURNING id',
      )
      .bind(now, inviteId, project.id)
      .first();
    if (!revoked) throw notFound('Invite');
    await auditStatement(db, {
      actorUserId: user.id,
      action: 'project.invite.revoke',
      targetType: 'project',
      targetId: project.id,
      metadata: { inviteId },
      now,
    }).run();
    return c.json({ ok: true });
  })

  /** Removes an invited editor, or lets one leave. Their agents' connections to the project end too. */
  .delete('/:projectId/members/:userId', async (c) => {
    const access = await requireProject(c, c.req.param('projectId'));
    const { project, user } = access;
    const userId = c.req.param('userId');
    const isSelf = userId === user.id;
    if (!isSelf && !managesProject(access)) {
      throw new ApiError(403, 'forbidden', "Only the project's owner or an organization manager can remove other editors");
    }
    if (project.org_id !== null && (await membershipRole(c.env.DB, project.org_id, userId))) {
      throw new ApiError(409, 'org_project', 'Members of the organization are managed in the organization, not in its projects');
    }
    const db = c.env.DB;
    const now = c.var.deps.now();
    // Everything depends on the audit entry, which is written only while the person is an editor here.
    const auditId = crypto.randomUUID();
    const removed = ifAudited(auditId);
    const results = await db.batch([
      auditStatement(
        db,
        {
          id: auditId,
          actorUserId: user.id,
          action: isSelf ? 'project.member.leave' : 'project.member.remove',
          targetType: 'project',
          targetId: project.id,
          metadata: { userId },
          now,
        },
        { sql: 'SELECT 1 FROM project_members WHERE project_id = ?8 AND user_id = ?9', params: [project.id, userId] },
      ),
      ...revokeProjectMemberStatements(db, project.id, userId, now, user.id, removed),
      // Whoever is removed may still have a link with free uses: end the open ones.
      ...(isSelf
        ? []
        : [
            db
              .prepare(
                `UPDATE project_invites SET revoked_at = ?2
                 WHERE project_id = ?1 AND revoked_at IS NULL AND EXISTS (${removed.sql(3)})`,
              )
              .bind(project.id, now, ...removed.params),
          ]),
      db
        .prepare(
          `DELETE FROM project_members WHERE project_id = ?1 AND user_id = ?2 AND EXISTS (${removed.sql(3)}) RETURNING user_id`,
        )
        .bind(project.id, userId, ...removed.params),
    ]);
    if (results.at(-1)!.results.length === 0) throw notFound('Member');
    return c.json({ ok: true });
  });

// ---------------------------------------------------------------------------
// Joining (mounted at /api/project-invites)
// ---------------------------------------------------------------------------

async function findInvite(c: AppContext, token: string) {
  const db = c.env.DB;
  const invite = await db
    .prepare('SELECT * FROM project_invites WHERE token_hash = ?')
    .bind(await sha256Hex(token))
    .first<ProjectInviteRow>();
  const project = invite && (await findProject(db, invite.project_id));
  if (!invite || !project) throw notFound('Invite');
  const org =
    project.org_id === null
      ? null
      : await db.prepare('SELECT * FROM organizations WHERE id = ?').bind(project.org_id).first<OrgRow>();
  return { invite, project, org };
}

const alreadyMember = (projectId: string) =>
  new ApiError(409, 'already_member', 'You already have access to this project', { projectId });

/** Why an invite admits nobody right now, or `null` when it does. */
async function unusableReason(c: AppContext, inviteId: string): Promise<string | null> {
  const invite = await c.env.DB.prepare(`SELECT i.*, ${inviterCanManage} AS valid FROM project_invites i WHERE i.id = ?`)
    .bind(inviteId)
    .first<ProjectInviteRow & { valid: number }>();
  if (!invite || invite.revoked_at !== null) return 'revoked';
  if (invite.expires_at <= c.var.deps.now()) return 'expired';
  if (invite.use_count >= invite.max_uses) return 'used up';
  return invite.valid ? null : 'no longer valid: its creator cannot manage the project any more';
}

/** Makes `user` an editor of the invite's project. A second attempt answers `already_member` and uses nothing up. */
export async function acceptProjectInvite(c: AppContext, user: UserRow, token: string) {
  const db = c.env.DB;
  const now = c.var.deps.now();
  const { invite, project, org } = await findInvite(c, token);
  if (await projectAccess(c, project, user)) throw alreadyMember(project.id);
  if (org) requireActiveOrg(org);
  await requireEligible(c, user, 'project_collaborator');

  // One transaction: the use is counted only for the row added here, so a single-use invite cannot
  // admit two people, and a full project does not use invites up.
  const editors = `(SELECT COUNT(*) FROM project_members m WHERE m.project_id = i.project_id AND ${isInvitedEditor})`;
  const usable = `i.id = ?1 AND i.revoked_at IS NULL AND i.expires_at > ?2 AND i.use_count < i.max_uses AND ${inviterCanManage}`;
  let joined: boolean;
  try {
    const [member] = await db.batch([
      db
        .prepare(
          `INSERT INTO project_members (project_id, user_id, joined_at)
           SELECT i.project_id, ?3, ?2 FROM project_invites i
           WHERE ${usable} AND ${editors} < ${MAX_PROJECT_EDITORS} RETURNING user_id`,
        )
        .bind(invite.id, now, user.id),
      db
        .prepare(
          `UPDATE project_invites AS i SET use_count = use_count + 1
           WHERE ${usable} AND EXISTS (SELECT 1 FROM project_members m
             WHERE m.project_id = i.project_id AND m.user_id = ?3)`,
        )
        .bind(invite.id, now, user.id),
    ]);
    joined = member!.results.length > 0;
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    throw alreadyMember(project.id);
  }
  if (!joined) {
    const reason = await unusableReason(c, invite.id);
    if (reason) throw new ApiError(410, 'invite_unavailable', `This invite is ${reason}`);
    throw new ApiError(409, 'member_limit_exceeded', `This project can have at most ${MAX_PROJECT_EDITORS} invited editors`, {
      max: MAX_PROJECT_EDITORS,
    });
  }
  await auditStatement(db, {
    actorUserId: user.id,
    action: 'project.invite.accept',
    targetType: 'project',
    targetId: project.id,
    metadata: { inviteId: invite.id },
    now,
  }).run();
  return { project: { id: project.id, name: project.name } };
}

export const projectInviteRoutes = new Hono<AppEnv>()
  /** What the invite is to, before logging in: the project's name, whose it is, and who invited. */
  .get('/:token', rateLimit('project-invite', 30), async (c) => {
    const user = await currentUser(c);
    const { invite, project, org } = await findInvite(c, c.req.param('token'));
    if (user && (await projectAccess(c, project, user))) throw alreadyMember(project.id);
    const reason = await unusableReason(c, invite.id);
    if (reason) throw new ApiError(410, 'invite_unavailable', `This invite is ${reason}`);
    if (org) requireActiveOrg(org);
    const inviter = await c.env.DB.prepare('SELECT * FROM users WHERE id = ?')
      .bind(invite.created_by_user_id)
      .first<UserRow>();
    return c.json({
      project: { name: project.name },
      ...(org && { org: { name: org.name } }),
      invitedBy: inviter ? personJson(inviter) : null,
      expiresAt: invite.expires_at,
    });
  })
  .post('/:token/accept', rateLimit('project-accept', 30), async (c) =>
    c.json(await acceptProjectInvite(c, await requireUser(c), c.req.param('token'))),
  );
