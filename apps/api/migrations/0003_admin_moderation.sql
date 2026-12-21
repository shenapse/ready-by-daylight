-- Platform admin moderation controls for organizations, rulesets, and versions.
ALTER TABLE organizations ADD COLUMN suspended_at INTEGER;
ALTER TABLE organizations ADD COLUMN suspended_reason TEXT;
ALTER TABLE organizations ADD COLUMN suspended_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE rulesets ADD COLUMN moderation_status TEXT NOT NULL DEFAULT 'active'
  CHECK (moderation_status IN ('active', 'unlisted', 'hidden'));
ALTER TABLE rulesets ADD COLUMN moderation_reason TEXT;
ALTER TABLE rulesets ADD COLUMN moderated_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE rulesets ADD COLUMN moderated_at INTEGER;

ALTER TABLE ruleset_versions ADD COLUMN hidden_at INTEGER;
ALTER TABLE ruleset_versions ADD COLUMN hidden_reason TEXT;
ALTER TABLE ruleset_versions ADD COLUMN hidden_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_organizations_suspended ON organizations(suspended_at);
CREATE INDEX IF NOT EXISTS idx_rulesets_moderation ON rulesets(moderation_status, is_listed, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_ruleset_versions_visible ON ruleset_versions(ruleset_id, hidden_at, version_number DESC);
