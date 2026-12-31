import { diffCompiledRulesets, reviewPublication, unpackBundleZip } from '@rbd/core';
import { Hono } from 'hono';
import { deleteCookie } from 'hono/cookie';
import { z } from 'zod';
import { randomToken, type TokenClaims, verifyHmacSha256 } from '../crypto.js';
import { auditStatement, isUniqueViolation } from '../db.js';
import {
  freshGrant,
  grantColumns,
  grantJson,
  type GrantScope,
  insertLink,
  linkAudit,
  newProjectBlocker,
  newProjectOwner,
  newProjectScope,
  type NewLink,
  ofScope,
  readRepositoryVersion,
  repositorySourceSchema,
  requireDirectory,
  requireGrantedRepository,
  stillOwner,
} from '../github/access.js';
import {
  authorizeUrl,
  exchangeUserCode,
  type GitHubInstallation,
  type GitHubRepository,
  githubConfig,
  GitHubError,
  githubRequest,
  installUrl,
  revokeUserToken,
} from '../github/client.js';
import {
  approveRun,
  createRun,
  getLink,
  getRun,
  GRANT_TTL_MS,
  handleWebhookEvent,
  linkJson,
  MANUAL_SYNC_COOLDOWN_MS,
  rejectRun,
  runJson,
} from '../github/sync.js';
import { ApiError, notFound, rateLimited, readJson } from '../http.js';
import {
  accountRateLimit,
  currentUser,
  GITHUB_STATE_COOKIE,
  issueCookie,
  ORG_MANAGERS,
  readCookie,
} from '../middleware.js';
import {
  compileSnapshot,
  findSnapshot,
  loadStoredZip,
  type ProjectAccess,
  projectConflict,
  requireAuthoring,
  requireNoGuest,
  requireProject,
  revokeProjectAccessStatements,
  stillAccessible,
  storePendingZip,
  touchProject,
  writeSource,
} from '../projects.js';
import {
  expectedSettings,
  linkSettingsVersion,
  requireSameSettings,
  requireSettingsVersion,
  untilWritten,
  writeIfUnchanged,
} from '../settings.js';
import type {
  AppContext,
  AppEnv,
  GitHubGrantRepository,
  GitHubLinkCandidateRow,
  GitHubLinkRow,
  GitHubRunRow,
  OrgRow,
  ProjectRow,
  UserRow,
} from '../types.js';
import { projectDetailJson } from './projects.js';

const MAX_INSTALLATIONS = 20;
const MAX_REPOSITORY_PAGES = 5;
const MAX_GRANT_REPOSITORIES = 500;

/** A fetched repository state can be confirmed for this long. */
const CANDIDATE_TTL_MS = 30 * 60_000;

const redirectUri = (c: AppContext): string =>
  c.env.GITHUB_OAUTH_REDIRECT_URI ||
  new URL('/api/github/callback', c.env.PUBLIC_BASE_URL || c.req.url).href;

const projectRedirect = (c: AppContext, result: string, projectId?: string) =>
  c.redirect(
    `/workspace${projectId ? `/${encodeURIComponent(projectId)}` : ''}?${new URLSearchParams({ github: result })}`,
  );

/**
 * Who may connect a repository: the owner of a personal project with MFA, or an organization's owner
 * or manager who may publish.
 */
async function requireGitHubAuthoring(c: AppContext, projectId: string): Promise<ProjectAccess> {
  const access = await requireProject(c, projectId);
  await requireAuthoring(c, access, { publishes: true, github: true });
  return access;
}

interface GrantTarget {
  user: UserRow;
  scope: GrantScope;
  /** The person may still use the grant when it is stored. */
  allowed: { sql: string; params: unknown[] };
  audit: { targetType: string; targetId: string };
}

async function requireProjectGrantTarget(c: AppContext, projectId: string): Promise<GrantTarget> {
  const { project, user } = await requireGitHubAuthoring(c, projectId);
  return {
    user,
    scope: { kind: 'project', projectId: project.id },
    allowed: stillAccessible({ project, user }),
    audit: { targetType: 'project', targetId: project.id },
  };
}

/** For creating projects from GitHub, by the same people who may connect a repository to one. */
async function requireNewProjectGrantTarget(c: AppContext, orgSlug: string | undefined) {
  const owner = await newProjectOwner(c, orgSlug);
  const blocker = await newProjectBlocker(c, owner);
  if (blocker) throw blocker;
  const { user, org } = owner;
  const target: GrantTarget = {
    user,
    scope: newProjectScope(org),
    allowed: stillOwner(owner),
    audit: org
      ? { targetType: 'organization', targetId: org.id }
      : { targetType: 'user', targetId: user.id },
  };
  return { ...target, org };
}

// ---------------------------------------------------------------------------
// Browser redirects and the webhook (mounted at /api/github)
// ---------------------------------------------------------------------------

export const githubRoutes = new Hono<AppEnv>()
  /**
   * Starts GitHub user authorization (or the App installation with `install=1`), for one project
   * (`project`) or for creating projects (`new=1`, with `org` for an organization's). The state is
   * bound to this session and that scope in a signed, short-lived cookie.
   */
  .get('/connect', async (c) => {
    const creates = c.req.query('new') === '1';
    const projectId = creates ? undefined : (c.req.query('project') ?? '');
    const config = githubConfig(c.env);
    if (!config) return projectRedirect(c, 'not_configured', projectId);
    let userId: string;
    let bound: Pick<TokenClaims, 'project' | 'scope' | 'orgId' | 'orgSlug'>;
    try {
      if (projectId === undefined) {
        const { user, org } = await requireNewProjectGrantTarget(c, c.req.query('org'));
        userId = user.id;
        bound = org ? { scope: 'org', orgId: org.id, orgSlug: org.slug } : { scope: 'personal' };
      } else {
        ({ user: { id: userId } } = await requireGitHubAuthoring(c, projectId));
        bound = { project: projectId };
      }
    } catch (error) {
      if (error instanceof ApiError) return projectRedirect(c, error.code, projectId);
      throw error;
    }
    const nonce = randomToken();
    await issueCookie(c, 'github', userId, { nonce, ...bound });
    const install = c.req.query('install') === '1' ? installUrl(config, nonce) : null;
    return c.redirect(install ?? authorizeUrl(config, redirectUri(c), nonce));
  })

  /**
   * GitHub returns here after authorization (and after installation, when the App requests user
   * authorization during installation). Lists what this user can access through the App, stores it
   * as a 30-minute grant for the project, or for creating projects, then forgets the user's token.
   */
  .get('/callback', async (c) => {
    const claims = await readCookie(c, 'github');
    deleteCookie(c, GITHUB_STATE_COOKIE, { path: '/' });
    const projectId = claims?.project;
    const config = githubConfig(c.env);
    if (!config) return projectRedirect(c, 'not_configured', projectId);
    const { code, state, error } = c.req.query();
    if (error || !code) return projectRedirect(c, 'cancelled', projectId);
    if (!claims?.nonce || (!projectId && !claims.scope) || claims.nonce !== state) {
      return projectRedirect(c, 'state_mismatch', projectId);
    }
    const user = await currentUser(c);
    if (!user || user.id !== claims.sub) return projectRedirect(c, 'session_mismatch', projectId);

    let target: GrantTarget;
    try {
      if (projectId) {
        target = await requireProjectGrantTarget(c, projectId);
      } else {
        const created = await requireNewProjectGrantTarget(c, claims.scope === 'org' ? (claims.orgSlug ?? '') : undefined);
        if (claims.scope === 'org' && created.org?.id !== claims.orgId) return projectRedirect(c, 'state_mismatch');
        target = created;
      }
    } catch (err) {
      if (err instanceof ApiError) return projectRedirect(c, err.code, projectId);
      throw err;
    }
    const deps = c.var.deps;
    let githubUser: { id: number; login: string };
    const repositories: GitHubGrantRepository[] = [];
    const installations: GitHubInstallation[] = [];
    try {
      const token = await exchangeUserCode(deps, config, code, redirectUri(c));
      try {
        githubUser = await githubRequest(deps, '/user', { token });
        const listed = await githubRequest<{ installations?: GitHubInstallation[] }>(
          deps,
          '/user/installations?per_page=100',
          { token },
        );
        for (const installation of (listed.installations ?? []).slice(0, MAX_INSTALLATIONS)) {
          if (installation.app_id !== undefined && String(installation.app_id) !== config.appId) continue;
          installations.push(installation);
          if (installation.suspended_at) continue;
          for (let page = 1; page <= MAX_REPOSITORY_PAGES; page += 1) {
            const { repositories: batch = [] } = await githubRequest<{ repositories?: GitHubRepository[] }>(
              deps,
              `/user/installations/${installation.id}/repositories?per_page=100&page=${page}`,
              { token },
            );
            for (const repository of batch) {
              if (repositories.length >= MAX_GRANT_REPOSITORIES) break;
              repositories.push({
                installationId: installation.id,
                repositoryId: repository.id,
                fullName: repository.full_name,
                defaultBranch: repository.default_branch ?? 'main',
                private: repository.private === true,
              });
            }
            if (batch.length < 100 || repositories.length >= MAX_GRANT_REPOSITORIES) break;
          }
        }
      } finally {
        await revokeUserToken(deps, config, token);
      }
    } catch (err) {
      if (err instanceof GitHubError) {
        console.error('GitHub authorization failed', err.code, err.status);
        return projectRedirect(c, 'failed', projectId);
      }
      throw err;
    }

    const db = c.env.DB;
    const now = deps.now();
    const grantId = crypto.randomUUID();
    const { scope, allowed, audit } = target;
    const { projectId: grantProjectId, orgId } = grantColumns(scope);
    const previous = ofScope(user.id, scope);
    await db.batch([
      ...installations.map((installation) =>
        db
          .prepare(
            `INSERT INTO github_installations (installation_id, account_login, account_id,
               account_type, suspended_at, deleted_at, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, NULL, ?6, ?6)
             ON CONFLICT (installation_id) DO UPDATE SET account_login = excluded.account_login,
               account_id = excluded.account_id, account_type = excluded.account_type,
               suspended_at = excluded.suspended_at, deleted_at = NULL, updated_at = excluded.updated_at`,
          )
          .bind(
            installation.id,
            installation.account?.login ?? '',
            installation.account?.id ?? null,
            installation.account?.type ?? '',
            installation.suspended_at ? now : null,
            now,
          ),
      ),
      db.prepare(`DELETE FROM github_access_grants WHERE ${previous.sql}`).bind(...previous.params),
      db
        .prepare(
          `INSERT INTO github_access_grants (id, user_id, project_id, org_id, github_user_id, github_login,
             repositories_json, created_at, expires_at) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${allowed.sql}`,
        )
        .bind(
          grantId,
          user.id,
          grantProjectId,
          orgId,
          githubUser!.id,
          githubUser!.login,
          JSON.stringify(repositories),
          now,
          now + GRANT_TTL_MS,
          ...allowed.params,
        ),
      auditStatement(
        db,
        {
          actorUserId: user.id,
          action: 'github.grant',
          ...audit,
          metadata: {
            githubLogin: githubUser!.login,
            installations: installations.length,
            repositories: repositories.length,
          },
          now,
        },
        { sql: 'SELECT 1 FROM github_access_grants WHERE id = ?8', params: [grantId] },
      ),
    ]);
    return projectRedirect(c, 'authorized', projectId);
  })

  /**
   * The caller's current repository grant for creating projects, personal ones or those of `org`, in
   * the shape of a project's GitHub status. Whoever may not create them sees that and no grant.
   */
  .get('/grant', async (c) => {
    const owner = await newProjectOwner(c, c.req.query('org'));
    const config = githubConfig(c.env);
    const canManage = (await newProjectBlocker(c, owner)) === null;
    const grant = canManage ? await freshGrant(c, owner.user.id, newProjectScope(owner.org)) : null;
    return c.json({
      configured: config !== null,
      canInstall: config?.appSlug != null,
      canManage,
      grant: grantJson(grant),
    });
  })

  /** GitHub webhooks: verified with `X-Hub-Signature-256` before anything is parsed. */
  .post('/webhook', async (c) => {
    const config = githubConfig(c.env);
    if (!config) throw new ApiError(503, 'not_configured', 'GitHub sync is not configured');
    const body = new Uint8Array(await c.req.arrayBuffer());
    const signature = /^sha256=([0-9a-f]{64})$/i.exec(c.req.header('X-Hub-Signature-256') ?? '')?.[1];
    if (!signature || !(await verifyHmacSha256(config.webhookSecret, body, signature))) {
      throw new ApiError(401, 'invalid_signature', 'The webhook signature does not match');
    }
    const event = c.req.header('X-GitHub-Event') ?? '';
    const deliveryId = c.req.header('X-GitHub-Delivery') ?? '';
    if (event === 'ping') return c.json({ ok: true, event });
    if (!/^[\w-]{1,100}$/.test(deliveryId)) {
      throw new ApiError(400, 'invalid_request', 'X-GitHub-Delivery is missing');
    }
    let payload: unknown;
    try {
      payload = JSON.parse(new TextDecoder().decode(body));
    } catch {
      throw new ApiError(400, 'invalid_json', 'The webhook body is not JSON');
    }
    const result = await handleWebhookEvent(c, event, deliveryId, payload);
    return c.json({ ok: true, ...result }, 202);
  });

// ---------------------------------------------------------------------------
// Project routes (mounted at /api/projects)
// ---------------------------------------------------------------------------

const modeFields = {
  syncMode: z.enum(['push', 'manual']),
  publishMode: z.enum(['manual', 'push', 'release']),
};

const confirmSchema = z.object({
  candidateId: z.string().min(1).max(64),
  syncMode: modeFields.syncMode.default('push'),
  publishMode: modeFields.publishMode.default('manual'),
  /** The person saw that the repository replaces the files and that preview links and MCP access end. */
  confirm: z.literal(true),
  /**
   * Required when the link being replaced publishes automatically: the separate decision whether that
   * goes on with the new source, and the setting that the person was shown.
   */
  autoPublish: z
    .object({
      linkId: z.string().min(1).max(64),
      publishMode: z.enum(['push', 'release']),
      decision: z.enum(['continue', 'manual']),
    })
    .optional(),
});

const linkUpdateSchema = z.object({ ...expectedSettings, ...modeFields, enabled: z.boolean() }).partial().strict();
/** A sync only ever updates the draft. Publishing a release is `publish-release`, with a confirmation. */
const syncSchema = z.object({ target: z.literal('draft').default('draft') });
const publishReleaseSchema = z.object({ confirm: z.literal(true) });

const approveSchema = z.object({
  acknowledgeNewlyAllowed: z.string().max(64).optional(),
  /** From before a hotfix stayed in force across publications. Accepted, without effect. */
  overrideHotfix: z.boolean().optional(),
});
const rejectSchema = z.object({ reason: z.string().trim().max(500).optional() });

/** Automatic publication is a choice of organizations only, and pushes must reach the draft for it. */
function requireValidModes(project: ProjectRow, syncMode: string, publishMode: string): void {
  if (project.org_id === null && publishMode !== 'manual') {
    throw new ApiError(400, 'auto_publish_unavailable', 'Personal projects are published by hand');
  }
  if (publishMode === 'push' && syncMode !== 'push') {
    throw new ApiError(400, 'invalid_request', 'publishMode: Publishing pushes needs syncMode "push"');
  }
}

const activeLink = (c: AppContext, projectId: string): Promise<GitHubLinkRow | null> =>
  c.env.DB.prepare('SELECT * FROM github_project_links WHERE project_id = ? AND deleted_at IS NULL')
    .bind(projectId)
    .first<GitHubLinkRow>();

/** The link's automatic publication, as the change of source has to ask about it. */
const autoPublication = (link: GitHubLinkRow | null) =>
  link && link.publish_mode !== 'manual' ? { linkId: link.id, publishMode: link.publish_mode } : null;

/**
 * The publication mode of a link that replaces `previous`. Automatic publication never carries over
 * silently: the caller must have decided about exactly the setting that is in force.
 */
function decidePublishMode(
  previous: GitHubLinkRow | null,
  input: Pick<z.infer<typeof confirmSchema>, 'publishMode' | 'autoPublish'>,
): GitHubLinkRow['publish_mode'] {
  const current = autoPublication(previous);
  const decided = input.autoPublish;
  if (!current) {
    // The setting that the decision was about is gone.
    if (decided) throw projectConflict();
    return input.publishMode;
  }
  if (!decided || decided.linkId !== current.linkId || decided.publishMode !== current.publishMode) {
    throw new ApiError(
      409,
      'auto_publish_confirmation_required',
      'This project publishes automatically: decide separately whether that continues with the new source or returns to publishing by hand',
      { autoPublish: current },
    );
  }
  const publishMode = decided.decision === 'continue' ? current.publishMode : 'manual';
  if (input.publishMode !== publishMode) {
    throw new ApiError(400, 'invalid_request', `publishMode: The decision about automatic publication means "${publishMode}"`);
  }
  return publishMode;
}

/** Whether the files start to come from somewhere else, compared with the project's newest link. */
async function changesSource(c: AppContext, project: ProjectRow, next: Pick<GitHubLinkRow, 'repository_id' | 'branch' | 'directory'>) {
  if (project.management !== 'github') return true;
  // Also a removed one: connecting the same source again changes nothing.
  const last = await c.env.DB.prepare(
    'SELECT * FROM github_project_links WHERE project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1',
  )
    .bind(project.id)
    .first<GitHubLinkRow>();
  return (
    !last ||
    last.repository_id !== next.repository_id ||
    last.branch !== next.branch ||
    last.directory !== next.directory
  );
}

/** Queues a run that a person asked for, or returns the one they are already waiting for. */
async function requestRun(c: AppContext, project: ProjectRow, link: GitHubLinkRow, userId: string, purpose: GitHubRunRow['purpose']) {
  const db = c.env.DB;
  const now = c.var.deps.now();
  // Asking for a sync is use by a person; the sync itself is not.
  await touchProject(c, project);
  // An automatic run that is waiting is not an answer to this request: it may do something else.
  const pending = await db
    .prepare(
      `SELECT * FROM github_sync_runs WHERE link_id = ? AND purpose = ? AND source = 'manual'
         AND status IN ('queued', 'running') ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    )
    .bind(link.id, purpose)
    .first<GitHubRunRow>();
  if (pending) return { run: runJson(pending), alreadyQueued: true };
  const lastManual = await db
    .prepare(
      `SELECT MAX(created_at) AS at FROM github_sync_runs WHERE link_id = ? AND purpose = ? AND source = 'manual'`,
    )
    .bind(link.id, purpose)
    .first<number | null>('at');
  if (lastManual !== null && lastManual > now - MANUAL_SYNC_COOLDOWN_MS) {
    throw rateLimited(Math.ceil((lastManual + MANUAL_SYNC_COOLDOWN_MS - now) / 1000));
  }
  await accountRateLimit(c, 'github-sync', userId, 30);
  const runId = await createRun(c, { link, source: 'manual', purpose, requestedByUserId: userId });
  await auditStatement(db, {
    actorUserId: userId,
    action: purpose === 'draft' ? 'github.sync.request' : 'github.release.publish_request',
    targetType: 'github_link',
    targetId: link.id,
    metadata: { projectId: project.id, runId, target: purpose },
    now,
  }).run();
  return { run: runJson((await getRun(c, runId))!) };
}

async function requireLink(c: AppContext, project: ProjectRow): Promise<GitHubLinkRow> {
  const link = await activeLink(c, project.id);
  if (!link) throw notFound('GitHub link');
  return link;
}

/** Runs of earlier links of the project stay readable as history. */
async function requireRun(c: AppContext, project: ProjectRow, runId: string) {
  const run = await getRun(c, runId);
  const link = run && (await getLink(c, run.link_id));
  if (!run || !link || link.project_id !== project.id) throw notFound('Sync run');
  return { run, link };
}

const requireOrgAccess = (access: ProjectAccess): OrgRow => {
  if (!access.org) throw notFound('Sync run');
  return access.org;
};

export const githubProjectRoutes = new Hono<AppEnv>()
  /** The link, its latest run and, for whoever may change it, the caller's current repository grant. */
  .get('/:projectId/github', async (c) => {
    const access = await requireProject(c, c.req.param('projectId'));
    requireNoGuest(access);
    const { project, user, role } = access;
    const db = c.env.DB;
    const config = githubConfig(c.env);
    const link = await activeLink(c, project.id);
    const [latestRun, pendingApprovals, responsible] = await Promise.all([
      link &&
        db
          .prepare('SELECT * FROM github_sync_runs WHERE link_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1')
          .bind(link.id)
          .first<GitHubRunRow>(),
      link &&
        db
          .prepare("SELECT COUNT(*) AS n FROM github_sync_runs WHERE link_id = ? AND status = 'awaiting_approval'")
          .bind(link.id)
          .first<number>('n'),
      link?.responsible_user_id
        ? db
            .prepare('SELECT discord_username FROM users WHERE id = ?')
            .bind(link.responsible_user_id)
            .first<string>('discord_username')
        : null,
    ]);
    const canManage = role === null || ORG_MANAGERS.includes(role);
    const grant = canManage ? await freshGrant(c, user.id, { kind: 'project', projectId: project.id }) : null;
    return c.json({
      configured: config !== null,
      canInstall: config?.appSlug != null,
      canManage,
      canAutoPublish: project.org_id !== null,
      link:
        link &&
        linkJson(link, { responsibleUsername: responsible, latestRun, pendingApprovals: pendingApprovals ?? 0 }),
      grant: grantJson(grant),
    });
  })

  /**
   * First step of moving to GitHub, or to another repository, branch or folder: reads and checks the
   * branch now and shows what would change. Nothing about the project changes. A repository state with
   * errors is refused here, so that a switch never replaces working files with broken ones.
   */
  .post('/:projectId/github/prepare', async (c) => {
    const access = await requireGitHubAuthoring(c, c.req.param('projectId'));
    const { project, user } = access;
    const config = githubConfig(c.env);
    if (!config) throw new ApiError(503, 'not_configured', 'GitHub sync is not configured');
    const input = await readJson(c, repositorySourceSchema);
    const directory = requireDirectory(input.directory);
    const { repository, grant } = await requireGrantedRepository(
      c,
      user.id,
      { kind: 'project', projectId: project.id },
      input.installationId,
      input.repositoryId,
    );
    await accountRateLimit(c, 'github-prepare', user.id, 20);
    const { sha, treeSha, files, zip, ruleset, diagnostics } = await readRepositoryVersion(c, config, project, {
      ...input,
      directory,
    });
    const good = await findSnapshot(c, project, project.good_snapshot_id);
    const current = good && (await compileSnapshot(c, project, good)).ruleset;
    const db = c.env.DB;
    const now = c.var.deps.now();
    const id = crypto.randomUUID();
    const key = await storePendingZip(c, project.id, zip);
    const accessible = stillAccessible(access);
    const [, stored] = await db.batch([
      db.prepare('DELETE FROM github_link_candidates WHERE project_id = ? AND user_id = ?').bind(project.id, user.id),
      db
        .prepare(
          `INSERT INTO github_link_candidates (id, project_id, user_id, installation_id, repository_id,
             repository_full_name, github_login, branch, directory, commit_sha, tree_sha, source_r2_key,
             project_revision, management_epoch, created_at, expires_at)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${accessible.sql} RETURNING id`,
        )
        .bind(
          id,
          project.id,
          user.id,
          input.installationId,
          input.repositoryId,
          repository.fullName,
          grant.github_login,
          input.branch,
          directory,
          sha,
          treeSha,
          key,
          project.revision,
          project.management_epoch,
          now,
          now + CANDIDATE_TTL_MS,
          ...accessible.params,
        ),
    ]);
    if (stored!.results.length === 0) throw projectConflict();
    const next = { ...ruleset, version: current?.version ?? ruleset.version };
    return c.json({
      candidate: {
        id,
        repositoryFullName: repository.fullName,
        branch: input.branch,
        directory,
        commitSha: sha,
        fileCount: Object.keys(files).length,
        expiresAt: now + CANDIDATE_TTL_MS,
      },
      /** Confirming ends the preview link and every MCP connection of the project. */
      endsAccess: await changesSource(c, project, { repository_id: input.repositoryId, branch: input.branch, directory }),
      /** Set when the current link publishes automatically: confirming needs a decision about it. */
      autoPublish: autoPublication(await activeLink(c, project.id)),
      replacesUnusableDraft: project.good_snapshot_id !== project.source_snapshot_id,
      diagnostics,
      diff: current && diffCompiledRulesets(current, next),
      review: reviewPublication(current, next, { diagnostics }),
    });
  })

  /**
   * Second step: GitHub takes over the files, exactly as shown. In one transaction the draft, the
   * management and the link change, and the preview link and every MCP connection end. Automatic
   * publication of the replaced link goes on only by a separate decision. If anything about the
   * project or that link changed since the first step, nothing happens.
   */
  .post('/:projectId/github/confirm', async (c) => {
    const access = await requireGitHubAuthoring(c, c.req.param('projectId'));
    const { project, user } = access;
    const input = await readJson(c, confirmSchema);
    const previous = await activeLink(c, project.id);
    const publishMode = decidePublishMode(previous, input);
    requireValidModes(project, input.syncMode, publishMode);
    const db = c.env.DB;
    const now = c.var.deps.now();
    const candidate = await db
      .prepare('SELECT * FROM github_link_candidates WHERE id = ? AND project_id = ? AND user_id = ? AND expires_at > ?')
      .bind(input.candidateId, project.id, user.id, now)
      .first<GitHubLinkCandidateRow>();
    if (!candidate) {
      throw new ApiError(409, 'candidate_expired', 'Read the repository again: the checked version has expired');
    }
    await requireGrantedRepository(c, user.id, { kind: 'project', projectId: project.id }, candidate.installation_id, candidate.repository_id);
    if (candidate.project_revision !== project.revision || candidate.management_epoch !== project.management_epoch) {
      throw projectConflict();
    }
    const files = unpackBundleZip(await loadStoredZip(c, candidate.source_r2_key));
    const epoch = project.management_epoch + 1;
    const endsAccess = await changesSource(c, project, candidate);
    const link: NewLink = {
      id: crypto.randomUUID(),
      installationId: candidate.installation_id,
      repositoryId: candidate.repository_id,
      repositoryFullName: candidate.repository_full_name,
      branch: candidate.branch,
      directory: candidate.directory,
      syncMode: input.syncMode,
      publishMode,
      sha: candidate.commit_sha,
      treeSha: candidate.tree_sha,
      githubLogin: candidate.github_login,
      userId: user.id,
      now,
      lastCheckedAt: now,
    };
    const updated = await writeSource(c, project, files, {
      via: 'github',
      label: candidate.commit_sha,
      actorUserId: user.id,
      storedKey: candidate.source_r2_key,
      switchTo: 'github',
      // The candidate goes away when the person is removed or somebody else confirms first; the replaced
      // link must still be the one, with the setting, that was decided about.
      guard: {
        sql: `EXISTS (SELECT 1 FROM github_link_candidates WHERE id = ?) AND ${
          previous
            ? 'EXISTS (SELECT 1 FROM github_project_links WHERE id = ? AND deleted_at IS NULL AND publish_mode = ?)'
            : 'NOT EXISTS (SELECT 1 FROM github_project_links WHERE project_id = ? AND deleted_at IS NULL)'
        }`,
        params: [candidate.id, ...(previous ? [previous.id, previous.publish_mode] : [project.id])],
      },
      also: (committed) => [
        ...(endsAccess ? revokeProjectAccessStatements(db, project.id, now, user.id, committed) : []),
        db
          .prepare(
            `UPDATE github_sync_runs SET status = 'cancelled', error_code = 'source_changed', updated_at = ?1, finished_at = ?1
             WHERE link_id IN (SELECT id FROM github_project_links WHERE project_id = ?2)
               AND status IN ('queued', 'running', 'awaiting_approval') AND EXISTS (${committed.sql(3)})`,
          )
          .bind(now, project.id, ...committed.params),
        db
          .prepare(
            `UPDATE github_project_links SET deleted_at = ?1, enabled = 0, paused_reason = 'deleted', updated_at = ?1
             WHERE project_id = ?2 AND deleted_at IS NULL AND EXISTS (${committed.sql(3)})`,
          )
          .bind(now, project.id, ...committed.params),
        insertLink(db, project.id, link, committed),
        db
          .prepare(`DELETE FROM github_link_candidates WHERE project_id = ?1 AND EXISTS (${committed.sql(2)})`)
          .bind(project.id, ...committed.params),
        auditStatement(
          db,
          {
            actorUserId: user.id,
            action: 'project.management.github',
            targetType: 'project',
            targetId: project.id,
            metadata: {
              slug: project.slug,
              epoch,
              ...linkAudit(link),
              ...(input.autoPublish && { autoPublish: input.autoPublish }),
              endsAccess,
            },
            now,
          },
          { sql: committed.sql(8), params: committed.params },
        ),
      ],
    });
    if (!updated) throw projectConflict();
    return c.json({ project: await projectDetailJson(c, { ...access, project: updated }) });
  })

  /**
   * Sync and publication modes, pausing and resuming. Pausing is remediation; any other change makes
   * the caller the responsible person after the full check, with fresh proof of repository access.
   */
  .patch('/:projectId/github', async (c) => {
    const access = await requireProject(c, c.req.param('projectId'));
    const { project, user, role } = access;
    if (role && !ORG_MANAGERS.includes(role)) {
      throw new ApiError(403, 'forbidden', `Requires organization role: ${ORG_MANAGERS.join(' or ')}`);
    }
    const { installation_id, repository_id } = await requireLink(c, project);
    const { expectedSettingsVersion, ...input } = await readJson(c, linkUpdateSchema);
    const pauseOnly = Object.keys(input).length === 1 && input.enabled === false;
    if (!pauseOnly) await requireAuthoring(c, access, { publishes: true, github: true });
    const db = c.env.DB;
    const now = c.var.deps.now();
    // Somebody else may have turned automatic publication off, or paused the syncs, since the caller looked.
    const readLink = async () => {
      const link = await requireLink(c, project);
      if (!pauseOnly) requireSameSettings(linkSettingsVersion(link), expectedSettingsVersion);
      const syncMode = input.syncMode ?? link.sync_mode;
      const publishMode = input.publishMode ?? link.publish_mode;
      requireValidModes(project, syncMode, publishMode);
      if (!pauseOnly) requireSettingsVersion(expectedSettingsVersion);
      return { link, syncMode, publishMode, enabled: input.enabled ?? link.enabled === 1 };
    };
    await readLink();
    const accessGrant = pauseOnly
      ? null
      : await requireGrantedRepository(c, user.id, { kind: 'project', projectId: project.id }, installation_id, repository_id);

    const updated = await untilWritten(async () => {
      const { link, syncMode, publishMode, enabled } = await readLink();
      const startsReleases = publishMode === 'release' && link.publish_mode !== 'release';
      return writeIfUnchanged(
        db,
        'github_project_links',
        link,
        ['sync_mode', 'publish_mode', 'enabled', 'deleted_at'],
        {
          actorUserId: user.id,
          action: pauseOnly ? 'github.link.pause' : input.enabled === true && link.enabled !== 1 ? 'github.link.resume' : 'github.link.update',
          targetType: 'github_link',
          targetId: link.id,
          metadata: { projectId: project.id, changes: input },
          now,
        },
        (onlyIf) => [
          db
            .prepare(
              `UPDATE github_project_links SET sync_mode = ?1, publish_mode = ?2, enabled = ?3,
                 paused_reason = CASE WHEN ?3 = 1 THEN NULL ELSE COALESCE(?4, paused_reason) END,
                 paused_at = CASE WHEN ?3 = 1 THEN NULL ELSE COALESCE(paused_at, ?5) END,
                 responsible_user_id = CASE WHEN ?6 = 1 THEN responsible_user_id ELSE ?7 END,
                 linked_github_login = COALESCE(?8, linked_github_login),
                 last_release_published_at = CASE WHEN ?9 = 1 THEN MAX(COALESCE(last_release_published_at, 0), ?5)
                   ELSE last_release_published_at END,
                 publish_pending = CASE WHEN ?2 = 'push' AND publish_mode = 'push' THEN publish_pending ELSE 0 END,
                 last_checked_at = CASE WHEN ?6 = 1 THEN last_checked_at ELSE NULL END,
                 updated_at = ?5
               WHERE id = ?10 AND EXISTS (${onlyIf.sql(11)}) RETURNING *`,
            )
            .bind(
              syncMode,
              publishMode,
              Number(enabled),
              enabled ? null : 'paused_by_manager',
              now,
              Number(pauseOnly),
              user.id,
              accessGrant?.grant.github_login ?? null,
              Number(startsReleases),
              link.id,
              ...onlyIf.params,
            ),
          // A run or approval of a publication mode that was just turned off must not publish any more.
          db
            .prepare(
              `UPDATE github_sync_runs SET status = 'cancelled', error_code = 'source_changed', updated_at = ?1, finished_at = ?1
               WHERE link_id = ?2 AND ?3 = 1 AND status IN ('queued', 'running', 'awaiting_approval')
                 AND EXISTS (${onlyIf.sql(4)})`,
            )
            .bind(now, link.id, Number(publishMode !== link.publish_mode), ...onlyIf.params),
        ],
      );
    });
    return c.json({ link: linkJson(updated, { responsibleUsername: pauseOnly ? null : user.discord_username }) });
  })

  /**
   * Removing the link is remediation. The project stays GitHub-managed, and therefore read-only here,
   * until somebody connects a repository again or explicitly returns it to Ready by Daylight.
   */
  .delete('/:projectId/github', async (c) => {
    const { project, user, role } = await requireProject(c, c.req.param('projectId'));
    if (role && !ORG_MANAGERS.includes(role)) {
      throw new ApiError(403, 'forbidden', `Requires organization role: ${ORG_MANAGERS.join(' or ')}`);
    }
    const link = await requireLink(c, project);
    const db = c.env.DB;
    const now = c.var.deps.now();
    // The staged files of cancelled runs are deleted by the hourly recovery.
    await db.batch([
      db
        .prepare(
          `UPDATE github_project_links SET deleted_at = ?1, enabled = 0, updated_at = ?1,
             paused_reason = 'deleted' WHERE id = ?2`,
        )
        .bind(now, link.id),
      db
        .prepare(
          `UPDATE github_sync_runs SET status = 'cancelled', error_code = 'link_deleted', updated_at = ?1, finished_at = ?1
           WHERE link_id = ?2 AND status IN ('queued', 'running', 'awaiting_approval')`,
        )
        .bind(now, link.id),
      auditStatement(db, {
        actorUserId: user.id,
        action: 'github.link.delete',
        targetType: 'github_link',
        targetId: link.id,
        metadata: { projectId: project.id, repository: link.repository_full_name },
        now,
      }),
    ]);
    return c.json({ ok: true });
  })

  /** Manual sync: brings the draft to the branch head when the consumer runs. It never publishes. */
  .post('/:projectId/github/sync', async (c) => {
    const { project, user } = await requireGitHubAuthoring(c, c.req.param('projectId'));
    const link = await requireLink(c, project);
    if (link.enabled !== 1) throw new ApiError(409, 'link_paused', 'Resume the link first');
    if (!githubConfig(c.env)) throw new ApiError(503, 'not_configured', 'GitHub sync is not configured');
    await readJson(c, syncSchema);
    return c.json(await requestRun(c, project, link, user.id, 'draft'), 202);
  })

  /**
   * Publishes the repository's latest release, for links that publish releases. This is a publication,
   * so it is confirmed explicitly; relaxations still wait for an approval.
   */
  .post('/:projectId/github/publish-release', async (c) => {
    const access = await requireGitHubAuthoring(c, c.req.param('projectId'));
    const { project, user } = access;
    const link = await requireLink(c, project);
    await readJson(c, publishReleaseSchema);
    if (link.enabled !== 1) throw new ApiError(409, 'link_paused', 'Resume the link first');
    if (!githubConfig(c.env)) throw new ApiError(503, 'not_configured', 'GitHub sync is not configured');
    if (link.publish_mode !== 'release') {
      throw new ApiError(409, 'release_publishing_off', 'This link does not publish releases');
    }
    return c.json(await requestRun(c, project, link, user.id, 'release'), 202);
  })

  .get('/:projectId/github/runs', async (c) => {
    const access = await requireProject(c, c.req.param('projectId'));
    requireNoGuest(access);
    const { project } = access;
    const limit = Math.min(Math.max(Number(c.req.query('limit')) || 20, 1), 100);
    const { results } = await c.env.DB.prepare(
      `SELECT r.* FROM github_sync_runs r JOIN github_project_links l ON l.id = r.link_id
       WHERE l.project_id = ? ORDER BY r.created_at DESC, r.rowid DESC LIMIT ?`,
    )
      .bind(project.id, limit)
      .all<GitHubRunRow>();
    return c.json({ runs: results.map((run) => runJson(run)) });
  })

  .get('/:projectId/github/runs/:runId', async (c) => {
    const access = await requireProject(c, c.req.param('projectId'));
    requireNoGuest(access);
    const { project } = access;
    const { run } = await requireRun(c, project, c.req.param('runId'));
    return c.json({ run: runJson(run, true) });
  })

  /** A person approves what automation must not publish alone. */
  .post('/:projectId/github/runs/:runId/approve', async (c) => {
    const access = await requireGitHubAuthoring(c, c.req.param('projectId'));
    const { project, user } = access;
    const org = requireOrgAccess(access);
    const { run, link } = await requireRun(c, project, c.req.param('runId'));
    const input = await readJson(c, approveSchema);
    const result = await approveRun(c, {
      run,
      link,
      project,
      org,
      user,
      acknowledgement: input.acknowledgeNewlyAllowed,
    });
    return c.json({ ...result, run: runJson((await getRun(c, run.id))!) });
  })

  /** Rejecting is remediation: any owner or manager may refuse a change. */
  .post('/:projectId/github/runs/:runId/reject', async (c) => {
    const access = await requireProject(c, c.req.param('projectId'));
    const { project, user, role } = access;
    const org = requireOrgAccess(access);
    if (!role || !ORG_MANAGERS.includes(role)) {
      throw new ApiError(403, 'forbidden', `Requires organization role: ${ORG_MANAGERS.join(' or ')}`);
    }
    const { run, link } = await requireRun(c, project, c.req.param('runId'));
    const { reason } = await readJson(c, rejectSchema);
    await rejectRun(c, { run, link, project, org, user, reason });
    return c.json({ run: runJson((await getRun(c, run.id))!) });
  });
