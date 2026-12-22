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
  -- SHA-256 of the source ZIP alone (`content_hash` also covers the hotfix), to compare with projects.
  source_hash TEXT NOT NULL,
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

-- Projects
-- - A project holds the working source of one ruleset, separately from anything published. It belongs
--   to exactly one owner: a person (who publishes temporary events from it) or an organization (whose
--   project `slug` publishes the ruleset with the same slug).
-- - `project_snapshots` are immutable versions of the files, one R2 zip each. The project points to
--   the ones it needs: the latest source (which may have errors), the latest one that compiles, the
--   one before that, and an optional baseline to compare with. Others are deleted.
-- - `management` decides who may write the source: people (web upload, MCP) or GitHub. Switching is
--   always explicit and raises `management_epoch`, which every write checks, so that nothing that
--   started under the previous mode can still commit.
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  org_id TEXT REFERENCES organizations(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  management TEXT NOT NULL DEFAULT 'rbd' CHECK (management IN ('rbd', 'github')),
  management_epoch INTEGER NOT NULL DEFAULT 1,
  -- Increases with every change of the source; writers compare it before they commit.
  revision INTEGER NOT NULL DEFAULT 1,
  source_snapshot_id TEXT NOT NULL,
  good_snapshot_id TEXT,
  previous_good_snapshot_id TEXT,
  baseline_snapshot_id TEXT,
  -- Organization projects: the live version the source started from or was last published as.
  base_version_id TEXT,
  -- The last use by a person (automatic syncs do not count). Personal projects become inactive 180
  -- days after it and are deleted 30 days later.
  last_used_at INTEGER NOT NULL,
  created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK ((owner_user_id IS NULL) <> (org_id IS NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_owner_slug
  ON projects(owner_user_id, slug) WHERE owner_user_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_org_slug
  ON projects(org_id, slug) WHERE org_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_projects_last_used
  ON projects(last_used_at) WHERE owner_user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS project_snapshots (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  -- The project revision that stored it.
  revision INTEGER NOT NULL,
  content_hash TEXT NOT NULL,
  source_r2_key TEXT NOT NULL,
  -- Whether it compiles, and the first errors when it does not.
  valid INTEGER NOT NULL,
  error_count INTEGER NOT NULL DEFAULT 0,
  warning_count INTEGER NOT NULL DEFAULT 0,
  file_count INTEGER NOT NULL DEFAULT 0,
  diagnostics_json TEXT NOT NULL DEFAULT '[]',
  via TEXT NOT NULL CHECK (via IN ('create', 'upload', 'mcp', 'github', 'restore', 'copy', 'publish', 'baseline')),
  -- What a baseline was taken from, or the GitHub commit.
  label TEXT,
  created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_project_snapshots_project ON project_snapshots(project_id);

-- The one preview link of a project: read-only, for seven days, never renewed. Only a hash of the
-- token is stored; issuing another link replaces the row and ends the previous one.
CREATE TABLE IF NOT EXISTS project_share_links (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_by_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS ephemeral_rulesets (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name_json TEXT NOT NULL,
  description_json TEXT NOT NULL DEFAULT '""',
  -- The project the event was last published from. The event keeps its own files, so changing or
  -- deleting the project never changes the event; NULL for a direct upload or a deleted project.
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  project_revision INTEGER,
  -- Increases with every public change: formal updates and hotfixes.
  revision INTEGER NOT NULL DEFAULT 1,
  content_hash TEXT NOT NULL,
  -- SHA-256 of the source ZIP alone, without the hotfix.
  source_hash TEXT NOT NULL,
  -- An emergency overlay (HotfixOverlay) on the published files; the source stays unchanged.
  hotfix_json TEXT,
  hotfix_at INTEGER,
  -- The last formal update (not the creation, not a hotfix); updates are at least five minutes apart.
  last_formal_update_at INTEGER,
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
CREATE INDEX IF NOT EXISTS idx_ephemeral_project ON ephemeral_rulesets(project_id);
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
-- project, for a short time. The user's GitHub token is used once and never stored.
CREATE TABLE IF NOT EXISTS github_access_grants (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  github_user_id INTEGER NOT NULL,
  github_login TEXT NOT NULL,
  -- JSON array of { installationId, repositoryId, fullName, defaultBranch, private }.
  repositories_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_github_grants_user
  ON github_access_grants(user_id, project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_github_grants_expiry ON github_access_grants(expires_at);

-- A repository state that was fetched, checked and shown to a person before they confirm the switch
-- to it. Its files are listed in `r2_pending_deletions` until the confirmation stores them.
CREATE TABLE IF NOT EXISTS github_link_candidates (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  installation_id INTEGER NOT NULL,
  repository_id INTEGER NOT NULL,
  repository_full_name TEXT NOT NULL,
  github_login TEXT NOT NULL DEFAULT '',
  branch TEXT NOT NULL,
  directory TEXT NOT NULL DEFAULT '',
  commit_sha TEXT NOT NULL,
  tree_sha TEXT NOT NULL,
  source_r2_key TEXT NOT NULL,
  -- The project state that the shown differences were computed against.
  project_revision INTEGER NOT NULL,
  management_epoch INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_github_candidates_project ON github_link_candidates(project_id);
CREATE INDEX IF NOT EXISTS idx_github_candidates_expiry ON github_link_candidates(expires_at);

-- One GitHub source per project. Soft-deleted (`deleted_at`) so that its sync history stays.
CREATE TABLE IF NOT EXISTS github_project_links (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  installation_id INTEGER NOT NULL,
  repository_id INTEGER NOT NULL,
  -- For display only; refreshed on every sync. The repository is identified by its ID.
  repository_full_name TEXT NOT NULL,
  branch TEXT NOT NULL,
  directory TEXT NOT NULL DEFAULT '',
  -- `push`: every push to the branch updates the draft. `manual`: only when somebody asks.
  sync_mode TEXT NOT NULL DEFAULT 'push' CHECK (sync_mode IN ('push', 'manual')),
  -- `manual`: a person publishes the draft. Organizations may choose automatic publication of every
  -- synced push, or of GitHub Releases (from the release's own commit, without touching the draft).
  publish_mode TEXT NOT NULL DEFAULT 'manual' CHECK (publish_mode IN ('manual', 'push', 'release')),
  enabled INTEGER NOT NULL DEFAULT 1,
  paused_reason TEXT,
  paused_at INTEGER,
  -- The person accountable for the syncs; their eligibility is re-checked before every sync.
  responsible_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  linked_github_login TEXT NOT NULL DEFAULT '',
  -- The branch state in the project's draft.
  last_synced_sha TEXT,
  last_synced_tree_sha TEXT,
  last_synced_at INTEGER,
  -- Set while the newest branch state cannot be used at all (e.g. no manifest): the draft then
  -- stays at an older commit, and publishing it by hand is refused.
  source_error_code TEXT,
  -- With `publish_mode = 'push'`: a manual sync put a commit into the draft that no automatic run has
  -- handled. A manual sync never publishes; the hourly recovery publishes it as its push would have.
  publish_pending INTEGER NOT NULL DEFAULT 0,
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

CREATE UNIQUE INDEX IF NOT EXISTS idx_github_links_project
  ON github_project_links(project_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_github_links_repository
  ON github_project_links(repository_id, installation_id);
CREATE INDEX IF NOT EXISTS idx_github_links_check
  ON github_project_links(enabled, last_checked_at);
CREATE INDEX IF NOT EXISTS idx_github_links_responsible
  ON github_project_links(responsible_user_id);

CREATE TABLE IF NOT EXISTS github_sync_runs (
  id TEXT PRIMARY KEY,
  link_id TEXT NOT NULL REFERENCES github_project_links(id) ON DELETE CASCADE,
  -- `draft` updates the project from the branch; `release` publishes one GitHub Release.
  purpose TEXT NOT NULL CHECK (purpose IN ('draft', 'release')),
  source TEXT NOT NULL CHECK (source IN ('push', 'release', 'manual', 'recovery')),
  delivery_id TEXT,
  -- The SHA named by the event; `commit_sha` is the SHA actually fetched (pinned when processed).
  event_sha TEXT,
  commit_sha TEXT,
  tree_sha TEXT,
  release_tag TEXT,
  release_published_at INTEGER,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'drafted', 'published', 'unchanged',
    'awaiting_approval', 'superseded', 'failed', 'rejected', 'cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  -- The last time a consumer started it, for the per-account limit.
  started_at INTEGER,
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

-- Remote MCP, OAuth and R2 cleanup
-- - `mcp_tokens` are per-user bearer tokens for `POST /api/mcp`, each bound to one project, with
--   `read` or `edit` access. Only a SHA-256 hash is stored. They cannot publish, change settings or
--   reach any other route. A row is also the grant behind an OAuth connection (`client_id` set, no
--   `token_hash`): the client then holds short-lived access tokens and rotating refresh tokens
--   (`mcp_oauth_tokens`) instead of the token itself.
-- - `oauth_clients` and `oauth_authorization_codes` implement the OAuth 2.1 authorization server that
--   the MCP authorization specification asks for (dynamic client registration, PKCE, single-use codes).
-- - `r2_pending_deletions` lists R2 objects to delete. Triggers add a snapshot's zip when its row goes
--   away by any route (superseded, project deleted, or the cascade of an organization or account
--   deletion), and the hourly cron deletes the objects. A zip being written is listed before it is
--   uploaded and taken off when the row that uses it is committed, so a failed or lost write is
--   cleaned up as well.

CREATE TABLE IF NOT EXISTS mcp_tokens (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  access TEXT NOT NULL CHECK (access IN ('read', 'edit')),
  -- The first characters of the token, so that people can tell their tokens apart.
  -- NULL for OAuth grants.
  token_prefix TEXT,
  token_hash TEXT UNIQUE,
  -- The OAuth client that the grant was given to; NULL for a token created on the website.
  client_id TEXT REFERENCES oauth_clients(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER,
  revoked_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  CHECK ((client_id IS NULL) = (token_hash IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS idx_mcp_tokens_project ON mcp_tokens (project_id, revoked_at);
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
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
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

-- Fires for every deletion, including the cascade when a project, organization or account is deleted.
-- A superseded snapshot is kept for ten minutes, for requests still reading it; when its project is
-- gone, nothing can read it any more.
CREATE TRIGGER IF NOT EXISTS project_snapshots_release_files AFTER DELETE ON project_snapshots
BEGIN
  INSERT INTO r2_pending_deletions (r2_key, reason, not_before, created_at)
  VALUES (OLD.source_r2_key, 'snapshot_deleted',
    CASE WHEN EXISTS (SELECT 1 FROM projects WHERE id = OLD.project_id)
      THEN CAST(unixepoch('subsec') * 1000 AS INTEGER) + 600000 ELSE 0 END,
    CAST(unixepoch('subsec') * 1000 AS INTEGER))
  ON CONFLICT (r2_key) DO UPDATE SET not_before = excluded.not_before, reason = excluded.reason;
END;

-- Files staged for an approval, when the run goes away with its project.
CREATE TRIGGER IF NOT EXISTS github_sync_runs_release_files AFTER DELETE ON github_sync_runs
WHEN OLD.staging_r2_key IS NOT NULL
BEGIN
  INSERT INTO r2_pending_deletions (r2_key, reason, not_before, created_at)
  VALUES (OLD.staging_r2_key, 'sync_run_deleted', 0, CAST(unixepoch('subsec') * 1000 AS INTEGER))
  ON CONFLICT (r2_key) DO UPDATE SET not_before = 0, reason = excluded.reason;
END;
