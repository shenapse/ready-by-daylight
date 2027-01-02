import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';
import {
  type BalancingFileMap,
  type CompiledRuleset,
  compileProjectFiles,
  createEmptyWorkspace,
  hasSamePublicContent,
  normalizeFileMap,
  packBundleZip,
  rebaseWorkspace,
  SAFE_SLUG,
  unpackBundleZip,
  type VisibilityPolicy,
} from '@rbd/core';
import {
  changedPaths,
  type McpWorkspace,
  type MutationOutcome,
  SandboxError,
  type WorkspaceSnapshot,
} from '@rbd/mcp';
import { sha256Hex } from './crypto.js';
import { effectiveVisibility, type OnlyIf } from './db.js';
import { DAY_MS, requireEligible, requireOrgRepresentative, requireOrgWriteEligible } from './eligibility.js';
import { loadEphemeralCompiled, loadEphemeralSourceZip, readCurrentEvent } from './ephemeral.js';
import { ApiError, notFound } from './http.js';
import {
  findOrg,
  membershipRole,
  ORG_MANAGERS,
  requireActiveOrg,
  requireUser,
} from './middleware.js';
import {
  type BundleUpload,
  findPublished,
  findRuleset,
  latestVersion,
  latestVisibleVersion,
  loadCompiled,
  loadSourceZip,
  publishVersion,
  type PublishResult,
  requireSourceAccess,
} from './rulesets.js';
import { expiredHistory, type HistoryEntry, IN_HISTORY, maxHistory } from './snapshot-history.js';
import { deleteListedNow, keepIfCommitted, listForDeletion, PENDING_WRITE_GRACE_MS } from './storage-gc.js';
import { isStorageError } from './stored-reads.js';
import type {
  AppContext,
  EphemeralRulesetRow,
  OrgRole,
  OrgRow,
  ProjectRow,
  ServiceContext,
  SnapshotRow,
  SnapshotVia,
  UserRow,
  VersionRow,
} from './types.js';

/**
 * Projects: the working source of a ruleset, separate from everything published. A personal project
 * publishes temporary events; an organization's project publishes the ruleset with its slug.
 * Publishing always copies the files, so changing or deleting a project never changes what is public.
 *
 * Every write stores a new immutable snapshot and commits it with one conditional update: the
 * revision and the management epoch must still be the ones the writer read. A stale editor, an MCP
 * request that began before the project moved to GitHub, or a sync of a paused link writes nothing.
 */

const MIB = 1024 * 1024;
export const PROJECT_LIMITS = {
  personal: { maxProjects: 5, maxBytes: 2 * MIB },
  /** Projects of published rulesets do not count towards the limit. */
  org: { maxUnpublished: 10, maxBytes: 8 * MIB },
} as const;
/** Personal projects become inactive this long after their owner last used them. */
export const INACTIVE_AFTER_MS = 180 * DAY_MS;
/** Inactive projects are deleted after this much longer. */
export const INACTIVE_GRACE_MS = 30 * DAY_MS;
const LAST_USED_RESOLUTION_MS = 5 * 60_000;
const MAX_STORED_DIAGNOSTICS = 50;
/** Edits retried after losing a race with another edit of the same project. */
const MAX_EDIT_ATTEMPTS = 3;

export const maxProjectBytes = (project: Pick<ProjectRow, 'org_id'>): number =>
  project.org_id === null ? PROJECT_LIMITS.personal.maxBytes : PROJECT_LIMITS.org.maxBytes;

export const inactiveAt = (project: ProjectRow): number | null =>
  project.owner_user_id === null ? null : project.last_used_at + INACTIVE_AFTER_MS;

export const isInactive = (project: ProjectRow, now: number): boolean => {
  const at = inactiveAt(project);
  return at !== null && now >= at;
};

export function requireProjectSlug(slug: string): void {
  if (slug.length > 64 || !SAFE_SLUG.test(slug)) {
    throw new ApiError(400, 'invalid_slug', 'Use lowercase words joined by "-" as the slug');
  }
}

// ---------------------------------------------------------------------------
// Access
// ---------------------------------------------------------------------------

export interface ProjectOwnerAccess {
  user: UserRow;
  /** Set for organization projects. */
  org: OrgRow | null;
  role: OrgRole | null;
}

export interface ProjectAccess extends ProjectOwnerAccess {
  project: ProjectRow;
  /**
   * Invited to edit this one project, without owning it or belonging to its organization. `role` is then
   * `'editor'`, in a personal project too, so that no check takes them for its owner.
   */
  isGuest?: boolean;
  /** For invited editors of a personal project: its owner's account is suspended, so they only read. */
  ownerSuspended?: boolean;
}

/** The owner of a personal project, and an organization's owner and managers. */
export const managesProject = ({ role, isGuest }: Pick<ProjectAccess, 'role' | 'isGuest'>): boolean =>
  !isGuest && (role === null || ORG_MANAGERS.includes(role));

/** Says that the account is suspended, never why. */
export const projectOwnerSuspended = () =>
  new ApiError(403, 'project_owner_suspended', "The account of this project's owner is suspended, so the project is read-only");

/** Refuses invited editors what is not about the project's content. */
export function requireNoGuest({ isGuest }: Pick<ProjectAccess, 'isGuest'>): void {
  if (isGuest) {
    throw new ApiError(403, 'project_editor_only', 'Invited editors can only edit the files of this project');
  }
}

export const findProject = (db: D1Database, id: string): Promise<ProjectRow | null> =>
  db.prepare('SELECT * FROM projects WHERE id = ?').bind(id).first<ProjectRow>();

export const findOrgProject = (db: D1Database, orgId: string, slug: string): Promise<ProjectRow | null> =>
  db.prepare('SELECT * FROM projects WHERE org_id = ? AND slug = ?').bind(orgId, slug).first<ProjectRow>();

/** What `user` may reach: their own projects, those of their organizations and those they were invited to. `null` otherwise. */
export async function projectAccess(
  c: ServiceContext,
  project: ProjectRow | null,
  user: UserRow,
): Promise<ProjectAccess | null> {
  if (!project) return null;
  const db = c.env.DB;
  const isInvited = async () =>
    (await db
      .prepare('SELECT 1 FROM project_members WHERE project_id = ? AND user_id = ?')
      .bind(project.id, user.id)
      .first()) !== null;
  if (project.org_id === null) {
    if (project.owner_user_id === user.id) return { project, user, org: null, role: null };
    if (!(await isInvited())) return null;
    const ownerSuspended =
      (await db
        .prepare('SELECT 1 FROM users WHERE id = ? AND suspended_at IS NOT NULL')
        .bind(project.owner_user_id)
        .first()) !== null;
    return { project, user, org: null, role: 'editor', isGuest: true, ownerSuspended };
  }
  const [org, role] = await Promise.all([
    db.prepare('SELECT * FROM organizations WHERE id = ?').bind(project.org_id).first<OrgRow>(),
    membershipRole(db, project.org_id, user.id),
  ]);
  if (!org) return null;
  if (role) return { project, user, org, role };
  return (await isInvited()) ? { project, user, org, role: 'editor', isGuest: true } : null;
}

/** The logged-in person's access; other people's projects look like missing ones. */
export async function requireProject(c: AppContext, projectId: string): Promise<ProjectAccess> {
  const user = await requireUser(c);
  const access = await projectAccess(c, await findProject(c.env.DB, projectId), user);
  if (!access) throw notFound('Project');
  return access;
}

export interface AuthoringOptions {
  /** Publishes directly, or issues something public: collaborators need MFA. */
  publishes?: boolean;
  /** Uses GitHub: MFA for everyone, and in an organization the owner or a manager. */
  github?: boolean;
  /** Only reads, such as an agent's `read` connection: possible while the project's owner is suspended. */
  readsOnly?: boolean;
  /** Already looked up for this user in this request, for checks of many owners. */
  ownsSuspendedOrg?: boolean;
}

/**
 * What authoring asks of a person, whichever project it is or before there is one. Personal: the
 * 180-day requirements (MFA for GitHub). Organization: not suspended, and the member's own role
 * requirements.
 */
export async function requireOwnerAuthoring(
  c: ServiceContext,
  { user, org, role }: ProjectOwnerAccess,
  options: AuthoringOptions = {},
): Promise<void> {
  if (!org || !role) {
    await requireEligible(c, user, 'personal_project', {
      requireMfa: options.github === true,
      ownsSuspendedOrg: options.ownsSuspendedOrg,
    });
    return;
  }
  requireActiveOrg(org);
  if (options.github && !ORG_MANAGERS.includes(role)) {
    throw new ApiError(403, 'forbidden', `Requires organization role: ${ORG_MANAGERS.join(' or ')}`);
  }
  await requireOrgWriteEligible(
    c,
    { user, org, role },
    { publishes: options.publishes || options.github, ownsSuspendedOrg: options.ownsSuspendedOrg },
  );
}

/**
 * The guard of every operation that uses the server to author a ruleset: `requireOwnerAuthoring`, and
 * a personal project must be active. Invited editors have their own requirements, and never publish,
 * issue anything public or use GitHub.
 */
export async function requireAuthoring(
  c: ServiceContext,
  access: ProjectAccess,
  options: AuthoringOptions = {},
): Promise<void> {
  const { project, org } = access;
  if (access.isGuest) {
    if (options.publishes || options.github) requireNoGuest(access);
    if (org) requireActiveOrg(org);
    await requireEligible(c, access.user, 'project_collaborator', { ownsSuspendedOrg: options.ownsSuspendedOrg });
    if (org) requireOrgRepresentative(org, c.var.deps.now());
    if (access.ownerSuspended && !options.readsOnly) throw projectOwnerSuspended();
    return requireActiveProject(c, project);
  }
  if (project.org_id !== null) return requireOwnerAuthoring(c, access, options);
  // Whatever is done with a GitHub-managed personal project uses GitHub, publishing included.
  await requireOwnerAuthoring(c, access, { ...options, github: options.github || project.management === 'github' });
  requireActiveProject(c, project);
}

function requireActiveProject(c: ServiceContext, project: ProjectRow): void {
  if (isInactive(project, c.var.deps.now())) {
    throw new ApiError(409, 'project_inactive', 'This project is inactive; reactivate it first');
  }
}

export const githubManaged = () =>
  new ApiError(
    409,
    'project_github_managed',
    'GitHub manages this project: change the files in the repository, or return the project to Ready by Daylight first',
  );

export function requireRbdManaged(project: ProjectRow): void {
  if (project.management !== 'rbd') throw githubManaged();
}

/** Records use by a person, which is what keeps a personal project active. Never called for syncs. */
export async function touchProject(c: ServiceContext, project: ProjectRow): Promise<void> {
  const now = c.var.deps.now();
  if (project.owner_user_id === null || isInactive(project, now)) return;
  if (now - project.last_used_at < LAST_USED_RESOLUTION_MS) return;
  await c.env.DB.prepare('UPDATE projects SET last_used_at = MAX(last_used_at, ?) WHERE id = ?')
    .bind(now, project.id)
    .run();
}

// ---------------------------------------------------------------------------
// Snapshots
// ---------------------------------------------------------------------------

export const findSnapshot = async (
  c: ServiceContext,
  project: ProjectRow,
  id: string | null,
): Promise<SnapshotRow | null> =>
  id === null
    ? null
    : c.env.DB.prepare('SELECT * FROM project_snapshots WHERE id = ? AND project_id = ?')
        .bind(id, project.id)
        .first<SnapshotRow>();

/** The newest source of a project that was just read. Another writer may have replaced it meanwhile. */
export async function sourceSnapshot(c: ServiceContext, project: ProjectRow): Promise<SnapshotRow> {
  const snapshot = await findSnapshot(c, project, project.source_snapshot_id);
  if (!snapshot) throw projectConflict();
  return snapshot;
}

/** A project and its newest source, read in one transaction so that they belong together. */
export async function readProjectSource(
  c: ServiceContext,
  projectId: string,
): Promise<{ project: ProjectRow; source: SnapshotRow } | null> {
  const db = c.env.DB;
  const [projects, sources] = await db.batch<unknown>([
    db.prepare('SELECT * FROM projects WHERE id = ?').bind(projectId),
    db
      .prepare('SELECT s.* FROM project_snapshots s JOIN projects p ON p.source_snapshot_id = s.id WHERE p.id = ?')
      .bind(projectId),
  ]);
  const project = projects!.results[0] as ProjectRow | undefined;
  const source = sources!.results[0] as SnapshotRow | undefined;
  return project && source ? { project, source } : null;
}

export async function loadStoredZip(c: ServiceContext, key: string): Promise<Uint8Array<ArrayBuffer>> {
  const object = await c.env.STORAGE.get(key);
  if (!object) throw new ApiError(500, 'storage_error', 'The stored files are missing');
  return new Uint8Array(await object.arrayBuffer());
}

/**
 * A snapshot's zip. A replaced one stays for ten minutes, but that of a deleted project goes with the next
 * cleanup: a request that found the row before says so, instead of reporting lost data.
 */
export async function loadSnapshotZip(c: ServiceContext, snapshot: SnapshotRow): Promise<Uint8Array<ArrayBuffer>> {
  try {
    return await loadStoredZip(c, snapshot.source_r2_key);
  } catch (error) {
    if (!isStorageError(error)) throw error;
    const exists = (sql: string, id: string) => c.env.DB.prepare(sql).bind(id).first();
    if (await exists('SELECT 1 FROM project_snapshots WHERE id = ?', snapshot.id)) throw error;
    throw (await exists('SELECT 1 FROM projects WHERE id = ?', snapshot.project_id)) ? projectConflict() : notFound('Project');
  }
}

export const loadSnapshotFiles = async (c: ServiceContext, snapshot: SnapshotRow): Promise<BalancingFileMap> =>
  unpackBundleZip(await loadSnapshotZip(c, snapshot));

/** The slug that compiled rulesets carry; for personal projects it is only a label. */
export const compileProject = (project: Pick<ProjectRow, 'slug' | 'org_id'>, files: BalancingFileMap) =>
  compileProjectFiles({ slug: project.slug, personal: project.org_id === null }, files);

export async function compileSnapshot(c: ServiceContext, project: ProjectRow, snapshot: SnapshotRow) {
  const files = await loadSnapshotFiles(c, snapshot);
  return { files, ...compileProject(project, files) };
}

/**
 * Whether files that differ from the published ones would still publish the same content, for example
 * because only YAML comments changed. The published files are compiled again: the stored ruleset may
 * hold a hotfix, or a changelog that was written for its version tag.
 */
export function onlyFilesDiffer(
  project: Pick<ProjectRow, 'slug' | 'org_id'>,
  publishedZip: Uint8Array<ArrayBuffer>,
  next: CompiledRuleset,
  visibility: VisibilityPolicy,
): boolean {
  const published = compileProject(project, unpackBundleZip(publishedZip)).ruleset;
  return published !== null && hasSamePublicContent(published, next, visibility);
}

/** Checks the owner's size limit, on the files and on the stored zip. */
export function packProjectFiles(
  project: Pick<ProjectRow, 'org_id'>,
  files: BalancingFileMap,
): Uint8Array<ArrayBuffer> {
  const zip = packBundleZip(files) as Uint8Array<ArrayBuffer>;
  const encoder = new TextEncoder();
  const bytes = Object.values(files).reduce((sum, text) => sum + encoder.encode(text).byteLength, 0);
  const max = maxProjectBytes(project);
  if (Math.max(bytes, zip.byteLength) > max) {
    throw new ApiError(413, 'project_too_large', `The project files exceed the ${max / MIB} MB limit`);
  }
  return zip;
}

/**
 * Uploads a zip that no row uses yet. It is listed for deletion first; committing the snapshot that
 * uses it takes it off the list (`keepIfCommitted`), so an upload that is never committed goes away.
 */
export async function storePendingZip(
  c: ServiceContext,
  projectId: string,
  zip: Uint8Array<ArrayBuffer>,
): Promise<string> {
  const key = `projects/${projectId}/${crypto.randomUUID()}.zip`;
  await listForDeletion(c.env.DB, key, 'project_write', PENDING_WRITE_GRACE_MS).run();
  await c.env.STORAGE.put(key, zip, { httpMetadata: { contentType: 'application/zip' } });
  return key;
}

interface PreparedSnapshot {
  id: string;
  key: string;
  hash: string;
  valid: boolean;
  errorCount: number;
  warningCount: number;
  fileCount: number;
  diagnosticsJson: string;
}

async function prepareSnapshot(
  c: ServiceContext,
  project: Pick<ProjectRow, 'id' | 'org_id' | 'slug'>,
  files: BalancingFileMap,
  storedKey?: string,
): Promise<PreparedSnapshot> {
  const zip = packProjectFiles(project, files);
  const { ruleset, diagnostics } = compileProject(project, files);
  const errors = diagnostics.filter((d) => d.severity === 'error');
  return {
    id: crypto.randomUUID(),
    key: storedKey ?? (await storePendingZip(c, project.id, zip)),
    hash: await sha256Hex(zip),
    valid: ruleset !== null,
    errorCount: errors.length,
    warningCount: diagnostics.filter((d) => d.severity === 'warning').length,
    fileCount: Object.keys(files).length,
    diagnosticsJson: JSON.stringify(errors.slice(0, MAX_STORED_DIAGNOSTICS)),
  };
}

/** The label of an `upload` snapshot that was made with the website's editor. */
export const WEB_EDIT_LABEL = 'web_edit';

export interface SnapshotOrigin {
  via: SnapshotVia;
  label?: string | null;
  actorUserId: string | null;
}

/** Inserts the snapshot only when the project (updated just before, in the same batch) points to it. */
const insertSnapshot = (
  db: D1Database,
  projectId: string,
  snapshot: PreparedSnapshot,
  origin: SnapshotOrigin,
  now: number,
) =>
  db
    .prepare(
      `INSERT INTO project_snapshots (id, project_id, revision, content_hash, source_r2_key, valid,
         error_count, warning_count, file_count, diagnostics_json, via, label, created_by_user_id, created_at)
       SELECT ?1, id, revision, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13 FROM projects
       WHERE id = ?2 AND (source_snapshot_id = ?1 OR baseline_snapshot_id = ?1)`,
    )
    .bind(
      snapshot.id,
      projectId,
      snapshot.hash,
      snapshot.key,
      Number(snapshot.valid),
      snapshot.errorCount,
      snapshot.warningCount,
      snapshot.fileCount,
      snapshot.diagnosticsJson,
      origin.via,
      origin.label ?? null,
      origin.actorUserId,
      now,
    );

/** SQL for a row of `project_snapshots` that its project points to. Such a row is never deleted. */
const IS_POINTED_TO = `EXISTS (
  SELECT 1 FROM projects p WHERE p.id = project_snapshots.project_id AND project_snapshots.id IN (p.source_snapshot_id,
    COALESCE(p.good_snapshot_id, ''), COALESCE(p.previous_good_snapshot_id, ''), COALESCE(p.baseline_snapshot_id, '')))`;

/**
 * What the history lets go of once `added` is part of it. A write that gets in between either makes this one
 * fail (the revision), or only moves the baseline, which `pruneSnapshots` looks at again.
 */
async function expiredSnapshots(
  db: D1Database,
  project: Pick<ProjectRow, 'id' | 'org_id'>,
  added: HistoryEntry | null = null,
): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT id, revision, via, created_by_user_id, created_at FROM project_snapshots
       WHERE project_id = ? AND ${IN_HISTORY} ORDER BY revision DESC`,
    )
    .bind(project.id)
    .all<HistoryEntry>();
  return expiredHistory(added ? [added, ...results] : results, maxHistory(project));
}

/**
 * Drops the `expired` versions and everything outside the history (versions with errors, baselines taken from
 * a publication), except what the project points to by now. A trigger lists their zips for deletion.
 */
const pruneSnapshots = (db: D1Database, projectId: string, expired: readonly string[]) =>
  db
    .prepare(
      `DELETE FROM project_snapshots WHERE project_id = ?1 AND NOT ${IS_POINTED_TO}
         AND (NOT (${IN_HISTORY}) OR id IN (SELECT value FROM json_each(?2)))`,
    )
    .bind(projectId, JSON.stringify(expired));

export interface SourceWrite extends SnapshotOrigin {
  /** The live version the files start from; kept as it is when left out. */
  baseVersionId?: string | null;
  /** Another SQL condition for the commit, with `?` parameters. */
  guard?: { sql: string; params: unknown[] };
  /** The zip of exactly these files, already uploaded with `storePendingZip`. */
  storedKey?: string;
  /** Switches the management in the same update. */
  switchTo?: ProjectRow['management'];
  /**
   * More statements for the same transaction. Each must be conditional on `committed`, which holds
   * only when this very write happened, not another one that reached the same revision or epoch.
   */
  also?: (committed: OnlyIf) => D1PreparedStatement[];
}

/**
 * Replaces the source of `project` as it was read. Returns the new row, or `null` when anything
 * changed since (another edit, a management switch, a failed guard); nothing is written then.
 */
export async function writeSource(
  c: ServiceContext,
  project: ProjectRow,
  files: BalancingFileMap,
  write: SourceWrite,
): Promise<ProjectRow | null> {
  const db = c.env.DB;
  const now = c.var.deps.now();
  const snapshot = await prepareSnapshot(c, project, files, write.storedKey);
  // An automatic sync must not keep a personal project alive.
  const usedAt = write.via === 'github' && !write.switchTo ? project.last_used_at : now;
  const added: HistoryEntry | null = snapshot.valid
    ? { id: snapshot.id, revision: project.revision + 1, via: write.via, created_by_user_id: write.actorUserId, created_at: now }
    : null;
  try {
    const expired = await expiredSnapshots(db, project, added);
    const [updated] = await db.batch<ProjectRow>([
      db
        .prepare(
          `UPDATE projects SET revision = revision + 1, source_snapshot_id = ?,
             previous_good_snapshot_id = CASE WHEN ? = 1 THEN COALESCE(good_snapshot_id, previous_good_snapshot_id)
               ELSE previous_good_snapshot_id END,
             good_snapshot_id = CASE WHEN ? = 1 THEN ? ELSE good_snapshot_id END,
             base_version_id = ?, management = ?, management_epoch = management_epoch + ?,
             last_used_at = MAX(last_used_at, ?), updated_at = ?
           WHERE id = ? AND revision = ? AND management_epoch = ?
             ${write.guard ? `AND (${write.guard.sql})` : ''} RETURNING *`,
        )
        .bind(
          snapshot.id,
          Number(snapshot.valid),
          Number(snapshot.valid),
          snapshot.id,
          write.baseVersionId === undefined ? project.base_version_id : write.baseVersionId,
          write.switchTo ?? project.management,
          write.switchTo ? 1 : 0,
          usedAt,
          now,
          project.id,
          project.revision,
          project.management_epoch,
          ...(write.guard?.params ?? []),
        ),
      insertSnapshot(db, project.id, snapshot, write, now),
      pruneSnapshots(db, project.id, expired),
      keepIfCommitted(db, snapshot.key),
      ...(write.also?.({
        sql: (n) => `SELECT 1 FROM projects WHERE id = ?${n} AND source_snapshot_id = ?${n + 1}`,
        params: [project.id, snapshot.id],
      }) ?? []),
    ]);
    const row = updated!.results[0] ?? null;
    if (!row && !write.storedKey) await deleteListedNow(c.env, [snapshot.key]);
    return row;
  } catch (error) {
    // For example, the project was deleted meanwhile.
    await deleteListedNow(c.env, [snapshot.key]);
    throw error;
  }
}

export const projectConflict = () =>
  new ApiError(409, 'project_changed', 'The project changed meanwhile; review it again and retry');

export const baselineInvalid = () =>
  new ApiError(409, 'baseline_invalid', 'Only files without errors can be a baseline');

/**
 * Whether `files` are what the project's newest version already holds. Storing them again would only push
 * older versions out of the history.
 */
export async function isNewestContent(c: ServiceContext, project: ProjectRow, files: BalancingFileMap): Promise<boolean> {
  const [source, hash] = await Promise.all([sourceSnapshot(c, project), sha256Hex(packProjectFiles(project, files))]);
  return source.content_hash === hash;
}

/**
 * Notes that the unchanged source now builds on `baseVersionId`. `null` when the project changed since it
 * was read, or `guard` failed.
 */
export const rebaseSource = (
  c: ServiceContext,
  project: ProjectRow,
  baseVersionId: string,
  guard: { sql: string; params: unknown[] },
): Promise<ProjectRow | null> =>
  c.env.DB.prepare(
    `UPDATE projects SET base_version_id = ?, updated_at = ?
     WHERE id = ? AND revision = ? AND management_epoch = ? AND (${guard.sql}) RETURNING *`,
  )
    .bind(baseVersionId, c.var.deps.now(), project.id, project.revision, project.management_epoch, ...guard.params)
    .first<ProjectRow>();

export type SnapshotListRow = Omit<SnapshotRow, 'diagnostics_json'> & {
  discord_username: string | null;
  discord_display_name: string | null;
};

/** The project's history, newest first, with who wrote each version. */
export async function listHistory(c: ServiceContext, project: ProjectRow): Promise<SnapshotListRow[]> {
  const { results } = await c.env.DB.prepare(
    `SELECT s.id, s.project_id, s.revision, s.content_hash, s.source_r2_key, s.valid, s.error_count, s.warning_count,
       s.file_count, s.via, s.label, s.created_by_user_id, s.created_at, u.discord_username, u.discord_display_name
     FROM project_snapshots s LEFT JOIN users u ON u.id = s.created_by_user_id
     WHERE s.project_id = ? AND s.valid = 1 AND s.via <> 'baseline' ORDER BY s.revision DESC`,
  )
    .bind(project.id)
    .all<SnapshotListRow>();
  return results;
}

/**
 * Deletes one version from the history of the project behind `access`. `false` when nothing was deleted: it
 * is gone, the project points to it, or the access or the management changed meanwhile.
 */
export async function deleteFromHistory(
  c: ServiceContext,
  access: Pick<ProjectAccess, 'project' | 'user'>,
  snapshotId: string,
): Promise<boolean> {
  const accessible = stillAccessible(access);
  const { results } = await c.env.DB.prepare(
    `DELETE FROM project_snapshots WHERE id = ? AND project_id = ? AND ${IN_HISTORY} AND NOT ${IS_POINTED_TO}
       AND ${accessible.sql} RETURNING id`,
  )
    .bind(snapshotId, access.project.id, ...accessible.params)
    .all();
  return results.length > 0;
}

/** Stores a comparison baseline from files that are not one of the project's current snapshots. */
export async function writeBaseline(
  c: ServiceContext,
  project: ProjectRow,
  files: BalancingFileMap,
  origin: { label: string; actorUserId: string },
): Promise<ProjectRow | null> {
  const db = c.env.DB;
  const now = c.var.deps.now();
  const snapshot = await prepareSnapshot(c, project, files);
  if (!snapshot.valid) {
    await deleteListedNow(c.env, [snapshot.key]);
    throw baselineInvalid();
  }
  const expired = await expiredSnapshots(db, project);
  const [updated] = await db.batch<ProjectRow>([
    db
      .prepare('UPDATE projects SET baseline_snapshot_id = ?, updated_at = ? WHERE id = ? RETURNING *')
      .bind(snapshot.id, now, project.id),
    insertSnapshot(db, project.id, snapshot, { ...origin, via: 'baseline' }, now),
    pruneSnapshots(db, project.id, expired),
    keepIfCommitted(db, snapshot.key),
  ]);
  return updated!.results[0] ?? null;
}

/** Points the baseline to an existing snapshot of the project, or clears it. */
export async function pointBaseline(
  c: ServiceContext,
  project: ProjectRow,
  snapshotId: string | null,
): Promise<ProjectRow | null> {
  const db = c.env.DB;
  const expired = await expiredSnapshots(db, project);
  const [updated] = await db.batch<ProjectRow>([
    db
      .prepare(
        `UPDATE projects SET baseline_snapshot_id = ?1, updated_at = ?2 WHERE id = ?3
           AND (?1 IS NULL OR EXISTS (SELECT 1 FROM project_snapshots WHERE id = ?1 AND project_id = ?3 AND valid = 1))
         RETURNING *`,
      )
      .bind(snapshotId, c.var.deps.now(), project.id),
    pruneSnapshots(db, project.id, expired),
  ]);
  return updated!.results[0] ?? null;
}

// ---------------------------------------------------------------------------
// Credentials that reach a project from outside
// ---------------------------------------------------------------------------

/**
 * Ends everything that was handed out for a project's current source: the preview link, MCP tokens,
 * OAuth grants and codes that were not exchanged yet, reading included. Used when the files start to
 * come from somewhere else; people then share and connect anew. Ordinary edits and syncs keep them.
 */
export function revokeProjectAccessStatements(
  db: D1Database,
  projectId: string,
  now: number,
  byUserId: string,
  onlyIf: OnlyIf,
): D1PreparedStatement[] {
  const byProject = (sql: string) =>
    db.prepare(`${sql} AND EXISTS (${onlyIf.sql(2)})`).bind(projectId, ...onlyIf.params);
  return [
    byProject('DELETE FROM project_share_links WHERE project_id = ?1'),
    byProject('DELETE FROM oauth_authorization_codes WHERE project_id = ?1'),
    byProject('DELETE FROM mcp_oauth_tokens WHERE grant_id IN (SELECT id FROM mcp_tokens WHERE project_id = ?1)'),
    db
      .prepare(
        `UPDATE mcp_tokens SET revoked_at = ?2, revoked_by_user_id = ?3
         WHERE project_id = ?1 AND revoked_at IS NULL AND EXISTS (${onlyIf.sql(4)})`,
      )
      .bind(projectId, now, byUserId, ...onlyIf.params),
  ];
}

/** Ends what an invited editor holds for one project, so that none of it works again if they rejoin. */
export function revokeProjectMemberStatements(
  db: D1Database,
  projectId: string,
  userId: string,
  now: number,
  byUserId: string,
  onlyIf: OnlyIf,
): D1PreparedStatement[] {
  const byMember = (sql: string) =>
    db.prepare(`${sql} AND EXISTS (${onlyIf.sql(3)})`).bind(projectId, userId, ...onlyIf.params);
  return [
    byMember('DELETE FROM oauth_authorization_codes WHERE project_id = ?1 AND user_id = ?2'),
    byMember(
      'DELETE FROM mcp_oauth_tokens WHERE grant_id IN (SELECT id FROM mcp_tokens WHERE project_id = ?1 AND user_id = ?2)',
    ),
    db
      .prepare(
        `UPDATE mcp_tokens SET revoked_at = ?3, revoked_by_user_id = ?4
         WHERE project_id = ?1 AND user_id = ?2 AND revoked_at IS NULL AND EXISTS (${onlyIf.sql(5)})`,
      )
      .bind(projectId, userId, now, byUserId, ...onlyIf.params),
  ];
}

/**
 * Ends what a former member holds or handed out for an organization's projects and watchlists, so that none of it
 * works again if they rejoin. That includes a seat in a single project or watchlist from before they became a member.
 * Their personal projects and other organizations are not touched.
 */
export function revokeMemberAccessStatements(
  db: D1Database,
  orgId: string,
  userId: string,
  now: number,
  byUserId: string,
  onlyIf: OnlyIf,
): D1PreparedStatement[] {
  const ofOrg = 'project_id IN (SELECT id FROM projects WHERE org_id = ?1)';
  const byMember = (sql: string) =>
    db.prepare(`${sql} AND EXISTS (${onlyIf.sql(3)})`).bind(orgId, userId, ...onlyIf.params);
  return [
    byMember(`DELETE FROM project_share_links WHERE ${ofOrg} AND created_by_user_id = ?2`),
    byMember(`DELETE FROM oauth_authorization_codes WHERE ${ofOrg} AND user_id = ?2`),
    byMember(
      `DELETE FROM mcp_oauth_tokens WHERE grant_id IN (SELECT id FROM mcp_tokens WHERE ${ofOrg} AND user_id = ?2)`,
    ),
    // Also the one for creating projects of the organization.
    byMember(`DELETE FROM github_access_grants WHERE (${ofOrg} OR org_id = ?1) AND user_id = ?2`),
    byMember(`DELETE FROM github_link_candidates WHERE ${ofOrg} AND user_id = ?2`),
    db
      .prepare(
        `UPDATE mcp_tokens SET revoked_at = ?3, revoked_by_user_id = ?4
         WHERE ${ofOrg} AND user_id = ?2 AND revoked_at IS NULL AND EXISTS (${onlyIf.sql(5)})`,
      )
      .bind(orgId, userId, now, byUserId, ...onlyIf.params),
    byMember(`DELETE FROM project_members WHERE ${ofOrg} AND user_id = ?2`),
    db
      .prepare(
        `UPDATE project_invites SET revoked_at = ?3
         WHERE ${ofOrg} AND created_by_user_id = ?2 AND revoked_at IS NULL AND EXISTS (${onlyIf.sql(4)})`,
      )
      .bind(orgId, userId, now, ...onlyIf.params),
    db
      .prepare(
        `UPDATE watchlist_tokens SET revoked_at = ?3
         WHERE watchlist_id IN (SELECT id FROM watchlists WHERE org_id = ?1) AND created_by_user_id = ?2
           AND revoked_at IS NULL AND EXISTS (${onlyIf.sql(4)})`,
      )
      .bind(orgId, userId, now, ...onlyIf.params),
    db
      .prepare(
        `UPDATE watchlist_invites SET revoked_at = ?3
         WHERE watchlist_id IN (SELECT id FROM watchlists WHERE org_id = ?1) AND created_by_user_id = ?2
           AND revoked_at IS NULL AND EXISTS (${onlyIf.sql(4)})`,
      )
      .bind(orgId, userId, now, ...onlyIf.params),
    byMember(
      `DELETE FROM watchlist_members
       WHERE watchlist_id IN (SELECT id FROM watchlists WHERE org_id = ?1) AND user_id = ?2`,
    ),
  ];
}

/**
 * An SQL condition for storing a credential: the project's files still come from where they did when
 * this request read it, and the person can still open it. Without it, a request that was already
 * running could store a credential just after a switch or a member's removal revoked them all.
 * Uses `?` parameters.
 */
export const stillAccessible = ({ project, user }: Pick<ProjectAccess, 'project' | 'user'>) => ({
  sql: `EXISTS (SELECT 1 FROM projects p WHERE p.id = ? AND p.management_epoch = ?
          AND (p.owner_user_id = ? OR EXISTS (SELECT 1 FROM org_members m WHERE m.org_id = p.org_id AND m.user_id = ?)
            OR EXISTS (SELECT 1 FROM project_members g WHERE g.project_id = p.id AND g.user_id = ?)))`,
  params: [project.id, project.management_epoch, user.id, user.id, user.id] as unknown[],
});

// ---------------------------------------------------------------------------
// Creating and deleting
// ---------------------------------------------------------------------------

export type ProjectOwner = { kind: 'personal'; user: UserRow } | { kind: 'org'; org: OrgRow };

export interface NewProject extends SnapshotOrigin {
  owner: ProjectOwner;
  slug: string;
  name: string;
  files: BalancingFileMap;
  baseVersionId?: string | null;
  /** Who manages the files from the start; Ready by Daylight when left out. */
  management?: ProjectRow['management'];
  /** Another SQL condition for the commit, with `?` parameters. */
  guard?: { sql: string; params: unknown[] };
  /** More statements for the same transaction. Each must be conditional on `committed`. */
  also?: (projectId: string, committed: OnlyIf) => D1PreparedStatement[];
}

const RULESET_EXISTS = 'EXISTS (SELECT 1 FROM rulesets r WHERE r.org_id = ?1 AND r.slug = ?2)';
const UNPUBLISHED_COUNT = `(SELECT COUNT(*) FROM projects p WHERE p.org_id = ?1 AND NOT EXISTS
  (SELECT 1 FROM rulesets r WHERE r.org_id = p.org_id AND r.slug = p.slug))`;
const PERSONAL_COUNT = '(SELECT COUNT(*) FROM projects p WHERE p.owner_user_id = ?1)';

/** The owner's limit as SQL. `params` are ?1 to ?3: the owner, the slug and the limit. */
function projectRoom(owner: ProjectOwner, slug: string) {
  return owner.kind === 'personal'
    ? {
        column: 'owner_user_id',
        max: PROJECT_LIMITS.personal.maxProjects,
        allowed: `${PERSONAL_COUNT} < ?3`,
        params: [owner.user.id, slug, PROJECT_LIMITS.personal.maxProjects] as const,
      }
    : {
        column: 'org_id',
        max: PROJECT_LIMITS.org.maxUnpublished,
        allowed: `(${RULESET_EXISTS} OR ${UNPUBLISHED_COUNT} < ?3)`,
        params: [owner.org.id, slug, PROJECT_LIMITS.org.maxUnpublished] as const,
      };
}

/** Refuses a slug that is taken and a project beyond the owner's limit. Creating one checks both again. */
export async function requireProjectRoom(c: ServiceContext, owner: ProjectOwner, slug: string): Promise<void> {
  requireProjectSlug(slug);
  const { column, max, allowed, params } = projectRoom(owner, slug);
  const room = await c.env.DB.prepare(
    `SELECT EXISTS (SELECT 1 FROM projects WHERE ${column} = ?1 AND slug = ?2) AS taken, ${allowed} AS allowed`,
  )
    .bind(...params)
    .first<{ taken: number; allowed: number }>();
  if (room!.taken) throw new ApiError(409, 'project_exists', `A project named "${slug}" already exists here`);
  if (room!.allowed) return;
  throw new ApiError(
    409,
    'project_limit_reached',
    owner.kind === 'personal'
      ? `You can keep at most ${max} projects. Delete one first.`
      : `This organization already has ${max} unpublished projects. Publish or delete one first.`,
  );
}

/** Creates a project within the owner's limits, which the insert itself checks. */
export async function createProject(c: ServiceContext, input: NewProject): Promise<ProjectRow> {
  const { owner, slug, guard } = input;
  requireProjectSlug(slug);
  const db = c.env.DB;
  const now = c.var.deps.now();
  const { column, allowed, params } = projectRoom(owner, slug);
  const id = crypto.randomUUID();
  const orgId = owner.kind === 'org' ? owner.org.id : null;
  const snapshot = await prepareSnapshot(c, { id, org_id: orgId, slug }, input.files);
  const [inserted] = await db.batch<ProjectRow>([
    db
      .prepare(
        `INSERT INTO projects (${column}, slug, id, name, source_snapshot_id, good_snapshot_id, base_version_id,
           last_used_at, created_by_user_id, management, created_at, updated_at)
         SELECT ?1, ?2, ?4, ?5, ?6, CASE WHEN ?7 = 1 THEN ?6 END, ?8, ?9, ?10, ?11, ?9, ?9
         WHERE ${allowed} ${guard ? `AND (${guard.sql})` : ''} ON CONFLICT DO NOTHING RETURNING *`,
      )
      .bind(
        ...params,
        id,
        input.name,
        snapshot.id,
        Number(snapshot.valid),
        input.baseVersionId ?? null,
        now,
        input.actorUserId,
        input.management ?? 'rbd',
        // SQLite numbers a plain `?` after the largest number so far, so these come last.
        ...(guard?.params ?? []),
      ),
    insertSnapshot(db, id, snapshot, input, now),
    keepIfCommitted(db, snapshot.key),
    ...(input.also?.(id, {
      sql: (n) => `SELECT 1 FROM projects WHERE id = ?${n} AND source_snapshot_id = ?${n + 1}`,
      params: [id, snapshot.id],
    }) ?? []),
  ]);
  const project = inserted!.results[0];
  if (project) return project;
  await deleteListedNow(c.env, [snapshot.key]);
  await requireProjectRoom(c, owner, slug);
  // The guard failed, or what was in the way is gone again.
  throw new ApiError(409, 'project_not_created', 'Your access or your projects changed meanwhile; try again');
}

export interface LiveState {
  version: VersionRow | null;
  /** The live version as players see it, hotfix included. */
  compiled: CompiledRuleset | null;
}

/** The published ruleset of an organization project. */
export async function liveState(c: ServiceContext, orgId: string, slug: string): Promise<LiveState> {
  const ruleset = await findRuleset(c.env.DB, orgId, slug);
  const version = ruleset?.latest_version_id ? await latestVersion(c.env.DB, ruleset) : null;
  return { version, compiled: version && (await loadCompiled(c.env.STORAGE, version)) };
}

/** What a project starts from: no rules, its own live version, or another published ruleset. */
export type ProjectBase = 'empty' | 'live' | { orgSlug: string; rulesetSlug: string };

export interface ProjectStart {
  files: BalancingFileMap;
  /** The live version of the project's own ruleset, whatever the files are. */
  baseVersionId: string | null;
  via: SnapshotVia;
  label?: string;
  /** The published ruleset that the files were copied from. */
  basedOn?: { orgSlug: string; rulesetSlug: string; versionTag: string };
}

/** The files of a project created without an upload. By default the live version's, or no rules. */
export async function startingFiles(
  c: ServiceContext,
  target: { user: UserRow; org: OrgRow | null; slug: string; name: string },
  base?: ProjectBase,
): Promise<ProjectStart> {
  const { user, org, slug, name } = target;
  const own = org && (await findRuleset(c.env.DB, org.id, slug));
  const live = own?.latest_version_id ? await latestVersion(c.env.DB, own) : null;
  const baseVersionId = live?.id ?? null;

  if (typeof base === 'object') {
    const published = await findPublished(c, base.orgSlug, base.rulesetSlug);
    await requireSourceAccess(c, published, user.id);
    const version = await latestVisibleVersion(c.env.DB, published.ruleset);
    const files = unpackBundleZip(await loadSourceZip(c.env.STORAGE, version));
    const basedOn = {
      orgSlug: published.org.slug,
      rulesetSlug: published.ruleset.slug,
      versionTag: version.version_tag,
    };
    return {
      files: rebaseWorkspace(files, { slug, name }),
      baseVersionId,
      via: 'copy',
      label: `${basedOn.orgSlug}/${basedOn.rulesetSlug} ${basedOn.versionTag}`,
      basedOn,
    };
  }
  if (base === 'live' && !live) throw notFound('Published version');
  return {
    files:
      live && base !== 'empty'
        ? unpackBundleZip(await loadSourceZip(c.env.STORAGE, live))
        : createEmptyWorkspace({ slug, name }),
    baseVersionId,
    via: 'create',
  };
}

/**
 * Deletes personal projects that nobody used for 210 days. Their events and the organization copies
 * have their own files and stay.
 */
export async function purgeInactiveProjects(db: D1Database, now: number): Promise<number> {
  const { results } = await db
    .prepare('DELETE FROM projects WHERE owner_user_id IS NOT NULL AND last_used_at <= ? RETURNING id')
    .bind(now - INACTIVE_AFTER_MS - INACTIVE_GRACE_MS)
    .all<{ id: string }>();
  return results.length;
}

// ---------------------------------------------------------------------------
// Direct publication of an upload to an organization ruleset
// ---------------------------------------------------------------------------

/**
 * Publishes uploaded files as the ruleset's next version. The project follows along: it is created
 * when missing and takes over the files when it had no unpublished changes; a draft that somebody is
 * working on stays as it is. A project managed by GitHub accepts no upload.
 */
export async function publishUpload(
  c: ServiceContext,
  input: BundleUpload & {
    org: OrgRow;
    rulesetSlug: string;
    actorUserId: string;
    via: 'web_upload' | 'seed';
  },
): Promise<PublishResult> {
  const db = c.env.DB;
  const { org, rulesetSlug } = input;
  const project = await findOrgProject(db, org.id, rulesetSlug);
  if (project) requireRbdManaged(project);
  const before = await liveState(c, org.id, rulesetSlug);
  const result = await publishVersion(c, {
    ...input,
    guard: {
      sql: `NOT EXISTS (SELECT 1 FROM projects WHERE org_id = ? AND slug = ? AND management = 'github')`,
      params: [org.id, rulesetSlug],
    },
  });
  const origin = {
    via: 'publish' as const,
    label: result.version.versionTag,
    actorUserId: input.actorUserId,
    baseVersionId: result.version.id,
  };
  try {
    if (!project) {
      await createProject(c, {
        ...origin,
        owner: { kind: 'org', org },
        slug: rulesetSlug,
        name: rulesetSlug,
        files: input.files,
      });
    } else {
      const source = await sourceSnapshot(c, project);
      if (before.version && source.content_hash === before.version.source_hash) {
        await writeSource(c, project, input.files, origin);
      }
    }
  } catch (error) {
    // The version is live already; the project can still be created or updated by hand.
    console.error('Could not carry a publication over to its project', error);
  }
  return result;
}

// ---------------------------------------------------------------------------
// MCP
// ---------------------------------------------------------------------------

/**
 * The live ruleset as its files alone make it. A draft is files too, so it is compared without the hotfix,
 * which stays in force whatever is published. The review before publishing covers both together.
 */
export async function publishedFiles(c: ServiceContext, project: ProjectRow): Promise<CompiledRuleset | null> {
  if (project.org_id === null) return null;
  const { version, compiled } = await liveState(c, project.org_id, project.slug);
  if (!version?.hotfix_json) return compiled;
  return withoutHotfix(project, compiled, await loadSourceZip(c.env.STORAGE, version));
}

const withoutHotfix = (project: ProjectRow, compiled: CompiledRuleset | null, zip: Uint8Array): CompiledRuleset | null => {
  const { ruleset } = compileProject(project, unpackBundleZip(zip));
  return ruleset ? { ...ruleset, version: compiled?.version } : compiled;
};

/**
 * What a project's differences are shown against by default: the live ruleset for an organization;
 * for a person the chosen baseline, else the event published last. `null` when there is none.
 */
export async function comparisonBase(c: ServiceContext, project: ProjectRow): Promise<CompiledRuleset | null> {
  if (project.org_id !== null) return publishedFiles(c, project);
  const baseline = await findSnapshot(c, project, project.baseline_snapshot_id);
  if (baseline) return (await compileSnapshot(c, project, baseline)).ruleset;
  const findNewestEvent = () =>
    c.env.DB.prepare(
      'SELECT * FROM ephemeral_rulesets WHERE project_id = ? AND purge_at > ? ORDER BY updated_at DESC LIMIT 1',
    )
      .bind(project.id, c.var.deps.now())
      .first<EphemeralRulesetRow>();
  return readCurrentEvent(findNewestEvent, async (event) => {
    if (!event) return null;
    const compiled = await loadEphemeralCompiled(c.env.STORAGE, event);
    return event.hotfix_json ? withoutHotfix(project, compiled, await loadEphemeralSourceZip(c.env.STORAGE, event)) : compiled;
  });
}

/** Where the MCP tools say the files are. */
const projectUri = (project: ProjectRow, org: OrgRow | null) =>
  `rbd://projects/${org ? org.slug : 'personal'}/${project.slug}`;

/** What players could see of the project: the published ruleset's settings. `null`: the manifest decides. */
export async function publishedVisibility(c: ServiceContext, project: ProjectRow): Promise<VisibilityPolicy | null> {
  const ruleset = project.org_id === null ? null : await findRuleset(c.env.DB, project.org_id, project.slug);
  return ruleset && effectiveVisibility(ruleset);
}

/** One project as the MCP tools of one token see it. */
export class ProjectWorkspace implements McpWorkspace {
  readonly #c: ServiceContext;
  readonly #access: ProjectAccess;
  readonly #tokenId: string;

  constructor(c: ServiceContext, access: ProjectAccess, tokenId: string) {
    this.#c = c;
    this.#access = access;
    this.#tokenId = tokenId;
  }

  async #current() {
    const current = await readProjectSource(this.#c, this.#access.project.id);
    if (!current) throw new SandboxError(404, 'not_found', 'The project was deleted');
    return current;
  }

  async #snapshot(project: ProjectRow, files: BalancingFileMap): Promise<WorkspaceSnapshot> {
    const c = this.#c;
    const compileResult = compileProject(project, files);
    let lastGoodRuleset = compileResult.ruleset;
    if (!lastGoodRuleset) {
      const good = await findSnapshot(c, project, project.good_snapshot_id);
      if (good) lastGoodRuleset = (await compileSnapshot(c, project, good)).ruleset;
    }
    return {
      dirPath: projectUri(project, this.#access.org),
      files,
      compileResult,
      lastGoodRuleset,
      baselineRuleset: await comparisonBase(c, project),
      visibility: (await publishedVisibility(c, project)) ?? undefined,
      revision: project.revision,
      updatedAt: new Date(project.updated_at).toISOString(),
    };
  }

  async refresh(): Promise<WorkspaceSnapshot> {
    const { project, source } = await this.#current();
    return this.#snapshot(project, await loadSnapshotFiles(this.#c, source));
  }

  async applyMutation(mutatorFn: (files: BalancingFileMap) => BalancingFileMap): Promise<MutationOutcome> {
    const c = this.#c;
    for (let attempt = 1; attempt <= MAX_EDIT_ATTEMPTS; attempt += 1) {
      const { project, source } = await this.#current();
      // The token was checked against the project as this request found it. A switch meanwhile
      // revokes edit access, also for a request that is already running.
      if (project.management !== 'rbd' || project.management_epoch !== this.#access.project.management_epoch) {
        throw new SandboxError(409, 'project_github_managed', 'The project is now managed differently; edits are refused');
      }
      const current = await loadSnapshotFiles(c, source);
      const next = normalizeFileMap(mutatorFn(current));
      const changedFiles = changedPaths(current, next);
      if (changedFiles.length === 0) return { changedFiles, snapshot: await this.#snapshot(project, current) };
      const updated = await writeSource(c, project, next, {
        via: 'mcp',
        actorUserId: this.#access.user.id,
        guard: {
          sql: `EXISTS (SELECT 1 FROM mcp_tokens WHERE id = ? AND access = 'edit' AND revoked_at IS NULL)`,
          params: [this.#tokenId],
        },
      }).catch((error: unknown) => {
        // Reported to the agent as a tool error, so that it can change its approach.
        if (error instanceof ApiError && error.status === 413) {
          throw new SandboxError(413, error.code, error.message);
        }
        throw error;
      });
      if (updated) return { changedFiles, snapshot: await this.#snapshot(updated, next) };
    }
    throw new SandboxError(409, 'project_conflict', 'The project is being edited by someone else; try again');
  }
}

export async function requireOrgForProjects(c: AppContext, orgSlug: string) {
  const user = await requireUser(c);
  const org = await findOrg(c.env.DB, orgSlug);
  const role = org && (await membershipRole(c.env.DB, org.id, user.id));
  if (!org) throw notFound('Organization');
  if (!role) throw new ApiError(403, 'forbidden', 'Requires membership of the organization');
  return { user, org, role };
}
