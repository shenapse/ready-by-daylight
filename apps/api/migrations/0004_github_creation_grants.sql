-- A project can start from a GitHub repository, so a grant can also exist before its project does.
-- See docs/github-app-sync.md.
--
-- - For an existing project: `project_id` is set.
-- - For new projects: `project_id` is NULL, and `org_id` names the organization that will own them, or is
--   NULL for personal projects. Creating a project does not use the grant up; it works until it expires.
--
-- SQLite cannot make a column nullable, so the table is copied. Only the newest grant per person and
-- project is kept, which is the only one that was ever read.
CREATE TABLE github_access_grants_new (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  org_id TEXT REFERENCES organizations(id) ON DELETE CASCADE,
  github_user_id INTEGER NOT NULL,
  github_login TEXT NOT NULL,
  -- JSON array of { installationId, repositoryId, fullName, defaultBranch, private }.
  repositories_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  -- A project already has its owner.
  CHECK (project_id IS NULL OR org_id IS NULL)
);

INSERT INTO github_access_grants_new (id, user_id, project_id, org_id, github_user_id, github_login,
  repositories_json, created_at, expires_at)
SELECT id, user_id, project_id, NULL, github_user_id, github_login, repositories_json, created_at, expires_at
FROM github_access_grants g
WHERE NOT EXISTS (
  SELECT 1 FROM github_access_grants newer
  WHERE newer.user_id = g.user_id AND newer.project_id = g.project_id
    AND (newer.created_at > g.created_at OR (newer.created_at = g.created_at AND newer.rowid > g.rowid))
);

DROP TABLE github_access_grants;
ALTER TABLE github_access_grants_new RENAME TO github_access_grants;

-- One grant per person and scope.
CREATE UNIQUE INDEX IF NOT EXISTS idx_github_grants_project
  ON github_access_grants(user_id, project_id) WHERE project_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_github_grants_new_org
  ON github_access_grants(user_id, org_id) WHERE org_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_github_grants_new_personal
  ON github_access_grants(user_id) WHERE project_id IS NULL AND org_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_github_grants_expiry ON github_access_grants(expires_at);
