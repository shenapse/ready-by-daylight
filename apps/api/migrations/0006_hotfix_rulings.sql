-- 1 when everything in the version's Hot fix waits for a killer to return: players are not told about it.
ALTER TABLE ruleset_versions ADD COLUMN hotfix_dormant INTEGER NOT NULL DEFAULT 0;

-- The history of one Hot fix is read from the audit entries of its event: see hotfixes.ts.
CREATE INDEX IF NOT EXISTS idx_audit_logs_target ON audit_logs(target_type, target_id, created_at DESC);

-- What a waiting approval is about, without the reasons of Hot fix rulings. NULL on runs from before: those
-- whose review assumed that a live Hot fix would go are reviewed again once.
ALTER TABLE github_sync_runs ADD COLUMN review_fingerprint TEXT;
