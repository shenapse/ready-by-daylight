/**
 * Discord-based organizer eligibility policy.
 *
 * Every protected write is checked here, on the server, against facts stored from the user's last
 * Discord OAuth confirmation. Missing or stale facts never count as eligible: they produce an
 * actionable reason (re-confirm with Discord) instead. Reading, logging in, deleting, archiving and
 * other remediation stay available regardless.
 */
import type { D1Database } from '@cloudflare/workers-types';
import { ApiError } from './http.js';
import type { OrgRole, OrgRow, ServiceContext, UserRow } from './types.js';

export const DAY_MS = 24 * 60 * 60_000;
const HOUR_MS = 60 * 60_000;

/** Discord's epoch (2015-01-01T00:00:00Z), the zero point of Snowflake timestamps. */
const DISCORD_EPOCH = 1_420_070_400_000n;
const MAX_SNOWFLAKE = (1n << 64n) - 1n;

/** Facts and representative checks are re-confirmed every six calendar months. */
export const RECONFIRM_MONTHS = 6;
/**
 * A Discord server check (OAuth `guilds` scope) can be used for this long. It proves server
 * management rights at the moment it is linked to an application or organization; the account facts
 * themselves follow the six-month reconfirmation only.
 */
export const GUILD_CHECK_FRESH_MS = 24 * HOUR_MS;
/** Reconfirmation is offered in the UI this long before it becomes due. */
export const RECONFIRM_WARNING_MS = 14 * DAY_MS;

/** Discord permission bits that make someone a server representative. */
export const PERMISSION_ADMINISTRATOR = 0x8n;
export const PERMISSION_MANAGE_GUILD = 0x20n;

/** The creation time encoded in a Discord Snowflake, or `null` if `id` is not a Snowflake. */
export function snowflakeTimestamp(id: string): number | null {
  if (!/^\d{1,20}$/.test(id)) return null;
  const value = BigInt(id);
  if (value > MAX_SNOWFLAKE) return null;
  return Number((value >> 22n) + DISCORD_EPOCH);
}

export const isSnowflake = (id: string): boolean => snowflakeTimestamp(id) !== null;

/** Whole days elapsed from `from` to `now`, never rounding up. */
export const elapsedDays = (from: number, now: number): number =>
  Number((BigInt(Math.trunc(now)) - BigInt(Math.trunc(from))) / BigInt(DAY_MS));

/** Adds calendar months in UTC, clamping to the last day of shorter months (Aug 31 + 6 → Feb 28). */
export function addCalendarMonths(timestamp: number, months: number): number {
  const date = new Date(timestamp);
  const target = new Date(
    Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth() + months,
      1,
      date.getUTCHours(),
      date.getUTCMinutes(),
      date.getUTCSeconds(),
      date.getUTCMilliseconds(),
    ),
  );
  const lastDay = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  target.setUTCDate(Math.min(date.getUTCDate(), lastDay));
  return target.getTime();
}

/** Permission basis for one partial guild from `GET /users/@me/guilds`, or `null` if none. */
export function guildPermissionBasis(guild: {
  owner?: boolean;
  permissions?: string | number;
}): 'owner' | 'administrator' | 'manage_guild' | null {
  if (guild.owner === true) return 'owner';
  let bits: bigint;
  try {
    bits = BigInt(guild.permissions ?? 0);
  } catch {
    return null;
  }
  if ((bits & PERMISSION_ADMINISTRATOR) !== 0n) return 'administrator';
  if ((bits & PERMISSION_MANAGE_GUILD) !== 0n) return 'manage_guild';
  return null;
}

// ---------------------------------------------------------------------------
// Policy
// ---------------------------------------------------------------------------

export type Capability =
  | 'personal_project'
  | 'temporary_event'
  | 'org_application'
  | 'org_owner'
  | 'org_manager'
  | 'org_collaborator'
  | 'project_collaborator'
  | 'personal_watchlist'
  | 'watchlist_member';

interface CapabilityPolicy {
  minAccountAgeDays: number;
  mfa: 'required' | 'optional';
}

export const POLICY: Record<Capability, CapabilityPolicy> = {
  /** Everything that uses the server to author a personal ruleset. MFA becomes required for GitHub. */
  personal_project: { minAccountAgeDays: 180, mfa: 'optional' },
  temporary_event: { minAccountAgeDays: 180, mfa: 'optional' },
  org_application: { minAccountAgeDays: 360, mfa: 'required' },
  org_owner: { minAccountAgeDays: 360, mfa: 'required' },
  org_manager: { minAccountAgeDays: 90, mfa: 'required' },
  /** MFA becomes required when the collaborator publishes directly. */
  org_collaborator: { minAccountAgeDays: 7, mfa: 'optional' },
  /** Joining one project by invite, and editing its files. */
  project_collaborator: { minAccountAgeDays: 7, mfa: 'optional' },
  /** Build Watch is for players, not only organizers: owning a personal watchlist, and joining one. */
  personal_watchlist: { minAccountAgeDays: 30, mfa: 'optional' },
  watchlist_member: { minAccountAgeDays: 7, mfa: 'optional' },
};

export const capabilityForRole = (role: OrgRole): Capability =>
  role === 'owner' ? 'org_owner' : role === 'admin' ? 'org_manager' : 'org_collaborator';

export type UnmetCode =
  | 'user_suspended'
  | 'owns_suspended_organization'
  | 'bot_or_system_account'
  | 'discord_reconfirm_required'
  | 'discord_reconfirm_expired'
  | 'email_unverified'
  | 'mfa_required'
  | 'account_too_new';

export interface UnmetReason {
  code: UnmetCode;
  /** When the reason clears by itself (account age). */
  eligibleAt?: number;
  requiredDays?: number;
  currentDays?: number;
}

export interface Eligibility {
  capability: Capability;
  eligible: boolean;
  unmet: UnmetReason[];
  requiredAccountAgeDays: number;
  accountAgeDays: number | null;
  accountCreatedAt: number | null;
  mfaRequired: boolean;
  /** When the account-age requirement is met, if it is not yet. */
  ageEligibleAt: number | null;
  verifiedAt: number | null;
  /** When the Discord facts must be re-confirmed. */
  reconfirmBy: number | null;
}

export interface EvaluateOptions {
  now: number;
  /** Require MFA even where the capability makes it optional (direct publication). */
  requireMfa?: boolean;
  ownsSuspendedOrg?: boolean;
}

/** The account's creation time: stored, or derived from a Snowflake Discord ID. */
export const accountCreatedAt = (user: UserRow): number | null =>
  user.discord_account_created_at ?? snowflakeTimestamp(user.discord_id);

export function evaluateEligibility(
  user: UserRow,
  capability: Capability,
  options: EvaluateOptions,
): Eligibility {
  const { now } = options;
  const policy = POLICY[capability];
  const mfaRequired = policy.mfa === 'required' || options.requireMfa === true;
  const unmet: UnmetReason[] = [];

  if (user.suspended_at !== null) unmet.push({ code: 'user_suspended' });
  if (options.ownsSuspendedOrg) unmet.push({ code: 'owns_suspended_organization' });
  if (user.discord_bot_or_system === 1) unmet.push({ code: 'bot_or_system_account' });

  const verifiedAt = user.discord_verified_at;
  const missingFacts =
    verifiedAt === null || user.discord_email_verified === null || user.discord_mfa_enabled === null;
  const reconfirmBy = verifiedAt === null ? null : addCalendarMonths(verifiedAt, RECONFIRM_MONTHS);
  if (missingFacts) {
    unmet.push({ code: 'discord_reconfirm_required' });
  } else if (reconfirmBy !== null && now >= reconfirmBy) {
    unmet.push({ code: 'discord_reconfirm_expired' });
  }

  if (user.discord_email_verified === 0) unmet.push({ code: 'email_unverified' });
  if (mfaRequired && user.discord_mfa_enabled === 0) unmet.push({ code: 'mfa_required' });

  const createdAt = accountCreatedAt(user);
  const accountAgeDays = createdAt === null ? null : elapsedDays(createdAt, now);
  let ageEligibleAt: number | null = null;
  if (createdAt === null) {
    if (!missingFacts) unmet.push({ code: 'discord_reconfirm_required' });
  } else if (accountAgeDays! < policy.minAccountAgeDays) {
    ageEligibleAt = createdAt + policy.minAccountAgeDays * DAY_MS;
    unmet.push({
      code: 'account_too_new',
      eligibleAt: ageEligibleAt,
      requiredDays: policy.minAccountAgeDays,
      currentDays: accountAgeDays!,
    });
  }

  return {
    capability,
    eligible: unmet.length === 0,
    unmet,
    requiredAccountAgeDays: policy.minAccountAgeDays,
    accountAgeDays,
    accountCreatedAt: createdAt,
    mfaRequired,
    ageEligibleAt,
    verifiedAt,
    reconfirmBy,
  };
}

export const ownsSuspendedOrg = async (db: D1Database, userId: string): Promise<boolean> =>
  (await db
    .prepare('SELECT 1 AS hit FROM organizations WHERE owner_user_id = ? AND suspended_at IS NOT NULL LIMIT 1')
    .bind(userId)
    .first<number>('hit')) === 1;

/** Evaluates with live sanction data. `ownsSuspendedOrg` is looked up unless the caller just did. */
export async function checkEligibility(
  c: ServiceContext,
  user: UserRow,
  capability: Capability,
  options: Omit<EvaluateOptions, 'now'> = {},
): Promise<Eligibility> {
  return evaluateEligibility(user, capability, {
    ...options,
    now: c.var.deps.now(),
    ownsSuspendedOrg: options.ownsSuspendedOrg ?? (await ownsSuspendedOrg(c.env.DB, user.id)),
  });
}

export const eligibilityError = (eligibility: Eligibility, subject: 'self' | 'target' = 'self') =>
  new ApiError(
    403,
    subject === 'self' ? 'eligibility_unmet' : 'target_eligibility_unmet',
    subject === 'self'
      ? `Your account does not meet the requirements for this action: ${eligibility.unmet.map((r) => r.code).join(', ')}`
      : `That account does not meet the requirements for this role: ${eligibility.unmet.map((r) => r.code).join(', ')}`,
    { eligibility },
  );

/** Throws `403 eligibility_unmet` with the localized-ready reasons when the user is not eligible. */
export async function requireEligible(
  c: ServiceContext,
  user: UserRow,
  capability: Capability,
  options: Omit<EvaluateOptions, 'now'> = {},
): Promise<Eligibility> {
  const eligibility = await checkEligibility(c, user, capability, options);
  if (!eligibility.eligible) throw eligibilityError(eligibility);
  return eligibility;
}

/** Every capability at once, for `/api/auth/me` and the eligibility screen. */
export async function eligibilitySummary(c: ServiceContext, user: UserRow) {
  const now = c.var.deps.now();
  const suspendedOrg = await ownsSuspendedOrg(c.env.DB, user.id);
  const evaluate = (capability: Capability, options: Partial<EvaluateOptions> = {}) =>
    evaluateEligibility(user, capability, { now, ownsSuspendedOrg: suspendedOrg, ...options });
  return {
    personalProject: evaluate('personal_project'),
    personalGithub: evaluate('personal_project', { requireMfa: true }),
    temporaryEvent: evaluate('temporary_event'),
    orgApplication: evaluate('org_application'),
    orgOwner: evaluate('org_owner'),
    orgManager: evaluate('org_manager'),
    orgCollaborator: evaluate('org_collaborator'),
    orgCollaboratorPublishing: evaluate('org_collaborator', { requireMfa: true }),
    projectCollaborator: evaluate('project_collaborator'),
    personalWatchlist: evaluate('personal_watchlist'),
    watchlistMember: evaluate('watchlist_member'),
  };
}

export const discordVerificationJson = (user: UserRow, now: number) => {
  const reconfirmBy =
    user.discord_verified_at === null
      ? null
      : addCalendarMonths(user.discord_verified_at, RECONFIRM_MONTHS);
  return {
    verifiedAt: user.discord_verified_at,
    reconfirmBy,
    reconfirmSoon: reconfirmBy !== null && reconfirmBy - now <= RECONFIRM_WARNING_MS,
    accountCreatedAt: accountCreatedAt(user),
    emailVerified: user.discord_email_verified === null ? null : user.discord_email_verified === 1,
    mfaEnabled: user.discord_mfa_enabled === null ? null : user.discord_mfa_enabled === 1,
    botOrSystem: user.discord_bot_or_system === 1,
  };
};

// ---------------------------------------------------------------------------
// Organization representative
// ---------------------------------------------------------------------------

/** SQL that withdraws a representative re-check waiting for review. */
export const CLEAR_PENDING = `representative_pending_method = NULL,
  representative_pending_evidence = NULL, representative_pending_guild_id = NULL,
  representative_pending_guild_name = NULL, representative_pending_basis = NULL,
  representative_pending_checked_at = NULL, representative_pending_user_id = NULL,
  representative_pending_at = NULL`;

export type RepresentativeStatus = 'verified' | 'missing' | 'expired' | 'owner_changed';

/**
 * The organization's representative status. A verification counts only for the owner who proved it:
 * after an ownership transfer the new owner must prove it again (`owner_changed`).
 */
export function representativeJson(org: OrgRow, now: number) {
  const verifiedAt = org.representative_verified_at;
  const proven =
    verifiedAt !== null &&
    org.representative_method !== null &&
    org.representative_verified_user_id === org.owner_user_id;
  const recheckBy = proven ? addCalendarMonths(verifiedAt, RECONFIRM_MONTHS) : null;
  const status: RepresentativeStatus = !proven
    ? org.representative_owner_changed_at !== null ||
      (verifiedAt !== null && org.representative_verified_user_id !== org.owner_user_id)
      ? 'owner_changed'
      : 'missing'
    : now >= recheckBy!
      ? 'expired'
      : 'verified';
  const pendingMethod = org.representative_pending_at === null ? null : org.representative_pending_method;
  return {
    status,
    method: proven ? org.representative_method : null,
    /** The reviewer-approved server; a fresh check of it by the current owner renews automatically. */
    guildId: org.representative_guild_id,
    guildName: org.representative_guild_name,
    basis: proven ? org.representative_basis : null,
    verifiedAt: proven ? verifiedAt : null,
    recheckBy,
    recheckSoon: recheckBy !== null && recheckBy - now <= RECONFIRM_WARNING_MS,
    ownerChangedAt: org.representative_owner_changed_at,
    pendingReview: org.representative_pending_at !== null,
    pendingMethod,
    pendingGuildId: pendingMethod === 'discord_guild' ? org.representative_pending_guild_id : null,
    pendingGuildName: pendingMethod === 'discord_guild' ? org.representative_pending_guild_name : null,
    pendingAt: org.representative_pending_at,
    reviewFeedback: org.representative_review_feedback,
  };
}

/** Publishing and other important organization writes need a current representative check. */
export function requireOrgRepresentative(org: OrgRow, now: number): void {
  const representative = representativeJson(org, now);
  if (representative.status !== 'verified') {
    throw new ApiError(
      403,
      'org_representative_recheck_required',
      representative.status === 'expired'
        ? 'The organization representative check is older than six months; the owner must re-verify it'
        : representative.status === 'owner_changed'
          ? 'Ownership changed: the new owner must verify that they represent the organization'
          : 'This organization has no current representative verification; the owner must verify it',
      { representative },
    );
  }
}

export interface OrgWriteOptions {
  /** The write publishes directly (MFA becomes required for collaborators). */
  publishes?: boolean;
  /** Skip the organization representative check (ownership transfer, representative re-check). */
  skipRepresentative?: boolean;
  /** Already looked up for this user in this request, for checks of many organizations. */
  ownsSuspendedOrg?: boolean;
}

/** The standard guard for an organization member's protected write. */
export async function requireOrgWriteEligible(
  c: ServiceContext,
  access: { user: UserRow; org: OrgRow; role: OrgRole },
  options: OrgWriteOptions = {},
): Promise<void> {
  await requireEligible(c, access.user, capabilityForRole(access.role), {
    requireMfa: options.publishes === true,
    ownsSuspendedOrg: options.ownsSuspendedOrg,
  });
  if (!options.skipRepresentative) requireOrgRepresentative(access.org, c.var.deps.now());
}
