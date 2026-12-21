import {
  diffCompiledRulesets,
  type HotfixOverlay,
  hotfixOverlaySchema,
  localizedDescriptionSchema,
  localizedNameSchema,
  reviewPublication,
  unpackBundleZip,
} from '@rbd/core';
import { Hono } from 'hono';
import { z } from 'zod';
import { randomToken, sha256Hex } from '../crypto.js';
import {
  apiKeyJson,
  auditStatement,
  effectiveVisibility,
  inviteJson,
  isUniqueViolation,
  orgAdminJson,
  orgJson,
  orgRequestJson,
  rulesetModerationJson,
  userJson,
  versionJson,
} from '../db.js';
import { ApiError, notFound, rateLimited, readJson } from '../http.js';
import {
  capabilityForRole,
  checkEligibility,
  CLEAR_PENDING,
  eligibilityError,
  GUILD_CHECK_FRESH_MS,
  requireEligible,
  requireOrgWriteEligible,
} from '../eligibility.js';
import {
  ANY_MEMBER,
  findOrg,
  membershipRole,
  ORG_MANAGERS,
  requireOrgRole,
  requireUser,
} from '../middleware.js';
import {
  acknowledgementSchema,
  changelogSchema,
  compileFor,
  exportResponse,
  findRuleset,
  getVersion,
  latestVersion,
  listVersions,
  loadCompiled,
  loadSourceZip,
  mergeHotfixes,
  nextHotfixTag,
  publishVersion,
  readBundleUpload,
  readExportQuery,
  versionTagSchema,
} from '../rulesets.js';
import type {
  ApiKeyRow,
  AppContext,
  AppEnv,
  GuildVerificationRow,
  InviteRow,
  OrgRequestRow,
  OrgRole,
  OrgRow,
  RulesetRow,
  UserRow,
  VersionRow,
} from '../types.js';

const HOUR_MS = 60 * 60_000;

function requireActiveOrg(org: OrgRow): void {
  if (org.suspended_at !== null) {
    throw new ApiError(403, 'org_suspended', 'This organization is suspended');
  }
}

// ---------------------------------------------------------------------------
// Organization registration
// ---------------------------------------------------------------------------

/** Reviewers click this link, so only http(s) is accepted. */
const contactUrlSchema = z
  .string()
  .trim()
  .max(500)
  .refine((value) => value === '' || (/^https?:\/\//i.test(value) && URL.canParse(value)), {
    message: 'Expected an http(s) URL',
  });

/** A public way to reach the organizers (Discord invite, website, social account). */
const publicContactSchema = contactUrlSchema.refine((value) => value !== '', {
  message: 'A public contact URL is required',
});

const representativeInputSchema = z.discriminatedUnion('method', [
  /** A server check from `GET /api/auth/discord?purpose=guild`. */
  z.object({ method: z.literal('discord_guild'), verificationId: z.string().min(1).max(64) }),
  /** For communities without a server the applicant manages: reviewed by a person. */
  z.object({ method: z.literal('manual'), evidence: z.string().trim().min(20).max(4000) }),
]);

const orgRequestSchema = z.object({
  proposedSlug: z
    .string()
    .regex(
      /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/,
      'Use 3 to 32 lowercase letters, digits or "-", not starting or ending with "-"',
    ),
  proposedName: z.string().trim().min(1).max(100),
  description: z.string().trim().max(2000).default(''),
  contactUrl: publicContactSchema,
  /** Links or descriptions of past events or community activity, shown to the reviewer. */
  activityEvidence: z.string().trim().min(20).max(4000),
  representative: representativeInputSchema,
  applicantNotes: z.string().trim().max(4000).default(''),
});

/** A server check of this user from the last 24 hours: fresh proof of current management rights. */
async function freshGuildVerification(
  c: AppContext,
  user: UserRow,
  verificationId: string,
): Promise<GuildVerificationRow> {
  const row = await c.env.DB.prepare(
    `SELECT * FROM discord_guild_verifications
     WHERE id = ? AND user_id = ? AND discord_id = ? AND verified_at > ?`,
  )
    .bind(verificationId, user.id, user.discord_id, c.var.deps.now() - GUILD_CHECK_FRESH_MS)
    .first<GuildVerificationRow>();
  if (!row) {
    throw new ApiError(
      409,
      'guild_verification_required',
      'Verify your Discord server again: the check is missing or older than 24 hours',
    );
  }
  return row;
}

const orgRequestRoutes = new Hono<AppEnv>()
  .post('/', async (c) => {
    const user = await requireUser(c);
    const input = await readJson(c, orgRequestSchema);
    const eligibility = await requireEligible(c, user, 'org_application');
    const guild =
      input.representative.method === 'discord_guild'
        ? await freshGuildVerification(c, user, input.representative.verificationId)
        : null;
    const now = c.var.deps.now();
    const request = await c.env.DB.prepare(
      `INSERT INTO org_registration_requests (id, applicant_user_id, proposed_slug, proposed_name,
         description, contact_url, applicant_notes, created_at, updated_at, activity_evidence,
         representative_method, representative_guild_id, representative_guild_name,
         representative_basis, representative_verified_at, representative_manual_evidence,
         applicant_eligibility_json)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16
       WHERE NOT EXISTS (SELECT 1 FROM organizations WHERE slug = ?3)
         AND NOT EXISTS (SELECT 1 FROM org_registration_requests
                         WHERE proposed_slug = ?3 AND status = 'pending')
       RETURNING *`,
    )
      .bind(
        crypto.randomUUID(),
        user.id,
        input.proposedSlug,
        input.proposedName,
        input.description,
        input.contactUrl,
        input.applicantNotes,
        now,
        input.activityEvidence,
        input.representative.method,
        guild?.guild_id ?? null,
        guild?.guild_name ?? null,
        guild?.permission_basis ?? null,
        guild?.verified_at ?? null,
        input.representative.method === 'manual' ? input.representative.evidence : '',
        JSON.stringify(eligibility),
      )
      .first<OrgRequestRow>();
    if (!request) {
      throw new ApiError(409, 'slug_taken', `"${input.proposedSlug}" is already taken or requested`);
    }
    return c.json({ request: orgRequestJson(request) }, 201);
  })

  .get('/mine', async (c) => {
    const user = await requireUser(c);
    const { results } = await c.env.DB.prepare(
      'SELECT * FROM org_registration_requests WHERE applicant_user_id = ? ORDER BY created_at DESC',
    )
      .bind(user.id)
      .all<OrgRequestRow>();
    return c.json({ requests: results.map(orgRequestJson) });
  });

// ---------------------------------------------------------------------------
// Organization, members, invites and API keys
// ---------------------------------------------------------------------------

const inviteSchema = z.object({
  role: z.enum(['admin', 'editor']),
  expiresInHours: z.number().positive().max(168).default(72),
  maxUses: z.number().int().min(1).max(25).default(1),
});

const memberRoleSchema = z.object({ role: z.enum(['admin', 'editor']) });
const transferSchema = z.object({ userId: z.string().min(1) });

const apiKeySchema = z.object({
  name: z.string().trim().min(1).max(100),
  /** Limits the key to one existing ruleset. */
  rulesetSlug: z.string().optional(),
  ttlHours: z.number().min(0.25).max(24).default(1),
  minIntervalSeconds: z.number().int().min(300).max(86_400).default(300),
});

async function organizationDetails(c: AppContext, org: OrgRow, role: OrgRole) {
  const db = c.env.DB;
  const now = c.var.deps.now();
  const canManage = ORG_MANAGERS.includes(role);
  const [members, rulesets, invites, apiKeys] = await Promise.all([
    db
      .prepare(
        `SELECT u.*, m.role, m.joined_at FROM org_members m JOIN users u ON u.id = m.user_id
         WHERE m.org_id = ? ORDER BY m.joined_at`,
      )
      .bind(org.id)
      .all<UserRow & { role: OrgRole; joined_at: number }>(),
    db
      .prepare(
        `SELECT r.*, v.version_tag FROM rulesets r
         LEFT JOIN ruleset_versions v ON v.id = r.latest_version_id
         WHERE r.org_id = ? ORDER BY r.updated_at DESC`,
      )
      .bind(org.id)
      .all<RulesetRow & { version_tag: string | null }>(),
    canManage
      ? db
          .prepare(
            `SELECT * FROM org_invites WHERE org_id = ? AND revoked_at IS NULL
               AND expires_at > ? AND use_count < max_uses ORDER BY created_at DESC`,
          )
          .bind(org.id, now)
          .all<InviteRow>()
      : undefined,
    canManage
      ? db
          .prepare(
            `SELECT k.*, r.slug AS ruleset_slug FROM org_api_keys k
             LEFT JOIN rulesets r ON r.id = k.ruleset_id
             WHERE k.org_id = ? AND k.revoked_at IS NULL AND k.expires_at > ?
             ORDER BY k.created_at DESC`,
          )
          .bind(org.id, now)
          .all<ApiKeyRow & { ruleset_slug: string | null }>()
      : undefined,
  ]);
  return {
    org: orgAdminJson(org, now),
    role,
    members: members.results.map((row) => ({
      userId: row.id,
      username: row.discord_username,
      displayName: row.discord_display_name,
      avatarUrl: userJson(row).avatarUrl,
      role: row.role,
      joinedAt: row.joined_at,
    })),
    rulesets: rulesets.results.map((row) => ({
      ...rulesetModerationJson(row, now),
      latestVersionTag: row.version_tag,
    })),
    ...(invites && { invites: invites.results.map(inviteJson) }),
    ...(apiKeys && { apiKeys: apiKeys.results.map((row) => apiKeyJson(row, row.ruleset_slug)) }),
  };
}

async function requireRuleset(c: AppContext, org: OrgRow, slug: string): Promise<RulesetRow> {
  const ruleset = await findRuleset(c.env.DB, org.id, slug);
  if (!ruleset) throw notFound('Ruleset');
  return ruleset;
}

const orgRoutes = new Hono<AppEnv>()
  .get('/:orgSlug', async (c) => {
    const { org, role } = await requireOrgRole(c, c.req.param('orgSlug'), ANY_MEMBER);
    return c.json(await organizationDetails(c, org, role));
  })

  .post('/:orgSlug/invites', async (c) => {
    const access = await requireOrgRole(c, c.req.param('orgSlug'), ORG_MANAGERS);
    const { org, user } = access;
    requireActiveOrg(org);
    await requireOrgWriteEligible(c, access);
    const input = await readJson(c, inviteSchema);
    const now = c.var.deps.now();
    const inviteToken = randomToken();
    const id = crypto.randomUUID();
    const [inserted] = await c.env.DB.batch<InviteRow>([
      c.env.DB.prepare(
        `INSERT INTO org_invites (id, org_id, token_hash, role, created_by_user_id, expires_at,
           max_uses, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      ).bind(
        id,
        org.id,
        await sha256Hex(inviteToken),
        input.role,
        user.id,
        now + Math.round(input.expiresInHours * HOUR_MS),
        input.maxUses,
        now,
      ),
      auditStatement(c.env.DB, {
        actorUserId: user.id,
        action: 'org.invite.create',
        targetType: 'org_invite',
        targetId: id,
        metadata: { orgSlug: org.slug, role: input.role, maxUses: input.maxUses },
        now,
      }),
    ]);
    return c.json({ inviteToken, invite: inviteJson(inserted!.results[0]!) }, 201);
  })

  .delete('/:orgSlug/invites/:inviteId', async (c) => {
    const { org, user } = await requireOrgRole(c, c.req.param('orgSlug'), ORG_MANAGERS);
    const now = c.var.deps.now();
    const inviteId = c.req.param('inviteId');
    const revoked = await c.env.DB.prepare(
      `UPDATE org_invites SET revoked_at = ?
       WHERE id = ? AND org_id = ? AND revoked_at IS NULL RETURNING id`,
    )
      .bind(now, inviteId, org.id)
      .first();
    if (!revoked) throw notFound('Invite');
    await auditStatement(c.env.DB, {
      actorUserId: user.id,
      action: 'org.invite.revoke',
      targetType: 'org_invite',
      targetId: inviteId,
      metadata: { orgSlug: org.slug },
      now,
    }).run();
    return c.json({ ok: true });
  })

  .delete('/:orgSlug/members/:userId', async (c) => {
    const { org, user } = await requireOrgRole(c, c.req.param('orgSlug'), ORG_MANAGERS);
    const userId = c.req.param('userId');
    const now = c.var.deps.now();
    const removed = await c.env.DB.prepare(
      `DELETE FROM org_members WHERE org_id = ? AND user_id = ? AND role != 'owner'
       RETURNING role`,
    )
      .bind(org.id, userId)
      .first<OrgRole>('role');
    if (!removed) {
      if (userId === org.owner_user_id) {
        throw new ApiError(403, 'cannot_remove_owner', 'The owner cannot be removed');
      }
      throw notFound('Member');
    }
    // Credentials the former member created would otherwise still give them access.
    await c.env.DB.batch([
      c.env.DB.prepare(
        `UPDATE org_api_keys SET revoked_at = ?
         WHERE org_id = ? AND created_by_user_id = ? AND revoked_at IS NULL`,
      ).bind(now, org.id, userId),
      c.env.DB.prepare(
        `UPDATE org_invites SET revoked_at = ?
         WHERE org_id = ? AND created_by_user_id = ? AND revoked_at IS NULL`,
      ).bind(now, org.id, userId),
      auditStatement(c.env.DB, {
        actorUserId: user.id,
        action: 'org.member.remove',
        targetType: 'user',
        targetId: userId,
        metadata: { orgSlug: org.slug, role: removed },
        now,
      }),
    ]);
    return c.json({ ok: true });
  })

  .patch('/:orgSlug/members/:userId/role', async (c) => {
    const access = await requireOrgRole(c, c.req.param('orgSlug'), ['owner']);
    const { org, user } = access;
    const userId = c.req.param('userId');
    const { role } = await readJson(c, memberRoleSchema);
    const db = c.env.DB;
    const now = c.var.deps.now();
    const target = await db
      .prepare(
        `SELECT u.*, m.role AS member_role FROM org_members m JOIN users u ON u.id = m.user_id
         WHERE m.org_id = ? AND m.user_id = ?`,
      )
      .bind(org.id, userId)
      .first<UserRow & { member_role: OrgRole }>();
    if (!target) throw notFound('Member');
    if (target.member_role === 'owner') {
      throw new ApiError(409, 'use_ownership_transfer', 'Transfer ownership to change the owner');
    }
    if (target.member_role === role) return c.json({ ok: true, role });
    // Demotion is remediation and stays available; promotion is a protected write.
    if (role === 'admin') {
      requireActiveOrg(org);
      await requireOrgWriteEligible(c, access);
      const targetEligibility = await checkEligibility(c, target, 'org_manager');
      if (!targetEligibility.eligible) throw eligibilityError(targetEligibility, 'target');
    }
    await db.batch([
      db
        .prepare('UPDATE org_members SET role = ? WHERE org_id = ? AND user_id = ? AND role != ?')
        .bind(role, org.id, userId, 'owner'),
      auditStatement(db, {
        actorUserId: user.id,
        action: 'org.member.role',
        targetType: 'user',
        targetId: userId,
        metadata: { orgSlug: org.slug, from: target.member_role, to: role },
        now,
      }),
    ]);
    return c.json({ ok: true, role });
  })

  .post('/:orgSlug/transfer-ownership', async (c) => {
    const access = await requireOrgRole(c, c.req.param('orgSlug'), ['owner']);
    const { org, user } = access;
    requireActiveOrg(org);
    const { userId } = await readJson(c, transferSchema);
    if (userId === user.id) {
      throw new ApiError(409, 'already_owner', 'You already own this organization');
    }
    const db = c.env.DB;
    const now = c.var.deps.now();
    const target = await db
      .prepare(
        `SELECT u.*, m.role AS member_role FROM org_members m JOIN users u ON u.id = m.user_id
         WHERE m.org_id = ? AND m.user_id = ?`,
      )
      .bind(org.id, userId)
      .first<UserRow & { member_role: OrgRole }>();
    if (!target) throw notFound('Member');
    // Both sides must meet the owner requirements (360 days, MFA, verified e-mail, Discord facts
    // confirmed within six months).
    await requireEligible(c, user, 'org_owner');
    const targetEligibility = await checkEligibility(c, target, 'org_owner');
    if (!targetEligibility.eligible) throw eligibilityError(targetEligibility, 'target');

    // One transaction: the owner changes, and the old owner's representative proof and any pending
    // re-check evidence stop counting. The approved Discord server stays bound to the organization,
    // so the new owner can renew with a fresh check of that same server.
    const [moved] = await db.batch([
      db
        .prepare(
          `UPDATE organizations SET owner_user_id = ?1, updated_at = ?2,
             representative_method = NULL, representative_basis = NULL,
             representative_verified_at = NULL, representative_verified_user_id = NULL,
             representative_reviewer_user_id = NULL, representative_owner_changed_at = ?2,
             ${CLEAR_PENDING}, representative_review_feedback = NULL
           WHERE id = ?3 AND owner_user_id = ?4 AND suspended_at IS NULL RETURNING id`,
        )
        .bind(userId, now, org.id, user.id),
      db
        .prepare(
          `UPDATE org_members SET role = CASE WHEN user_id = ?2 THEN 'owner' ELSE 'admin' END
           WHERE org_id = ?1 AND user_id IN (?2, ?3)
             AND (SELECT owner_user_id FROM organizations WHERE id = ?1) = ?2`,
        )
        .bind(org.id, userId, user.id),
      auditStatement(db, {
        actorUserId: user.id,
        action: 'org.ownership.transfer',
        targetType: 'organization',
        targetId: org.id,
        metadata: { orgSlug: org.slug, from: user.id, to: userId, representativeReset: true },
        now,
      }),
    ]);
    if (moved!.results.length === 0) {
      throw new ApiError(409, 'ownership_changed', 'Ownership changed meanwhile; reload and retry');
    }
    return c.json({ ok: true, ownerUserId: userId });
  })

  .post('/:orgSlug/representative', async (c) => {
    const access = await requireOrgRole(c, c.req.param('orgSlug'), ['owner']);
    const { org, user } = access;
    requireActiveOrg(org);
    const input = await readJson(c, representativeInputSchema);
    await requireEligible(c, user, 'org_owner');
    const db = c.env.DB;
    const now = c.var.deps.now();
    const guild =
      input.method === 'discord_guild'
        ? await freshGuildVerification(c, user, input.verificationId)
        : null;
    // Only a fresh check of the approved server renews automatically. A new or different server, an
    // organization without an approved server (manual or legacy) and manual evidence wait for a
    // reviewer; the current verification (if any) stays until it lapses.
    const automatic =
      guild !== null &&
      org.representative_guild_id !== null &&
      guild.guild_id === org.representative_guild_id;
    // Every write is conditional on the caller still being the owner (ownership may move meanwhile).
    const updated = automatic
      ? await db
          .prepare(
            `UPDATE organizations SET representative_method = 'discord_guild',
               representative_guild_name = ?1, representative_basis = ?2,
               representative_verified_at = ?3, representative_verified_user_id = ?4,
               representative_reviewer_user_id = NULL, representative_owner_changed_at = NULL,
               ${CLEAR_PENDING}, representative_review_feedback = NULL, updated_at = ?5
             WHERE id = ?6 AND owner_user_id = ?4 AND representative_guild_id = ?7 RETURNING *`,
          )
          .bind(guild.guild_name, guild.permission_basis, guild.verified_at, user.id, now, org.id, guild.guild_id)
          .first<OrgRow>()
      : await db
          .prepare(
            `UPDATE organizations SET representative_pending_method = ?1,
               representative_pending_evidence = ?2, representative_pending_guild_id = ?3,
               representative_pending_guild_name = ?4, representative_pending_basis = ?5,
               representative_pending_checked_at = ?6, representative_pending_user_id = ?7,
               representative_pending_at = ?8, representative_review_feedback = NULL, updated_at = ?8
             WHERE id = ?9 AND owner_user_id = ?7 RETURNING *`,
          )
          .bind(
            input.method,
            input.method === 'manual' ? input.evidence : null,
            guild?.guild_id ?? null,
            guild?.guild_name ?? null,
            guild?.permission_basis ?? null,
            guild?.verified_at ?? null,
            user.id,
            now,
            org.id,
          )
          .first<OrgRow>();
    if (!updated) {
      throw new ApiError(409, 'ownership_changed', 'Ownership changed meanwhile; reload and retry');
    }
    await auditStatement(db, {
      actorUserId: user.id,
      action: automatic ? 'org.representative.verify' : 'org.representative.submit',
      targetType: 'organization',
      targetId: org.id,
      metadata: {
        orgSlug: org.slug,
        method: input.method,
        ...(guild && { guildId: guild.guild_id, approvedGuildId: org.representative_guild_id }),
      },
      now,
    }).run();
    return c.json({
      outcome: automatic ? 'verified' : 'pending_review',
      org: orgAdminJson(updated, now),
    });
  })

  .post('/:orgSlug/api-keys', async (c) => {
    const access = await requireOrgRole(c, c.req.param('orgSlug'), ORG_MANAGERS);
    const { org, user } = access;
    requireActiveOrg(org);
    // A key publishes directly, and keeps working until it expires.
    await requireOrgWriteEligible(c, access, { publishes: true });
    const input = await readJson(c, apiKeySchema);
    const ruleset =
      input.rulesetSlug === undefined ? null : await requireRuleset(c, org, input.rulesetSlug);
    const now = c.var.deps.now();
    const apiKey = `rbd_live_${randomToken()}`;
    const id = crypto.randomUUID();
    const [inserted] = await c.env.DB.batch<ApiKeyRow>([
      c.env.DB.prepare(
        `INSERT INTO org_api_keys (id, org_id, ruleset_id, name, key_prefix, key_hash,
           created_by_user_id, expires_at, min_interval_seconds, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      ).bind(
        id,
        org.id,
        ruleset?.id ?? null,
        input.name,
        apiKey.slice(0, 16),
        await sha256Hex(apiKey),
        user.id,
        now + Math.round(input.ttlHours * HOUR_MS),
        input.minIntervalSeconds,
        now,
      ),
      auditStatement(c.env.DB, {
        actorUserId: user.id,
        action: 'org.api_key.create',
        targetType: 'org_api_key',
        targetId: id,
        metadata: { orgSlug: org.slug, rulesetSlug: ruleset?.slug, ttlHours: input.ttlHours },
        now,
      }),
    ]);
    const key = apiKeyJson(inserted!.results[0]!, ruleset?.slug ?? null);
    return c.json({ apiKey, key }, 201);
  })

  .delete('/:orgSlug/api-keys/:keyId', async (c) => {
    const { org, user } = await requireOrgRole(c, c.req.param('orgSlug'), ORG_MANAGERS);
    const keyId = c.req.param('keyId');
    const now = c.var.deps.now();
    const revoked = await c.env.DB.prepare(
      `UPDATE org_api_keys SET revoked_at = ?
       WHERE id = ? AND org_id = ? AND revoked_at IS NULL RETURNING id`,
    )
      .bind(now, keyId, org.id)
      .first();
    if (!revoked) throw notFound('API key');
    await auditStatement(c.env.DB, {
      actorUserId: user.id,
      action: 'org.api_key.revoke',
      targetType: 'org_api_key',
      targetId: keyId,
      metadata: { orgSlug: org.slug },
      now,
    }).run();
    return c.json({ ok: true });
  });

const inviteRoutes = new Hono<AppEnv>().post('/:token/accept', async (c) => {
  const user = await requireUser(c);
  const db = c.env.DB;
  const now = c.var.deps.now();
  const invite = await db
    .prepare('SELECT * FROM org_invites WHERE token_hash = ?')
    .bind(await sha256Hex(c.req.param('token')))
    .first<InviteRow>();
  if (!invite) throw notFound('Invite');
  const org = await db
    .prepare('SELECT * FROM organizations WHERE id = ?')
    .bind(invite.org_id)
    .first<OrgRow>();
  if (!org) throw notFound('Organization');
  requireActiveOrg(org);
  // Joining as a manager needs MFA and 90 days; as a collaborator, 7 days.
  await requireEligible(c, user, capabilityForRole(invite.role));

  // Both statements re-check the invite inside one transaction, so a single-use invite cannot
  // admit two people who accept it at the same moment.
  const usable = 'id = ?1 AND revoked_at IS NULL AND expires_at > ?2 AND use_count < max_uses';
  let joined: boolean;
  try {
    const [member] = await db.batch([
      db
        .prepare(
          `INSERT INTO org_members (org_id, user_id, role, joined_at)
           SELECT org_id, ?3, role, ?2 FROM org_invites WHERE ${usable} RETURNING role`,
        )
        .bind(invite.id, now, user.id),
      db
        .prepare(`UPDATE org_invites SET use_count = use_count + 1 WHERE ${usable}`)
        .bind(invite.id, now),
    ]);
    joined = member!.results.length > 0;
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    throw new ApiError(409, 'already_member', 'You are already a member of this organization');
  }
  if (!joined) {
    const reason =
      invite.revoked_at !== null ? 'revoked' : invite.expires_at <= now ? 'expired' : 'used up';
    throw new ApiError(410, 'invite_unavailable', `This invite is ${reason}`);
  }

  await auditStatement(db, {
    actorUserId: user.id,
    action: 'org.invite.accept',
    targetType: 'organization',
    targetId: invite.org_id,
    metadata: { inviteId: invite.id, role: invite.role },
    now,
  }).run();
  return c.json({ org: orgJson(org), role: invite.role });
});

// ---------------------------------------------------------------------------
// Rulesets
// ---------------------------------------------------------------------------

const hotfixSchema = z.object({
  versionTag: versionTagSchema.optional(),
  hotfix: hotfixOverlaySchema.refine(
    ({ reason, ...rules }) =>
      Object.values(rules).some((value) => (Array.isArray(value) ? value.length > 0 : value)),
    'A hotfix must change at least one rule or note',
  ),
  changelogMd: changelogSchema.optional(),
  acknowledgeNewlyAllowed: acknowledgementSchema.optional(),
});

const settingsSchema = z
  .object({
    visibility: z
      .object({
        showGeneralRules: z.boolean(),
        showTiers: z.boolean(),
        showTierAssignments: z.boolean(),
        showKillerOverrides: z.boolean(),
        allowDataDownload: z.boolean(),
      })
      .partial()
      .strict(),
    allowDataDownload: z.boolean(),
    isListed: z.boolean(),
    lifecycleMode: z.enum(['permanent', 'event']),
    endsAt: z.number().int().positive().nullable(),
    archived: z.boolean(),
    name: localizedNameSchema,
    description: localizedDescriptionSchema,
  })
  .partial()
  .strict();

/** Settings changes that only reduce what is public. */
function isRemediationOnly(input: z.infer<typeof settingsSchema>): boolean {
  const { archived, isListed, allowDataDownload, visibility, ...rest } = input;
  return (
    Object.keys(rest).length === 0 &&
    (archived === undefined || archived) &&
    (isListed === undefined || !isListed) &&
    (allowDataDownload === undefined || !allowDataDownload) &&
    Object.values(visibility ?? {}).every((value) => value === false)
  );
}

const rulesetRoutes = new Hono<AppEnv>()
  .post('/:orgSlug/rulesets/:rulesetSlug/preview', async (c) => {
    const { orgSlug, rulesetSlug } = c.req.param();
    const { org } = await requireOrgRole(c, orgSlug, ANY_MEMBER);
    const upload = await readBundleUpload(c);
    const { ok, ruleset: compiled, diagnostics } = compileFor(rulesetSlug, upload.files);
    if (!compiled) return c.json({ ok, diagnostics, summary: null, diff: null, review: null });

    const existing = await findRuleset(c.env.DB, org.id, rulesetSlug);
    const liveRow = existing && (await latestVersion(c.env.DB, existing));
    // The stored live version carries its hotfix, so the review compares with what players see.
    const live = liveRow && (await loadCompiled(c.env.STORAGE, liveRow));
    const next = { ...compiled, version: upload.versionTag ?? compiled.version };
    const diff = live && diffCompiledRulesets(live, next);
    const review = reviewPublication(live, next, { diagnostics });
    return c.json({
      ok,
      diagnostics,
      summary: {
        name: next.name,
        versionTag: next.version ?? null,
        liveVersionTag: liveRow?.version_tag ?? null,
        isNewRuleset: !existing,
        availableKillers: Object.values(next.killers).filter((k) => k.status === 'allowed').length,
        tiers: next.tiers.length,
        changedKillers: diff?.killers.length ?? 0,
      },
      diff,
      review,
    });
  })

  .post('/:orgSlug/rulesets/:rulesetSlug/publish', async (c) => {
    const { orgSlug, rulesetSlug } = c.req.param();
    const access = await requireOrgRole(c, orgSlug, ANY_MEMBER);
    const { org, user } = access;
    requireActiveOrg(org);
    await requireOrgWriteEligible(c, access, { publishes: true });
    const upload = await readBundleUpload(c);
    return c.json(
      await publishVersion(c, {
        ...upload,
        org,
        rulesetSlug,
        actorUserId: user.id,
        via: 'web_upload',
      }),
    );
  })

  .post('/:orgSlug/rulesets/:rulesetSlug/hotfix', async (c) => {
    const { orgSlug, rulesetSlug } = c.req.param();
    const access = await requireOrgRole(c, orgSlug, ANY_MEMBER);
    const { org, user } = access;
    requireActiveOrg(org);
    await requireOrgWriteEligible(c, access, { publishes: true });
    const ruleset = await requireRuleset(c, org, rulesetSlug);
    const input = await readJson(c, hotfixSchema);
    const versions = await listVersions(c.env.DB, ruleset.id);
    const live = await getVersion(c.env.DB, ruleset);
    const hotfix = live.hotfix_json
      ? mergeHotfixes(JSON.parse(live.hotfix_json) as HotfixOverlay, input.hotfix)
      : input.hotfix;
    return c.json(
      await publishVersion(c, {
        files: unpackBundleZip(await loadSourceZip(c.env.STORAGE, live)),
        hotfix,
        versionTag:
          input.versionTag ??
          nextHotfixTag(
            live.version_tag,
            versions.map((version) => version.version_tag),
          ),
        changelogMd: input.changelogMd ?? input.hotfix.reason ?? '',
        acknowledgeNewlyAllowed: input.acknowledgeNewlyAllowed,
        org,
        rulesetSlug,
        actorUserId: user.id,
        via: 'hotfix',
      }),
    );
  })

  .patch('/:orgSlug/rulesets/:rulesetSlug/settings', async (c) => {
    const { orgSlug, rulesetSlug } = c.req.param();
    const access = await requireOrgRole(c, orgSlug, ANY_MEMBER);
    const { org, user } = access;
    requireActiveOrg(org);
    const ruleset = await requireRuleset(c, org, rulesetSlug);
    const input = await readJson(c, settingsSchema);
    // Unlisting, archiving and withdrawing downloads stay available to fix problems.
    if (!isRemediationOnly(input)) {
      await requireOrgWriteEligible(c, access, { publishes: true });
    }
    const now = c.var.deps.now();
    const visibility = { ...effectiveVisibility(ruleset), ...input.visibility };
    visibility.allowDataDownload = input.allowDataDownload ?? visibility.allowDataDownload;
    const nextLifecycleMode = input.lifecycleMode ?? ruleset.lifecycle_mode;
    const nextEndsAt =
      nextLifecycleMode === 'permanent'
        ? null
        : input.endsAt !== undefined
          ? input.endsAt
          : ruleset.ends_at;
    if (nextLifecycleMode === 'event' && nextEndsAt === null) {
      throw new ApiError(
        400,
        'ends_at_required',
        'Event rulesets must specify an end date and time',
      );
    }
    const nextArchivedAt =
      input.archived === undefined
        ? ruleset.archived_at
        : input.archived
          ? (ruleset.archived_at ?? now)
          : null;

    const [updated] = await c.env.DB.batch<RulesetRow>([
      c.env.DB.prepare(
        `UPDATE rulesets SET visibility_config_json = ?, allow_data_download = ?, is_listed = ?,
           lifecycle_mode = ?, ends_at = ?, archived_at = ?,
           name_json = ?, description_json = ?, updated_at = ?
         WHERE id = ? RETURNING *`,
      ).bind(
        JSON.stringify(visibility),
        Number(visibility.allowDataDownload),
        input.isListed === undefined ? ruleset.is_listed : Number(input.isListed),
        nextLifecycleMode,
        nextEndsAt,
        nextArchivedAt,
        input.name === undefined ? ruleset.name_json : JSON.stringify(input.name),
        input.description === undefined
          ? ruleset.description_json
          : JSON.stringify(input.description),
        now,
        ruleset.id,
      ),
      auditStatement(c.env.DB, {
        actorUserId: user.id,
        action: 'ruleset.settings',
        targetType: 'ruleset',
        targetId: ruleset.id,
        metadata: { orgSlug, rulesetSlug, changes: input },
        now,
      }),
    ]);
    return c.json({ ruleset: rulesetModerationJson(updated!.results[0]!, now) });
  })

  .get('/:orgSlug/rulesets/:rulesetSlug/versions', async (c) => {
    const { orgSlug, rulesetSlug } = c.req.param();
    const { org } = await requireOrgRole(c, orgSlug, ANY_MEMBER);
    const ruleset = await requireRuleset(c, org, rulesetSlug);
    const versions: VersionRow[] = await listVersions(c.env.DB, ruleset.id);
    return c.json({ versions: versions.map(versionJson) });
  })

  .get('/:orgSlug/rulesets/:rulesetSlug/dump', async (c) => {
    const { orgSlug, rulesetSlug } = c.req.param();
    const { org } = await requireOrgRole(c, orgSlug, ANY_MEMBER);
    const ruleset = await requireRuleset(c, org, rulesetSlug);
    const version = await getVersion(c.env.DB, ruleset, c.req.query('version'));
    return exportResponse(c, {
      ...readExportQuery(c),
      version,
      filename: `${org.slug}-${ruleset.slug}-${version.version_tag}`,
    });
  });

// ---------------------------------------------------------------------------
// Publishing with a short-lived API key
// ---------------------------------------------------------------------------

const keyPublishRoutes = new Hono<AppEnv>().post(
  '/orgs/:orgSlug/rulesets/:rulesetSlug/publish',
  async (c) => {
    const { orgSlug, rulesetSlug } = c.req.param();
    const db = c.env.DB;
    const now = c.var.deps.now();

    const token = /^Bearer (rbd_live_[\w-]+)$/.exec(c.req.header('Authorization') ?? '')?.[1];
    const key =
      token &&
      (await db
        .prepare(
          'SELECT * FROM org_api_keys WHERE key_hash = ? AND revoked_at IS NULL AND expires_at > ?',
        )
        .bind(await sha256Hex(token), now)
        .first<ApiKeyRow>());
    if (!key) {
      throw new ApiError(401, 'invalid_api_key', 'The API key is missing, invalid or expired');
    }
    const org = await findOrg(db, orgSlug);
    const outOfScope = new ApiError(403, 'out_of_scope', 'The API key cannot publish this ruleset');
    if (!org || org.id !== key.org_id) throw outOfScope;
    requireActiveOrg(org);
    if (key.ruleset_id !== null) {
      const ruleset = await findRuleset(db, org.id, rulesetSlug);
      if (ruleset?.id !== key.ruleset_id) throw outOfScope;
    }
    // The key acts for its creator, who must still be a member that meets the requirements.
    const creator = await db
      .prepare('SELECT * FROM users WHERE id = ?')
      .bind(key.created_by_user_id)
      .first<UserRow>();
    const creatorRole = creator && (await membershipRole(db, org.id, creator.id));
    if (!creator || !creatorRole) throw outOfScope;
    await requireOrgWriteEligible(
      c,
      { user: creator, org, role: creatorRole },
      { publishes: true },
    );

    const previousUse = await db
      .prepare('SELECT last_used_at FROM org_api_keys WHERE id = ?')
      .bind(key.id)
      .first<number | null>('last_used_at');
    // Checking and claiming the slot is one statement, so parallel requests cannot both pass.
    // Failed uploads use up the slot too, except a missing review acknowledgement: the publisher
    // has to read the review and try again with its token.
    const claimed = await db
      .prepare(
        `UPDATE org_api_keys SET last_used_at = ?1
         WHERE id = ?2 AND (last_used_at IS NULL OR last_used_at + min_interval_seconds * 1000 <= ?1)
         RETURNING id`,
      )
      .bind(now, key.id)
      .first();
    if (!claimed) {
      const lastUsedAt = await db
        .prepare('SELECT last_used_at FROM org_api_keys WHERE id = ?')
        .bind(key.id)
        .first<number>('last_used_at');
      const readyAt = (lastUsedAt ?? now) + key.min_interval_seconds * 1000;
      throw rateLimited(Math.max(1, Math.ceil((readyAt - now) / 1000)));
    }

    try {
      return c.json(
        await publishVersion(c, {
          ...(await readBundleUpload(c)),
          org,
          rulesetSlug,
          actorUserId: key.created_by_user_id,
          via: 'api_key',
        }),
      );
    } catch (error) {
      if (error instanceof ApiError && error.code === 'review_acknowledgement_required') {
        await db
          .prepare('UPDATE org_api_keys SET last_used_at = ? WHERE id = ? AND last_used_at = ?')
          .bind(previousUse ?? null, key.id, now)
          .run();
      }
      throw error;
    }
  },
);

/** Mounted at `/api`. */
export const organizerRoutes = new Hono<AppEnv>()
  .route('/org-requests', orgRequestRoutes)
  .route('/orgs', orgRoutes)
  .route('/orgs', rulesetRoutes)
  .route('/invites', inviteRoutes)
  .route('/v1', keyPublishRoutes);
