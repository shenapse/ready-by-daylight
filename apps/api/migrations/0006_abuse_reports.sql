-- Abuse reporting queue for temporary events and published rulesets.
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
