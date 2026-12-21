import {
  diffCompiledRulesets,
  type HotfixOverlay,
  hotfixOverlaySchema,
  localizedDescriptionSchema,
  localizedNameSchema,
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
import { ANY_MEMBER, findOrg, ORG_MANAGERS, requireActiveUser, requireOrgRole, requireUser } from '../middleware.js';
import {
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

const orgRequestSchema = z.object({
  proposedSlug: z
    .string()
    .regex(
      /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/,
      'Use 3 to 32 lowercase letters, digits or "-", not starting or ending with "-"',
    ),
  proposedName: z.string().trim().min(1).max(100),
  description: z.string().trim().max(2000).default(''),
  contactUrl: contactUrlSchema.default(''),
  applicantNotes: z.string().trim().max(4000).default(''),
});

const orgRequestRoutes = new Hono<AppEnv>()
  .post('/', async (c) => {
    const user = await requireUser(c);
    requireActiveUser(user);
    const input = await readJson(c, orgRequestSchema);
    const now = c.var.deps.now();
    const request = await c.env.DB.prepare(
      `INSERT INTO org_registration_requests (id, applicant_user_id, proposed_slug, proposed_name,
         description, contact_url, applicant_notes, created_at, updated_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8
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
    org: orgAdminJson(org),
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
    const { org, user } = await requireOrgRole(c, c.req.param('orgSlug'), ORG_MANAGERS);
    requireActiveOrg(org);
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

  .post('/:orgSlug/api-keys', async (c) => {
    const { org, user } = await requireOrgRole(c, c.req.param('orgSlug'), ORG_MANAGERS);
    requireActiveOrg(org);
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

const rulesetRoutes = new Hono<AppEnv>()
  .post('/:orgSlug/rulesets/:rulesetSlug/preview', async (c) => {
    const { orgSlug, rulesetSlug } = c.req.param();
    const { org } = await requireOrgRole(c, orgSlug, ANY_MEMBER);
    const upload = await readBundleUpload(c);
    const { ok, ruleset: compiled, diagnostics } = compileFor(rulesetSlug, upload.files);
    if (!compiled) return c.json({ ok, diagnostics, summary: null, diff: null });

    const existing = await findRuleset(c.env.DB, org.id, rulesetSlug);
    const liveRow = existing && (await latestVersion(c.env.DB, existing));
    const live = liveRow && (await loadCompiled(c.env.STORAGE, liveRow));
    const next = { ...compiled, version: upload.versionTag ?? compiled.version };
    const diff = live && diffCompiledRulesets(live, next);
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
    });
  })

  .post('/:orgSlug/rulesets/:rulesetSlug/publish', async (c) => {
    const { orgSlug, rulesetSlug } = c.req.param();
    const { org, user } = await requireOrgRole(c, orgSlug, ANY_MEMBER);
    requireActiveOrg(org);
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
    const { org, user } = await requireOrgRole(c, orgSlug, ANY_MEMBER);
    requireActiveOrg(org);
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
        org,
        rulesetSlug,
        actorUserId: user.id,
        via: 'hotfix',
      }),
    );
  })

  .patch('/:orgSlug/rulesets/:rulesetSlug/settings', async (c) => {
    const { orgSlug, rulesetSlug } = c.req.param();
    const { org, user } = await requireOrgRole(c, orgSlug, ANY_MEMBER);
    requireActiveOrg(org);
    const ruleset = await requireRuleset(c, org, rulesetSlug);
    const input = await readJson(c, settingsSchema);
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

    // Checking and claiming the slot is one statement, so parallel requests cannot both pass.
    // Failed uploads use up the slot too.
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

    return c.json(
      await publishVersion(c, {
        ...(await readBundleUpload(c)),
        org,
        rulesetSlug,
        actorUserId: key.created_by_user_id,
        via: 'api_key',
      }),
    );
  },
);

/** Mounted at `/api`. */
export const organizerRoutes = new Hono<AppEnv>()
  .route('/org-requests', orgRequestRoutes)
  .route('/orgs', orgRoutes)
  .route('/orgs', rulesetRoutes)
  .route('/invites', inviteRoutes)
  .route('/v1', keyPublishRoutes);
