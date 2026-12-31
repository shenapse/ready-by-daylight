import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';
import type { LocalizedText } from '@rbd/catalog';
import { completeVisibility, type VisibilityPolicy } from '@rbd/core';
import { representativeJson } from './eligibility.js';
import { parseHotfix } from './hotfixes.js';
import { ApiError } from './http.js';
import { eventSettingsVersion, rulesetSettingsVersion } from './settings.js';
import type {
  AbuseReportRow,
  EphemeralRulesetRow,
  InviteRow,
  OrgRequestRow,
  OrgRow,
  PlatformRole,
  RulesetEffectiveStatus,
  RulesetRow,
  UserRow,
  VersionRow,
} from './types.js';

export const isUniqueViolation = (error: unknown): boolean =>
  error instanceof Error && /UNIQUE constraint failed/i.test(error.message);

/**
 * An SQL `EXISTS` subquery that finds a row only when one particular operation took effect. Statements
 * of a batch use it so that they do nothing when the batch's main write lost a race: a revision or an
 * epoch alone would also match another operation that reached the same number first.
 */
export interface OnlyIf {
  /** The subquery, with its parameters numbered from `firstParam`. */
  sql: (firstParam: number) => string;
  params: unknown[];
}

/** True once the audit entry with this ID, which only the operation itself writes, is there. */
export const ifAudited = (auditId: string): OnlyIf => ({
  sql: (n) => `SELECT 1 FROM audit_logs WHERE id = ?${n}`,
  params: [auditId],
});

export interface AuditEntry {
  /** Chosen by the caller when other statements depend on this entry (`ifAudited`). */
  id?: string;
  actorUserId: string | null;
  action: string;
  targetType: string;
  targetId: string;
  metadata?: Record<string, unknown>;
  now: number;
}

/**
 * Inserts one audit entry. With `onlyIfExists`, the entry is written only when that SQL `EXISTS`
 * subquery (numbered parameters from `?8`) finds a row, so that a batch whose main write matched
 * nothing does not record it.
 */
export const auditStatement = (
  db: D1Database,
  entry: AuditEntry,
  onlyIfExists?: { sql: string; params: unknown[] },
): D1PreparedStatement =>
  db
    .prepare(
      `INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, metadata_json, created_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7${onlyIfExists ? ` WHERE EXISTS (${onlyIfExists.sql})` : ''}`,
    )
    .bind(
      entry.id ?? crypto.randomUUID(),
      entry.actorUserId,
      entry.action,
      entry.targetType,
      entry.targetId,
      JSON.stringify(entry.metadata ?? {}),
      entry.now,
      ...(onlyIfExists?.params ?? []),
    );

export interface DiscordProfile {
  id: string;
  discordId: string;
  username: string;
  displayName: string | null;
  avatar: string | null;
  /** Role to force. Without one, new users get `user` and existing users keep their role. */
  platformRole?: PlatformRole;
  /** Verification facts from this confirmation. Nothing else (no e-mail, no token) is stored. */
  facts: DiscordFacts;
}

export interface DiscordFacts {
  accountCreatedAt: number | null;
  emailVerified: boolean;
  mfaEnabled: boolean;
  botOrSystem: boolean;
  verifiedAt: number;
}

const factsParams = (facts: DiscordFacts) => [
  facts.accountCreatedAt,
  Number(facts.emailVerified),
  Number(facts.mfaEnabled),
  Number(facts.botOrSystem),
  facts.verifiedAt,
];

/** Refreshes the facts of an existing user, e.g. after re-confirming with Discord. */
export const updateUserFacts = (
  db: D1Database,
  userId: string,
  profile: Pick<DiscordProfile, 'username' | 'displayName' | 'avatar' | 'facts'>,
  now: number,
): Promise<UserRow | null> =>
  db
    .prepare(
      `UPDATE users SET discord_username = ?, discord_display_name = ?, discord_avatar = ?,
         discord_account_created_at = ?, discord_email_verified = ?, discord_mfa_enabled = ?,
         discord_bot_or_system = ?, discord_verified_at = ?, updated_at = ?
       WHERE id = ? RETURNING *`,
    )
    .bind(
      profile.username,
      profile.displayName,
      profile.avatar,
      ...factsParams(profile.facts),
      now,
      userId,
    )
    .first<UserRow>();

/** Creates or refreshes the user with this Discord ID. `id` is used only when creating. */
export async function upsertUser(
  db: D1Database,
  profile: DiscordProfile,
  now: number,
): Promise<UserRow> {
  const role = profile.platformRole ?? null;
  return (await db
    .prepare(
      `INSERT INTO users (id, discord_id, discord_username, discord_display_name, discord_avatar,
                          platform_role, discord_account_created_at, discord_email_verified,
                          discord_mfa_enabled, discord_bot_or_system, discord_verified_at,
                          created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, COALESCE(?6, 'user'), ?8, ?9, ?10, ?11, ?12, ?7, ?7)
       ON CONFLICT (discord_id) DO UPDATE SET
         discord_username = excluded.discord_username,
         discord_display_name = excluded.discord_display_name,
         discord_avatar = excluded.discord_avatar,
         platform_role = COALESCE(?6, platform_role),
         discord_account_created_at = excluded.discord_account_created_at,
         discord_email_verified = excluded.discord_email_verified,
         discord_mfa_enabled = excluded.discord_mfa_enabled,
         discord_bot_or_system = excluded.discord_bot_or_system,
         discord_verified_at = excluded.discord_verified_at,
         updated_at = excluded.updated_at
       RETURNING *`,
    )
    .bind(
      profile.id,
      profile.discordId,
      profile.username,
      profile.displayName,
      profile.avatar,
      role,
      now,
      ...factsParams(profile.facts),
    )
    .first<UserRow>())!;
}

// ---------------------------------------------------------------------------
// Row to JSON
// ---------------------------------------------------------------------------

export const avatarUrl = (user: Pick<UserRow, 'discord_id' | 'discord_avatar'>): string | null =>
  user.discord_avatar &&
  `https://cdn.discordapp.com/avatars/${user.discord_id}/${user.discord_avatar}.png`;

export const userJson = (user: UserRow) => ({
  id: user.id,
  discordId: user.discord_id,
  username: user.discord_username,
  displayName: user.discord_display_name,
  avatarUrl: avatarUrl(user),
  platformRole: user.platform_role,
  suspendedAt: user.suspended_at,
  suspendedReason: user.suspended_reason,
  discordVerifiedAt: user.discord_verified_at,
  createdAt: user.created_at,
});

export const orgJson = (org: OrgRow) => ({
  id: org.id,
  slug: org.slug,
  name: org.name,
  description: org.description,
  contactUrl: org.contact_url,
  avatarUrl: org.avatar_url,
  createdAt: org.created_at,
});

/** For organization members and platform admins: includes suspension details. */
export const orgAdminJson = (org: OrgRow, now = Date.now()) => ({
  ...orgJson(org),
  suspendedAt: org.suspended_at,
  suspendedReason: org.suspended_reason,
  ownerUserId: org.owner_user_id,
  representative: representativeJson(org, now),
});

export const orgRequestJson = (request: OrgRequestRow) => ({
  id: request.id,
  proposedSlug: request.proposed_slug,
  proposedName: request.proposed_name,
  description: request.description,
  contactUrl: request.contact_url,
  applicantNotes: request.applicant_notes,
  activityEvidence: request.activity_evidence,
  representative: {
    method: request.representative_method,
    guildId: request.representative_guild_id,
    guildName: request.representative_guild_name,
    basis: request.representative_basis,
    verifiedAt: request.representative_verified_at,
    manualEvidence: request.representative_manual_evidence,
  },
  status: request.status,
  reviewFeedback: request.review_feedback,
  createdAt: request.created_at,
  reviewedAt: request.reviewed_at,
});

export const inviteJson = (invite: InviteRow) => ({
  id: invite.id,
  role: invite.role,
  expiresAt: invite.expires_at,
  maxUses: invite.max_uses,
  useCount: invite.use_count,
  createdAt: invite.created_at,
});

/** The stored policy. `allow_data_download` has its own column, which is authoritative. */
export const effectiveVisibility = (
  ruleset: Pick<RulesetRow, 'visibility_config_json' | 'allow_data_download'>,
): VisibilityPolicy =>
  completeVisibility({
    ...(JSON.parse(ruleset.visibility_config_json) as Partial<VisibilityPolicy>),
    allowDataDownload: ruleset.allow_data_download === 1,
  });

/**
 * A policy after a change of some flags. Clients that do not know `allowTextExport` leave it out, so it
 * keeps its value, and allowing the source data must not lift that restriction unnoticed.
 */
export function changeVisibility(
  current: VisibilityPolicy,
  patch: Partial<VisibilityPolicy> = {},
  /** Also accepted beside the policy, where it wins. */
  allowDataDownload = patch.allowDataDownload,
): VisibilityPolicy {
  const next = { ...current, ...patch };
  if (allowDataDownload && !next.allowTextExport) {
    throw new ApiError(
      400,
      'export_policy_conflict',
      'Raw data cannot be shared while text export is off; set allowTextExport to true as well',
    );
  }
  return completeVisibility({ ...next, allowDataDownload: allowDataDownload ?? next.allowDataDownload });
}

/** View only closes every public export to everyone, organizers included: they have their own dump. */
export function requirePublicExport(visibility: VisibilityPolicy, isRaw: boolean): void {
  if (visibility.allowTextExport) return;
  throw isRaw
    ? new ApiError(403, 'download_disabled', 'The publisher allows viewing only, without raw data')
    : new ApiError(403, 'text_export_disabled', 'The publisher allows viewing only, without text export');
}

export const rulesetEffectiveStatus = (
  ruleset: Pick<RulesetRow, 'lifecycle_mode' | 'ends_at' | 'archived_at'>,
  now: number,
): RulesetEffectiveStatus => {
  if (ruleset.archived_at !== null) return 'archived';
  if (ruleset.lifecycle_mode === 'event' && ruleset.ends_at !== null && now >= ruleset.ends_at) {
    return 'archived';
  }
  return 'active';
};

export const rulesetJson = (ruleset: RulesetRow, now = Date.now()) => {
  const visibility = effectiveVisibility(ruleset);
  return {
    id: ruleset.id,
    slug: ruleset.slug,
    name: JSON.parse(ruleset.name_json) as LocalizedText,
    description: JSON.parse(ruleset.description_json) as LocalizedText,
    isListed: ruleset.is_listed === 1,
    allowDataDownload: visibility.allowDataDownload,
    visibility,
    lifecycleMode: ruleset.lifecycle_mode,
    endsAt: ruleset.ends_at,
    archivedAt: ruleset.archived_at,
    effectiveStatus: rulesetEffectiveStatus(ruleset, now),
    createdAt: ruleset.created_at,
    updatedAt: ruleset.updated_at,
  };
};

/** For organization members and platform admins: includes moderation state and reason. */
export const rulesetModerationJson = (ruleset: RulesetRow, now = Date.now()) => ({
  ...rulesetJson(ruleset, now),
  settingsVersion: rulesetSettingsVersion(ruleset),
  moderationStatus: ruleset.moderation_status,
  moderationReason: ruleset.moderation_reason,
  moderatedAt: ruleset.moderated_at,
});

/** Safe for the public: changelogs are left out because they may mention hidden groups. */
export const versionSummaryJson = (version: VersionRow) => ({
  versionTag: version.version_tag,
  versionNumber: version.version_number,
  publishedVia: version.published_via,
  createdAt: version.created_at,
});

export const versionChangelog = (version: VersionRow): LocalizedText =>
  JSON.parse(version.changelog_json) as LocalizedText;

/** For organization members and platform admins. */
export const versionJson = (version: VersionRow) => ({
  id: version.id,
  ...versionSummaryJson(version),
  contentHash: version.content_hash,
  changelogMd: versionChangelog(version),
  hotfix: parseHotfix(version.hotfix_json),
  hiddenAt: version.hidden_at,
  hiddenReason: version.hidden_reason,
});

export const ephemeralEffectiveStatus = (
  event: Pick<EphemeralRulesetRow, 'ends_at' | 'archived_at'>,
  now: number,
): RulesetEffectiveStatus => {
  if (event.archived_at !== null || now >= event.ends_at) return 'archived';
  return 'active';
};

export const ephemeralEventJson = (event: EphemeralRulesetRow, now = Date.now()) => {
  const visibility = effectiveVisibility(event);
  return {
    id: event.id,
    name: JSON.parse(event.name_json) as LocalizedText,
    description: JSON.parse(event.description_json) as LocalizedText,
    revision: event.revision,
    /** When an emergency overlay is in force; its public notes are in the projection. */
    hotfixAt: event.hotfix_at,
    contentHash: event.content_hash,
    visibility,
    allowDataDownload: visibility.allowDataDownload,
    endsAt: event.ends_at,
    purgeAt: event.purge_at,
    archivedAt: event.archived_at,
    effectiveStatus: ephemeralEffectiveStatus(event, now),
    isTemporary: true as const,
    isVerified: false as const,
    createdAt: event.created_at,
    updatedAt: event.updated_at,
  };
};

/** For the event creator and platform admins: includes moderation details. */
export const ephemeralEventAdminJson = (event: EphemeralRulesetRow, now = Date.now()) => ({
  ...ephemeralEventJson(event, now),
  settingsVersion: eventSettingsVersion(event),
  projectId: event.project_id,
  projectRevision: event.project_revision,
  hotfix: parseHotfix(event.hotfix_json),
  lastFormalUpdateAt: event.last_formal_update_at,
  moderationStatus: event.moderation_status,
  moderationReason: event.moderation_reason,
  moderatedAt: event.moderated_at,
});

export const abuseReportJson = (report: AbuseReportRow) => ({
  id: report.id,
  targetType: report.target_type,
  targetId: report.target_id,
  targetLabel: report.target_label,
  reasonCategory: report.reason_category,
  details: report.details,
  status: report.status,
  resolutionNote: report.resolution_note,
  createdAt: report.created_at,
  resolvedAt: report.resolved_at,
});
