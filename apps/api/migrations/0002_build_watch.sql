-- Build Watch: private watchlists of builds that are checked again whenever their ruleset or
-- temporary event changes, with notifications to webhooks. See docs/build-watch.md.
--
-- - A watchlist belongs to exactly one owner: a person (who may invite teammates as editors) or an
--   organization (whose member roles apply).
-- - Builds are only ever checked against the public projection of the live version, and rule provenance
--   is not stored, so nothing here holds an organizer's private data.
-- - Webhook URLs and signing secrets are encrypted (AES-GCM, key derived from SESSION_SECRET). Invite
--   and API tokens are stored as SHA-256 hashes.

CREATE TABLE IF NOT EXISTS watchlists (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  org_id TEXT REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  target_type TEXT NOT NULL CHECK (target_type IN ('ruleset', 'ephemeral_ruleset')),
  -- The target. It becomes NULL when the target is deleted; the watchlist and its builds stay.
  ruleset_id TEXT REFERENCES rulesets(id) ON DELETE SET NULL,
  ephemeral_ruleset_id TEXT REFERENCES ephemeral_rulesets(id) ON DELETE SET NULL,
  -- The target's public name (LocalizedText JSON) when it was last checked.
  target_name_json TEXT NOT NULL DEFAULT '""',
  -- `regression`: builds that became invalid or got other violations. `all_changes`: also builds that
  -- became valid again. `ruleset_updates`: every new version, even without builds.
  notify_mode TEXT NOT NULL DEFAULT 'regression'
    CHECK (notify_mode IN ('regression', 'all_changes', 'ruleset_updates')),
  notify_on_team_fix INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'target_unavailable')),
  status_reason TEXT,
  -- A ruleset version's ID, or `<event ID>:rev-<revision>`.
  last_evaluated_version_key TEXT,
  last_evaluated_at INTEGER,
  -- Identifies the last evaluation, so that of two running at once only one commits and notifies.
  last_evaluation_id TEXT,
  created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK ((owner_user_id IS NULL) <> (org_id IS NULL)),
  CHECK (CASE target_type WHEN 'ruleset' THEN ephemeral_ruleset_id IS NULL ELSE ruleset_id IS NULL END)
);

CREATE INDEX IF NOT EXISTS idx_watchlists_owner ON watchlists(owner_user_id) WHERE owner_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_watchlists_org ON watchlists(org_id) WHERE org_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_watchlists_ruleset ON watchlists(ruleset_id) WHERE ruleset_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_watchlists_ephemeral
  ON watchlists(ephemeral_ruleset_id) WHERE ephemeral_ruleset_id IS NOT NULL;

-- Teammates of a personal watchlist. The owner is not listed.
CREATE TABLE IF NOT EXISTS watchlist_members (
  watchlist_id TEXT NOT NULL REFERENCES watchlists(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'editor' CHECK (role IN ('editor')),
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (watchlist_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_watchlist_members_user ON watchlist_members(user_id);

CREATE TABLE IF NOT EXISTS watchlist_invites (
  id TEXT PRIMARY KEY,
  watchlist_id TEXT NOT NULL REFERENCES watchlists(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_by_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  max_uses INTEGER NOT NULL DEFAULT 1,
  use_count INTEGER NOT NULL DEFAULT 0,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_watchlist_invites_list ON watchlist_invites(watchlist_id, created_at DESC);

CREATE TABLE IF NOT EXISTS watchlist_builds (
  id TEXT PRIMARY KEY,
  watchlist_id TEXT NOT NULL REFERENCES watchlists(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  build_json TEXT NOT NULL,
  -- The build's ID in an external service; the sync API manages only builds that have one.
  external_id TEXT,
  external_url TEXT,
  note TEXT,
  -- Increases with every edit; editors compare it before they write.
  revision INTEGER NOT NULL DEFAULT 1,
  -- The result of the last check, which the next one is compared with.
  last_status TEXT NOT NULL DEFAULT 'unchecked' CHECK (last_status IN ('valid', 'invalid', 'unchecked')),
  last_violation_count INTEGER NOT NULL DEFAULT 0,
  last_violations_json TEXT,
  last_violations_hash TEXT,
  last_checked_version_key TEXT,
  last_checked_at INTEGER,
  created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  -- The API token's name, for changes by the sync API.
  updated_by_label TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_watchlist_builds_list ON watchlist_builds(watchlist_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_watchlist_builds_external
  ON watchlist_builds(watchlist_id, external_id) WHERE external_id IS NOT NULL;

-- `build_id` is not a foreign key: the history outlives its build.
CREATE TABLE IF NOT EXISTS watchlist_build_history (
  id TEXT PRIMARY KEY,
  watchlist_id TEXT NOT NULL REFERENCES watchlists(id) ON DELETE CASCADE,
  build_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('created', 'updated', 'deleted')),
  title TEXT NOT NULL,
  build_json TEXT NOT NULL,
  actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  actor_label TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_watchlist_history_build
  ON watchlist_build_history(watchlist_id, build_id, revision DESC);
CREATE INDEX IF NOT EXISTS idx_watchlist_history_created
  ON watchlist_build_history(watchlist_id, created_at DESC);

CREATE TABLE IF NOT EXISTS watchlist_webhooks (
  id TEXT PRIMARY KEY,
  watchlist_id TEXT NOT NULL REFERENCES watchlists(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('discord', 'generic')),
  label TEXT NOT NULL,
  url_encrypted TEXT NOT NULL,
  url_masked TEXT NOT NULL,
  -- The HMAC-SHA256 signing secret of a `generic` webhook.
  secret_encrypted TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  -- Set after repeated failures; a person has to resume it.
  paused_at INTEGER,
  paused_reason TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  last_delivered_at INTEGER,
  last_status_code INTEGER,
  last_error TEXT,
  created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK ((kind = 'generic') = (secret_encrypted IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS idx_watchlist_webhooks_list ON watchlist_webhooks(watchlist_id);

-- Bearer tokens for `/api/watch/v1`, each bound to one watchlist.
CREATE TABLE IF NOT EXISTS watchlist_tokens (
  id TEXT PRIMARY KEY,
  watchlist_id TEXT NOT NULL REFERENCES watchlists(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  access TEXT NOT NULL CHECK (access IN ('read', 'sync')),
  token_prefix TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  -- The person accountable for it: the token works only while they may manage the watchlist.
  created_by_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_watchlist_tokens_list ON watchlist_tokens(watchlist_id, revoked_at);
CREATE INDEX IF NOT EXISTS idx_watchlist_tokens_user ON watchlist_tokens(created_by_user_id);

-- The most recent webhook deliveries of each watchlist; older ones are trimmed on write.
CREATE TABLE IF NOT EXISTS watchlist_deliveries (
  id TEXT PRIMARY KEY,
  watchlist_id TEXT NOT NULL REFERENCES watchlists(id) ON DELETE CASCADE,
  webhook_id TEXT REFERENCES watchlist_webhooks(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL
    CHECK (event_type IN ('build_regression', 'build_resolved', 'ruleset_updated', 'team_fix', 'test')),
  version_key TEXT,
  status TEXT NOT NULL CHECK (status IN ('sent', 'failed')),
  http_status INTEGER,
  error_message TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_watchlist_deliveries_list
  ON watchlist_deliveries(watchlist_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_watchlist_deliveries_webhook ON watchlist_deliveries(webhook_id);

-- Fire for every deletion, including the hourly purge of events and the cascade of an organization or
-- account deletion.
CREATE TRIGGER IF NOT EXISTS rulesets_release_watchlists BEFORE DELETE ON rulesets
BEGIN
  UPDATE watchlists SET status = 'target_unavailable', status_reason = 'target_deleted'
  WHERE ruleset_id = OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS ephemeral_rulesets_release_watchlists BEFORE DELETE ON ephemeral_rulesets
BEGIN
  UPDATE watchlists SET status = 'target_unavailable', status_reason = 'target_deleted'
  WHERE ephemeral_ruleset_id = OLD.id;
END;
