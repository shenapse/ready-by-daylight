-- Ready by Daylight — Remote MCP: persistent drafts, draft-only access and OAuth (0003_remote_mcp_drafts.sql)
--
-- Adds tables and triggers and changes nothing that exists:
-- - `ruleset_drafts` holds one shared, persistent draft per organization ruleset (also for a ruleset
--   that has not been published yet). The files live in R2 as one zip per revision; D1 keeps the
--   revision for optimistic concurrency. A draft is never public and never becomes a version by
--   itself: an organizer publishes it through the usual web preview and review.
-- - `mcp_tokens` are per-user bearer tokens for `POST /api/mcp`, each bound to one ruleset draft of
--   one organization, with `read` or `edit` access. Only a SHA-256 hash is stored. They cannot
--   publish, change settings or reach any other route. A row is also the grant behind an OAuth
--   connection (`client_id` set, no `token_hash`): the client then holds short-lived access tokens and
--   rotating refresh tokens (`mcp_oauth_tokens`) instead of the token itself.
-- - `oauth_clients` and `oauth_authorization_codes` implement the OAuth 2.1 authorization server that
--   the MCP authorization specification asks for (dynamic client registration, PKCE, single-use codes).
-- - `r2_pending_deletions` lists R2 objects to delete. Triggers add a draft's zip when the draft row
--   goes away by any route (discard, or the cascade of an organization deletion) or moves to a new
--   revision, and the hourly cron deletes the objects. A revision being written is listed before it is
--   uploaded and taken off when the row that uses it is committed, so a failed or lost write is
--   cleaned up as well.
PRAGMA defer_foreign_keys = ON;

CREATE TABLE ruleset_drafts (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  -- A slug rather than a ruleset ID, so that a ruleset can be drafted before its first publication.
  ruleset_slug TEXT NOT NULL,
  revision INTEGER NOT NULL,
  content_hash TEXT NOT NULL,
  files_r2_key TEXT NOT NULL,
  -- The live version the draft started from (NULL for a new ruleset). When another version becomes
  -- live later, the draft is reported as based on an older version.
  base_version_id TEXT,
  created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_via TEXT NOT NULL CHECK (updated_via IN ('create', 'mcp', 'reset')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (org_id, ruleset_slug)
);

CREATE TABLE mcp_tokens (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  ruleset_slug TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  access TEXT NOT NULL CHECK (access IN ('read', 'edit')),
  -- The first characters of the token, so that people can tell their tokens apart.
  -- NULL for OAuth grants.
  token_prefix TEXT,
  token_hash TEXT UNIQUE,
  -- The OAuth client that the grant was given to; NULL for a token created on the Organizer page.
  client_id TEXT REFERENCES oauth_clients(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER,
  revoked_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  CHECK ((client_id IS NULL) = (token_hash IS NOT NULL))
);

CREATE INDEX idx_mcp_tokens_org ON mcp_tokens (org_id, revoked_at);
CREATE INDEX idx_mcp_tokens_user ON mcp_tokens (user_id, revoked_at);
CREATE INDEX idx_mcp_tokens_client ON mcp_tokens (client_id) WHERE client_id IS NOT NULL;

-- OAuth clients. All are public clients: they prove themselves with PKCE, never with a secret.
-- `cimd`: the ID is the HTTPS URL of a Client ID Metadata Document, fetched and cached here.
-- `dcr`: registered by the client itself (RFC 7591). Unused clients are removed by the cron.
CREATE TABLE oauth_clients (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('cimd', 'dcr')),
  client_name TEXT NOT NULL,
  client_uri TEXT,
  redirect_uris_json TEXT NOT NULL,
  -- `cimd`: when the cached document must be fetched again.
  metadata_expires_at INTEGER,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);

-- Approved authorization requests, exchanged once for tokens within minutes.
CREATE TABLE oauth_authorization_codes (
  code_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  ruleset_slug TEXT NOT NULL,
  access TEXT NOT NULL CHECK (access IN ('read', 'edit')),
  grant_days INTEGER NOT NULL,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  resource TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  -- The grant the code was exchanged for, revoked if the code is presented again.
  grant_id TEXT,
  created_at INTEGER NOT NULL
);

-- Tokens issued to OAuth clients; only hashes are stored. A refresh token is used once: the
-- exchange marks it used, and presenting it again revokes the whole grant.
CREATE TABLE mcp_oauth_tokens (
  token_hash TEXT PRIMARY KEY,
  grant_id TEXT NOT NULL REFERENCES mcp_tokens(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('access', 'refresh')),
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX idx_mcp_oauth_tokens_grant ON mcp_oauth_tokens (grant_id);
CREATE INDEX idx_mcp_oauth_tokens_expiry ON mcp_oauth_tokens (expires_at);

CREATE TABLE r2_pending_deletions (
  r2_key TEXT PRIMARY KEY,
  reason TEXT NOT NULL,
  -- Not deleted before this time (epoch ms): gives a write in progress time to commit.
  not_before INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX idx_r2_pending_deletions_due ON r2_pending_deletions (not_before);

-- Fires for every deletion, including the cascade when an organization row is deleted.
CREATE TRIGGER ruleset_drafts_release_files AFTER DELETE ON ruleset_drafts
BEGIN
  INSERT INTO r2_pending_deletions (r2_key, reason, not_before, created_at)
  VALUES (OLD.files_r2_key, 'draft_deleted', 0, CAST(unixepoch('subsec') * 1000 AS INTEGER))
  ON CONFLICT (r2_key) DO UPDATE SET not_before = 0, reason = excluded.reason;
END;

CREATE TRIGGER ruleset_drafts_release_old_revision AFTER UPDATE OF files_r2_key ON ruleset_drafts
WHEN OLD.files_r2_key <> NEW.files_r2_key
BEGIN
  INSERT INTO r2_pending_deletions (r2_key, reason, not_before, created_at)
  -- Kept for ten minutes, for requests still reading the revision they started with.
  VALUES (OLD.files_r2_key, 'draft_superseded', CAST(unixepoch('subsec') * 1000 AS INTEGER) + 600000,
    CAST(unixepoch('subsec') * 1000 AS INTEGER))
  ON CONFLICT (r2_key) DO UPDATE SET not_before = excluded.not_before, reason = excluded.reason;
END;
