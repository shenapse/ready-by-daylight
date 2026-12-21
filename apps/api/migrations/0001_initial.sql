-- Ready by Daylight — Cloudflare D1 Initial Schema (0001_initial.sql)
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  discord_id TEXT NOT NULL UNIQUE,
  discord_username TEXT NOT NULL,
  discord_display_name TEXT,
  discord_avatar TEXT,
  platform_role TEXT NOT NULL DEFAULT 'user' CHECK (platform_role IN ('user', 'reviewer', 'admin')),
  suspended_at INTEGER,
  suspended_reason TEXT,
  suspended_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  -- Facts from the last Discord OAuth confirmation (identify + email scopes). Discord e-mail
  -- addresses and OAuth tokens are never stored. NULL means unknown, which the eligibility policy
  -- treats as "re-confirm with Discord" rather than as eligible.
  discord_account_created_at INTEGER,
  discord_email_verified INTEGER,
  discord_mfa_enabled INTEGER,
  discord_bot_or_system INTEGER,
  discord_verified_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_users_platform_role ON users(platform_role);
CREATE INDEX IF NOT EXISTS idx_users_suspended ON users(suspended_at);

-- One row per successful check of one chosen Discord server. Only that server is stored, never
-- the user's full server list.
CREATE TABLE IF NOT EXISTS discord_guild_verifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  discord_id TEXT NOT NULL,
  guild_id TEXT NOT NULL,
  guild_name TEXT NOT NULL DEFAULT '',
  permission_basis TEXT NOT NULL CHECK (permission_basis IN ('owner', 'administrator', 'manage_guild')),
  verified_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_guild_verifications_user
  ON discord_guild_verifications(user_id, verified_at DESC);

CREATE TABLE IF NOT EXISTS org_registration_requests (
  id TEXT PRIMARY KEY,
  applicant_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  proposed_slug TEXT NOT NULL,
  proposed_name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  contact_url TEXT NOT NULL DEFAULT '',
  applicant_notes TEXT NOT NULL DEFAULT '',
  -- Evidence submitted with the application, shown to the reviewer.
  activity_evidence TEXT NOT NULL DEFAULT '',
  representative_method TEXT CHECK (representative_method IN ('discord_guild', 'manual')),
  representative_guild_id TEXT,
  representative_guild_name TEXT,
  representative_basis TEXT,
  representative_verified_at INTEGER,
  representative_manual_evidence TEXT NOT NULL DEFAULT '',
  -- Snapshot of the applicant's eligibility when they applied (JSON), for the reviewer.
  applicant_eligibility_json TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  reviewer_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  review_feedback TEXT,
  approved_org_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  reviewed_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_org_reg_status ON org_registration_requests(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_org_reg_applicant ON org_registration_requests(applicant_user_id);

CREATE TABLE IF NOT EXISTS organizations (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  contact_url TEXT NOT NULL DEFAULT '',
  avatar_url TEXT,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  -- The organization's current representative verification, re-checked every six months.
  -- It is valid only for the owner who proved it (`representative_verified_user_id`); an ownership
  -- transfer clears it in the same transaction.
  representative_method TEXT CHECK (representative_method IN ('discord_guild', 'manual')),
  -- The reviewer-approved Discord server. It survives ownership transfers and manual re-checks:
  -- a fresh check of this same server by the current owner renews the verification automatically.
  representative_guild_id TEXT,
  representative_guild_name TEXT,
  representative_basis TEXT,
  representative_verified_at INTEGER,
  representative_verified_user_id TEXT,
  representative_reviewer_user_id TEXT,
  -- Set when an ownership transfer cleared the verification; cleared by the next verification.
  representative_owner_changed_at INTEGER,
  -- A re-check waiting for a reviewer: manual evidence, or a check of a server that is not (yet) the
  -- approved one. `representative_pending_user_id` is the owner who submitted it.
  representative_pending_method TEXT
    CHECK (representative_pending_method IN ('discord_guild', 'manual')),
  representative_pending_evidence TEXT,
  representative_pending_guild_id TEXT,
  representative_pending_guild_name TEXT,
  representative_pending_basis TEXT,
  representative_pending_checked_at INTEGER,
  representative_pending_user_id TEXT,
  representative_pending_at INTEGER,
  representative_review_feedback TEXT,
  suspended_at INTEGER,
  suspended_reason TEXT,
  suspended_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_organizations_suspended ON organizations(suspended_at);
CREATE INDEX IF NOT EXISTS idx_organizations_representative_pending
  ON organizations(representative_pending_at);

CREATE TABLE IF NOT EXISTS org_members (
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'editor')),
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (org_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_org_members_user ON org_members(user_id);

CREATE TABLE IF NOT EXISTS org_invites (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL CHECK (role IN ('admin', 'editor')),
  created_by_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  max_uses INTEGER NOT NULL DEFAULT 1,
  use_count INTEGER NOT NULL DEFAULT 0,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_org_invites_org ON org_invites(org_id, created_at DESC);

CREATE TABLE IF NOT EXISTS rulesets (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  name_json TEXT NOT NULL,
  description_json TEXT NOT NULL DEFAULT '""',
  latest_version_id TEXT,
  is_listed INTEGER NOT NULL DEFAULT 1,
  visibility_config_json TEXT NOT NULL,
  allow_data_download INTEGER NOT NULL DEFAULT 0,
  lifecycle_mode TEXT NOT NULL DEFAULT 'permanent'
    CHECK (lifecycle_mode IN ('permanent', 'event')),
  ends_at INTEGER,
  archived_at INTEGER,
  moderation_status TEXT NOT NULL DEFAULT 'active'
    CHECK (moderation_status IN ('active', 'unlisted', 'hidden')),
  moderation_reason TEXT,
  moderated_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  moderated_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (org_id, slug)
);

CREATE INDEX IF NOT EXISTS idx_rulesets_org ON rulesets(org_id);
CREATE INDEX IF NOT EXISTS idx_rulesets_moderation ON rulesets(moderation_status, is_listed, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_rulesets_lifecycle
  ON rulesets(moderation_status, is_listed, lifecycle_mode, archived_at, ends_at, updated_at DESC);

CREATE TABLE IF NOT EXISTS ruleset_versions (
  id TEXT PRIMARY KEY,
  ruleset_id TEXT NOT NULL REFERENCES rulesets(id) ON DELETE CASCADE,
  version_tag TEXT NOT NULL,
  version_number INTEGER NOT NULL,
  content_hash TEXT NOT NULL,
  -- JSON-encoded LocalizedText: either a plain Markdown string or a { locale: Markdown } map.
  changelog_json TEXT NOT NULL DEFAULT '""',
  source_bundle_r2_key TEXT NOT NULL,
  compiled_ir_r2_key TEXT NOT NULL,
  hotfix_json TEXT,
  published_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  published_via TEXT NOT NULL CHECK (published_via IN ('web_upload', 'hotfix', 'seed', 'github')),
  hidden_at INTEGER,
  hidden_reason TEXT,
  hidden_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (ruleset_id, version_tag),
  UNIQUE (ruleset_id, version_number)
);

CREATE INDEX IF NOT EXISTS idx_ruleset_versions_ruleset ON ruleset_versions(ruleset_id, version_number DESC);
CREATE INDEX IF NOT EXISTS idx_ruleset_versions_visible ON ruleset_versions(ruleset_id, hidden_at, version_number DESC);

CREATE TABLE IF NOT EXISTS ephemeral_rulesets (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name_json TEXT NOT NULL,
  description_json TEXT NOT NULL DEFAULT '""',
  revision INTEGER NOT NULL DEFAULT 1,
  content_hash TEXT NOT NULL,
  source_bundle_r2_key TEXT NOT NULL,
  compiled_ir_r2_key TEXT NOT NULL,
  visibility_config_json TEXT NOT NULL,
  allow_data_download INTEGER NOT NULL DEFAULT 0,
  ends_at INTEGER NOT NULL,
  purge_at INTEGER NOT NULL,
  archived_at INTEGER,
  moderation_status TEXT NOT NULL DEFAULT 'active' CHECK (moderation_status IN ('active', 'hidden')),
  moderation_reason TEXT,
  moderated_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  moderated_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ephemeral_owner ON ephemeral_rulesets(owner_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ephemeral_purge ON ephemeral_rulesets(purge_at);
CREATE INDEX IF NOT EXISTS idx_ephemeral_moderation ON ephemeral_rulesets(moderation_status, created_at DESC);

CREATE TABLE IF NOT EXISTS abuse_reports (
  id TEXT PRIMARY KEY,
  target_type TEXT NOT NULL CHECK (target_type IN ('ephemeral_ruleset', 'ruleset', 'organization')),
  target_id TEXT NOT NULL,
  target_label TEXT NOT NULL DEFAULT '',
  reporter_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  reporter_ip_hash TEXT NOT NULL,
  reason_category TEXT NOT NULL CHECK (reason_category IN ('spam', 'impersonation', 'inappropriate', 'other')),
  details TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'dismissed')),
  resolver_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  resolution_note TEXT,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_abuse_reports_status ON abuse_reports(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_abuse_reports_target ON abuse_reports(target_type, target_id);

CREATE TABLE IF NOT EXISTS rate_limits (
  bucket_key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  request_count INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);

-- GitHub App sync

-- What is known about installations of the GitHub App, from user grants and installation webhooks.
CREATE TABLE IF NOT EXISTS github_installations (
  installation_id INTEGER PRIMARY KEY,
  account_login TEXT NOT NULL DEFAULT '',
  account_id INTEGER,
  account_type TEXT NOT NULL DEFAULT '',
  suspended_at INTEGER,
  deleted_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Repositories that a user proved access to through GitHub (user-to-server OAuth), for one
-- organization, for a short time. The user's GitHub token is used once and never stored.
CREATE TABLE IF NOT EXISTS github_access_grants (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  github_user_id INTEGER NOT NULL,
  github_login TEXT NOT NULL,
  -- JSON array of { installationId, repositoryId, fullName, defaultBranch, private }.
  repositories_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_github_grants_user
  ON github_access_grants(user_id, org_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_github_grants_expiry ON github_access_grants(expires_at);

-- One GitHub source per ruleset. Soft-deleted (`deleted_at`) so that its sync history stays.
CREATE TABLE IF NOT EXISTS github_ruleset_links (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  -- The ruleset may not exist yet: its first sync creates it, like a first web upload.
  ruleset_slug TEXT NOT NULL,
  installation_id INTEGER NOT NULL,
  repository_id INTEGER NOT NULL,
  -- For display only; refreshed on every sync. The repository is identified by its ID.
  repository_full_name TEXT NOT NULL,
  branch TEXT NOT NULL,
  directory TEXT NOT NULL DEFAULT '',
  trigger_event TEXT NOT NULL CHECK (trigger_event IN ('push', 'release')),
  enabled INTEGER NOT NULL DEFAULT 1,
  paused_reason TEXT,
  paused_at INTEGER,
  -- The owner or manager accountable for automatic publications; re-checked before every sync.
  responsible_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  linked_github_login TEXT NOT NULL DEFAULT '',
  last_synced_sha TEXT,
  last_synced_tree_sha TEXT,
  last_synced_at INTEGER,
  last_version_id TEXT,
  last_release_tag TEXT,
  last_release_published_at INTEGER,
  last_checked_at INTEGER,
  last_error_code TEXT,
  last_error_message TEXT,
  -- A lease, so that one link is never synced by two consumers at once.
  lock_run_id TEXT,
  lock_expires_at INTEGER,
  created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_github_links_ruleset
  ON github_ruleset_links(org_id, ruleset_slug) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_github_links_repository
  ON github_ruleset_links(repository_id, installation_id);
CREATE INDEX IF NOT EXISTS idx_github_links_check
  ON github_ruleset_links(enabled, last_checked_at);

CREATE TABLE IF NOT EXISTS github_sync_runs (
  id TEXT PRIMARY KEY,
  link_id TEXT NOT NULL REFERENCES github_ruleset_links(id) ON DELETE CASCADE,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK (source IN ('push', 'release', 'manual', 'recovery')),
  delivery_id TEXT,
  -- The SHA named by the event; `commit_sha` is the SHA actually fetched (pinned when processed).
  event_sha TEXT,
  commit_sha TEXT,
  tree_sha TEXT,
  release_tag TEXT,
  release_published_at INTEGER,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'published', 'unchanged',
    'awaiting_approval', 'superseded', 'failed', 'rejected', 'cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  error_message TEXT,
  diagnostics_json TEXT,
  version_tag TEXT,
  version_id TEXT,
  -- The live version that the review and approval were computed against.
  base_version_id TEXT,
  approval_reasons_json TEXT,
  review_json TEXT,
  diff_json TEXT,
  staging_r2_key TEXT,
  commit_message TEXT,
  requested_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  decided_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  decided_at INTEGER,
  superseded_by_run_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  finished_at INTEGER
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_github_runs_delivery
  ON github_sync_runs(link_id, delivery_id) WHERE delivery_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_github_runs_link ON github_sync_runs(link_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_github_runs_status ON github_sync_runs(status, updated_at);

-- Webhook deliveries already accepted (GitHub may redeliver). Purged after a week by the cron.
CREATE TABLE IF NOT EXISTS github_webhook_deliveries (
  delivery_id TEXT PRIMARY KEY,
  event TEXT NOT NULL,
  received_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_github_deliveries_received ON github_webhook_deliveries(received_at);

-- Remote MCP drafts, OAuth and R2 cleanup
-- - `ruleset_drafts` holds one shared, persistent draft per organization ruleset (also for a ruleset
--   that has not been published yet). The files live in R2 as one zip per revision; D1 keeps the
--   revision for optimistic concurrency. A draft is never public and never becomes a version by
--   itself: an organizer publishes it through the usual web preview and review.
-- - `mcp_tokens` are per-user bearer tokens for `POST /api/mcp`, each bound to one ruleset draft of
--   one organization, with `read` or `edit` access. Only a SHA-256 hash is stored. They cannot
--   publish, change settings or reach any other route. A row is also the grant behind an OAuth
--   connection (`client_id` set, no `token_hash`): the client then holds short-lived access tokens and
--   rotating refresh tokens (`mcp_oauth_tokens`) instead of the token itself.
-- - `oauth_clients` and `oauth_authorization_codes` implement the OAuth 2.1 authorization server that
--   the MCP authorization specification asks for (dynamic client registration, PKCE, single-use codes).
-- - `r2_pending_deletions` lists R2 objects to delete. Triggers add a draft's zip when the draft row
--   goes away by any route (discard, or the cascade of an organization deletion) or moves to a new
--   revision, and the hourly cron deletes the objects. A revision being written is listed before it is
--   uploaded and taken off when the row that uses it is committed, so a failed or lost write is
--   cleaned up as well.

CREATE TABLE IF NOT EXISTS ruleset_drafts (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  -- A slug rather than a ruleset ID, so that a ruleset can be drafted before its first publication.
  ruleset_slug TEXT NOT NULL,
  revision INTEGER NOT NULL,
  content_hash TEXT NOT NULL,
  files_r2_key TEXT NOT NULL,
  -- The live version the draft started from (NULL for a new ruleset). When another version becomes
  -- live later, the draft is reported as based on an older version.
  base_version_id TEXT,
  created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_via TEXT NOT NULL CHECK (updated_via IN ('create', 'mcp', 'reset')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (org_id, ruleset_slug)
);

CREATE TABLE IF NOT EXISTS mcp_tokens (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  ruleset_slug TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  access TEXT NOT NULL CHECK (access IN ('read', 'edit')),
  -- The first characters of the token, so that people can tell their tokens apart.
  -- NULL for OAuth grants.
  token_prefix TEXT,
  token_hash TEXT UNIQUE,
  -- The OAuth client that the grant was given to; NULL for a token created on the Organizer page.
  client_id TEXT REFERENCES oauth_clients(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER,
  revoked_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  CHECK ((client_id IS NULL) = (token_hash IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS idx_mcp_tokens_org ON mcp_tokens (org_id, revoked_at);
CREATE INDEX IF NOT EXISTS idx_mcp_tokens_user ON mcp_tokens (user_id, revoked_at);
CREATE INDEX IF NOT EXISTS idx_mcp_tokens_client ON mcp_tokens (client_id) WHERE client_id IS NOT NULL;

-- OAuth clients. All are public clients: they prove themselves with PKCE, never with a secret.
-- `cimd`: the ID is the HTTPS URL of a Client ID Metadata Document, fetched and cached here.
-- `dcr`: registered by the client itself (RFC 7591). Unused clients are removed by the cron.
CREATE TABLE IF NOT EXISTS oauth_clients (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('cimd', 'dcr')),
  client_name TEXT NOT NULL,
  client_uri TEXT,
  redirect_uris_json TEXT NOT NULL,
  -- `cimd`: when the cached document must be fetched again.
  metadata_expires_at INTEGER,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);

-- Approved authorization requests, exchanged once for tokens within minutes.
CREATE TABLE IF NOT EXISTS oauth_authorization_codes (
  code_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  ruleset_slug TEXT NOT NULL,
  access TEXT NOT NULL CHECK (access IN ('read', 'edit')),
  grant_days INTEGER NOT NULL,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  resource TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  -- The grant the code was exchanged for, revoked if the code is presented again.
  grant_id TEXT,
  created_at INTEGER NOT NULL
);

-- Tokens issued to OAuth clients; only hashes are stored. A refresh token is used once: the
-- exchange marks it used, and presenting it again revokes the whole grant.
CREATE TABLE IF NOT EXISTS mcp_oauth_tokens (
  token_hash TEXT PRIMARY KEY,
  grant_id TEXT NOT NULL REFERENCES mcp_tokens(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('access', 'refresh')),
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mcp_oauth_tokens_grant ON mcp_oauth_tokens (grant_id);
CREATE INDEX IF NOT EXISTS idx_mcp_oauth_tokens_expiry ON mcp_oauth_tokens (expires_at);

CREATE TABLE IF NOT EXISTS r2_pending_deletions (
  r2_key TEXT PRIMARY KEY,
  reason TEXT NOT NULL,
  -- Not deleted before this time (epoch ms): gives a write in progress time to commit.
  not_before INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_r2_pending_deletions_due ON r2_pending_deletions (not_before);

-- Fires for every deletion, including the cascade when an organization row is deleted.
CREATE TRIGGER IF NOT EXISTS ruleset_drafts_release_files AFTER DELETE ON ruleset_drafts
BEGIN
  INSERT INTO r2_pending_deletions (r2_key, reason, not_before, created_at)
  VALUES (OLD.files_r2_key, 'draft_deleted', 0, CAST(unixepoch('subsec') * 1000 AS INTEGER))
  ON CONFLICT (r2_key) DO UPDATE SET not_before = 0, reason = excluded.reason;
END;

CREATE TRIGGER IF NOT EXISTS ruleset_drafts_release_old_revision AFTER UPDATE OF files_r2_key ON ruleset_drafts
WHEN OLD.files_r2_key <> NEW.files_r2_key
BEGIN
  INSERT INTO r2_pending_deletions (r2_key, reason, not_before, created_at)
  -- Kept for ten minutes, for requests still reading the revision they started with.
  VALUES (OLD.files_r2_key, 'draft_superseded', CAST(unixepoch('subsec') * 1000 AS INTEGER) + 600000,
    CAST(unixepoch('subsec') * 1000 AS INTEGER))
  ON CONFLICT (r2_key) DO UPDATE SET not_before = excluded.not_before, reason = excluded.reason;
END;
