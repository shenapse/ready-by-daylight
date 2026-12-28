-- Build Gallery: snapshots of watched builds that anyone with the link can see. See docs/build-watch.md.
--
-- - A watchlist has at most one gallery, whose address (`public_id`) never changes.
-- - A sheet is a copy. Editing or syncing its build changes nothing here until a manager publishes again,
--   but deleting the build, in whatever way, deletes the sheet (the foreign key).
-- - `build_json` may hold player names that `settings_json` does not show. Only `publicGallery` in
--   src/gallery.ts decides what leaves the server.

CREATE TABLE IF NOT EXISTS watch_galleries (
  watchlist_id TEXT PRIMARY KEY REFERENCES watchlists(id) ON DELETE CASCADE,
  -- In the address, and the only thing that protects it: random, 128 bits.
  public_id TEXT NOT NULL UNIQUE,
  is_published INTEGER NOT NULL DEFAULT 1,
  -- Profile and display settings (`GallerySettings`).
  settings_json TEXT NOT NULL,
  -- Increases with every publication and withdrawal; managers compare it before they write.
  revision INTEGER NOT NULL DEFAULT 1,
  -- Identifies the last write, so that the statements of one that lost a race do nothing.
  write_id TEXT NOT NULL,
  -- Sheets that left the published gallery since its last publication because their builds were deleted.
  ended_sheets INTEGER NOT NULL DEFAULT 0,
  moderation_status TEXT NOT NULL DEFAULT 'active' CHECK (moderation_status IN ('active', 'hidden')),
  moderation_reason TEXT,
  moderated_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  moderated_at INTEGER,
  published_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS watch_gallery_sheets (
  watchlist_id TEXT NOT NULL REFERENCES watch_galleries(watchlist_id) ON DELETE CASCADE,
  build_id TEXT NOT NULL REFERENCES watchlist_builds(id) ON DELETE CASCADE,
  -- In links to one sheet. The build's own ID stays private.
  public_id TEXT NOT NULL UNIQUE,
  position INTEGER NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  build_json TEXT NOT NULL,
  -- The revision of the build that was copied.
  source_revision INTEGER NOT NULL,
  -- Changes with every write, so that a check of a replaced copy is not stored for its successor.
  snapshot_id TEXT NOT NULL,
  last_status TEXT NOT NULL CHECK (last_status IN ('valid', 'invalid')),
  last_violation_count INTEGER NOT NULL DEFAULT 0,
  last_violations_json TEXT,
  last_violations_hash TEXT,
  last_checked_version_key TEXT NOT NULL,
  last_checked_at INTEGER NOT NULL,
  published_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (watchlist_id, build_id)
);

CREATE INDEX IF NOT EXISTS idx_watch_gallery_sheets_build ON watch_gallery_sheets(build_id);

-- Galleries can be reported. SQLite cannot change a CHECK constraint, so the table is copied.
CREATE TABLE abuse_reports_new (
  id TEXT PRIMARY KEY,
  target_type TEXT NOT NULL
    CHECK (target_type IN ('ephemeral_ruleset', 'ruleset', 'organization', 'build_gallery')),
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

INSERT INTO abuse_reports_new (id, target_type, target_id, target_label, reporter_user_id, reporter_ip_hash,
  reason_category, details, status, resolver_user_id, resolution_note, created_at, resolved_at)
SELECT id, target_type, target_id, target_label, reporter_user_id, reporter_ip_hash,
  reason_category, details, status, resolver_user_id, resolution_note, created_at, resolved_at
FROM abuse_reports;

DROP TABLE abuse_reports;
ALTER TABLE abuse_reports_new RENAME TO abuse_reports;

CREATE INDEX IF NOT EXISTS idx_abuse_reports_status ON abuse_reports(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_abuse_reports_target ON abuse_reports(target_type, target_id);

-- Webhooks also tell when deleted builds take their sheets along: another CHECK constraint, another copy.
CREATE TABLE watchlist_deliveries_new (
  id TEXT PRIMARY KEY,
  watchlist_id TEXT NOT NULL REFERENCES watchlists(id) ON DELETE CASCADE,
  webhook_id TEXT REFERENCES watchlist_webhooks(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL
    CHECK (event_type IN ('build_regression', 'build_resolved', 'ruleset_updated', 'team_fix',
      'gallery_sheets_removed', 'test')),
  version_key TEXT,
  status TEXT NOT NULL CHECK (status IN ('sent', 'failed')),
  http_status INTEGER,
  error_message TEXT,
  created_at INTEGER NOT NULL
);

-- In their order, which decides between deliveries of the same millisecond.
INSERT INTO watchlist_deliveries_new (id, watchlist_id, webhook_id, event_type, version_key, status,
  http_status, error_message, created_at)
SELECT id, watchlist_id, webhook_id, event_type, version_key, status, http_status, error_message, created_at
FROM watchlist_deliveries ORDER BY rowid;

DROP TABLE watchlist_deliveries;
ALTER TABLE watchlist_deliveries_new RENAME TO watchlist_deliveries;

CREATE INDEX IF NOT EXISTS idx_watchlist_deliveries_list
  ON watchlist_deliveries(watchlist_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_watchlist_deliveries_webhook ON watchlist_deliveries(webhook_id);
