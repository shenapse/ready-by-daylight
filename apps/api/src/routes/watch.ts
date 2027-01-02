import type { D1Database } from '@cloudflare/workers-types';
import type { LocalizedText } from '@rbd/catalog';
import { type BuildLoadout, SAFE_SLUG } from '@rbd/core';
import { Hono } from 'hono';
import { z } from 'zod';
import { randomToken, sha256Hex } from '../crypto.js';
import { auditStatement, avatarUrl, isUniqueViolation } from '../db.js';
import {
  type AutoPublishIntent,
  autoPublishJson,
  type AutoPublishResult,
  type AutoPublishSkip,
  enablerManages,
} from '../auto-publish.js';
import {
  type Capability,
  capabilityForRole,
  checkEligibility,
  DAY_MS,
  evaluateEligibility,
  ownsSuspendedOrg,
  representativeJson,
  requireEligible,
  requireOrgRepresentative,
} from '../eligibility.js';
import {
  findGalleryWatchlist,
  galleryContentSchema,
  galleryJson,
  previewGallery,
  publishGallery,
  publishGallerySchema,
  setAutoPublish,
  withdrawGallery,
} from '../gallery.js';
import { ApiError, notFound, readJson } from '../http.js';
import {
  accountRateLimit,
  findOrg,
  membershipRole,
  ORG_MANAGERS,
  publicOrigin,
  rateLimit,
  requireActiveOrg,
  currentUser,
  requireUser,
} from '../middleware.js';
import { findRuleset } from '../rulesets.js';
import type {
  AppContext,
  AppEnv,
  OrgRole,
  OrgRow,
  UserRow,
  WatchlistBuildRow,
  WatchlistDeliveryRow,
  WatchlistHistoryRow,
  WatchlistInviteRow,
  WatchlistRow,
  WatchlistTokenRow,
  WatchlistWebhookRow,
  WatchTokenAccess,
} from '../types.js';
import {
  type BuildActor,
  type BuildInput,
  buildLoadoutSchema,
  evaluateWatchlist,
  findTarget,
  limitsOf,
  listBuilds,
  notifiedBuild,
  storedViolations,
  versionLabel,
  WATCH_LIMITS,
  type WatchTarget,
  writeBuilds,
} from '../watch.js';
import {
  deliver,
  encryptWebhookField,
  maskWebhookUrl,
  notify,
  parseWebhookUrl,
  type EndedSheet,
  type WatchNotification,
} from '../watch-webhooks.js';

/**
 * Build Watch: private watchlists of builds. People use the session routes; external services keep
 * their builds in sync through `/v1` with a bearer token that is bound to one watchlist. A token can
 * read or replace builds, and nothing else. Publishing builds in the gallery takes a person, who may also
 * have turned on auto-publish for what comes later.
 */

const HOUR_MS = 60 * 60_000;
const TOKEN_PREFIX = 'rbd_watch_';
const WEBHOOK_SECRET_PREFIX = 'rbd_whsec_';
export const WATCH_TOKEN_MAX_DAYS = 90;
/** `last_used_at` is written at most this often per token. */
const LAST_USED_RESOLUTION_MS = 5 * 60_000;
const DELIVERIES_SHOWN = 20;

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

const nameSchema = z.string().trim().min(1).max(80);
const slugSchema = z.string().max(64).regex(SAFE_SLUG);
const notifyModeSchema = z.enum(['regression', 'all_changes', 'ruleset_updates']);

const createListSchema = z.object({
  name: nameSchema,
  /** The organization that owns the watchlist. Without it, the watchlist is personal. */
  orgSlug: slugSchema.optional(),
  target: z.union([
    z.object({ type: z.literal('ruleset'), id: z.string().min(1).max(128) }),
    z.object({ type: z.literal('ruleset'), orgSlug: slugSchema, rulesetSlug: slugSchema }),
    z.object({ type: z.literal('ephemeral_ruleset'), id: z.string().min(1).max(128) }),
  ]),
  notifyMode: notifyModeSchema.default('regression'),
  notifyOnTeamFix: z.boolean().default(false),
});

const updateListSchema = z
  .object({ name: nameSchema, notifyMode: notifyModeSchema, notifyOnTeamFix: z.boolean() })
  .partial()
  .strict();

const optionalTitleSchema = z.string().trim().max(120);
const titleSchema = optionalTitleSchema.min(1);
const noteSchema = z.string().trim().max(1_000).nullable();
const externalIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[^\p{Cc}\s](?:[^\p{Cc}]*[^\p{Cc}\s])?$/u, 'Use printable characters without surrounding spaces');
const externalUrlSchema = z
  .string()
  .trim()
  .max(500)
  .refine((value) => URL.canParse(value) && new URL(value).protocol === 'https:', 'Expected an https URL')
  .transform((value) => new URL(value).href)
  .nullable();

const buildSchema = z.object({
  title: titleSchema,
  build: buildLoadoutSchema,
  externalId: externalIdSchema.nullable().optional(),
  externalUrl: externalUrlSchema.optional(),
  note: noteSchema.optional(),
});
/** `false` keeps what this request saves out of a gallery that publishes by itself. */
const publishSchema = z.boolean().default(true);
const addBuildsSchema = z.union([
  z.object({ builds: z.array(buildSchema).min(1).max(WATCH_LIMITS.org.builds), publish: publishSchema }),
  buildSchema.extend({ publish: publishSchema }),
]);
const revisionSchema = z.number().int().positive();
const updateBuildSchema = z
  .object({
    expectedRevision: revisionSchema,
    /** Empty for a build without a title. A new one needs a title, so that nobody forgets it by accident. */
    title: optionalTitleSchema.optional(),
    build: buildLoadoutSchema.optional(),
    externalUrl: externalUrlSchema.optional(),
    note: noteSchema.optional(),
    publish: publishSchema,
  })
  .strict();
const autoPublishSchema = z.object({ enabled: z.boolean() }).strict();
const deleteBuildSchema = z.object({ expectedRevision: revisionSchema });

const inviteSchema = (maxEditors: number) =>
  z.object({
    expiresInHours: z.number().positive().max(168).default(72),
    maxUses: z.number().int().min(1).max(maxEditors).default(1),
  });

const labelSchema = z.string().trim().min(1).max(80);
const createWebhookSchema = z.object({
  kind: z.enum(['discord', 'generic']),
  label: labelSchema.optional(),
  url: z.string().min(1).max(2_000),
});
const updateWebhookSchema = z
  .object({
    label: labelSchema,
    /** Enabling also resumes a paused webhook. */
    enabled: z.boolean(),
    resume: z.literal(true),
  })
  .partial()
  .strict();

const createTokenSchema = z.object({
  name: labelSchema,
  access: z.enum(['read', 'sync']),
  expiresInDays: z.number().int().min(1).max(WATCH_TOKEN_MAX_DAYS).default(WATCH_TOKEN_MAX_DAYS),
});

/** An omitted `externalUrl` or `note` keeps what is stored; `null` clears it. */
const externalBuildSchema = buildSchema.omit({ externalId: true });
const syncSchema = z.object({
  publish: publishSchema,
  /** `replace` also deletes builds whose `externalId` is not in the request. */
  mode: z.enum(['replace', 'upsert']).default('replace'),
  builds: z
    .array(externalBuildSchema.extend({ externalId: externalIdSchema }))
    .max(WATCH_LIMITS.org.builds)
    .refine((builds) => new Set(builds.map(({ externalId }) => externalId)).size === builds.length, {
      message: 'Every externalId must be unique',
    }),
});

// ---------------------------------------------------------------------------
// Access
// ---------------------------------------------------------------------------

/** `owner` of a personal watchlist, `manager` as an organization's owner or manager, or `editor`. */
type WatchRole = 'owner' | 'manager' | 'editor';

interface WatchAccess {
  user: UserRow;
  list: WatchlistRow;
  role: WatchRole;
  org: OrgRow | null;
  /** `null` in an organization's watchlist: a guest, invited to this one list from outside. */
  orgRole: OrgRole | null;
}

/**
 * Whether somebody edits an organization's watchlist without belonging to the organization. Guests see
 * the list and its results and change its builds. The organization's members and notification
 * destinations are not shown to them, and nothing else of the organization opens to them.
 */
const isGuest = ({ org, orgRole }: Pick<WatchAccess, 'org' | 'orgRole'>): boolean => org !== null && orgRole === null;

const findList = (db: D1Database, id: string) =>
  db.prepare('SELECT * FROM watchlists WHERE id = ?').bind(id).first<WatchlistRow>();

/** What `user` may do with a watchlist, or `null` when they cannot see it. */
async function watchAccess(c: AppContext, list: WatchlistRow, user: UserRow): Promise<WatchAccess | null> {
  const db = c.env.DB;
  let org: OrgRow | null = null;
  if (list.org_id !== null) {
    let orgRole: OrgRole | null;
    [orgRole, org] = await Promise.all([
      membershipRole(db, list.org_id, user.id),
      db.prepare('SELECT * FROM organizations WHERE id = ?').bind(list.org_id).first<OrgRow>(),
    ]);
    if (!org) return null;
    if (orgRole) return { user, list, org, orgRole, role: ORG_MANAGERS.includes(orgRole) ? 'manager' : 'editor' };
  } else if (list.owner_user_id === user.id) {
    return { user, list, role: 'owner', org: null, orgRole: null };
  }
  const member = await db
    .prepare('SELECT 1 FROM watchlist_members WHERE watchlist_id = ? AND user_id = ?')
    .bind(list.id, user.id)
    .first();
  return member ? { user, list, role: 'editor', org, orgRole: null } : null;
}

/** The watchlist named by the route. Others learn nothing about it, not even that it exists. */
async function requireWatchlist(c: AppContext): Promise<WatchAccess> {
  const user = await requireUser(c);
  const list = await findList(c.env.DB, c.req.param('id')!);
  const access = list && (await watchAccess(c, list, user));
  if (!access) throw notFound('Watchlist');
  return access;
}

/** Owners and managers. Deleting and revoking need nothing else, so they always stay possible. */
async function requireManager(c: AppContext): Promise<WatchAccess> {
  const access = await requireWatchlist(c);
  if (access.role === 'editor') {
    throw new ApiError(403, 'forbidden', 'Only the owner or an organization manager can do this');
  }
  return access;
}

/**
 * Anything that adds or changes settings also needs the account requirements. Only the publication of
 * a gallery asks for the organization's representative check as well.
 */
async function requireManagerWrite(c: AppContext): Promise<WatchAccess> {
  const access = await requireManager(c);
  await requireManagerEligible(c, access);
  return access;
}

const managerCapability = (orgRole: OrgRole | null): Capability => (orgRole ? capabilityForRole(orgRole) : 'personal_watchlist');

async function requireManagerEligible(c: AppContext, { user, org, orgRole }: WatchAccess): Promise<void> {
  if (org) requireActiveOrg(org);
  await requireEligible(c, user, managerCapability(orgRole));
}

/** The same without an error: what others save stays out of the gallery. */
const isManagerEligible = async (c: AppContext, { user, role, orgRole }: WatchAccess): Promise<boolean> =>
  role !== 'editor' && (await checkEligibility(c, user, managerCapability(orgRole))).eligible;

const publishIntent = async (c: AppContext, access: WatchAccess, publish: boolean): Promise<AutoPublishIntent> =>
  (await isManagerEligible(c, access)) ? (publish ? 'allowed' : 'opted_out') : 'guest';

async function requireBuildEditor(c: AppContext): Promise<WatchAccess> {
  const access = await requireWatchlist(c);
  if (access.org) requireActiveOrg(access.org);
  const capability: Capability = access.orgRole ? 'org_collaborator' : 'watchlist_member';
  await requireEligible(c, access.user, capability);
  await accountRateLimit(c, 'watch-build', access.user.id, 300);
  return access;
}

/**
 * SQL: whether an invite `i` can still admit people. An organization's invite also ends with the
 * rights of the manager who made it, as API tokens do.
 */
const inviterCanManage = `EXISTS (SELECT 1 FROM watchlists w WHERE w.id = i.watchlist_id AND (w.org_id IS NULL OR EXISTS (
  SELECT 1 FROM org_members o JOIN users u ON u.id = o.user_id
  WHERE o.org_id = w.org_id AND o.user_id = i.created_by_user_id AND o.role IN ('owner', 'admin') AND u.suspended_at IS NULL)))`;

/** SQL: `m` of `watchlist_members` counts. Whoever belongs to the organization has access through it. */
const isInvitedEditor = `NOT EXISTS (SELECT 1 FROM watchlists w JOIN org_members o ON o.org_id = w.org_id
  WHERE w.id = m.watchlist_id AND o.user_id = m.user_id)`;

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

type PersonRow = Pick<UserRow, 'id' | 'discord_id' | 'discord_username' | 'discord_display_name' | 'discord_avatar'>;

const personJson = (row: PersonRow) => ({
  id: row.id,
  username: row.discord_username,
  displayName: row.discord_display_name,
  avatarUrl: avatarUrl(row),
});

type People = Map<string, ReturnType<typeof personJson>>;

async function loadPeople(db: D1Database, ids: Array<string | null>): Promise<People> {
  const { results } = await db
    .prepare('SELECT * FROM users WHERE id IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify([...new Set(ids.filter((id) => id !== null))]))
    .all<UserRow>();
  return new Map(results.map((row) => [row.id, personJson(row)]));
}

/** Who did something: a person, an API token by name, or nobody any more (a deleted account). */
const actorJson = (people: People, userId: string | null, label: string | null) => {
  const user = userId === null ? undefined : people.get(userId);
  if (user) return { kind: 'user' as const, user };
  return label === null ? null : { kind: 'token' as const, name: label };
};

const buildJson = (row: WatchlistBuildRow, people: People) => ({
  id: row.id,
  title: row.title,
  build: JSON.parse(row.build_json) as BuildLoadout,
  externalId: row.external_id,
  externalUrl: row.external_url,
  note: row.note,
  revision: row.revision,
  status: row.last_status,
  violationCount: row.last_violation_count,
  violations: storedViolations(row.last_violations_json),
  checkedVersionKey: row.last_checked_version_key,
  checkedAt: row.last_checked_at,
  updatedBy: actorJson(people, row.updated_by_user_id, row.updated_by_label),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

async function buildsJson(db: D1Database, rows: WatchlistBuildRow[]) {
  const people = await loadPeople(db, rows.map((row) => row.updated_by_user_id));
  return rows.map((row) => buildJson(row, people));
}

/** The name of a target that a moderator hid is not repeated. */
const targetName = (list: WatchlistRow): LocalizedText | null =>
  list.status_reason === 'target_hidden' ? null : (JSON.parse(list.target_name_json) as LocalizedText);

const listJson = (list: WatchlistRow, role: WatchRole, guest: boolean) => ({
  id: list.id,
  name: list.name,
  kind: list.org_id === null ? ('personal' as const) : ('org' as const),
  role,
  canManage: role !== 'editor',
  /** Invited to this list of an organization without being one of its members. */
  isGuest: guest,
  notifyMode: list.notify_mode,
  notifyOnTeamFix: list.notify_on_team_fix === 1,
  status: list.status,
  statusReason: list.status_reason,
  lastEvaluatedAt: list.last_evaluated_at,
  createdAt: list.created_at,
  updatedAt: list.updated_at,
});

/** The target as it is now, and the version that the stored results are from. */
async function targetJson(c: AppContext, list: WatchlistRow, target: WatchTarget) {
  const checkedKey = list.last_evaluated_version_key;
  return {
    type: list.target_type,
    id: list.ruleset_id ?? list.ephemeral_ruleset_id,
    available: target.available,
    reason: target.available ? null : target.reason,
    name: target.available ? target.name : target.reason === 'target_hidden' ? null : targetName(list),
    path: target.available ? target.path : null,
    versionKey: target.available ? target.key : null,
    versionLabel: target.available ? target.label : null,
    checkedVersionKey: checkedKey,
    checkedVersionLabel: await versionLabel(c.env.DB, list.target_type, checkedKey),
    /** The site does not list the ruleset: only people with its link know it. */
    isUnlisted: target.available && target.owner !== null && !target.owner.isListed,
  };
}

const webhookJson = (row: WatchlistWebhookRow) => ({
  id: row.id,
  kind: row.kind,
  label: row.label,
  maskedUrl: row.url_masked,
  enabled: row.enabled === 1,
  pausedAt: row.paused_at,
  pausedReason: row.paused_reason,
  consecutiveFailures: row.consecutive_failures,
  lastDeliveredAt: row.last_delivered_at,
  lastStatusCode: row.last_status_code,
  lastError: row.last_error,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const tokenJson = (row: WatchlistTokenRow) => ({
  id: row.id,
  name: row.name,
  access: row.access,
  tokenPrefix: row.token_prefix,
  createdByUserId: row.created_by_user_id,
  expiresAt: row.expires_at,
  lastUsedAt: row.last_used_at,
  createdAt: row.created_at,
});

const inviteJson = (row: WatchlistInviteRow) => ({
  id: row.id,
  expiresAt: row.expires_at,
  maxUses: row.max_uses,
  useCount: row.use_count,
  createdAt: row.created_at,
});

const deliveryJson = (row: WatchlistDeliveryRow) => ({
  id: row.id,
  webhookId: row.webhook_id,
  eventType: row.event_type,
  versionKey: row.version_key,
  status: row.status,
  httpStatus: row.http_status,
  error: row.error_message,
  createdAt: row.created_at,
});

const summaryOf = (rows: WatchlistBuildRow[]) => {
  const count = (status: WatchlistBuildRow['last_status']) => rows.filter((row) => row.last_status === status).length;
  return { totalBuilds: rows.length, validBuilds: count('valid'), invalidBuilds: count('invalid'), uncheckedBuilds: count('unchecked') };
};

/** The owner or the organization's members, and the invited editors. A guest sees only the latter. */
async function membersOf(db: D1Database, access: WatchAccess) {
  const { results } = await db
    .prepare(
      `SELECT u.*, 'owner' AS member_role, 0 AS is_guest, w.created_at AS joined_at FROM watchlists w
       JOIN users u ON u.id = w.owner_user_id WHERE w.id = ?1
       UNION ALL
       SELECT u.*, CASE o.role WHEN 'editor' THEN 'editor' ELSE 'manager' END, 0, o.joined_at FROM watchlists w
       JOIN org_members o ON o.org_id = w.org_id JOIN users u ON u.id = o.user_id WHERE w.id = ?1 AND ?2 = 0
       UNION ALL
       SELECT u.*, 'editor', w.org_id IS NOT NULL, m.joined_at FROM watchlist_members m
       JOIN watchlists w ON w.id = m.watchlist_id JOIN users u ON u.id = m.user_id
       WHERE m.watchlist_id = ?1 AND ${isInvitedEditor}
       ORDER BY joined_at`,
    )
    .bind(access.list.id, Number(isGuest(access)))
    .all<UserRow & { member_role: WatchRole; is_guest: number; joined_at: number }>();
  return results
    .sort((a, b) => Number(a.member_role === 'editor') - Number(b.member_role === 'editor'))
    .map((row) => ({ ...personJson(row), role: row.member_role, isGuest: row.is_guest === 1, joinedAt: row.joined_at }));
}

/** What somebody has to know about a list's gallery before they add a build to it. */
function galleryNoteJson(
  gallery: Parameters<typeof autoPublishJson>[0] & { settings_json: string },
  { canAutoPublish, ...context }: Parameters<typeof autoPublishJson>[1] & { canAutoPublish: boolean },
) {
  const { status, pauseReason } = autoPublishJson(gallery, context);
  const { showPlayerNames } = JSON.parse(gallery.settings_json) as { showPlayerNames: boolean };
  return { autoPublish: status, pauseReason, showPlayerNames, canAutoPublish };
}

/** What became of one edited build in the gallery. `none`: it is not there, so nothing was to be done. */
function galleryOutcome({ updated, unchanged, skipped, reason }: AutoPublishResult) {
  const outcome = updated > 0 ? 'updated' : skipped > 0 ? 'skipped' : unchanged > 0 ? 'unchanged' : 'none';
  return { outcome, ...(reason && { reason }) } as const;
}

async function detailsJson(c: AppContext, access: WatchAccess) {
  const db = c.env.DB;
  const now = c.var.deps.now();
  const { role } = access;
  const guest = isGuest(access);
  // Read again: the request may have changed it.
  const list = (await findList(db, access.list.id)) ?? access.list;
  const [builds, canAutoPublish, target, members, webhooks, deliveries, tokens, invites] = await Promise.all([
    listBuilds(db, list.id),
    isManagerEligible(c, access),
    findTarget(c, list),
    membersOf(db, access),
    db
      .prepare('SELECT * FROM watchlist_webhooks WHERE watchlist_id = ? ORDER BY created_at, rowid')
      .bind(list.id)
      .all<WatchlistWebhookRow>(),
    db
      .prepare('SELECT * FROM watchlist_deliveries WHERE watchlist_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?')
      .bind(list.id, DELIVERIES_SHOWN)
      .all<WatchlistDeliveryRow>(),
    db
      .prepare(
        `SELECT * FROM watchlist_tokens WHERE watchlist_id = ? AND revoked_at IS NULL AND expires_at > ?
         ORDER BY created_at DESC, rowid DESC`,
      )
      .bind(list.id, now)
      .all<WatchlistTokenRow>(),
    db
      .prepare(
        `SELECT * FROM watchlist_invites WHERE watchlist_id = ? AND revoked_at IS NULL AND expires_at > ?
           AND use_count < max_uses ORDER BY created_at DESC, rowid DESC`,
      )
      .bind(list.id, now)
      .all<WatchlistInviteRow>(),
  ]);
  const gallery = await galleryJson(db, list, { org: access.org, isTargetAvailable: target.available, canAutoPublish, now });
  const canManage = role !== 'editor';
  return {
    watchlist: {
      ...listJson(list, role, guest),
      org: access.org && {
        id: access.org.id,
        slug: access.org.slug,
        name: access.org.name,
        isSuspended: access.org.suspended_at !== null,
      },
      /** Without `verified`, the organization cannot publish a gallery. For those who could. */
      representativeStatus: canManage && access.org ? representativeJson(access.org, now).status : null,
      ...summaryOf(builds),
    },
    target: await targetJson(c, list, target),
    limits: limitsOf(list),
    builds: await buildsJson(db, builds),
    gallery,
    members,
    // Where an organization sends its notifications is not for people outside of it.
    webhooks: guest ? [] : webhooks.results.map(webhookJson),
    deliveries: guest ? [] : deliveries.results.map(deliveryJson),
    // Credentials are the business of those who can revoke them.
    tokens: canManage ? tokens.results.map(tokenJson) : [],
    invites: canManage ? invites.results.map(inviteJson) : [],
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Lets the response go out first where the runtime allows it. */
async function inBackground(c: AppContext, work: Promise<void>): Promise<void> {
  try {
    c.executionCtx.waitUntil(work);
  } catch {
    // No execution context (tests).
    await work;
  }
}

const audit = (
  c: AppContext,
  user: UserRow,
  action: string,
  listId: string,
  metadata: Record<string, unknown> = {},
  onlyIfExists?: { sql: string; params: unknown[] },
) =>
  auditStatement(
    c.env.DB,
    { actorUserId: user.id, action, targetType: 'watchlist', targetId: listId, metadata, now: c.var.deps.now() },
    onlyIfExists,
  );

const buildChanged = (current?: { revision: number } | null) =>
  new ApiError(409, 'build_changed', 'Someone else changed this build; load it again and retry', {
    ...(current && { build: current }),
  });

async function requireBuild(db: D1Database, listId: string, buildId: string): Promise<WatchlistBuildRow> {
  const row = await db
    .prepare('SELECT * FROM watchlist_builds WHERE id = ? AND watchlist_id = ?')
    .bind(buildId, listId)
    .first<WatchlistBuildRow>();
  if (!row) throw notFound('Build');
  return row;
}

async function requireRevision(c: AppContext, row: WatchlistBuildRow, expected: number): Promise<void> {
  if (row.revision !== expected) throw buildChanged((await buildsJson(c.env.DB, [row]))[0]);
}

/** After a write that matched nothing: the build was changed or deleted since it was read. */
async function changedMeanwhile(c: AppContext, row: WatchlistBuildRow): Promise<ApiError> {
  const current = await requireBuild(c.env.DB, row.watchlist_id, row.id);
  return buildChanged((await buildsJson(c.env.DB, [current]))[0]);
}

const toInput = (input: z.output<typeof buildSchema>): BuildInput => ({
  title: input.title,
  build: input.build,
  externalId: input.externalId ?? null,
  externalUrl: input.externalUrl ?? null,
  note: input.note ?? null,
});

const inputOf = (row: WatchlistBuildRow): BuildInput => ({
  title: row.title,
  build: JSON.parse(row.build_json) as BuildLoadout,
  externalId: row.external_id,
  externalUrl: row.external_url,
  note: row.note,
});

/** A notification that is not the result of an evaluation. */
async function notification(
  c: AppContext,
  list: WatchlistRow,
  type: 'team_fix' | 'gallery_sheets_removed' | 'test',
  extra: Partial<WatchNotification> = {},
): Promise<WatchNotification> {
  const target = await targetJson(c, list, await findTarget(c, list));
  const totals = await c.env.DB.prepare(
    `SELECT COUNT(*) AS builds, COALESCE(SUM(last_status = 'invalid'), 0) AS invalid
     FROM watchlist_builds WHERE watchlist_id = ?`,
  )
    .bind(list.id)
    .first<{ builds: number; invalid: number }>();
  return {
    type,
    watchlist: { id: list.id, name: list.name },
    target: {
      type: target.type,
      id: target.id,
      name: target.name ?? '',
      path: target.path,
      versionKey: target.versionKey,
      versionLabel: target.versionLabel,
      previousVersionLabel: null,
    },
    regressions: [],
    resolved: [],
    totals: totals!,
    ...extra,
  };
}

/**
 * Tells the webhooks which sheets left the gallery with their builds, whatever the notification setting:
 * a sync may delete builds without anybody looking. Never fails the request, whose deletions are done.
 */
async function notifyEndedSheets(c: AppContext, list: WatchlistRow, removedSheets: EndedSheet[]): Promise<void> {
  if (removedSheets.length === 0) return;
  const send = async () => notify(c, await notification(c, list, 'gallery_sheets_removed', { removedSheets }), publicOrigin(c));
  await inBackground(
    c,
    send().catch((error: unknown) => console.error('Build Watch gallery notification failed', list.id, error)),
  );
}

// ---------------------------------------------------------------------------
// Watchlists
// ---------------------------------------------------------------------------

const listRoutes = new Hono<AppEnv>()
  .get('/', async (c) => {
    const user = await requireUser(c);
    const db = c.env.DB;
    const now = c.var.deps.now();
    const { results } = await db.prepare(
      `SELECT w.*, o.slug AS org_slug, o.name AS org_name, o.suspended_at AS org_suspended_at, m.role AS org_role,
              r.slug AS ruleset_slug, ro.slug AS ruleset_org_slug, v.version_tag,
              (SELECT COUNT(*) FROM watchlist_builds b WHERE b.watchlist_id = w.id) AS total,
              (SELECT COUNT(*) FROM watchlist_builds b WHERE b.watchlist_id = w.id AND b.last_status = 'invalid') AS invalid,
              g.auto_publish, g.is_published, g.moderation_status, g.settings_json,
              ${enablerManages} AS is_enabler_manager
       FROM watchlists w
       LEFT JOIN watch_galleries g ON g.watchlist_id = w.id
       LEFT JOIN organizations o ON o.id = w.org_id
       LEFT JOIN org_members m ON m.org_id = w.org_id AND m.user_id = ?1
       LEFT JOIN rulesets r ON r.id = w.ruleset_id
       LEFT JOIN organizations ro ON ro.id = r.org_id
       LEFT JOIN ruleset_versions v ON v.id = w.last_evaluated_version_key
       WHERE w.owner_user_id = ?1 OR m.user_id IS NOT NULL
         OR EXISTS (SELECT 1 FROM watchlist_members e WHERE e.watchlist_id = w.id AND e.user_id = ?1)
       ORDER BY w.created_at, w.rowid`,
    )
      .bind(user.id)
      .all<
        WatchlistRow & {
          org_slug: string | null;
          org_name: string | null;
          org_suspended_at: number | null;
          org_role: OrgRole | null;
          ruleset_slug: string | null;
          ruleset_org_slug: string | null;
          version_tag: string | null;
          total: number;
          invalid: number;
          /** These are `null` together, without a gallery. */
          auto_publish: number | null;
          is_published: number;
          moderation_status: 'active' | 'hidden';
          settings_json: string;
          is_enabler_manager: number;
        }
      >();
    const orgs = new Map(
      (
        await db
          .prepare('SELECT * FROM organizations WHERE id IN (SELECT value FROM json_each(?))')
          .bind(JSON.stringify([...new Set(results.filter((row) => row.auto_publish === 1).flatMap(({ org_id }) => org_id ?? []))]))
          .all<OrgRow>()
      ).results.map((org) => [org.id, org]),
    );
    const ownsSuspended = await ownsSuspendedOrg(db, user.id);
    const canManageAs = (orgRole: OrgRole | null) =>
      evaluateEligibility(user, managerCapability(orgRole), { now, ownsSuspendedOrg: ownsSuspended }).eligible;
    return c.json({
      watchlists: await Promise.all(
        results.map(async (row) => {
          const role: WatchRole =
            row.owner_user_id === user.id ? 'owner' : row.org_role && ORG_MANAGERS.includes(row.org_role) ? 'manager' : 'editor';
          const available = row.status === 'active';
          return {
            ...listJson(row, role, row.org_id !== null && row.org_role === null),
            org:
              row.org_id === null
                ? null
                : { id: row.org_id, slug: row.org_slug!, name: row.org_name!, isSuspended: row.org_suspended_at !== null },
            target: {
              type: row.target_type,
              id: row.ruleset_id ?? row.ephemeral_ruleset_id,
              name: targetName(row),
              path: !available
                ? null
                : row.target_type === 'ruleset'
                  ? `/rules/${row.ruleset_org_slug}/${row.ruleset_slug}`
                  : `/e/${row.ephemeral_ruleset_id}`,
              checkedVersionLabel:
                row.target_type === 'ruleset'
                  ? row.version_tag
                  : await versionLabel(c.env.DB, row.target_type, row.last_evaluated_version_key),
            },
            totalBuilds: row.total,
            invalidBuilds: row.invalid,
            /** For the question whether a build that is saved here gets published. */
            gallery:
              row.auto_publish === null
                ? null
                : galleryNoteJson({ ...row, auto_publish: row.auto_publish }, {
                    org: orgs.get(row.org_id ?? '') ?? null,
                    isTargetAvailable: available,
                    isEnablerManager: row.is_enabler_manager === 1,
                    now,
                    canAutoPublish: role !== 'editor' && canManageAs(row.org_role),
                  }),
          };
        }),
      ),
      limits: WATCH_LIMITS,
    });
  })

  .post('/', async (c) => {
    const user = await requireUser(c);
    const input = await readJson(c, createListSchema);
    const db = c.env.DB;
    const now = c.var.deps.now();
    let org: OrgRow | null = null;
    if (input.orgSlug === undefined) {
      await requireEligible(c, user, 'personal_watchlist');
    } else {
      org = await findOrg(db, input.orgSlug);
      const role = org && (await membershipRole(db, org.id, user.id));
      if (!org || !role) throw notFound('Organization');
      if (!ORG_MANAGERS.includes(role)) {
        throw new ApiError(403, 'forbidden', 'Requires organization role: owner or admin');
      }
      requireActiveOrg(org);
      await requireEligible(c, user, capabilityForRole(role));
    }
    await accountRateLimit(c, 'watch-create', user.id, 30);

    const { target: wanted } = input;
    let targetId: string;
    if ('id' in wanted) {
      targetId = wanted.id;
    } else {
      const targetOrg = await findOrg(db, wanted.orgSlug);
      const ruleset = targetOrg && (await findRuleset(db, targetOrg.id, wanted.rulesetSlug));
      if (!ruleset) throw notFound('Ruleset');
      targetId = ruleset.id;
    }
    const isRuleset = wanted.type === 'ruleset';
    const target = await findTarget(c, {
      target_type: wanted.type,
      ruleset_id: isRuleset ? targetId : null,
      ephemeral_ruleset_id: isRuleset ? null : targetId,
    });
    if (!target.available) {
      if (target.reason === 'target_archived' || target.reason === 'target_ended') {
        throw new ApiError(409, 'target_unavailable', 'This ruleset or event has ended or is archived', {
          reason: target.reason,
        });
      }
      throw notFound(isRuleset ? 'Ruleset' : 'Event');
    }

    const id = crypto.randomUUID();
    const limits = org ? WATCH_LIMITS.org : WATCH_LIMITS.personal;
    const [inserted] = await db.batch<WatchlistRow>([
      db
        .prepare(
          `INSERT INTO watchlists (id, owner_user_id, org_id, name, target_type, ruleset_id,
             ephemeral_ruleset_id, target_name_json, notify_mode, notify_on_team_fix,
             last_evaluated_version_key, last_evaluated_at, created_by_user_id, created_at, updated_at)
           SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?12, ?12
           WHERE (SELECT COUNT(*) FROM watchlists WHERE ${org ? 'org_id = ?3' : 'owner_user_id = ?2'}) < ?14
           RETURNING *`,
        )
        .bind(
          id,
          org ? null : user.id,
          org?.id ?? null,
          input.name,
          wanted.type,
          isRuleset ? targetId : null,
          isRuleset ? null : targetId,
          JSON.stringify(target.name),
          input.notifyMode,
          Number(input.notifyOnTeamFix),
          target.key,
          now,
          user.id,
          limits.watchlists,
        ),
      audit(c, user, 'watchlist.create', id, { targetType: wanted.type, targetId, ...(org && { orgSlug: org.slug }) }, {
        sql: 'SELECT 1 FROM watchlists WHERE id = ?8',
        params: [id],
      }),
    ]);
    const list = inserted!.results[0];
    if (!list) {
      throw new ApiError(409, 'watchlist_limit_exceeded', `You can keep at most ${limits.watchlists} watchlists`, {
        max: limits.watchlists,
      });
    }
    const access = (await watchAccess(c, list, user))!;
    return c.json(await detailsJson(c, access), 201);
  })

  .get('/:id', async (c) => c.json(await detailsJson(c, await requireWatchlist(c))))

  .patch('/:id', async (c) => {
    const access = await requireManagerWrite(c);
    const input = await readJson(c, updateListSchema);
    await c.env.DB.prepare(
      `UPDATE watchlists SET name = COALESCE(?2, name), notify_mode = COALESCE(?3, notify_mode),
         notify_on_team_fix = COALESCE(?4, notify_on_team_fix), updated_at = ?5 WHERE id = ?1`,
    )
      .bind(
        access.list.id,
        input.name ?? null,
        input.notifyMode ?? null,
        input.notifyOnTeamFix === undefined ? null : Number(input.notifyOnTeamFix),
        c.var.deps.now(),
      )
      .run();
    return c.json(await detailsJson(c, access));
  })

  .delete('/:id', async (c) => {
    const { list, user } = await requireManager(c);
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM watchlists WHERE id = ?').bind(list.id),
      audit(c, user, 'watchlist.delete', list.id),
    ]);
    return c.json({ ok: true });
  })

  .post('/:id/evaluate', async (c) => {
    const access = await requireWatchlist(c);
    if (access.user.suspended_at !== null) throw new ApiError(403, 'account_suspended', 'This account is suspended');
    await accountRateLimit(c, 'watch-evaluate', access.user.id, 30);
    // Changes that the queue has not reached yet are notified by this check instead.
    const outcome = await evaluateWatchlist(c, access.list.id);
    return c.json({ outcome, ...(await detailsJson(c, access)) });
  })

  // --- Builds ----------------------------------------------------------------

  .post('/:id/builds', async (c) => {
    const access = await requireBuildEditor(c);
    const { list, user } = access;
    const input = await readJson(c, addBuildsSchema);
    const { created, gallery } = await writeBuilds(
      c,
      list,
      { creates: ('builds' in input ? input.builds : [input]).map(toInput) },
      { userId: user.id },
      await publishIntent(c, access, input.publish),
    );
    const { added, skipped, reason } = gallery;
    return c.json({ builds: await buildsJson(c.env.DB, created), gallery: { added, skipped, ...(reason && { reason }) } }, 201);
  })

  .patch('/:id/builds/:buildId', async (c) => {
    const access = await requireBuildEditor(c);
    const { list, user } = access;
    const { expectedRevision, publish, ...changes } = await readJson(c, updateBuildSchema);
    const db = c.env.DB;
    const row = await requireBuild(db, list.id, c.req.param('buildId'));
    await requireRevision(c, row, expectedRevision);
    const defined = Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== undefined));
    const next: BuildInput = { ...inputOf(row), ...defined };
    const result = await writeBuilds(c, list, { updates: [{ row, next }] }, { userId: user.id }, await publishIntent(c, access, publish));
    const updated = result.updated[0];
    if (!updated) throw await changedMeanwhile(c, row);

    if (list.notify_on_team_fix === 1 && row.last_status === 'invalid' && updated.last_status === 'valid') {
      const event = await notification(c, list, 'team_fix', {
        resolved: [notifiedBuild(updated, { status: 'valid', count: 0, violations: null })],
        actorName: user.discord_display_name ?? user.discord_username,
      });
      await inBackground(c, notify(c, event, publicOrigin(c), 'discord'));
    }
    return c.json({ build: (await buildsJson(db, [updated]))[0], gallery: galleryOutcome(result.gallery) });
  })

  /** `expectedRevision` as a query parameter, or in a JSON body. */
  .delete('/:id/builds/:buildId', async (c) => {
    const { list, user } = await requireBuildEditor(c);
    const query = c.req.query('expectedRevision');
    const expectedRevision =
      query !== undefined && /^\d{1,15}$/.test(query)
        ? Number(query)
        : (await readJson(c, deleteBuildSchema)).expectedRevision;
    const row = await requireBuild(c.env.DB, list.id, c.req.param('buildId'));
    await requireRevision(c, row, expectedRevision);
    const { deleted, endedSheets } = await writeBuilds(c, list, { deletes: [row] }, { userId: user.id });
    if (deleted === 0) throw await changedMeanwhile(c, row);
    await notifyEndedSheets(c, list, endedSheets);
    return c.json({ ok: true, endedSheets: endedSheets.length });
  })

  /** Also of a deleted build. */
  .get('/:id/builds/:buildId/history', async (c) => {
    const { list } = await requireWatchlist(c);
    const db = c.env.DB;
    const { results } = await db
      .prepare(
        `SELECT * FROM watchlist_build_history WHERE watchlist_id = ? AND build_id = ?
         ORDER BY revision DESC, rowid DESC`,
      )
      .bind(list.id, c.req.param('buildId'))
      .all<WatchlistHistoryRow>();
    if (results.length === 0) throw notFound('Build');
    const people = await loadPeople(db, results.map((row) => row.actor_user_id));
    return c.json({
      history: results.map((row) => ({
        id: row.id,
        revision: row.revision,
        action: row.action,
        title: row.title,
        build: JSON.parse(row.build_json) as BuildLoadout,
        actor: actorJson(people, row.actor_user_id, row.actor_label),
        createdAt: row.created_at,
      })),
    });
  })

  // --- Gallery -----------------------------------------------------------------

  /** What visitors would get if this were published now. */
  .post('/:id/gallery/preview', async (c) => {
    const { list, user } = await requireManager(c);
    const input = await readJson(c, galleryContentSchema);
    await accountRateLimit(c, 'watch-gallery-preview', user.id, 240);
    return c.json(await previewGallery(c, list, input));
  })

  /** Publishes the reviewed revisions, and withdraws the sheets that are left out. */
  .put('/:id/gallery', async (c) => {
    const access = await requireManagerWrite(c);
    // Visitors see that the organization was reviewed, and its links. Somebody has to answer for that.
    if (access.org) requireOrgRepresentative(access.org, c.var.deps.now());
    const input = await readJson(c, publishGallerySchema);
    await accountRateLimit(c, 'watch-gallery', access.user.id, 60);
    await publishGallery(c, access.list, input, access.user);
    return c.json(await detailsJson(c, access));
  })

  .delete('/:id/gallery', async (c) => {
    const access = await requireManager(c);
    await withdrawGallery(c, access.list.id, access.user);
    return c.json(await detailsJson(c, access));
  })

  /**
   * Whether added builds, and edits of published ones, appear in the gallery by themselves. Turning it off
   * asks for nothing but the role, like a withdrawal. Turning it on again takes it over from a manager who left.
   */
  .patch('/:id/gallery/auto-publish', async (c) => {
    const access = await requireManager(c);
    const { enabled } = await readJson(c, autoPublishSchema);
    if (enabled) {
      await requireManagerEligible(c, access);
      if (access.org) requireOrgRepresentative(access.org, c.var.deps.now());
      await accountRateLimit(c, 'watch-gallery', access.user.id, 60);
    }
    await setAutoPublish(c, access.list.id, enabled, access.user);
    return c.json(await detailsJson(c, access));
  })

  // --- Team --------------------------------------------------------------------

  /** Invites editors to this one watchlist. In an organization they do not become members of it. */
  .post('/:id/invites', async (c) => {
    const { list, user } = await requireManagerWrite(c);
    const input = await readJson(c, inviteSchema(limitsOf(list).editors));
    await accountRateLimit(c, 'watch-invite', user.id, 30);
    const now = c.var.deps.now();
    const inviteToken = randomToken();
    const id = crypto.randomUUID();
    const [inserted] = await c.env.DB.batch<WatchlistInviteRow>([
      c.env.DB.prepare(
        `INSERT INTO watchlist_invites (id, watchlist_id, token_hash, created_by_user_id, expires_at,
           max_uses, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      ).bind(
        id,
        list.id,
        await sha256Hex(inviteToken),
        user.id,
        now + Math.round(input.expiresInHours * HOUR_MS),
        input.maxUses,
        now,
      ),
      audit(c, user, 'watchlist.invite.create', list.id, { inviteId: id, maxUses: input.maxUses }),
    ]);
    return c.json({ inviteToken, invite: inviteJson(inserted!.results[0]!) }, 201);
  })

  .delete('/:id/invites/:inviteId', async (c) => {
    const { list, user } = await requireManager(c);
    const inviteId = c.req.param('inviteId');
    const revoked = await c.env.DB.prepare(
      `UPDATE watchlist_invites SET revoked_at = ?
       WHERE id = ? AND watchlist_id = ? AND revoked_at IS NULL RETURNING id`,
    )
      .bind(c.var.deps.now(), inviteId, list.id)
      .first();
    if (!revoked) throw notFound('Invite');
    await audit(c, user, 'watchlist.invite.revoke', list.id, { inviteId }).run();
    return c.json({ ok: true });
  })

  /** The owner or an organization's manager removes an invited editor, or the editor leaves. */
  .delete('/:id/members/:userId', async (c) => {
    const { list, user, role } = await requireWatchlist(c);
    const userId = c.req.param('userId');
    if (role === 'editor' && userId !== user.id) {
      throw new ApiError(403, 'forbidden', 'Only the owner or an organization manager can remove other members');
    }
    if (list.org_id !== null && (await membershipRole(c.env.DB, list.org_id, userId))) {
      throw new ApiError(409, 'org_watchlist', 'Members of the organization are managed in the organization, not in its watchlists');
    }
    if (userId === list.owner_user_id) {
      throw new ApiError(403, 'cannot_remove_owner', 'The owner cannot leave; delete the watchlist instead');
    }
    const [, removed] = await c.env.DB.batch([
      // Whoever an organization removes may still have a link with free seats: end the open ones.
      c.env.DB.prepare(
        `UPDATE watchlist_invites SET revoked_at = ?3 WHERE watchlist_id = ?1 AND revoked_at IS NULL AND ?4 = 1
           AND EXISTS (SELECT 1 FROM watchlist_members WHERE watchlist_id = ?1 AND user_id = ?2)`,
      ).bind(list.id, userId, c.var.deps.now(), Number(list.org_id !== null && userId !== user.id)),
      c.env.DB.prepare(
        'DELETE FROM watchlist_members WHERE watchlist_id = ? AND user_id = ? RETURNING user_id',
      ).bind(list.id, userId),
    ]);
    if (removed!.results.length === 0) throw notFound('Member');
    await audit(c, user, userId === user.id ? 'watchlist.member.leave' : 'watchlist.member.remove', list.id, { userId }).run();
    return c.json({ ok: true });
  })

  // --- Webhooks ----------------------------------------------------------------

  .post('/:id/webhooks', async (c) => {
    const { list, user } = await requireManagerWrite(c);
    const input = await readJson(c, createWebhookSchema);
    const url = parseWebhookUrl(input.kind, input.url);
    const db = c.env.DB;
    const now = c.var.deps.now();
    const id = crypto.randomUUID();
    const signingSecret = input.kind === 'generic' ? `${WEBHOOK_SECRET_PREFIX}${randomToken()}` : null;
    const max = limitsOf(list).webhooks;
    const [inserted] = await db.batch<WatchlistWebhookRow>([
      db
        .prepare(
          `INSERT INTO watchlist_webhooks (id, watchlist_id, kind, label, url_encrypted, url_masked,
             secret_encrypted, created_by_user_id, created_at, updated_at)
           SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9
           WHERE (SELECT COUNT(*) FROM watchlist_webhooks WHERE watchlist_id = ?2) < ?10 RETURNING *`,
        )
        .bind(
          id,
          list.id,
          input.kind,
          input.label ?? (input.kind === 'discord' ? 'Discord' : new URL(url).hostname.slice(0, 80)),
          await encryptWebhookField(c.env, id, 'url', url),
          maskWebhookUrl(input.kind, url),
          signingSecret && (await encryptWebhookField(c.env, id, 'secret', signingSecret)),
          user.id,
          now,
          max,
        ),
      audit(c, user, 'watchlist.webhook.create', list.id, { webhookId: id, kind: input.kind }, {
        sql: 'SELECT 1 FROM watchlist_webhooks WHERE id = ?8',
        params: [id],
      }),
    ]);
    const row = inserted!.results[0];
    if (!row) {
      throw new ApiError(409, 'webhook_limit_exceeded', `A watchlist can have at most ${max} webhooks`, { max });
    }
    return c.json({ webhook: webhookJson(row), ...(signingSecret && { signingSecret }) }, 201);
  })

  .patch('/:id/webhooks/:webhookId', async (c) => {
    const { list } = await requireManagerWrite(c);
    const input = await readJson(c, updateWebhookSchema);
    const resumes = input.resume === true || input.enabled === true;
    const row = await c.env.DB.prepare(
      `UPDATE watchlist_webhooks SET label = COALESCE(?3, label), enabled = COALESCE(?4, enabled),
         paused_at = CASE WHEN ?5 THEN NULL ELSE paused_at END,
         paused_reason = CASE WHEN ?5 THEN NULL ELSE paused_reason END,
         consecutive_failures = CASE WHEN ?5 THEN 0 ELSE consecutive_failures END, updated_at = ?6
       WHERE id = ?1 AND watchlist_id = ?2 RETURNING *`,
    )
      .bind(
        c.req.param('webhookId'),
        list.id,
        input.label ?? null,
        input.enabled === undefined ? null : Number(input.enabled),
        Number(resumes),
        c.var.deps.now(),
      )
      .first<WatchlistWebhookRow>();
    if (!row) throw notFound('Webhook');
    return c.json({ webhook: webhookJson(row) });
  })

  .delete('/:id/webhooks/:webhookId', async (c) => {
    const { list, user } = await requireManager(c);
    const webhookId = c.req.param('webhookId');
    const deleted = await c.env.DB.prepare(
      'DELETE FROM watchlist_webhooks WHERE id = ? AND watchlist_id = ? RETURNING id',
    )
      .bind(webhookId, list.id)
      .first();
    if (!deleted) throw notFound('Webhook');
    await audit(c, user, 'watchlist.webhook.delete', list.id, { webhookId }).run();
    return c.json({ ok: true });
  })

  /** Sent even to a disabled or paused webhook, so that it can be checked before it is resumed. */
  .post('/:id/webhooks/:webhookId/test', async (c) => {
    const { list, user } = await requireManagerWrite(c);
    const db = c.env.DB;
    const find = () =>
      db
        .prepare('SELECT * FROM watchlist_webhooks WHERE id = ? AND watchlist_id = ?')
        .bind(c.req.param('webhookId'), list.id)
        .first<WatchlistWebhookRow>();
    const webhook = await find();
    if (!webhook) throw notFound('Webhook');
    await accountRateLimit(c, 'watch-test', user.id, 20);
    const { ok, httpStatus, error } = await deliver(c, webhook, await notification(c, list, 'test'), publicOrigin(c));
    return c.json({ ok, httpStatus, error, webhook: webhookJson((await find()) ?? webhook) });
  })

  // --- API tokens ----------------------------------------------------------------

  /** The token is shown once, in this response; only its hash is kept. */
  .post('/:id/tokens', async (c) => {
    const { list, user } = await requireManagerWrite(c);
    const input = await readJson(c, createTokenSchema);
    const db = c.env.DB;
    const now = c.var.deps.now();
    const id = crypto.randomUUID();
    const secret = `${TOKEN_PREFIX}${randomToken()}`;
    const max = limitsOf(list).tokens;
    const [inserted] = await db.batch<WatchlistTokenRow>([
      db
        .prepare(
          `INSERT INTO watchlist_tokens (id, watchlist_id, name, access, token_prefix, token_hash,
             created_by_user_id, expires_at, created_at)
           SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9
           WHERE (SELECT COUNT(*) FROM watchlist_tokens
                  WHERE watchlist_id = ?2 AND revoked_at IS NULL AND expires_at > ?9) < ?10 RETURNING *`,
        )
        .bind(
          id,
          list.id,
          input.name,
          input.access,
          secret.slice(0, TOKEN_PREFIX.length + 6),
          await sha256Hex(secret),
          user.id,
          now + input.expiresInDays * DAY_MS,
          now,
          max,
        ),
      audit(
        c,
        user,
        'watchlist.token.create',
        list.id,
        { tokenId: id, access: input.access, expiresInDays: input.expiresInDays },
        { sql: 'SELECT 1 FROM watchlist_tokens WHERE id = ?8', params: [id] },
      ),
    ]);
    const row = inserted!.results[0];
    if (!row) {
      throw new ApiError(409, 'too_many_tokens', `This watchlist already has ${max} active tokens; revoke one first`, { max });
    }
    return c.json(
      { token: secret, endpoint: `${publicOrigin(c)}/api/watch/v1/lists/${list.id}`, apiToken: tokenJson(row) },
      201,
    );
  })

  .delete('/:id/tokens/:tokenId', async (c) => {
    const { list, user } = await requireManager(c);
    const tokenId = c.req.param('tokenId');
    const revoked = await c.env.DB.prepare(
      `UPDATE watchlist_tokens SET revoked_at = ?
       WHERE id = ? AND watchlist_id = ? AND revoked_at IS NULL RETURNING id`,
    )
      .bind(c.var.deps.now(), tokenId, list.id)
      .first();
    if (!revoked) throw notFound('Token');
    await audit(c, user, 'watchlist.token.revoke', list.id, { tokenId }).run();
    return c.json({ ok: true });
  });

/**
 * Leads those who manage a gallery from its public page to the watchlist. The public answer never names
 * the watchlist. Everybody else gets the same `null`, whether or not the gallery exists.
 */
const galleryRoutes = new Hono<AppEnv>().get('/:galleryId', async (c) => {
  const user = await requireUser(c);
  const list = await findGalleryWatchlist(c.env.DB, c.req.param('galleryId'));
  const access = list && (await watchAccess(c, list, user));
  return c.json({ watchlistId: access && access.role !== 'editor' ? access.list.id : null });
});

const inviterStillManages = async (db: D1Database, inviteId: string): Promise<boolean> =>
  (await db.prepare(`SELECT 1 FROM watchlist_invites i WHERE i.id = ? AND ${inviterCanManage}`).bind(inviteId).first()) !== null;

/** Makes `user` an editor of the invite's watchlist. */
export async function acceptWatchInvite(c: AppContext, user: UserRow, token: string) {
  const db = c.env.DB;
  const now = c.var.deps.now();
  const invite = await db
    .prepare('SELECT * FROM watchlist_invites WHERE token_hash = ?')
    .bind(await sha256Hex(token))
    .first<WatchlistInviteRow>();
  const list = invite && (await findList(db, invite.watchlist_id));
  if (!invite || !list) throw notFound('Invite');
  const alreadyMember = new ApiError(409, 'already_member', 'You already have access to this watchlist', {
    watchlistId: list.id,
  });
  if (await watchAccess(c, list, user)) throw alreadyMember;
  if (list.org_id !== null) {
    const org = await db.prepare('SELECT * FROM organizations WHERE id = ?').bind(list.org_id).first<OrgRow>();
    if (!org) throw notFound('Invite');
    requireActiveOrg(org);
  }
  await requireEligible(c, user, 'watchlist_member');

  // The owner is a member too, but has no row. The use is counted only for the row added here, so a
  // single-use invite cannot admit two people, and a full team does not use invites up.
  const maxEditors = limitsOf(list).editors;
  const editors = `(SELECT COUNT(*) FROM watchlist_members m WHERE m.watchlist_id = i.watchlist_id AND ${isInvitedEditor})`;
  const usable = `i.id = ?1 AND i.revoked_at IS NULL AND i.expires_at > ?2 AND i.use_count < i.max_uses AND ${inviterCanManage}`;
  let joined: boolean;
  try {
    const [member] = await db.batch([
      db
        .prepare(
          `INSERT INTO watchlist_members (watchlist_id, user_id, role, joined_at)
           SELECT i.watchlist_id, ?3, 'editor', ?2 FROM watchlist_invites i
           WHERE ${usable} AND ${editors} < ${maxEditors} RETURNING user_id`,
        )
        .bind(invite.id, now, user.id),
      db
        .prepare(
          `UPDATE watchlist_invites AS i SET use_count = use_count + 1
           WHERE ${usable} AND EXISTS (SELECT 1 FROM watchlist_members m
             WHERE m.watchlist_id = i.watchlist_id AND m.user_id = ?3)`,
        )
        .bind(invite.id, now, user.id),
    ]);
    joined = member!.results.length > 0;
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    throw alreadyMember;
  }
  if (!joined) {
    if (!(await inviterStillManages(db, invite.id))) {
      throw new ApiError(410, 'invite_unavailable', 'The person who created this invite can no longer manage the watchlist');
    }
    const current = await db
      .prepare('SELECT * FROM watchlist_invites WHERE id = ?')
      .bind(invite.id)
      .first<WatchlistInviteRow>();
    if (current && current.revoked_at === null && current.expires_at > now && current.use_count < current.max_uses) {
      const max = limitsOf(list).members ?? maxEditors;
      const who = list.org_id === null ? 'members' : 'invited editors';
      throw new ApiError(409, 'member_limit_exceeded', `This watchlist can have at most ${max} ${who}`, { max });
    }
    const reason = !current || current.revoked_at !== null ? 'revoked' : current.expires_at <= now ? 'expired' : 'used up';
    throw new ApiError(410, 'invite_unavailable', `This invite is ${reason}`);
  }
  await audit(c, user, 'watchlist.invite.accept', list.id, { inviteId: invite.id }).run();
  return { watchlist: listJson(list, 'editor', list.org_id !== null) };
}

const inviteRoutes = new Hono<AppEnv>()
  // What the invite is to, for the person to decide before logging in. The link is the secret, and
  // it shows no more than the name of the list, whose it is if an organization's, and who invited.
  .get('/:token', rateLimit('watch-invite', 30), async (c) => {
    const user = await currentUser(c);
    const db = c.env.DB;
    const invite = await db
      .prepare('SELECT * FROM watchlist_invites WHERE token_hash = ?')
      .bind(await sha256Hex(c.req.param('token')))
      .first<WatchlistInviteRow>();
    const list = invite && (await findList(db, invite.watchlist_id));
    if (!invite || !list) throw notFound('Invite');
    if (user && (await watchAccess(c, list, user))) {
      throw new ApiError(409, 'already_member', 'You already have access to this watchlist', { watchlistId: list.id });
    }
    const org =
      list.org_id === null
        ? null
        : await db.prepare('SELECT * FROM organizations WHERE id = ?').bind(list.org_id).first<OrgRow>();
    if (
      invite.revoked_at !== null ||
      invite.expires_at <= c.var.deps.now() ||
      invite.use_count >= invite.max_uses ||
      !(await inviterStillManages(db, invite.id))
    ) {
      throw new ApiError(410, 'invite_unavailable', 'This invite is no longer usable');
    }
    if (org) requireActiveOrg(org);
    const inviter = await db
      .prepare('SELECT id, discord_id, discord_username, discord_display_name, discord_avatar FROM users WHERE id = ?')
      .bind(invite.created_by_user_id)
      .first<PersonRow>();
    return c.json({
      watchlist: { name: list.name },
      ...(org && { org: { name: org.name } }),
      invitedBy: inviter ? personJson(inviter) : null,
      expiresAt: invite.expires_at,
    });
  })
  .post('/:token/accept', rateLimit('watch-accept', 30), async (c) =>
    c.json(await acceptWatchInvite(c, await requireUser(c), c.req.param('token'))),
  );

// ---------------------------------------------------------------------------
// The API for external services
// ---------------------------------------------------------------------------

const invalidToken = (message: string) =>
  new ApiError(401, 'invalid_token', message, {}, { 'WWW-Authenticate': 'Bearer realm="rbd-watch", error="invalid_token"' });

/**
 * Checks the token and what it depends on, on every request: the person who created it must still be
 * able to manage the watchlist, and for a write must also meet the account requirements.
 */
async function authenticate(c: AppContext, needs: WatchTokenAccess): Promise<{ list: WatchlistRow; token: WatchlistTokenRow }> {
  const match = /^Bearer\s+(\S+)$/i.exec(c.req.header('Authorization') ?? '');
  if (!match) {
    throw new ApiError(401, 'unauthenticated', 'Send a watchlist token as "Authorization: Bearer <token>"', {}, {
      'WWW-Authenticate': 'Bearer realm="rbd-watch"',
    });
  }
  const db = c.env.DB;
  const now = c.var.deps.now();
  const secret = match[1]!;
  const token = secret.startsWith(TOKEN_PREFIX)
    ? await db
        .prepare('SELECT * FROM watchlist_tokens WHERE token_hash = ?')
        .bind(await sha256Hex(secret))
        .first<WatchlistTokenRow>()
    : null;
  if (!token || token.revoked_at !== null) throw invalidToken('The token is unknown or revoked');
  if (token.expires_at <= now) throw invalidToken('The token has expired; create a new one on the website');
  if (token.watchlist_id !== c.req.param('id')) {
    throw new ApiError(403, 'wrong_watchlist', 'This token belongs to another watchlist');
  }
  const [user, list] = await Promise.all([
    db.prepare('SELECT * FROM users WHERE id = ?').bind(token.created_by_user_id).first<UserRow>(),
    findList(db, token.watchlist_id),
  ]);
  const access = user && list && (await watchAccess(c, list, user));
  if (!access || access.role === 'editor') throw invalidToken('The person who created the token can no longer manage this watchlist');
  if (access.user.suspended_at !== null) throw new ApiError(403, 'account_suspended', 'This account is suspended');
  await accountRateLimit(c, 'watch-api', token.id, 120, 60_000);
  if (needs === 'sync') {
    if (token.access !== 'sync') throw new ApiError(403, 'insufficient_scope', 'This token can only read');
    await requireManagerEligible(c, access);
  }
  if (token.last_used_at === null || now - token.last_used_at > LAST_USED_RESOLUTION_MS) {
    await db.prepare('UPDATE watchlist_tokens SET last_used_at = ? WHERE id = ?').bind(now, token.id).run();
  }
  return { list: access.list, token };
}

/** People's names stay out of the API: it is for services. */
const apiBuildJson = (row: WatchlistBuildRow) => {
  const { updatedBy: _, ...build } = buildJson(row, new Map());
  return build;
};

async function apiListJson(c: AppContext, listId: string) {
  const list = await findList(c.env.DB, listId);
  if (!list) throw notFound('Watchlist');
  const builds = await listBuilds(c.env.DB, list.id);
  return {
    watchlist: {
      id: list.id,
      name: list.name,
      status: list.status,
      statusReason: list.status_reason,
      notifyMode: list.notify_mode,
      lastEvaluatedAt: list.last_evaluated_at,
      ...summaryOf(builds),
    },
    target: await targetJson(c, list, await findTarget(c, list)),
    builds: builds.map(apiBuildJson),
  };
}

type SyncItem = z.output<typeof syncSchema>['builds'][number];

/**
 * Brings the builds that have an `externalId` in line with the request. Unchanged builds are not
 * written, so syncing often adds no history and never hides a change from the notifications.
 */
async function syncBuilds(
  c: AppContext,
  list: WatchlistRow,
  items: SyncItem[],
  { mode, publish }: { mode: 'replace' | 'upsert'; publish: boolean },
  actor: BuildActor,
) {
  const ended: EndedSheet[] = [];
  try {
    // `authenticate` has checked that the token's creator may still manage the watchlist.
    return await applySync(c, list, items, mode, publish ? 'allowed' : 'opted_out', actor, ended);
  } finally {
    // Also if a later attempt fails: what an earlier one deleted stays deleted.
    await notifyEndedSheets(c, list, ended);
  }
}

async function applySync(
  c: AppContext,
  list: WatchlistRow,
  items: SyncItem[],
  mode: 'replace' | 'upsert',
  intent: AutoPublishIntent,
  actor: BuildActor,
  ended: EndedSheet[],
) {
  const total = { created: 0, updated: 0, deleted: 0 };
  const gallery: { added: number; updated: number; skipped: number; reason?: AutoPublishSkip } = { added: 0, updated: 0, skipped: 0 };
  for (let attempt = 1; ; attempt += 1) {
    const rows = (await listBuilds(c.env.DB, list.id)).filter((row) => row.external_id !== null);
    const byId = new Map(rows.map((row) => [row.external_id!, row]));
    const wanted = new Set(items.map(({ externalId }) => externalId));
    const creates: BuildInput[] = [];
    const updates: Array<{ row: WatchlistBuildRow; next: BuildInput }> = [];
    for (const item of items) {
      const row = byId.get(item.externalId);
      if (!row) {
        creates.push(toInput(item));
        continue;
      }
      const previous = inputOf(row);
      const next: BuildInput = {
        ...previous,
        title: item.title,
        build: item.build,
        ...(item.externalUrl !== undefined && { externalUrl: item.externalUrl }),
        ...(item.note !== undefined && { note: item.note }),
      };
      if (JSON.stringify(next) !== JSON.stringify(previous)) updates.push({ row, next });
    }
    const deletes = mode === 'replace' ? rows.filter((row) => !wanted.has(row.external_id!)) : [];
    if (creates.length + updates.length + deletes.length === 0) break;
    try {
      const result = await writeBuilds(c, list, { creates, updates, deletes }, actor, intent);
      total.created += result.created.length;
      total.updated += result.updated.length;
      total.deleted += result.deleted;
      ended.push(...result.endedSheets);
      gallery.added += result.gallery.added;
      gallery.updated += result.gallery.updated;
      gallery.skipped += result.gallery.skipped;
      if (result.gallery.reason) gallery.reason = result.gallery.reason;
      if (result.conflicts === 0) break;
    } catch (error) {
      // Another request added the same external ID first: update it instead.
      if (!(error instanceof ApiError && error.code === 'external_id_exists') || attempt >= 3) throw error;
      continue;
    }
    if (attempt >= 3) throw buildChanged();
  }

  // Builds that were not written may still wait for a check against a new version.
  const [target, current, builds] = await Promise.all([
    findTarget(c, list),
    findList(c.env.DB, list.id),
    listBuilds(c.env.DB, list.id),
  ]);
  const stale = target.available
    ? current?.status !== 'active' ||
      current.last_evaluated_version_key !== target.key ||
      builds.some((row) => row.last_checked_version_key !== target.key)
    : current?.status === 'active';
  if (stale) {
    // The builds are stored; if this check fails, the queue or the cron repeats it.
    await evaluateWatchlist(c, list.id).catch((error: unknown) =>
      console.error('Build Watch check after a sync failed', list.id, error),
    );
  }
  /** `endedSheets`: published sheets that left the gallery with the deleted builds. */
  return { ...total, endedSheets: ended.length, gallery };
}

const apiRoutes = new Hono<AppEnv>()
  .use(rateLimit('watch-api', 240))

  .get('/lists/:id', async (c) => {
    const { list } = await authenticate(c, 'read');
    return c.json(await apiListJson(c, list.id));
  })

  .put('/lists/:id/builds', async (c) => {
    const { list, token } = await authenticate(c, 'sync');
    const { mode, publish, builds } = await readJson(c, syncSchema);
    const changes = await syncBuilds(c, list, builds, { mode, publish }, { label: token.name });
    return c.json({
      ok: true,
      changes: { ...changes, unchanged: Math.max(0, builds.length - changes.created - changes.updated) },
      ...(await apiListJson(c, list.id)),
    });
  })

  .put('/lists/:id/builds/:externalId', async (c) => {
    const { list, token } = await authenticate(c, 'sync');
    const externalId = externalIdParam(c);
    const { publish, ...input } = await readJson(c, externalBuildSchema.extend({ publish: publishSchema }));
    const changes = await syncBuilds(c, list, [{ ...input, externalId }], { mode: 'upsert', publish }, { label: token.name });
    const row = await findExternal(c.env.DB, list.id, externalId);
    if (!row) throw buildChanged();
    return c.json({ build: apiBuildJson(row), changes: { gallery: changes.gallery } }, changes.created > 0 ? 201 : 200);
  })

  .delete('/lists/:id/builds/:externalId', async (c) => {
    const { list, token } = await authenticate(c, 'sync');
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const row = await findExternal(c.env.DB, list.id, externalIdParam(c));
      if (!row) throw notFound('Build');
      const { deleted, endedSheets } = await writeBuilds(c, list, { deletes: [row] }, { label: token.name });
      if (deleted > 0) {
        await notifyEndedSheets(c, list, endedSheets);
        return c.json({ ok: true, endedSheets: endedSheets.length });
      }
    }
    throw buildChanged();
  });

function externalIdParam(c: AppContext): string {
  const parsed = externalIdSchema.safeParse(c.req.param('externalId'));
  if (!parsed.success) throw new ApiError(400, 'invalid_request', 'externalId: Use up to 128 printable characters');
  return parsed.data;
}

const findExternal = (db: D1Database, listId: string, externalId: string) =>
  db
    .prepare('SELECT * FROM watchlist_builds WHERE watchlist_id = ? AND external_id = ?')
    .bind(listId, externalId)
    .first<WatchlistBuildRow>();

/** Mounted at `/api/watch`. */
export const watchRoutes = new Hono<AppEnv>()
  .route('/lists', listRoutes)
  .route('/galleries', galleryRoutes)
  .route('/invites', inviteRoutes)
  .route('/v1', apiRoutes);
