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
  /** Cloudflare Queue to the consumer in `index.ts`: GitHub sync runs and Build Watch checks. */
  GITHUB_SYNC_QUEUE?: Queue<QueueMessage>;
}

/** A GitHub sync run to process. Everything else is read from D1. */
export interface GitHubSyncMessage {
  runId: string;
}

/**
 * Build Watch: check every watchlist of a target that changed, or one watchlist. A target's message
 * is split into one message per watchlist.
 */
export type WatchEvaluateMessage = {
  kind: 'watch_evaluate';
  /** The site's origin for links in notifications, when `PUBLIC_BASE_URL` is not set. */
  origin?: string;
} & ({ targetType: WatchTargetType; targetId: string } | { watchlistId: string });

/** Both kinds share one queue; only Build Watch messages have a `kind`. */
export type QueueMessage = GitHubSyncMessage | WatchEvaluateMessage;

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
export type PublishedVia = 'web_upload' | 'hotfix' | 'seed' | 'github';
export type RulesetModerationStatus = 'active' | 'unlisted' | 'hidden';
export type RulesetLifecycleMode = 'permanent' | 'event';
export type RulesetEffectiveStatus = 'active' | 'archived';
export type EphemeralModerationStatus = 'active' | 'hidden';
export type AbuseReportTargetType = 'ephemeral_ruleset' | 'ruleset' | 'organization' | 'build_gallery';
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
  /** SHA-256 of the source ZIP alone, without the hotfix. */
  source_hash: string;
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
  /** The project it was last published from, while that project exists. */
  project_id: string | null;
  project_revision: number | null;
  revision: number;
  content_hash: string;
  source_hash: string;
  hotfix_json: string | null;
  hotfix_at: number | null;
  last_formal_update_at: number | null;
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

export type ProjectManagement = 'rbd' | 'github';
export type SnapshotVia =
  | 'create'
  | 'upload'
  | 'mcp'
  | 'github'
  | 'restore'
  | 'copy'
  | 'publish'
  | 'baseline';

/** Exactly one of `owner_user_id` and `org_id` is set. */
export interface ProjectRow {
  id: string;
  owner_user_id: string | null;
  org_id: string | null;
  slug: string;
  name: string;
  management: ProjectManagement;
  management_epoch: number;
  revision: number;
  source_snapshot_id: string;
  good_snapshot_id: string | null;
  previous_good_snapshot_id: string | null;
  baseline_snapshot_id: string | null;
  base_version_id: string | null;
  last_used_at: number;
  created_by_user_id: string | null;
  created_at: number;
  updated_at: number;
}

/** An invite to edit one project. */
export interface ProjectInviteRow {
  id: string;
  project_id: string;
  token_hash: string;
  created_by_user_id: string;
  expires_at: number;
  max_uses: number;
  use_count: number;
  revoked_at: number | null;
  created_at: number;
}

export interface SnapshotRow {
  id: string;
  project_id: string;
  revision: number;
  content_hash: string;
  source_r2_key: string;
  valid: number;
  error_count: number;
  warning_count: number;
  file_count: number;
  diagnostics_json: string;
  via: SnapshotVia;
  label: string | null;
  created_by_user_id: string | null;
  created_at: number;
}

export interface ShareLinkRow {
  project_id: string;
  token_hash: string;
  created_by_user_id: string;
  created_at: number;
  expires_at: number;
}

export type GitHubSyncMode = 'push' | 'manual';
export type GitHubPublishMode = 'manual' | 'push' | 'release';
export type GitHubRunPurpose = 'draft' | 'release';
export type GitHubRunSource = 'push' | 'release' | 'manual' | 'recovery';
export type GitHubRunStatus =
  | 'queued'
  | 'running'
  /** The project's draft was updated; nothing was published. */
  | 'drafted'
  | 'published'
  | 'unchanged'
  | 'awaiting_approval'
  | 'superseded'
  | 'failed'
  | 'rejected'
  | 'cancelled';
/** Why a sync waits for a person instead of publishing. `hotfix_conflict` is only found on older runs. */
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
  /** `null` for a grant to create projects: for the organization in `org_id`, else personal ones. */
  project_id: string | null;
  org_id: string | null;
  github_user_id: number;
  github_login: string;
  repositories_json: string;
  created_at: number;
  expires_at: number;
}

export interface GitHubLinkCandidateRow {
  id: string;
  project_id: string;
  user_id: string;
  installation_id: number;
  repository_id: number;
  repository_full_name: string;
  github_login: string;
  branch: string;
  directory: string;
  commit_sha: string;
  tree_sha: string;
  source_r2_key: string;
  project_revision: number;
  management_epoch: number;
  created_at: number;
  expires_at: number;
}

export interface GitHubLinkRow {
  id: string;
  project_id: string;
  installation_id: number;
  repository_id: number;
  repository_full_name: string;
  branch: string;
  directory: string;
  sync_mode: GitHubSyncMode;
  publish_mode: GitHubPublishMode;
  enabled: number;
  paused_reason: string | null;
  paused_at: number | null;
  responsible_user_id: string | null;
  linked_github_login: string;
  last_synced_sha: string | null;
  last_synced_tree_sha: string | null;
  last_synced_at: number | null;
  source_error_code: string | null;
  /** A manual sync drafted a commit that automatic publication has not handled yet. */
  publish_pending: number;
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
  purpose: GitHubRunPurpose;
  source: GitHubRunSource;
  delivery_id: string | null;
  event_sha: string | null;
  commit_sha: string | null;
  tree_sha: string | null;
  release_tag: string | null;
  release_published_at: number | null;
  status: GitHubRunStatus;
  attempts: number;
  started_at: number | null;
  error_code: string | null;
  error_message: string | null;
  diagnostics_json: string | null;
  version_tag: string | null;
  version_id: string | null;
  base_version_id: string | null;
  approval_reasons_json: string | null;
  review_json: string | null;
  diff_json: string | null;
  /** What an approval is about. `null` on runs from before it was recorded. */
  review_fingerprint: string | null;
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

// ---------------------------------------------------------------------------
// Build Watch
// ---------------------------------------------------------------------------

export type WatchTargetType = 'ruleset' | 'ephemeral_ruleset';
export type WatchNotifyMode = 'regression' | 'all_changes' | 'ruleset_updates';
export type WatchBuildStatus = 'valid' | 'invalid' | 'unchecked';
export type WatchWebhookKind = 'discord' | 'generic';
export type WatchTokenAccess = 'read' | 'sync';
export type WatchEventType =
  | 'build_regression'
  | 'build_resolved'
  | 'ruleset_updated'
  | 'team_fix'
  | 'gallery_sheets_removed'
  | 'test';

/** Exactly one of `owner_user_id` and `org_id` is set. */
export interface WatchlistRow {
  id: string;
  owner_user_id: string | null;
  org_id: string | null;
  name: string;
  target_type: WatchTargetType;
  /** `null` for the other target type, or once the target was deleted. */
  ruleset_id: string | null;
  ephemeral_ruleset_id: string | null;
  target_name_json: string;
  notify_mode: WatchNotifyMode;
  notify_on_team_fix: number;
  status: 'active' | 'target_unavailable';
  status_reason: string | null;
  last_evaluated_version_key: string | null;
  last_evaluated_at: number | null;
  last_evaluation_id: string | null;
  created_by_user_id: string | null;
  created_at: number;
  updated_at: number;
}

export interface WatchlistInviteRow {
  id: string;
  watchlist_id: string;
  token_hash: string;
  created_by_user_id: string;
  expires_at: number;
  max_uses: number;
  use_count: number;
  revoked_at: number | null;
  created_at: number;
}

export interface WatchlistBuildRow {
  id: string;
  watchlist_id: string;
  title: string;
  build_json: string;
  external_id: string | null;
  external_url: string | null;
  note: string | null;
  revision: number;
  last_status: WatchBuildStatus;
  last_violation_count: number;
  last_violations_json: string | null;
  last_violations_hash: string | null;
  last_checked_version_key: string | null;
  last_checked_at: number | null;
  created_by_user_id: string | null;
  updated_by_user_id: string | null;
  updated_by_label: string | null;
  created_at: number;
  updated_at: number;
}

export interface WatchlistHistoryRow {
  id: string;
  watchlist_id: string;
  build_id: string;
  revision: number;
  action: 'created' | 'updated' | 'deleted';
  title: string;
  build_json: string;
  actor_user_id: string | null;
  actor_label: string | null;
  created_at: number;
}

export interface WatchlistWebhookRow {
  id: string;
  watchlist_id: string;
  kind: WatchWebhookKind;
  label: string;
  url_encrypted: string;
  url_masked: string;
  secret_encrypted: string | null;
  enabled: number;
  paused_at: number | null;
  paused_reason: string | null;
  consecutive_failures: number;
  last_delivered_at: number | null;
  last_status_code: number | null;
  last_error: string | null;
  created_by_user_id: string | null;
  created_at: number;
  updated_at: number;
}

export interface WatchlistTokenRow {
  id: string;
  watchlist_id: string;
  name: string;
  access: WatchTokenAccess;
  token_prefix: string;
  token_hash: string;
  created_by_user_id: string;
  expires_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
  created_at: number;
}

export interface WatchlistDeliveryRow {
  id: string;
  watchlist_id: string;
  webhook_id: string | null;
  event_type: WatchEventType;
  version_key: string | null;
  status: 'sent' | 'failed';
  http_status: number | null;
  error_message: string | null;
  created_at: number;
}

export interface WatchGalleryRow {
  watchlist_id: string;
  public_id: string;
  is_published: number;
  settings_json: string;
  revision: number;
  write_id: string;
  ended_sheets: number;
  auto_publish: number;
  auto_publish_enabled_by: string | null;
  /** Counts publications, withdrawals and moderation, but not what auto-publish writes. */
  epoch: number;
  /** Whether the ruleset was unlisted when a person last published. `null` if that was not recorded yet. */
  published_unlisted: number | null;
  moderation_status: 'active' | 'hidden';
  moderation_reason: string | null;
  moderated_by_user_id: string | null;
  moderated_at: number | null;
  published_at: number;
  updated_at: number;
}

export interface WatchGallerySheetRow {
  watchlist_id: string;
  build_id: string;
  public_id: string;
  position: number;
  title: string;
  description: string | null;
  build_json: string;
  source_revision: number;
  snapshot_id: string;
  last_status: 'valid' | 'invalid';
  last_violation_count: number;
  last_violations_json: string | null;
  last_violations_hash: string | null;
  last_checked_version_key: string;
  last_checked_at: number;
  published_at: number;
  updated_at: number;
}
