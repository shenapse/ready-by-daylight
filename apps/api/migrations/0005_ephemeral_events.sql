-- User-level suspension and unreviewed temporary (ephemeral) event rulesets.
ALTER TABLE users ADD COLUMN suspended_at INTEGER;
ALTER TABLE users ADD COLUMN suspended_reason TEXT;
ALTER TABLE users ADD COLUMN suspended_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_users_suspended ON users(suspended_at);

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
