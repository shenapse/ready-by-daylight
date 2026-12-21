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
  published_via TEXT NOT NULL CHECK (published_via IN ('web_upload', 'hotfix', 'api_key', 'seed')),
  hidden_at INTEGER,
  hidden_reason TEXT,
  hidden_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (ruleset_id, version_tag),
  UNIQUE (ruleset_id, version_number)
);

CREATE INDEX IF NOT EXISTS idx_ruleset_versions_ruleset ON ruleset_versions(ruleset_id, version_number DESC);
CREATE INDEX IF NOT EXISTS idx_ruleset_versions_visible ON ruleset_versions(ruleset_id, hidden_at, version_number DESC);

CREATE TABLE IF NOT EXISTS org_api_keys (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  ruleset_id TEXT REFERENCES rulesets(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  created_by_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  min_interval_seconds INTEGER NOT NULL DEFAULT 300,
  last_used_at INTEGER,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_org_api_keys_org ON org_api_keys(org_id, created_at DESC);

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
