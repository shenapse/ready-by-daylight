-- Projects keep a history of their versions, not only the ones that `projects` points to.
-- See docs/projects.md#1-versions and apps/api/src/snapshot-history.ts.
--
-- From here on, rows of `project_snapshots` that no pointer names are history. A Worker from before this
-- migration still deletes them: after going back to one, the next write to a project drops its history.

-- Every write raises the project's revision, so a revision names one version. Baselines taken from a
-- publication are no part of the history: they carry the revision the project had at the time.
-- This is also the order in which the history is listed and thinned out.
CREATE UNIQUE INDEX IF NOT EXISTS idx_project_snapshots_history
  ON project_snapshots(project_id, revision DESC) WHERE via <> 'baseline';

-- Whether a stored zip is still in use is asked with every write, and for every deletion that is due.
CREATE INDEX IF NOT EXISTS idx_project_snapshots_r2_key ON project_snapshots(source_r2_key);
