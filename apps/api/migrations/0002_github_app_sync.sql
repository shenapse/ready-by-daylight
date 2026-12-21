-- Ready by Daylight — GitHub App read-only sync replaces machine API keys (0002_github_app_sync.sql)
--
-- Safe to apply to a database that already holds data:
-- - `org_api_keys` rows are kept as history. Every key that is still active is revoked, and one audit
--   entry per organization records how many were retired. No code path reads the table any more.
-- - `ruleset_versions` is rebuilt only to allow `published_via = 'github'`. Every row and every value
--   is copied as is, including `'api_key'` versions; nothing references this table by foreign key.
-- - New tables hold the GitHub link per ruleset, sync history, webhook de-duplication and short-lived
--   repository access grants. No GitHub token is ever stored.
PRAGMA defer_foreign_keys = ON;

-- ---------------------------------------------------------------------------
-- 1. Retire machine API keys (history kept)
-- ---------------------------------------------------------------------------

INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, metadata_json, created_at)
SELECT lower(hex(randomblob(16))), NULL, 'org.api_keys.retire', 'organization', org_id,
       json_object('revokedCount', COUNT(*), 'reason', 'replaced_by_github_app_sync'),
       CAST(strftime('%s', 'now') AS INTEGER) * 1000
FROM org_api_keys
WHERE revoked_at IS NULL
GROUP BY org_id;

UPDATE org_api_keys
SET revoked_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE revoked_at IS NULL;

-- ---------------------------------------------------------------------------
-- 2. Allow 'github' as a publication path (rows copied unchanged)
-- ---------------------------------------------------------------------------

CREATE TABLE ruleset_versions_next (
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
  -- 'api_key' is no longer written; it stays valid for versions published before 0002.
  published_via TEXT NOT NULL
    CHECK (published_via IN ('web_upload', 'hotfix', 'api_key', 'seed', 'github')),
  hidden_at INTEGER,
  hidden_reason TEXT,
  hidden_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (ruleset_id, version_tag),
  UNIQUE (ruleset_id, version_number)
);

INSERT INTO ruleset_versions_next (id, ruleset_id, version_tag, version_number, content_hash,
  changelog_json, source_bundle_r2_key, compiled_ir_r2_key, hotfix_json, published_by_user_id,
  published_via, hidden_at, hidden_reason, hidden_by_user_id, created_at)
SELECT id, ruleset_id, version_tag, version_number, content_hash, changelog_json,
  source_bundle_r2_key, compiled_ir_r2_key, hotfix_json, published_by_user_id, published_via,
  hidden_at, hidden_reason, hidden_by_user_id, created_at
FROM ruleset_versions;

DROP TABLE ruleset_versions;
ALTER TABLE ruleset_versions_next RENAME TO ruleset_versions;

CREATE INDEX IF NOT EXISTS idx_ruleset_versions_ruleset ON ruleset_versions(ruleset_id, version_number DESC);
CREATE INDEX IF NOT EXISTS idx_ruleset_versions_visible ON ruleset_versions(ruleset_id, hidden_at, version_number DESC);

-- ---------------------------------------------------------------------------
-- 3. GitHub App sync
-- ---------------------------------------------------------------------------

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
