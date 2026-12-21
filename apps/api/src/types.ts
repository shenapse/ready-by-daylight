// Workers types are imported rather than ambient: their globals conflict with the Node types that the
// shared packages and tests are written against.
import type { D1Database, Queue, R2Bucket } from '@cloudflare/workers-types';
import type { Context } from 'hono';

/** Bindings from `wrangler.jsonc`, plus secrets from `.dev.vars` or `wrangler secret put`. */
export interface Env {
  DB: D1Database;
  STORAGE: R2Bucket;
  /** The static assets `Fetcher`, reduced to the one call used here. */
  ASSETS?: { fetch: (request: Request) => Promise<Response> };
  APP_ENV?: string;
  PUBLIC_BASE_URL?: string;
  SESSION_SECRET?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  DISCORD_CLIENT_ID?: string;
  DISCORD_CLIENT_SECRET?: string;
  DISCORD_REDIRECT_URI?: string;
  /** Comma-separated Discord user IDs that become platform admins when they log in. */
  INITIAL_ADMIN_DISCORD_IDS?: string;
  DEV_AUTH_BYPASS?: string;
  /** Optional overrides for unreviewed temporary event limits. */
  EPHEMERAL_MAX_ACTIVE_PER_USER?: string;
  EPHEMERAL_MAX_DURATION_DAYS?: string;
  EPHEMERAL_DEFAULT_DURATION_DAYS?: string;
  EPHEMERAL_GRACE_DAYS?: string;
  EPHEMERAL_MAX_BYTES?: string;
  EPHEMERAL_MAX_UPDATES?: string;
  /** GitHub App read-only sync. Without these the feature reports itself as not configured. */
  GITHUB_APP_ID?: string;
  /** The App's URL name, for `https://github.com/apps/<slug>/installations/new`. */
  GITHUB_APP_SLUG?: string;
  GITHUB_APP_CLIENT_ID?: string;
  GITHUB_APP_CLIENT_SECRET?: string;
  /** The App's private key (PEM, PKCS#1 or PKCS#8). Used only to mint short-lived tokens. */
  GITHUB_APP_PRIVATE_KEY?: string;
  GITHUB_WEBHOOK_SECRET?: string;
  /** Defaults to `<PUBLIC_BASE_URL>/api/github/callback`. */
  GITHUB_OAUTH_REDIRECT_URI?: string;
  /** Cloudflare Queue that carries sync runs to the consumer in `index.ts`. */
  GITHUB_SYNC_QUEUE?: Queue<GitHubSyncMessage>;
}

/** The only message on the sync queue: the run to process. Everything else is read from D1. */
export interface GitHubSyncMessage {
  runId: string;
}

export type TurnstileVerifier = (
  token: string,
  context: { env: Env; ip: string | undefined },
) => Promise<boolean>;

/** Everything that reaches outside the Worker's bindings, so that tests can replace it. */
export interface AppDeps {
  turnstileVerifier: TurnstileVerifier;
  /** Used for Discord OAuth2. */
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  /** Current time in epoch milliseconds, the unit of every stored and returned timestamp. */
  now: () => number;
}

export interface AppEnv {
  Bindings: Env;
  Variables: { deps: AppDeps };
}

export type AppContext = Context<AppEnv>;

/**
 * What services need from a request: the bindings and the injected dependencies. A request context
 * satisfies it, and so does the context that the queue consumer and the cron build.
 */
export interface ServiceContext {
  env: Env;
  var: { deps: AppDeps };
}

export type PlatformRole = 'user' | 'reviewer' | 'admin';
export type OrgRole = 'owner' | 'admin' | 'editor';
export type RequestStatus = 'pending' | 'approved' | 'rejected';
/** `api_key` is history only: versions published with the retired machine API keys. */
export type PublishedVia = 'web_upload' | 'hotfix' | 'api_key' | 'seed' | 'github';
export type RulesetModerationStatus = 'active' | 'unlisted' | 'hidden';
export type RulesetLifecycleMode = 'permanent' | 'event';
export type RulesetEffectiveStatus = 'active' | 'archived';
export type EphemeralModerationStatus = 'active' | 'hidden';
export type AbuseReportTargetType = 'ephemeral_ruleset' | 'ruleset' | 'organization';
export type AbuseReportReasonCategory = 'spam' | 'impersonation' | 'inappropriate' | 'other';
export type AbuseReportStatus = 'open' | 'resolved' | 'dismissed';

// ---------------------------------------------------------------------------
// D1 rows
// ---------------------------------------------------------------------------

export interface UserRow {
  id: string;
  discord_id: string;
  discord_username: string;
  discord_display_name: string | null;
  discord_avatar: string | null;
  platform_role: PlatformRole;
  suspended_at: number | null;
  suspended_reason: string | null;
  suspended_by_user_id: string | null;
  /** Facts from the last Discord OAuth confirmation. `null` means unknown: re-confirm. */
  discord_account_created_at: number | null;
  discord_email_verified: number | null;
  discord_mfa_enabled: number | null;
  discord_bot_or_system: number | null;
  discord_verified_at: number | null;
  created_at: number;
  updated_at: number;
}

export type RepresentativeMethod = 'discord_guild' | 'manual';
export type GuildPermissionBasis = 'owner' | 'administrator' | 'manage_guild';

export interface GuildVerificationRow {
  id: string;
  user_id: string;
  discord_id: string;
  guild_id: string;
  guild_name: string;
  permission_basis: GuildPermissionBasis;
  verified_at: number;
}

export interface OrgRow {
  id: string;
  slug: string;
  name: string;
  description: string;
  contact_url: string;
  avatar_url: string | null;
  owner_user_id: string;
  suspended_at: number | null;
  suspended_reason: string | null;
  suspended_by_user_id: string | null;
  representative_method: RepresentativeMethod | null;
  representative_guild_id: string | null;
  representative_guild_name: string | null;
  representative_basis: GuildPermissionBasis | null;
  representative_verified_at: number | null;
  representative_verified_user_id: string | null;
  representative_reviewer_user_id: string | null;
  representative_owner_changed_at: number | null;
  representative_pending_method: RepresentativeMethod | null;
  representative_pending_evidence: string | null;
  representative_pending_guild_id: string | null;
  representative_pending_guild_name: string | null;
  representative_pending_basis: GuildPermissionBasis | null;
  representative_pending_checked_at: number | null;
  representative_pending_user_id: string | null;
  representative_pending_at: number | null;
  representative_review_feedback: string | null;
  created_at: number;
  updated_at: number;
}

export interface OrgRequestRow {
  id: string;
  applicant_user_id: string;
  proposed_slug: string;
  proposed_name: string;
  description: string;
  contact_url: string;
  applicant_notes: string;
  status: RequestStatus;
  reviewer_user_id: string | null;
  review_feedback: string | null;
  approved_org_id: string | null;
  activity_evidence: string;
  representative_method: RepresentativeMethod | null;
  representative_guild_id: string | null;
  representative_guild_name: string | null;
  representative_basis: GuildPermissionBasis | null;
  representative_verified_at: number | null;
  representative_manual_evidence: string;
  applicant_eligibility_json: string | null;
  created_at: number;
  updated_at: number;
  reviewed_at: number | null;
}

export interface InviteRow {
  id: string;
  org_id: string;
  token_hash: string;
  role: 'admin' | 'editor';
  created_by_user_id: string;
  expires_at: number;
  max_uses: number;
  use_count: number;
  revoked_at: number | null;
  created_at: number;
}

export interface RulesetRow {
  id: string;
  org_id: string;
  slug: string;
  name_json: string;
  description_json: string;
  latest_version_id: string | null;
  is_listed: number;
  visibility_config_json: string;
  allow_data_download: number;
  lifecycle_mode: RulesetLifecycleMode;
  ends_at: number | null;
  archived_at: number | null;
  moderation_status: RulesetModerationStatus;
  moderation_reason: string | null;
  moderated_by_user_id: string | null;
  moderated_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface VersionRow {
  id: string;
  ruleset_id: string;
  version_tag: string;
  version_number: number;
  content_hash: string;
  /** JSON-encoded `LocalizedText`: either a plain Markdown string or a `{ locale: Markdown }` map. */
  changelog_json: string;
  source_bundle_r2_key: string;
  compiled_ir_r2_key: string;
  hotfix_json: string | null;
  published_by_user_id: string | null;
  published_via: PublishedVia;
  hidden_at: number | null;
  hidden_reason: string | null;
  hidden_by_user_id: string | null;
  created_at: number;
}

export interface EphemeralRulesetRow {
  id: string;
  owner_user_id: string;
  name_json: string;
  description_json: string;
  revision: number;
  content_hash: string;
  source_bundle_r2_key: string;
  compiled_ir_r2_key: string;
  visibility_config_json: string;
  allow_data_download: number;
  ends_at: number;
  purge_at: number;
  archived_at: number | null;
  moderation_status: EphemeralModerationStatus;
  moderation_reason: string | null;
  moderated_by_user_id: string | null;
  moderated_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface AbuseReportRow {
  id: string;
  target_type: AbuseReportTargetType;
  target_id: string;
  target_label: string;
  reporter_user_id: string | null;
  reporter_ip_hash: string;
  reason_category: AbuseReportReasonCategory;
  details: string;
  status: AbuseReportStatus;
  resolver_user_id: string | null;
  resolution_note: string | null;
  created_at: number;
  resolved_at: number | null;
}

export type GitHubTrigger = 'push' | 'release';
export type GitHubRunSource = 'push' | 'release' | 'manual' | 'recovery';
export type GitHubRunStatus =
  | 'queued'
  | 'running'
  | 'published'
  | 'unchanged'
  | 'awaiting_approval'
  | 'superseded'
  | 'failed'
  | 'rejected'
  | 'cancelled';
/** Why a sync waits for a person instead of publishing. */
export type GitHubApprovalReason = 'review_acknowledgement' | 'hotfix_conflict';

export interface GitHubInstallationRow {
  installation_id: number;
  account_login: string;
  account_id: number | null;
  account_type: string;
  suspended_at: number | null;
  deleted_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface GitHubGrantRepository {
  installationId: number;
  repositoryId: number;
  fullName: string;
  defaultBranch: string;
  private: boolean;
}

export interface GitHubGrantRow {
  id: string;
  user_id: string;
  org_id: string;
  github_user_id: number;
  github_login: string;
  repositories_json: string;
  created_at: number;
  expires_at: number;
}

export interface GitHubLinkRow {
  id: string;
  org_id: string;
  ruleset_slug: string;
  installation_id: number;
  repository_id: number;
  repository_full_name: string;
  branch: string;
  directory: string;
  trigger_event: GitHubTrigger;
  enabled: number;
  paused_reason: string | null;
  paused_at: number | null;
  responsible_user_id: string | null;
  linked_github_login: string;
  last_synced_sha: string | null;
  last_synced_tree_sha: string | null;
  last_synced_at: number | null;
  last_version_id: string | null;
  last_release_tag: string | null;
  last_release_published_at: number | null;
  last_checked_at: number | null;
  last_error_code: string | null;
  last_error_message: string | null;
  lock_run_id: string | null;
  lock_expires_at: number | null;
  created_by_user_id: string | null;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
}

export interface GitHubRunRow {
  id: string;
  link_id: string;
  org_id: string;
  source: GitHubRunSource;
  delivery_id: string | null;
  event_sha: string | null;
  commit_sha: string | null;
  tree_sha: string | null;
  release_tag: string | null;
  release_published_at: number | null;
  status: GitHubRunStatus;
  attempts: number;
  error_code: string | null;
  error_message: string | null;
  diagnostics_json: string | null;
  version_tag: string | null;
  version_id: string | null;
  base_version_id: string | null;
  approval_reasons_json: string | null;
  review_json: string | null;
  diff_json: string | null;
  staging_r2_key: string | null;
  commit_message: string | null;
  requested_by_user_id: string | null;
  decided_by_user_id: string | null;
  decided_at: number | null;
  superseded_by_run_id: string | null;
  created_at: number;
  updated_at: number;
  finished_at: number | null;
}
