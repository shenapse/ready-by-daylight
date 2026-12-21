import { SAFE_SLUG } from '@rbd/core';
import { Hono } from 'hono';
import { deleteCookie } from 'hono/cookie';
import { z } from 'zod';
import { randomToken, verifyHmacSha256 } from '../crypto.js';
import { auditStatement, isUniqueViolation } from '../db.js';
import { requireOrgWriteEligible } from '../eligibility.js';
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
  isValidBranch,
  linkJson,
  MANUAL_SYNC_COOLDOWN_MS,
  normalizeDirectory,
  rejectRun,
  runJson,
} from '../github/sync.js';
import { ApiError, notFound, rateLimited, readJson } from '../http.js';
import {
  ANY_MEMBER,
  currentUser,
  GITHUB_STATE_COOKIE,
  issueCookie,
  ORG_MANAGERS,
  readCookie,
  requireOrgRole,
} from '../middleware.js';
import type {
  AppContext,
  AppEnv,
  GitHubGrantRepository,
  GitHubGrantRow,
  GitHubLinkRow,
  GitHubRunRow,
  OrgRow,
} from '../types.js';

const MAX_INSTALLATIONS = 20;
const MAX_REPOSITORY_PAGES = 5;
const MAX_GRANT_REPOSITORIES = 500;

function requireActiveOrg(org: OrgRow): void {
  if (org.suspended_at !== null) {
    throw new ApiError(403, 'org_suspended', 'This organization is suspended');
  }
}

const redirectUri = (c: AppContext): string =>
  c.env.GITHUB_OAUTH_REDIRECT_URI ||
  new URL('/api/github/callback', c.env.PUBLIC_BASE_URL || c.req.url).href;

const organizerRedirect = (c: AppContext, result: string, orgSlug?: string) =>
  c.redirect(
    `/organizer?${new URLSearchParams({ ...(orgSlug && { org: orgSlug }), github: result })}`,
  );

/** Owners and managers who may link repositories: the same bar as publishing. */
async function requireLinkManager(c: AppContext, orgSlug: string) {
  const access = await requireOrgRole(c, orgSlug, ORG_MANAGERS);
  requireActiveOrg(access.org);
  await requireOrgWriteEligible(c, access, { publishes: true });
  return access;
}

// ---------------------------------------------------------------------------
// Browser redirects and the webhook (mounted at /api/github)
// ---------------------------------------------------------------------------

export const githubRoutes = new Hono<AppEnv>()
  /**
   * Starts GitHub user authorization (or the App installation with `install=1`). The state is bound
   * to this session and organization in a signed, short-lived cookie.
   */
  .get('/connect', async (c) => {
    const orgSlug = c.req.query('org') ?? '';
    const config = githubConfig(c.env);
    if (!config) return organizerRedirect(c, 'not_configured', orgSlug);
    let userId: string;
    try {
      ({ user: { id: userId } } = await requireLinkManager(c, orgSlug));
    } catch (error) {
      if (error instanceof ApiError) return organizerRedirect(c, error.code, orgSlug);
      throw error;
    }
    const nonce = randomToken();
    await issueCookie(c, 'github', userId, { nonce, org: orgSlug });
    const install = c.req.query('install') === '1' ? installUrl(config, nonce) : null;
    return c.redirect(install ?? authorizeUrl(config, redirectUri(c), nonce));
  })

  /**
   * GitHub returns here after authorization (and after installation, when the App requests user
   * authorization during installation). Lists what this user can access through the App, stores it
   * as a 30-minute grant for the organization, then forgets the user's token.
   */
  .get('/callback', async (c) => {
    const claims = await readCookie(c, 'github');
    deleteCookie(c, GITHUB_STATE_COOKIE, { path: '/' });
    const orgSlug = claims?.org;
    const config = githubConfig(c.env);
    if (!config) return organizerRedirect(c, 'not_configured', orgSlug);
    const { code, state, error } = c.req.query();
    if (error || !code) return organizerRedirect(c, 'cancelled', orgSlug);
    if (!claims?.nonce || !orgSlug || claims.nonce !== state) {
      return organizerRedirect(c, 'state_mismatch', orgSlug);
    }
    const user = await currentUser(c);
    if (!user || user.id !== claims.sub) return organizerRedirect(c, 'session_mismatch', orgSlug);

    let org: OrgRow;
    try {
      ({ org } = await requireLinkManager(c, orgSlug));
    } catch (err) {
      if (err instanceof ApiError) return organizerRedirect(c, err.code, orgSlug);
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
        return organizerRedirect(c, 'failed', orgSlug);
      }
      throw err;
    }

    const db = c.env.DB;
    const now = deps.now();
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
      db.prepare('DELETE FROM github_access_grants WHERE user_id = ? AND org_id = ?').bind(user.id, org.id),
      db
        .prepare(
          `INSERT INTO github_access_grants (id, user_id, org_id, github_user_id, github_login,
             repositories_json, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          crypto.randomUUID(),
          user.id,
          org.id,
          githubUser!.id,
          githubUser!.login,
          JSON.stringify(repositories),
          now,
          now + GRANT_TTL_MS,
        ),
      auditStatement(db, {
        actorUserId: user.id,
        action: 'github.grant',
        targetType: 'organization',
        targetId: org.id,
        metadata: {
          orgSlug: org.slug,
          githubLogin: githubUser!.login,
          installations: installations.length,
          repositories: repositories.length,
        },
        now,
      }),
    ]);
    return organizerRedirect(c, 'authorized', org.slug);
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
// Organization routes (mounted at /api/orgs)
// ---------------------------------------------------------------------------

const linkSchema = z.object({
  rulesetSlug: z
    .string()
    .max(64)
    .regex(SAFE_SLUG, 'Use lowercase words joined by "-" as the ruleset slug'),
  installationId: z.number().int().positive(),
  repositoryId: z.number().int().positive(),
  branch: z.string().trim().refine(isValidBranch, 'Not a valid branch name'),
  directory: z.string().max(200).default(''),
  trigger: z.enum(['push', 'release']),
});

const linkUpdateSchema = z
  .object({
    branch: z.string().trim().refine(isValidBranch, 'Not a valid branch name'),
    directory: z.string().max(200),
    trigger: z.enum(['push', 'release']),
    enabled: z.boolean(),
  })
  .partial()
  .strict();

const approveSchema = z.object({
  acknowledgeNewlyAllowed: z.string().max(64).optional(),
  overrideHotfix: z.boolean().optional(),
});
const rejectSchema = z.object({ reason: z.string().trim().max(500).optional() });

async function freshGrant(c: AppContext, userId: string, orgId: string): Promise<GitHubGrantRow | null> {
  return c.env.DB.prepare(
    `SELECT * FROM github_access_grants WHERE user_id = ? AND org_id = ? AND expires_at > ?
     ORDER BY created_at DESC LIMIT 1`,
  )
    .bind(userId, orgId, c.var.deps.now())
    .first<GitHubGrantRow>();
}

async function requireLink(c: AppContext, org: OrgRow, linkId: string): Promise<GitHubLinkRow> {
  const link = await getLink(c, linkId);
  if (!link || link.org_id !== org.id || link.deleted_at !== null) throw notFound('GitHub link');
  return link;
}

async function requireRun(c: AppContext, org: OrgRow, runId: string): Promise<GitHubRunRow> {
  const run = await getRun(c, runId);
  if (!run || run.org_id !== org.id) throw notFound('Sync run');
  return run;
}

/** Checks that the repository is in the caller's fresh grant and that its installation is usable. */
async function requireGrantedRepository(
  c: AppContext,
  userId: string,
  org: OrgRow,
  installationId: number,
  repositoryId: number,
): Promise<{ repository: GitHubGrantRepository; grant: GitHubGrantRow }> {
  const grant = await freshGrant(c, userId, org.id);
  const repository = grant
    ? (JSON.parse(grant.repositories_json) as GitHubGrantRepository[]).find(
        (r) => r.repositoryId === repositoryId && r.installationId === installationId,
      )
    : undefined;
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

export const githubOrgRoutes = new Hono<AppEnv>()
  /** Links, their latest runs and, for managers, the caller's current repository grant. */
  .get('/:orgSlug/github', async (c) => {
    const { org, user, role } = await requireOrgRole(c, c.req.param('orgSlug'), ANY_MEMBER);
    const db = c.env.DB;
    const config = githubConfig(c.env);
    const { results: links } = await db
      .prepare(
        `SELECT l.*, u.discord_username AS responsible_username,
           (SELECT COUNT(*) FROM github_sync_runs r
            WHERE r.link_id = l.id AND r.status = 'awaiting_approval') AS pending_approvals
         FROM github_ruleset_links l LEFT JOIN users u ON u.id = l.responsible_user_id
         WHERE l.org_id = ? AND l.deleted_at IS NULL ORDER BY l.ruleset_slug`,
      )
      .bind(org.id)
      .all<GitHubLinkRow & { responsible_username: string | null; pending_approvals: number }>();
    const latestRuns = await Promise.all(
      links.map((link) =>
        db
          .prepare('SELECT * FROM github_sync_runs WHERE link_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1')
          .bind(link.id)
          .first<GitHubRunRow>(),
      ),
    );
    const canManage = ORG_MANAGERS.includes(role);
    const grant = canManage ? await freshGrant(c, user.id, org.id) : null;
    return c.json({
      configured: config !== null,
      canInstall: config?.appSlug != null,
      canManage,
      links: links.map((link, i) =>
        linkJson(link, {
          responsibleUsername: link.responsible_username,
          latestRun: latestRuns[i],
          pendingApprovals: Number(link.pending_approvals),
        }),
      ),
      grant: grant && {
        githubLogin: grant.github_login,
        expiresAt: grant.expires_at,
        repositories: JSON.parse(grant.repositories_json) as GitHubGrantRepository[],
      },
    });
  })

  .post('/:orgSlug/github/links', async (c) => {
    const { org, user } = await requireLinkManager(c, c.req.param('orgSlug'));
    const input = await readJson(c, linkSchema);
    const directory = normalizeDirectory(input.directory);
    if (directory === null) {
      throw new ApiError(400, 'invalid_request', 'directory: Use a relative folder path such as "balancing"');
    }
    const { repository, grant } = await requireGrantedRepository(
      c,
      user.id,
      org,
      input.installationId,
      input.repositoryId,
    );
    const db = c.env.DB;
    const now = c.var.deps.now();
    const id = crypto.randomUUID();
    let link: GitHubLinkRow;
    try {
      const [inserted] = await db.batch<GitHubLinkRow>([
        db
          .prepare(
            `INSERT INTO github_ruleset_links (id, org_id, ruleset_slug, installation_id, repository_id,
               repository_full_name, branch, directory, trigger_event, responsible_user_id,
               linked_github_login, created_by_user_id, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?10, ?12, ?12) RETURNING *`,
          )
          .bind(
            id,
            org.id,
            input.rulesetSlug,
            input.installationId,
            input.repositoryId,
            repository.fullName,
            input.branch,
            directory,
            input.trigger,
            user.id,
            grant.github_login,
            now,
          ),
        auditStatement(db, {
          actorUserId: user.id,
          action: 'github.link.create',
          targetType: 'github_link',
          targetId: id,
          metadata: {
            orgSlug: org.slug,
            rulesetSlug: input.rulesetSlug,
            repositoryId: input.repositoryId,
            repository: repository.fullName,
            branch: input.branch,
            directory,
            trigger: input.trigger,
            githubLogin: grant.github_login,
          },
          now,
        }),
      ]);
      link = inserted!.results[0]!;
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ApiError(409, 'link_exists', `${input.rulesetSlug} already has a GitHub link`);
      }
      throw error;
    }
    return c.json({ link: linkJson(link, { responsibleUsername: user.discord_username }) }, 201);
  })

  /**
   * Pausing is remediation and needs only the manager role. Any other change, including resuming,
   * makes the caller the responsible manager after the full eligibility check.
   */
  .patch('/:orgSlug/github/links/:linkId', async (c) => {
    const orgSlug = c.req.param('orgSlug');
    const access = await requireOrgRole(c, orgSlug, ORG_MANAGERS);
    const { org, user } = access;
    const link = await requireLink(c, org, c.req.param('linkId'));
    const input = await readJson(c, linkUpdateSchema);
    const pauseOnly = Object.keys(input).length === 1 && input.enabled === false;
    if (!pauseOnly) {
      requireActiveOrg(org);
      await requireOrgWriteEligible(c, access, { publishes: true });
    }
    const directory = input.directory === undefined ? link.directory : normalizeDirectory(input.directory);
    if (directory === null) {
      throw new ApiError(400, 'invalid_request', 'directory: Use a relative folder path such as "balancing"');
    }
    const accessGrant = pauseOnly ? null : await requireGrantedRepository(
      c, user.id, org, link.installation_id, link.repository_id,
    );
    const db = c.env.DB;
    const now = c.var.deps.now();
    const enabled = input.enabled ?? link.enabled === 1;
    const sourceChanged =
      (input.branch !== undefined && input.branch !== link.branch) ||
      directory !== link.directory ||
      (input.trigger !== undefined && input.trigger !== link.trigger_event);
    const [updated] = await db.batch<GitHubLinkRow>([
      db
        .prepare(
          `UPDATE github_ruleset_links SET branch = ?1, directory = ?2, trigger_event = ?3, enabled = ?4,
             paused_reason = CASE WHEN ?4 = 1 THEN NULL ELSE COALESCE(?5, paused_reason) END,
             paused_at = CASE WHEN ?4 = 1 THEN NULL ELSE COALESCE(paused_at, ?6) END,
             responsible_user_id = CASE WHEN ?7 = 1 THEN responsible_user_id ELSE ?8 END,
             linked_github_login = COALESCE(?11, linked_github_login),
             last_synced_sha = CASE WHEN ?9 = 1 THEN NULL ELSE last_synced_sha END,
             last_release_tag = CASE WHEN ?9 = 1 THEN NULL ELSE last_release_tag END,
             last_checked_at = CASE WHEN ?9 = 1 THEN NULL ELSE last_checked_at END,
             last_synced_tree_sha = CASE WHEN ?9 = 1 THEN NULL ELSE last_synced_tree_sha END,
             last_release_published_at = CASE WHEN ?9 = 1 THEN NULL ELSE last_release_published_at END,
             last_error_code = CASE WHEN ?4 = 1 THEN NULL ELSE last_error_code END,
             last_error_message = CASE WHEN ?4 = 1 THEN NULL ELSE last_error_message END,
             updated_at = ?6
           WHERE id = ?10 RETURNING *`,
        )
        .bind(
          input.branch ?? link.branch,
          directory,
          input.trigger ?? link.trigger_event,
          Number(enabled),
          enabled ? null : 'paused_by_manager',
          now,
          Number(pauseOnly),
          user.id,
          Number(sourceChanged),
          link.id,
          accessGrant?.grant.github_login ?? null,
        ),
      db.prepare(
        `UPDATE github_sync_runs SET status = 'cancelled', error_code = 'source_changed',
           updated_at = ?1, finished_at = ?1
         WHERE link_id = ?2 AND ?3 = 1 AND status IN ('queued', 'running', 'awaiting_approval')`,
      ).bind(now, link.id, Number(sourceChanged)),
      auditStatement(db, {
        actorUserId: user.id,
        action: pauseOnly ? 'github.link.pause' : input.enabled === true && link.enabled !== 1 ? 'github.link.resume' : 'github.link.update',
        targetType: 'github_link',
        targetId: link.id,
        metadata: { orgSlug: org.slug, rulesetSlug: link.ruleset_slug, changes: { ...input, directory } },
        now,
      }),
    ]);
    const row = updated!.results[0]!;
    return c.json({ link: linkJson(row, { responsibleUsername: pauseOnly ? null : user.discord_username }) });
  })

  /** Removing a link is remediation. Its history stays; waiting approvals are cancelled. */
  .delete('/:orgSlug/github/links/:linkId', async (c) => {
    const { org, user } = await requireOrgRole(c, c.req.param('orgSlug'), ORG_MANAGERS);
    const link = await requireLink(c, org, c.req.param('linkId'));
    const db = c.env.DB;
    const now = c.var.deps.now();
    const { results: staged } = await db
      .prepare(
        `SELECT staging_r2_key FROM github_sync_runs WHERE link_id = ? AND staging_r2_key IS NOT NULL`,
      )
      .bind(link.id)
      .all<{ staging_r2_key: string }>();
    await db.batch([
      db
        .prepare(
          `UPDATE github_ruleset_links SET deleted_at = ?1, enabled = 0, updated_at = ?1,
             paused_reason = 'deleted' WHERE id = ?2`,
        )
        .bind(now, link.id),
      db
        .prepare(
          `UPDATE github_sync_runs SET status = 'cancelled', error_code = 'link_deleted',
             staging_r2_key = NULL, updated_at = ?1, finished_at = ?1
           WHERE link_id = ?2 AND status IN ('queued', 'awaiting_approval')`,
        )
        .bind(now, link.id),
      auditStatement(db, {
        actorUserId: user.id,
        action: 'github.link.delete',
        targetType: 'github_link',
        targetId: link.id,
        metadata: { orgSlug: org.slug, rulesetSlug: link.ruleset_slug, repository: link.repository_full_name },
        now,
      }),
    ]);
    if (staged.length > 0) await c.env.STORAGE.delete(staged.map((r) => r.staging_r2_key));
    return c.json({ ok: true });
  })

  /** Manual sync: the consumer pins the branch head (or the latest release) when it runs. */
  .post('/:orgSlug/github/links/:linkId/sync', async (c) => {
    const { org, user } = await requireLinkManager(c, c.req.param('orgSlug'));
    const link = await requireLink(c, org, c.req.param('linkId'));
    if (link.enabled !== 1) throw new ApiError(409, 'link_paused', 'Resume the link first');
    if (!githubConfig(c.env)) throw new ApiError(503, 'not_configured', 'GitHub sync is not configured');
    const db = c.env.DB;
    const now = c.var.deps.now();
    const pending = await db
      .prepare(
        `SELECT * FROM github_sync_runs WHERE link_id = ? AND status IN ('queued', 'running')
         ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      )
      .bind(link.id)
      .first<GitHubRunRow>();
    if (pending) return c.json({ run: runJson(pending), alreadyQueued: true }, 202);
    const lastManual = await db
      .prepare(
        `SELECT MAX(created_at) AS at FROM github_sync_runs WHERE link_id = ? AND source = 'manual'`,
      )
      .bind(link.id)
      .first<number | null>('at');
    if (lastManual !== null && lastManual > now - MANUAL_SYNC_COOLDOWN_MS) {
      throw rateLimited(Math.ceil((lastManual + MANUAL_SYNC_COOLDOWN_MS - now) / 1000));
    }
    const runId = await createRun(c, { link, source: 'manual', requestedByUserId: user.id });
    await auditStatement(db, {
      actorUserId: user.id,
      action: 'github.sync.request',
      targetType: 'github_link',
      targetId: link.id,
      metadata: { orgSlug: org.slug, rulesetSlug: link.ruleset_slug, runId },
      now,
    }).run();
    return c.json({ run: runJson((await getRun(c, runId))!) }, 202);
  })

  .get('/:orgSlug/github/links/:linkId/runs', async (c) => {
    const { org } = await requireOrgRole(c, c.req.param('orgSlug'), ANY_MEMBER);
    const link = await requireLink(c, org, c.req.param('linkId'));
    const limit = Math.min(Math.max(Number(c.req.query('limit')) || 20, 1), 100);
    const { results } = await c.env.DB.prepare(
      'SELECT * FROM github_sync_runs WHERE link_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?',
    )
      .bind(link.id, limit)
      .all<GitHubRunRow>();
    return c.json({ runs: results.map((run) => runJson(run)) });
  })

  .get('/:orgSlug/github/runs/:runId', async (c) => {
    const { org } = await requireOrgRole(c, c.req.param('orgSlug'), ANY_MEMBER);
    const run = await requireRun(c, org, c.req.param('runId'));
    return c.json({ run: runJson(run, true) });
  })

  /** A person approves what automation must not publish alone. */
  .post('/:orgSlug/github/runs/:runId/approve', async (c) => {
    const { org, user } = await requireLinkManager(c, c.req.param('orgSlug'));
    const run = await requireRun(c, org, c.req.param('runId'));
    const link = await requireLink(c, org, run.link_id);
    const input = await readJson(c, approveSchema);
    const result = await approveRun(c, {
      run,
      link,
      org,
      user,
      acknowledgement: input.acknowledgeNewlyAllowed,
      overrideHotfix: input.overrideHotfix,
    });
    return c.json({ ...result, run: runJson((await getRun(c, run.id))!) });
  })

  /** Rejecting is remediation: any owner or manager may refuse a change. */
  .post('/:orgSlug/github/runs/:runId/reject', async (c) => {
    const { org, user } = await requireOrgRole(c, c.req.param('orgSlug'), ORG_MANAGERS);
    const run = await requireRun(c, org, c.req.param('runId'));
    const link = await requireLink(c, org, run.link_id);
    const { reason } = await readJson(c, rejectSchema);
    await rejectRun(c, { run, link, org, user, reason });
    return c.json({ run: runJson((await getRun(c, run.id))!) });
  });
