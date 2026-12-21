-- Ruleset lifecycle mode (permanent vs event) and archival timestamps.
ALTER TABLE rulesets ADD COLUMN lifecycle_mode TEXT NOT NULL DEFAULT 'permanent'
  CHECK (lifecycle_mode IN ('permanent', 'event'));
ALTER TABLE rulesets ADD COLUMN ends_at INTEGER;
ALTER TABLE rulesets ADD COLUMN archived_at INTEGER;

CREATE INDEX IF NOT EXISTS idx_rulesets_lifecycle
  ON rulesets(moderation_status, is_listed, lifecycle_mode, archived_at, ends_at, updated_at DESC);
