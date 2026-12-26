import { auditStatement, ifAudited } from './db.js';
import { ApiError } from './http.js';
import { deleteListedNow } from './storage-gc.js';
import type { ServiceContext, UserRow } from './types.js';

/** Another admin who can still act. `?n` is the user who would stop being one. */
export const otherActiveAdmin = (n: number): string =>
  `SELECT 1 FROM users other WHERE other.platform_role = 'admin' AND other.suspended_at IS NULL AND other.id != ?${n}`;

/**
 * Deletes a person's account at their own request, with everything that belongs to them alone:
 * profile, server checks, personal projects, temporary events, personal watchlists, tokens, grants and
 * memberships. What they published for an organization stays, without their name, and so do the builds
 * they edited in other people's and organizations' watchlists.
 *
 * Refused for organization owners (the organization would lose its owner), for the last active admin,
 * and for suspended accounts, which could otherwise return unsuspended by logging in again.
 */
export async function deleteAccount(c: ServiceContext, user: UserRow): Promise<void> {
  const db = c.env.DB;
  const now = c.var.deps.now();

  if (user.suspended_at !== null) {
    throw new ApiError(403, 'account_suspended', 'A suspended account can only be deleted by the operator');
  }
  const { results: organizations } = await db
    .prepare('SELECT slug, name FROM organizations WHERE owner_user_id = ? ORDER BY name')
    .bind(user.id)
    .all<{ slug: string; name: string }>();
  if (organizations.length > 0) {
    throw new ApiError(409, 'owns_organization', 'Transfer the ownership of your organizations first', { organizations });
  }
  if (user.platform_role === 'admin' && !(await db.prepare(otherActiveAdmin(1)).bind(user.id).first())) {
    throw new ApiError(409, 'last_admin', 'The last active admin cannot be deleted');
  }

  // One transaction. The audit entry is written only if nothing above changed meanwhile, and
  // everything else happens only with that entry.
  const auditId = crypto.randomUUID();
  const deleting = ifAudited(auditId);
  const ofUser = (sql: string) =>
    db.prepare(`${sql} AND EXISTS (${deleting.sql(2)})`).bind(user.id, ...deleting.params);
  const timed = (sql: string) =>
    db.prepare(`${sql} AND EXISTS (${deleting.sql(3)})`).bind(user.id, now, ...deleting.params);
  const orgLinks = `enabled = 1 AND deleted_at IS NULL AND responsible_user_id = ?1
    AND project_id IN (SELECT id FROM projects WHERE org_id IS NOT NULL)`;

  const [, , , , events, , deleted] = await db.batch<{ r2_key: string }>([
    auditStatement(
      db,
      { id: auditId, actorUserId: user.id, action: 'user.delete', targetType: 'user', targetId: user.id, now },
      {
        sql: `SELECT 1 FROM users u WHERE u.id = ?8 AND u.suspended_at IS NULL
                AND NOT EXISTS (SELECT 1 FROM organizations WHERE owner_user_id = ?8)
                AND (u.platform_role != 'admin' OR EXISTS (${otherActiveAdmin(8)}))`,
        params: [user.id],
      },
    ),
    // GitHub links of organizations stop until another manager takes them over, as after a removal.
    timed(
      `INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, metadata_json, created_at)
       SELECT lower(hex(randomblob(16))), NULL, 'github.link.pause', 'github_link', id,
              json_object('projectId', project_id, 'reason', 'responsible_removed'), ?2
       FROM github_project_links WHERE ${orgLinks}`,
    ),
    timed(
      `UPDATE github_project_links SET enabled = 0, paused_reason = 'responsible_removed', paused_at = ?2,
         updated_at = ?2
       WHERE ${orgLinks}`,
    ),
    ofUser(`UPDATE github_project_links SET linked_github_login = '' WHERE responsible_user_id = ?1`),
    // Project files are listed by triggers; those of temporary events have to be listed here.
    db
      .prepare(
        `INSERT INTO r2_pending_deletions (r2_key, reason, not_before, created_at)
         SELECT key, 'account_deleted', 0, ?2 FROM (
           SELECT source_bundle_r2_key AS key FROM ephemeral_rulesets WHERE owner_user_id = ?1
           UNION SELECT compiled_ir_r2_key FROM ephemeral_rulesets WHERE owner_user_id = ?1
         ) WHERE EXISTS (${deleting.sql(3)})
         ON CONFLICT (r2_key) DO UPDATE SET not_before = 0 RETURNING r2_key`,
      )
      .bind(user.id, now, ...deleting.params),
    // Suspensions and restorations record the name of their target.
    ofUser(
      `UPDATE audit_logs SET metadata_json = json_remove(metadata_json, '$.username')
       WHERE target_type = 'user' AND target_id = ?1`,
    ),
    // Everything else that belongs to the person goes with this row. Build Watch: owned watchlists,
    // memberships and API tokens cascade, and edits elsewhere lose their author (ON DELETE SET NULL).
    db
      .prepare(`DELETE FROM users WHERE id = ?1 AND EXISTS (${deleting.sql(2)}) RETURNING id AS r2_key`)
      .bind(user.id, ...deleting.params),
  ]);
  if (deleted!.results.length === 0) {
    throw new ApiError(409, 'account_changed', 'Your account changed meanwhile; reload and retry');
  }
  await deleteListedNow(c.env, events!.results.map((row) => row.r2_key));
}
