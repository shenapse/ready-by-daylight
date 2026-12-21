-- Ready by Daylight — Discord organizer eligibility (0002_discord_eligibility.sql)
--
-- Stores only verification facts and timestamps. Discord e-mail addresses, OAuth tokens and full
-- guild lists are never persisted. Existing rows start with NULL facts, which the eligibility
-- policy treats as "re-confirm with Discord" rather than as eligible.

-- Facts from the last Discord OAuth confirmation (identify + email scopes).
ALTER TABLE users ADD COLUMN discord_account_created_at INTEGER;
ALTER TABLE users ADD COLUMN discord_email_verified INTEGER;
ALTER TABLE users ADD COLUMN discord_mfa_enabled INTEGER;
ALTER TABLE users ADD COLUMN discord_bot_or_system INTEGER;
ALTER TABLE users ADD COLUMN discord_verified_at INTEGER;

-- One row per successful check of one chosen Discord server. Only that server is stored.
CREATE TABLE IF NOT EXISTS discord_guild_verifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  discord_id TEXT NOT NULL,
  guild_id TEXT NOT NULL,
  guild_name TEXT NOT NULL DEFAULT '',
  permission_basis TEXT NOT NULL CHECK (permission_basis IN ('owner', 'administrator', 'manage_guild')),
  verified_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_guild_verifications_user
  ON discord_guild_verifications(user_id, verified_at DESC);

-- Evidence submitted with an organization application, shown to the reviewer.
ALTER TABLE org_registration_requests ADD COLUMN activity_evidence TEXT NOT NULL DEFAULT '';
ALTER TABLE org_registration_requests ADD COLUMN representative_method TEXT
  CHECK (representative_method IN ('discord_guild', 'manual'));
ALTER TABLE org_registration_requests ADD COLUMN representative_guild_id TEXT;
ALTER TABLE org_registration_requests ADD COLUMN representative_guild_name TEXT;
ALTER TABLE org_registration_requests ADD COLUMN representative_basis TEXT;
ALTER TABLE org_registration_requests ADD COLUMN representative_verified_at INTEGER;
ALTER TABLE org_registration_requests ADD COLUMN representative_manual_evidence TEXT NOT NULL DEFAULT '';
-- Snapshot of the applicant's eligibility when they applied (JSON), for the reviewer.
ALTER TABLE org_registration_requests ADD COLUMN applicant_eligibility_json TEXT;

-- The organization's current representative verification, re-checked every six months.
-- It is valid only for the owner who proved it (`representative_verified_user_id`); an ownership
-- transfer clears it in the same transaction.
ALTER TABLE organizations ADD COLUMN representative_method TEXT
  CHECK (representative_method IN ('discord_guild', 'manual'));
-- The reviewer-approved Discord server. It survives ownership transfers and manual re-checks:
-- a fresh check of this same server by the current owner renews the verification automatically.
ALTER TABLE organizations ADD COLUMN representative_guild_id TEXT;
ALTER TABLE organizations ADD COLUMN representative_guild_name TEXT;
ALTER TABLE organizations ADD COLUMN representative_basis TEXT;
ALTER TABLE organizations ADD COLUMN representative_verified_at INTEGER;
ALTER TABLE organizations ADD COLUMN representative_verified_user_id TEXT;
ALTER TABLE organizations ADD COLUMN representative_reviewer_user_id TEXT;
-- Set when an ownership transfer cleared the verification; cleared by the next verification.
ALTER TABLE organizations ADD COLUMN representative_owner_changed_at INTEGER;
-- A re-check waiting for a reviewer: manual evidence, or a check of a server that is not (yet) the
-- approved one. `representative_pending_user_id` is the owner who submitted it.
ALTER TABLE organizations ADD COLUMN representative_pending_method TEXT
  CHECK (representative_pending_method IN ('discord_guild', 'manual'));
ALTER TABLE organizations ADD COLUMN representative_pending_evidence TEXT;
ALTER TABLE organizations ADD COLUMN representative_pending_guild_id TEXT;
ALTER TABLE organizations ADD COLUMN representative_pending_guild_name TEXT;
ALTER TABLE organizations ADD COLUMN representative_pending_basis TEXT;
ALTER TABLE organizations ADD COLUMN representative_pending_checked_at INTEGER;
ALTER TABLE organizations ADD COLUMN representative_pending_user_id TEXT;
ALTER TABLE organizations ADD COLUMN representative_pending_at INTEGER;
ALTER TABLE organizations ADD COLUMN representative_review_feedback TEXT;

CREATE INDEX IF NOT EXISTS idx_organizations_representative_pending
  ON organizations(representative_pending_at);
