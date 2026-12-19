-- Ready by Daylight — Cloudflare D1 Initial Schema (0001_initial.sql)
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  discord_id TEXT NOT NULL UNIQUE,
  discord_username TEXT NOT NULL,
  discord_display_name TEXT,
  discord_avatar TEXT,
  platform_role TEXT NOT NULL DEFAULT 'user' CHECK (platform_role IN ('user', 'reviewer', 'admin')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_users_platform_role ON users(platform_role);

CREATE TABLE IF NOT EXISTS org_registration_requests (
  id TEXT PRIMARY KEY,
  applicant_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  proposed_slug TEXT NOT NULL,
  proposed_name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  contact_url TEXT NOT NULL DEFAULT '',
  applicant_notes TEXT NOT NULL DEFAULT '',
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
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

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
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (org_id, slug)
);

CREATE INDEX IF NOT EXISTS idx_rulesets_org ON rulesets(org_id);
CREATE INDEX IF NOT EXISTS idx_rulesets_listed ON rulesets(is_listed, updated_at DESC);

CREATE TABLE IF NOT EXISTS ruleset_versions (
  id TEXT PRIMARY KEY,
  ruleset_id TEXT NOT NULL REFERENCES rulesets(id) ON DELETE CASCADE,
  version_tag TEXT NOT NULL,
  version_number INTEGER NOT NULL,
  content_hash TEXT NOT NULL,
  changelog_md TEXT NOT NULL DEFAULT '',
  source_bundle_r2_key TEXT NOT NULL,
  compiled_ir_r2_key TEXT NOT NULL,
  hotfix_json TEXT,
  published_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  published_via TEXT NOT NULL CHECK (published_via IN ('web_upload', 'hotfix', 'api_key', 'seed')),
  created_at INTEGER NOT NULL,
  UNIQUE (ruleset_id, version_tag),
  UNIQUE (ruleset_id, version_number)
);

CREATE INDEX IF NOT EXISTS idx_ruleset_versions_ruleset ON ruleset_versions(ruleset_id, version_number DESC);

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
