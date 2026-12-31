import {
  compileFor,
  diffCompiledRulesets,
  localizedDescriptionSchema,
  localizedNameSchema,
  reviewPublication,
  unpackBundleZip,
} from '@rbd/core';
import { Hono } from 'hono';
import { z } from 'zod';
import { randomToken, sha256Hex } from '../crypto.js';
import {
  auditStatement,
  changeVisibility,
  effectiveVisibility,
  ifAudited,
  inviteJson,
  isUniqueViolation,
  orgAdminJson,
  orgJson,
  orgRequestJson,
  rulesetModerationJson,
  userJson,
  versionJson,
} from '../db.js';
import {
  hasOneHotfixInput,
  hotfixInputSchema,
  hotfixManagementJson,
  ONE_HOTFIX_INPUT,
  parseHotfix,
  requestedHotfix,
  rulesetHotfixSteps,
} from '../hotfixes.js';
import { ApiError, notFound, parseWith, readJson } from '../http.js';
import { pauseLinks } from '../github/sync.js';
import { publishUpload, revokeMemberAccessStatements } from '../projects.js';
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
  membershipRole,
  ORG_MANAGERS,
  requireActiveOrg,
  requireOrgRole,
  requireUser,
} from '../middleware.js';
import {
  acknowledgementSchema,
  changelogSchema,
  exportResponse,
  findRuleset,
  getVersion,
  latestVersion,
  listVersions,
  loadCompiled,
  loadSourceZip,
  nextHotfixTag,
  publishConflict,
  publishVersion,
  readBundleUpload,
  readDumpAudience,
  readExportQuery,
  versionTagSchema,
} from '../rulesets.js';
import {
  expectedSettings,
  requireSameSettings,
  requireSettingsVersion,
  rulesetSettingsVersion,
  untilWritten,
  updateColumns,
  writeIfUnchanged,
} from '../settings.js';
import type {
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
import { watchTargetChanged } from '../watch.js';

const HOUR_MS = 60 * 60_000;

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
// Organization, members and invites
// ---------------------------------------------------------------------------

const inviteSchema = z.object({
  role: z.enum(['admin', 'editor']),
  expiresInHours: z.number().positive().max(168).default(72),
  maxUses: z.number().int().min(1).max(25).default(1),
});

const memberRoleSchema = z.object({ role: z.enum(['admin', 'editor']) });
const transferSchema = z.object({ userId: z.string().min(1) });

async function organizationDetails(c: AppContext, org: OrgRow, role: OrgRole) {
  const db = c.env.DB;
  const now = c.var.deps.now();
  const canManage = ORG_MANAGERS.includes(role);
  const [members, rulesets, invites] = await Promise.all([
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
    const db = c.env.DB;
    const now = c.var.deps.now();
    const role = await db
      .prepare('SELECT role FROM org_members WHERE org_id = ? AND user_id = ?')
      .bind(org.id, userId)
      .first<OrgRole>('role');
    if (role === 'owner' || userId === org.owner_user_id) {
      throw new ApiError(403, 'cannot_remove_owner', 'The owner cannot be removed');
    }
    if (!role) throw notFound('Member');
    // The audit entry is written only while the person is a removable member, and everything else only
    // with that entry, so a second removal, or one after they rejoined, revokes nothing by accident.
    const auditId = crypto.randomUUID();
    const removed = ifAudited(auditId);
    const [, deleted] = await db.batch<{ role: OrgRole }>([
      auditStatement(
        db,
        {
          id: auditId,
          actorUserId: user.id,
          action: 'org.member.remove',
          targetType: 'user',
          targetId: userId,
          metadata: { orgSlug: org.slug, role },
          now,
        },
        { sql: "SELECT 1 FROM org_members WHERE org_id = ?8 AND user_id = ?9 AND role != 'owner'", params: [org.id, userId] },
      ),
      db
        .prepare(
          `DELETE FROM org_members WHERE org_id = ?1 AND user_id = ?2 AND EXISTS (${removed.sql(3)}) RETURNING role`,
        )
        .bind(org.id, userId, ...removed.params),
      // Invites the former member created would otherwise still let people in.
      db
        .prepare(
          `UPDATE org_invites SET revoked_at = ?3
           WHERE org_id = ?1 AND created_by_user_id = ?2 AND revoked_at IS NULL AND EXISTS (${removed.sql(4)})`,
        )
        .bind(org.id, userId, now, ...removed.params),
      // Membership is checked on every use anyway; ending these keeps them dead if the person rejoins.
      ...revokeMemberAccessStatements(db, org.id, userId, now, user.id, removed),
    ]);
    if (deleted!.results.length === 0) throw notFound('Member');
    // GitHub links this member was responsible for stop until another manager takes them over.
    await pauseLinks(
      c,
      { sql: 'project_id IN (SELECT id FROM projects WHERE org_id = ?3) AND responsible_user_id = ?4', params: [org.id, userId] },
      'responsible_removed',
      user.id,
    );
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
    if (role === 'editor') {
      // Only owners and managers may be responsible for automatic GitHub publications.
      await pauseLinks(
        c,
        { sql: 'project_id IN (SELECT id FROM projects WHERE org_id = ?3) AND responsible_user_id = ?4', params: [org.id, userId] },
        'responsible_demoted',
        user.id,
      );
    }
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
  });

/** Makes `user` a member of the invite's organization. */
export async function acceptOrgInvite(c: AppContext, user: UserRow, token: string) {
  const db = c.env.DB;
  const now = c.var.deps.now();
  const invite = await db
    .prepare('SELECT * FROM org_invites WHERE token_hash = ?')
    .bind(await sha256Hex(token))
    .first<InviteRow>();
  if (!invite) throw notFound('Invite');
  const org = await db
    .prepare('SELECT * FROM organizations WHERE id = ?')
    .bind(invite.org_id)
    .first<OrgRow>();
  if (!org) throw notFound('Organization');
  const alreadyMember = () =>
    new ApiError(409, 'already_member', 'You are already a member of this organization', { orgSlug: org.slug });
  // Before the invite's own state: whoever joined by a link that is used up now is a member, not refused.
  if (await membershipRole(db, org.id, user.id)) throw alreadyMember();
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
    throw alreadyMember();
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
  return { org: orgJson(org), role: invite.role };
}

const inviteRoutes = new Hono<AppEnv>().post('/:token/accept', async (c) =>
  c.json(await acceptOrgInvite(c, await requireUser(c), c.req.param('token'))),
);

// ---------------------------------------------------------------------------
// Rulesets
// ---------------------------------------------------------------------------

const hotfixSchema = hotfixInputSchema
  .extend({
    versionTag: versionTagSchema.optional(),
    changelogMd: changelogSchema.optional(),
    acknowledgeNewlyAllowed: acknowledgementSchema.optional(),
    /** The live version whose rulings the person saw. Any other one is a conflict. */
    expectedVersionId: z.string().max(64).optional(),
  })
  .refine(hasOneHotfixInput, ONE_HOTFIX_INPUT);

const settingsSchema = z
  .object({
    ...expectedSettings,
    visibility: z
      .object({
        showGeneralRules: z.boolean(),
        showGroups: z.boolean(),
        showKillerOverrides: z.boolean(),
        showNotesInCrafter: z.boolean(),
        allowTextExport: z.boolean(),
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
function isRemediationOnly(input: Omit<z.infer<typeof settingsSchema>, 'expectedSettingsVersion'>): boolean {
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
    const existing = await findRuleset(c.env.DB, org.id, rulesetSlug);
    const liveRow = existing && (await latestVersion(c.env.DB, existing));
    const hotfix = parseHotfix(liveRow?.hotfix_json);
    const { ok, ruleset: compiled, diagnostics } = compileFor(
      rulesetSlug,
      upload.files,
      hotfix ?? undefined,
    );
    if (!compiled) return c.json({ ok, diagnostics, summary: null, hotfix, diff: null, review: null });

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
        groups: next.groups.length,
        changedKillers: diff?.killers.length ?? 0,
      },
      /** The live hotfix, which stays in force on the new version. */
      hotfix,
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
      await publishUpload(c, {
        ...upload,
        org,
        rulesetSlug,
        actorUserId: user.id,
        via: 'web_upload',
      }),
    );
  })

  /** The temporary rulings in force, what they change, and their history. For members only. */
  .get('/:orgSlug/rulesets/:rulesetSlug/hotfix', async (c) => {
    const { orgSlug, rulesetSlug } = c.req.param();
    const { org } = await requireOrgRole(c, orgSlug, ANY_MEMBER);
    const ruleset = await requireRuleset(c, org, rulesetSlug);
    const live = await getVersion(c.env.DB, ruleset);
    const [compiled, steps] = await Promise.all([loadCompiled(c.env.STORAGE, live), rulesetHotfixSteps(c.env.DB, ruleset)]);
    return c.json({ versionId: live.id, versionTag: live.version_tag, ...hotfixManagementJson(compiled, parseHotfix(live.hotfix_json), steps) });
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
    if (input.expectedVersionId !== undefined && input.expectedVersionId !== live.id) throw publishConflict();
    const hotfix = requestedHotfix(parseHotfix(live.hotfix_json), input);
    return c.json(
      await publishVersion(c, {
        files: unpackBundleZip(await loadSourceZip(c.env.STORAGE, live)),
        hotfix: hotfix ?? undefined,
        versionTag:
          input.versionTag ??
          nextHotfixTag(
            live.version_tag,
            versions.map((version) => version.version_tag),
          ),
        changelogMd: input.changelogMd,
        hotfixReason: input.hotfix?.reason,
        acknowledgeNewlyAllowed: input.acknowledgeNewlyAllowed,
        // A hotfix republishes the files it was read from: a version published meanwhile must win.
        expectedLiveVersionId: live.id,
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
    await requireRuleset(c, org, rulesetSlug);
    const { expectedSettingsVersion, ...input } = await readJson(c, settingsSchema);
    // Unlisting, archiving and withdrawing downloads stay available to fix problems. They never bring back what
    // somebody else withdrew, so they build on whatever the settings are by now.
    const withdraws = isRemediationOnly(input);
    if (!withdraws) await requireOrgWriteEligible(c, access, { publishes: true });
    const db = c.env.DB;
    const now = c.var.deps.now();
    const setsTexts = input.name !== undefined || input.description !== undefined;

    const updated = await untilWritten(async () => {
      const row = await requireRuleset(c, org, rulesetSlug);
      if (!withdraws) requireSameSettings(rulesetSettingsVersion(row), expectedSettingsVersion, { texts: setsTexts });
      const visibility = changeVisibility(effectiveVisibility(row), input.visibility, input.allowDataDownload);
      if (!withdraws) requireSettingsVersion(expectedSettingsVersion);
      const lifecycleMode = input.lifecycleMode ?? row.lifecycle_mode;
      const endsAt = lifecycleMode === 'permanent' ? null : input.endsAt !== undefined ? input.endsAt : row.ends_at;
      if (lifecycleMode === 'event' && endsAt === null) {
        throw new ApiError(
          400,
          'ends_at_required',
          'Event rulesets must specify an end date and time',
        );
      }
      const values: Partial<RulesetRow> = {
        visibility_config_json: JSON.stringify(visibility),
        allow_data_download: Number(visibility.allowDataDownload),
        ...(input.isListed !== undefined && { is_listed: Number(input.isListed) }),
        lifecycle_mode: lifecycleMode,
        ends_at: endsAt,
        ...(input.archived !== undefined && { archived_at: input.archived ? (row.archived_at ?? now) : null }),
        // Left alone otherwise: a version published meanwhile may have changed them.
        ...(input.name !== undefined && { name_json: JSON.stringify(input.name) }),
        ...(input.description !== undefined && { description_json: JSON.stringify(input.description) }),
        updated_at: now,
      };
      return writeIfUnchanged(
        db,
        'rulesets',
        row,
        [
          'visibility_config_json',
          'allow_data_download',
          'is_listed',
          'lifecycle_mode',
          'ends_at',
          'archived_at',
          ...(setsTexts ? (['name_json', 'description_json'] as const) : []),
        ],
        {
          actorUserId: user.id,
          action: 'ruleset.settings',
          targetType: 'ruleset',
          targetId: row.id,
          metadata: { orgSlug, rulesetSlug, changes: input },
          now,
        },
        (onlyIf) => [updateColumns<RulesetRow>(db, 'rulesets', row.id, values, onlyIf)],
      );
    });
    // What is visible, or whether the ruleset is archived, may differ now.
    await watchTargetChanged(c, 'ruleset', updated.id);
    return c.json({ ruleset: rulesetModerationJson(updated, now) });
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
    const audience = readDumpAudience(c);
    return exportResponse(c, {
      ...readExportQuery(c),
      version,
      filename: `${org.slug}-${ruleset.slug}-${version.version_tag}`,
      ...(audience === 'public' && { visibility: effectiveVisibility(ruleset) }),
    });
  });

/** Mounted at `/api`. */
export const organizerRoutes = new Hono<AppEnv>()
  .route('/org-requests', orgRequestRoutes)
  .route('/orgs', orgRoutes)
  .route('/orgs', rulesetRoutes)
  .route('/invites', inviteRoutes);
