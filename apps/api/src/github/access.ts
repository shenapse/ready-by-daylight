import { BundleError } from '@rbd/core';
import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';
import { z } from 'zod';
import type { OnlyIf } from '../db.js';
import { ApiError, notFound } from '../http.js';
import { findOrg, membershipRole, requireUser } from '../middleware.js';
import {
  type AuthoringOptions,
  compileProject,
  maxProjectBytes,
  packProjectFiles,
  type ProjectOwnerAccess,
  requireOwnerAuthoring,
} from '../projects.js';
import type {
  AppContext,
  GitHubGrantRepository,
  GitHubGrantRow,
  GitHubLinkRow,
  OrgRow,
  ProjectRow,
} from '../types.js';
import { type GitHubConfig, GitHubError } from './client.js';
import {
  directoryTree,
  isValidBranch,
  normalizeDirectory,
  openRepository,
  readBalancingFiles,
  resolveRef,
  SyncError,
} from './sync.js';

/**
 * What connecting a repository to an existing project and starting a new one from it have in common:
 * the proof that a person can reach the repository, and reading it while they wait.
 */

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

export const repositorySourceSchema = z.object({
  installationId: z.number().int().positive(),
  repositoryId: z.number().int().positive(),
  branch: z.string().trim().refine(isValidBranch, 'Not a valid branch name'),
  directory: z.string().max(200).default(''),
});
export type RepositorySourceInput = z.infer<typeof repositorySourceSchema>;

export function requireDirectory(input: string): string {
  const directory = normalizeDirectory(input);
  if (directory === null) {
    throw new ApiError(400, 'invalid_request', 'directory: Use a relative folder path such as "balancing"');
  }
  return directory;
}

// ---------------------------------------------------------------------------
// Grants
// ---------------------------------------------------------------------------

/** What a grant is for: one project, or new projects of the person or of one organization. */
export type GrantScope =
  | { kind: 'project'; projectId: string }
  | { kind: 'personal' }
  | { kind: 'org'; orgId: string };

export const newProjectScope = (org: OrgRow | null): GrantScope =>
  org ? { kind: 'org', orgId: org.id } : { kind: 'personal' };

export const grantColumns = (scope: GrantScope) => ({
  projectId: scope.kind === 'project' ? scope.projectId : null,
  orgId: scope.kind === 'org' ? scope.orgId : null,
});

/** The condition for a person's grant of exactly this scope, with `?` parameters. */
export function ofScope(userId: string, scope: GrantScope): { sql: string; params: unknown[] } {
  switch (scope.kind) {
    case 'project':
      return { sql: 'user_id = ? AND project_id = ?', params: [userId, scope.projectId] };
    case 'org':
      return { sql: 'user_id = ? AND org_id = ?', params: [userId, scope.orgId] };
    case 'personal':
      return { sql: 'user_id = ? AND project_id IS NULL AND org_id IS NULL', params: [userId] };
  }
}

export async function freshGrant(c: AppContext, userId: string, scope: GrantScope): Promise<GitHubGrantRow | null> {
  const { sql, params } = ofScope(userId, scope);
  return c.env.DB.prepare(`SELECT * FROM github_access_grants WHERE ${sql} AND expires_at > ?`)
    .bind(...params, c.var.deps.now())
    .first<GitHubGrantRow>();
}

export const grantJson = (grant: GitHubGrantRow | null) =>
  grant && {
    githubLogin: grant.github_login,
    expiresAt: grant.expires_at,
    repositories: JSON.parse(grant.repositories_json) as GitHubGrantRepository[],
  };

/** Checks that the repository is in the caller's fresh grant and that its installation is usable. */
export async function requireGrantedRepository(
  c: AppContext,
  userId: string,
  scope: GrantScope,
  installationId: number,
  repositoryId: number,
): Promise<{ repository: GitHubGrantRepository; grant: GitHubGrantRow }> {
  const grant = await freshGrant(c, userId, scope);
  const repository = grantJson(grant)?.repositories.find(
    (r) => r.repositoryId === repositoryId && r.installationId === installationId,
  );
  if (!grant || !repository) {
    throw new ApiError(
      403,
      'github_access_unproven',
      'Authorize with GitHub again: your access to this repository through the App is not confirmed',
    );
  }
  const installation = await c.env.DB.prepare(
    'SELECT suspended_at, deleted_at FROM github_installations WHERE installation_id = ?',
  )
    .bind(installationId)
    .first<{ suspended_at: number | null; deleted_at: number | null }>();
  if (!installation || installation.deleted_at !== null || installation.suspended_at !== null) {
    throw new ApiError(409, 'installation_unavailable', 'The GitHub App installation is suspended or removed');
  }
  return { repository, grant };
}

// ---------------------------------------------------------------------------
// New projects
// ---------------------------------------------------------------------------

/** Whose new project it will be. Organizations that the person is not a member of look like missing ones. */
export async function newProjectOwner(c: AppContext, orgSlug: string | undefined): Promise<ProjectOwnerAccess> {
  const user = await requireUser(c);
  if (orgSlug === undefined) return { user, org: null, role: null };
  const org = await findOrg(c.env.DB, orgSlug);
  const role = org && (await membershipRole(c.env.DB, org.id, user.id));
  if (!org || !role) throw notFound('Organization');
  return { user, org, role };
}

/** Why the person may not start projects from GitHub for this owner; `null` when they may. */
export async function newProjectBlocker(
  c: AppContext,
  owner: ProjectOwnerAccess,
  known: Pick<AuthoringOptions, 'ownsSuspendedOrg'> = {},
): Promise<ApiError | null> {
  try {
    await requireOwnerAuthoring(c, owner, { ...known, publishes: true, github: true });
    return null;
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
}

/**
 * An SQL condition for what a person does towards a new GitHub project: they may still do it when it is
 * committed, although a removal, a demotion or a suspension may have come in between. `?` parameters.
 */
export const stillOwner = ({ user, org }: ProjectOwnerAccess): { sql: string; params: unknown[] } =>
  org
    ? {
        sql: `EXISTS (SELECT 1 FROM org_members m JOIN organizations o ON o.id = m.org_id JOIN users u ON u.id = m.user_id
                WHERE m.org_id = ? AND m.user_id = ? AND m.role IN ('owner', 'admin')
                  AND o.suspended_at IS NULL AND u.suspended_at IS NULL)`,
        params: [org.id, user.id],
      }
    : { sql: 'EXISTS (SELECT 1 FROM users WHERE id = ? AND suspended_at IS NULL)', params: [user.id] };

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/** Repository problems found while a person waits, as answers rather than server errors. */
async function readingRepository<T>(action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    if (error instanceof SyncError) throw new ApiError(422, error.code, error.message);
    if (error instanceof BundleError) throw new ApiError(422, error.code, error.message);
    if (error instanceof GitHubError) {
      throw new ApiError(502, 'github_unavailable', 'GitHub could not be read; try again', { reason: error.code });
    }
    throw error;
  }
}

/** Reads the head of a branch and checks it for `project`. A version with errors is refused. */
export async function readRepositoryVersion(
  c: AppContext,
  config: GitHubConfig,
  project: Pick<ProjectRow, 'slug' | 'org_id'>,
  source: RepositorySourceInput,
) {
  const { sha, treeSha, files, zip } = await readingRepository(async () => {
    const reader = await openRepository(c, config, {
      installation_id: source.installationId,
      repository_id: source.repositoryId,
    });
    const sha = await resolveRef(c, reader, `heads/${source.branch}`);
    const { treeSha } = await directoryTree(c, reader, sha, source.directory);
    const files = await readBalancingFiles(c, reader, treeSha, maxProjectBytes(project));
    return { sha, treeSha, files, zip: packProjectFiles(project, files) };
  });
  const { ruleset, diagnostics } = compileProject(project, files);
  if (!ruleset) {
    throw new ApiError(422, 'invalid_ruleset', 'The repository version has errors; nothing was changed', {
      commitSha: sha,
      diagnostics: diagnostics.filter((d) => d.severity === 'error').slice(0, 50),
    });
  }
  return { sha, treeSha, files, zip, ruleset, diagnostics };
}

// ---------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------

export interface NewLink {
  id: string;
  installationId: number;
  repositoryId: number;
  repositoryFullName: string;
  branch: string;
  directory: string;
  syncMode: GitHubLinkRow['sync_mode'];
  publishMode: GitHubLinkRow['publish_mode'];
  /** The commit that the project's files were just taken from, and its tree. */
  sha: string;
  treeSha: string;
  githubLogin: string;
  userId: string;
  now: number;
  /** `null` makes the hourly recovery look at the link first. */
  lastCheckedAt: number | null;
}

/** Links a project to the repository that its files were just taken from, only if that write happened. */
export const insertLink = (
  db: D1Database,
  projectId: string,
  link: NewLink,
  committed: OnlyIf,
): D1PreparedStatement =>
  db
    .prepare(
      `INSERT INTO github_project_links (id, project_id, installation_id, repository_id, repository_full_name,
         branch, directory, sync_mode, publish_mode, responsible_user_id, linked_github_login, last_synced_sha,
         last_synced_tree_sha, last_synced_at, last_release_published_at, last_checked_at, created_by_user_id,
         created_at, updated_at)
       SELECT ?1, id, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?10, ?14, ?14 FROM projects
       WHERE id = ?2 AND EXISTS (${committed.sql(17)})`,
    )
    .bind(
      link.id,
      projectId,
      link.installationId,
      link.repositoryId,
      link.repositoryFullName,
      link.branch,
      link.directory,
      link.syncMode,
      link.publishMode,
      link.userId,
      link.githubLogin,
      link.sha,
      link.treeSha,
      link.now,
      // Releases from before are not published when release publishing starts.
      link.publishMode === 'release' ? link.now : null,
      link.lastCheckedAt,
      ...committed.params,
    );

/** What the audit log says about where a project's files come from. */
export const linkAudit = (link: NewLink) => ({
  linkId: link.id,
  repositoryId: link.repositoryId,
  repository: link.repositoryFullName,
  branch: link.branch,
  directory: link.directory,
  commitSha: link.sha,
  syncMode: link.syncMode,
  publishMode: link.publishMode,
  githubLogin: link.githubLogin,
});
