/**
 * GitHub App read-only sync: a GitHub-managed project follows one directory of one branch.
 *
 * Webhook (signed) → run row in D1 → Cloudflare Queue → `processRun`:
 *   1. re-check the link's responsible person: their eligibility and MFA, and in an organization the
 *      owner or manager role and the organization itself (else pause the link);
 *   2. mint an installation token limited to that repository and to read access;
 *   3. pin the commit: the branch head now (`draft` runs), or the release's tag (`release` runs). The
 *      branch head is authoritative, so webhooks arriving out of order or in bursts collapse into one;
 *   4. read only the balancing files of the directory, by blob SHA, within the project's limits;
 *   5. `draft` runs store the files as the project's draft. By default that is all: a person reviews
 *      and publishes it. `release` runs never touch the draft.
 *   6. Organizations can choose to publish pushes or releases automatically, with the same code as a
 *      web upload. A draft run that a person asked for ("Sync now") never publishes. Anything that newly allows content or relaxes a restriction still
 *      waits for a person. A live hotfix stays in force on the new version and holds nothing up.
 * The hourly cron catches up on missed deliveries and restarts stuck runs.
 */
import {
  BUNDLE_LIMITS,
  BundleError,
  type BalancingFileMap,
  compileFor,
  type CompiledRuleset,
  diffCompiledRulesets,
  packBundleZip,
  type PublicationReview,
  reviewPublication,
  unpackBundleZip,
  type ValidationDiagnostic,
} from '@rbd/core';
import type { LocalizedText } from '@rbd/catalog';
import { decodeBase64, sha256Hex } from '../crypto.js';
import { auditStatement, effectiveVisibility, type OnlyIf } from '../db.js';
import { hotfixSubstance, parseHotfix } from '../hotfixes.js';
import { ApiError } from '../http.js';
import {
  compileProject,
  findProject,
  findSnapshot,
  loadSnapshotFiles,
  maxProjectBytes,
  onlyFilesDiffer,
  packProjectFiles,
  projectAccess,
  requireAuthoring,
  writeSource,
} from '../projects.js';
import {
  findRuleset,
  latestVersion,
  listVersions,
  loadCompiled,
  loadSourceZip,
  publishVersion,
  versionTagSchema,
} from '../rulesets.js';
import { linkSettingsVersion } from '../settings.js';
import type {
  AppDeps,
  Env,
  GitHubApprovalReason,
  GitHubLinkRow,
  GitHubRunPurpose,
  GitHubRunRow,
  GitHubRunSource,
  GitHubRunStatus,
  OrgRow,
  ProjectRow,
  ServiceContext,
  UserRow,
  VersionRow,
} from '../types.js';
import {
  encodePath,
  type GitHubConfig,
  githubConfig,
  GitHubError,
  githubRequest,
  type GitHubRelease,
  type GitHubRepository,
  type GitHubTree,
  installationToken,
} from './client.js';

export const GRANT_TTL_MS = 30 * 60_000;
const LOCK_MS = 10 * 60_000;
export const MAX_ATTEMPTS = 5;
/** Pushes in quick succession are processed once, after this delay. */
export const WEBHOOK_DELAY_SECONDS = 20;
const STUCK_MS = 30 * 60_000;
const RECOVERY_INTERVAL_MS = 50 * 60_000;
const RECOVERY_BATCH = 20;
/** Fewer than the bundle limit: every file is one GitHub request (Workers subrequest limits). */
export const MAX_SYNC_FILES = 150;
const MAX_DIRECTORY_DEPTH = 8;
const MAX_STORED_JSON = 300_000;
export const MANUAL_SYNC_COOLDOWN_MS = 60_000;
const HISTORY_DAYS = 180;
/** Syncs started per hour for one responsible account, across all of its links. The rest wait. */
export const ACCOUNT_SYNCS_PER_HOUR = 60;
const HOUR_MS = 60 * 60_000;

export const serviceContext = (env: Env, deps: AppDeps): ServiceContext => ({ env, var: { deps } });

/** A sync failure with a stable code. `pause` also disables the link until a manager resumes it. */
export class SyncError extends Error {
  override readonly name = 'SyncError';

  constructor(
    readonly code: string,
    message: string,
    readonly options: {
      retryable?: boolean;
      pause?: boolean;
      diagnostics?: ValidationDiagnostic[];
      retryAfterSeconds?: number;
      /** The newest repository state itself is unusable, not the way to it. */
      source?: boolean;
    } = {},
  ) {
    super(message);
  }
}

// ---------------------------------------------------------------------------
// Validation shared with the routes
// ---------------------------------------------------------------------------

/** A Git branch name, conservatively: no `..`, no leading or trailing `/`, no `.lock` suffix. */
export function isValidBranch(branch: string): boolean {
  return (
    branch.length > 0 &&
    branch.length <= 200 &&
    /^[A-Za-z0-9._\/-]+$/.test(branch) &&
    !branch.startsWith('/') &&
    !branch.endsWith('/') &&
    !branch.startsWith('-') &&
    !branch.includes('..') &&
    !branch.includes('//') &&
    !branch.endsWith('.lock') &&
    !branch.split('/').some((segment) => segment.startsWith('.'))
  );
}

/** `''` for the repository root, else a relative POSIX path without `.`/`..` or hidden segments. */
export function normalizeDirectory(directory: string): string | null {
  const trimmed = directory.trim().replace(/^\.?\/+/, '').replace(/\/+$/, '');
  if (trimmed === '' || trimmed === '.') return '';
  if (trimmed.length > 200 || !/^[A-Za-z0-9._\/ -]+$/.test(trimmed)) return null;
  const segments = trimmed.split('/');
  if (segments.length > MAX_DIRECTORY_DEPTH) return null;
  if (segments.some((s) => s === '' || s === '.' || s === '..' || s.startsWith('.'))) return null;
  return segments.join('/');
}

/** Only the files the compiler reads: YAML anywhere, Markdown changelogs. No hidden paths. */
export function isBalancingPath(path: string): boolean {
  if (path.split('/').some((segment) => segment.startsWith('.') || segment === '')) return false;
  return /\.ya?ml$/.test(path) || /^changelog\/[^/]+\.md$/.test(path);
}

const touchesDirectory = (file: string, directory: string): boolean =>
  directory === '' || file === directory || file.startsWith(`${directory}/`);

// ---------------------------------------------------------------------------
// Rows and JSON
// ---------------------------------------------------------------------------

export const getLink = (ctx: ServiceContext, id: string) =>
  ctx.env.DB.prepare('SELECT * FROM github_project_links WHERE id = ?').bind(id).first<GitHubLinkRow>();

export const getRun = (ctx: ServiceContext, id: string) =>
  ctx.env.DB.prepare('SELECT * FROM github_sync_runs WHERE id = ?').bind(id).first<GitHubRunRow>();

const parseJson = <T>(text: string | null): T | null => (text === null ? null : (JSON.parse(text) as T));

/** Stored only when small enough for a D1 row. */
const storableJson = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  const text = JSON.stringify(value);
  return text.length <= MAX_STORED_JSON ? text : null;
};

export const linkJson = (
  link: GitHubLinkRow,
  extra: { responsibleUsername?: string | null; latestRun?: GitHubRunRow | null; pendingApprovals?: number } = {},
) => ({
  id: link.id,
  projectId: link.project_id,
  installationId: link.installation_id,
  repositoryId: link.repository_id,
  repositoryFullName: link.repository_full_name,
  branch: link.branch,
  directory: link.directory,
  syncMode: link.sync_mode,
  publishMode: link.publish_mode,
  enabled: link.enabled === 1,
  settingsVersion: linkSettingsVersion(link),
  pausedReason: link.paused_reason,
  pausedAt: link.paused_at,
  responsibleUserId: link.responsible_user_id,
  responsibleUsername: extra.responsibleUsername ?? null,
  linkedGithubLogin: link.linked_github_login,
  lastSyncedSha: link.last_synced_sha,
  lastSyncedAt: link.last_synced_at,
  sourceErrorCode: link.source_error_code,
  lastVersionId: link.last_version_id,
  lastReleaseTag: link.last_release_tag,
  lastCheckedAt: link.last_checked_at,
  lastErrorCode: link.last_error_code,
  lastErrorMessage: link.last_error_message,
  latestRun: extra.latestRun ? runJson(extra.latestRun) : null,
  pendingApprovals: extra.pendingApprovals ?? 0,
  createdAt: link.created_at,
  updatedAt: link.updated_at,
});

export const runJson = (run: GitHubRunRow, detail = false) => ({
  id: run.id,
  linkId: run.link_id,
  purpose: run.purpose,
  source: run.source,
  status: run.status,
  eventSha: run.event_sha,
  commitSha: run.commit_sha,
  releaseTag: run.release_tag,
  commitMessage: run.commit_message,
  attempts: run.attempts,
  errorCode: run.error_code,
  errorMessage: run.error_message,
  versionTag: run.version_tag,
  versionId: run.version_id,
  approvalReasons: parseJson<GitHubApprovalReason[]>(run.approval_reasons_json) ?? [],
  requestedByUserId: run.requested_by_user_id,
  decidedByUserId: run.decided_by_user_id,
  decidedAt: run.decided_at,
  supersededByRunId: run.superseded_by_run_id,
  createdAt: run.created_at,
  updatedAt: run.updated_at,
  finishedAt: run.finished_at,
  ...(detail && {
    diagnostics: parseJson<ValidationDiagnostic[]>(run.diagnostics_json) ?? [],
    review: parseJson<unknown>(run.review_json),
    diff: parseJson<unknown>(run.diff_json),
  }),
});

// ---------------------------------------------------------------------------
// Creating and sending runs
// ---------------------------------------------------------------------------

export interface NewRun {
  link: GitHubLinkRow;
  source: GitHubRunSource;
  purpose: GitHubRunPurpose;
  deliveryId?: string | null;
  eventSha?: string | null;
  releaseTag?: string | null;
  releasePublishedAt?: number | null;
  commitMessage?: string | null;
  requestedByUserId?: string | null;
}

export function insertRunStatement(ctx: ServiceContext, run: NewRun, id: string, now: number) {
  return ctx.env.DB.prepare(
    `INSERT INTO github_sync_runs (id, link_id, purpose, source, delivery_id, event_sha, release_tag,
       release_published_at, commit_message, requested_by_user_id, status, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'queued', ?11, ?11)`,
  ).bind(
    id,
    run.link.id,
    run.purpose,
    run.source,
    run.deliveryId ?? null,
    run.eventSha ?? null,
    run.releaseTag ?? null,
    run.releasePublishedAt ?? null,
    run.commitMessage?.split('\n')[0]?.slice(0, 200) ?? null,
    run.requestedByUserId ?? null,
    now,
  );
}

/**
 * Hands a run to the queue. A failure is only logged: the run stays `queued` in D1 and the cron
 * sends it again.
 */
export async function sendRun(env: Env, runId: string, delaySeconds = 0): Promise<boolean> {
  if (!env.GITHUB_SYNC_QUEUE) {
    console.error('GITHUB_SYNC_QUEUE is not bound; run stays queued', runId);
    return false;
  }
  try {
    await env.GITHUB_SYNC_QUEUE.send({ runId }, delaySeconds > 0 ? { delaySeconds } : undefined);
    return true;
  } catch (error) {
    console.error('Could not enqueue GitHub sync run', runId, error);
    return false;
  }
}

export async function createRun(ctx: ServiceContext, run: NewRun, delaySeconds = 0): Promise<string> {
  const id = crypto.randomUUID();
  await insertRunStatement(ctx, run, id, ctx.var.deps.now()).run();
  await sendRun(ctx.env, id, delaySeconds);
  return id;
}

// ---------------------------------------------------------------------------
// Pausing links
// ---------------------------------------------------------------------------

/**
 * Disables matching links (enabled ones only) and records why. A person must resume a paused link,
 * which makes them its responsible person after their own eligibility check. The project stays
 * GitHub-managed: a paused link never hands the files back to web uploads or MCP.
 */
export async function pauseLinks(
  ctx: ServiceContext,
  where: { sql: string; params: unknown[] },
  reason: string,
  actorUserId: string | null,
): Promise<number> {
  const db = ctx.env.DB;
  const now = ctx.var.deps.now();
  const { results } = await db
    .prepare(
      `UPDATE github_project_links SET enabled = 0, paused_reason = ?1, paused_at = ?2, updated_at = ?2
       WHERE enabled = 1 AND deleted_at IS NULL AND (${where.sql}) RETURNING id, project_id`,
    )
    .bind(reason, now, ...where.params)
    .all<{ id: string; project_id: string }>();
  if (results.length > 0) {
    await db.batch(
      results.map((link) =>
        auditStatement(db, {
          actorUserId,
          action: 'github.link.pause',
          targetType: 'github_link',
          targetId: link.id,
          metadata: { projectId: link.project_id, reason },
          now,
        }),
      ),
    );
  }
  return results.length;
}

// ---------------------------------------------------------------------------
// Webhook events
// ---------------------------------------------------------------------------

interface PushPayload {
  ref?: string;
  after?: string;
  deleted?: boolean;
  repository?: { id?: number };
  installation?: { id?: number };
  head_commit?: { message?: string } | null;
  commits?: Array<{ added?: string[]; modified?: string[]; removed?: string[] }>;
}

interface ReleasePayload {
  action?: string;
  release?: Partial<GitHubRelease>;
  repository?: { id?: number };
  installation?: { id?: number };
}

interface InstallationPayload {
  action?: string;
  installation?: {
    id?: number;
    account?: { login?: string; id?: number; type?: string } | null;
    suspended_at?: string | null;
  };
  repositories_removed?: Array<{ id?: number }>;
}

const ZERO_SHA = /^0+$/;
const SHA = /^[0-9a-f]{40}$/;
/** GitHub lists at most 20 commits in a push payload; beyond that, file lists are incomplete. */
const PUSH_COMMIT_LIST_LIMIT = 20;

export interface WebhookResult {
  event: string;
  runs: string[];
  ignored?: string;
}

function matchesReleaseBranch(target: string | undefined, branch: string): boolean {
  return !!target && (target === branch || SHA.test(target));
}

/**
 * Applies a verified webhook delivery. Deliveries are de-duplicated by `X-GitHub-Delivery` in the
 * same D1 transaction that creates the runs, so a redelivery never creates a second run.
 */
export async function handleWebhookEvent(
  ctx: ServiceContext,
  event: string,
  deliveryId: string,
  payload: unknown,
): Promise<WebhookResult> {
  const db = ctx.env.DB;
  const now = ctx.var.deps.now();
  const seen = await db
    .prepare('SELECT 1 AS hit FROM github_webhook_deliveries WHERE delivery_id = ?')
    .bind(deliveryId)
    .first<number>('hit');
  if (seen) return { event, runs: [], ignored: 'duplicate_delivery' };
  const recordDelivery = db
    .prepare('INSERT INTO github_webhook_deliveries (delivery_id, event, received_at) VALUES (?, ?, ?)')
    .bind(deliveryId, event, now);

  if (event === 'installation' || event === 'installation_repositories') {
    await db.batch([recordDelivery]);
    await applyInstallationEvent(ctx, event, payload as InstallationPayload);
    return { event, runs: [] };
  }

  const runs: NewRun[] = [];
  if (event === 'push') {
    const push = payload as PushPayload;
    const branch = push.ref?.startsWith('refs/heads/') ? push.ref.slice('refs/heads/'.length) : null;
    const sha = push.after ?? '';
    if (!branch || push.deleted || !SHA.test(sha) || ZERO_SHA.test(sha)) {
      await db.batch([recordDelivery]);
      return { event, runs: [], ignored: 'not_a_branch_update' };
    }
    const { results: links } = await db
      .prepare(
        `SELECT * FROM github_project_links WHERE repository_id = ? AND installation_id = ?
           AND sync_mode = 'push' AND branch = ? AND enabled = 1 AND deleted_at IS NULL`,
      )
      .bind(push.repository?.id ?? -1, push.installation?.id ?? -1, branch)
      .all<GitHubLinkRow>();
    const commits = push.commits ?? [];
    const changed =
      commits.length > 0 && commits.length < PUSH_COMMIT_LIST_LIMIT
        ? commits.flatMap((commit) => [
            ...(commit.added ?? []),
            ...(commit.modified ?? []),
            ...(commit.removed ?? []),
          ])
        : null;
    for (const link of links) {
      // A complete file list that never touches the directory cannot change the ruleset.
      if (changed && !changed.some((file) => touchesDirectory(file, link.directory))) continue;
      runs.push({
        link,
        source: 'push',
        purpose: 'draft',
        deliveryId,
        eventSha: sha,
        commitMessage: push.head_commit?.message ?? null,
      });
    }
  } else if (event === 'release') {
    const { action, release, repository, installation } = payload as ReleasePayload;
    if (action !== 'published' || !release?.tag_name || release.draft || release.prerelease) {
      await db.batch([recordDelivery]);
      return { event, runs: [], ignored: 'not_a_published_release' };
    }
    const { results: links } = await db
      .prepare(
        `SELECT * FROM github_project_links WHERE repository_id = ? AND installation_id = ?
           AND publish_mode = 'release' AND enabled = 1 AND deleted_at IS NULL`,
      )
      .bind(repository?.id ?? -1, installation?.id ?? -1)
      .all<GitHubLinkRow>();
    const target = release.target_commitish ?? '';
    const publishedAt = release.published_at ? Date.parse(release.published_at) : now;
    for (const link of links) {
      // Releases cut from another branch do not belong to this link.
      if (!matchesReleaseBranch(target, link.branch)) continue;
      runs.push({
        link,
        source: 'release',
        purpose: 'release',
        deliveryId,
        releaseTag: release.tag_name,
        releasePublishedAt: Number.isFinite(publishedAt) ? publishedAt : now,
      });
    }
  } else {
    await db.batch([recordDelivery]);
    return { event, runs: [], ignored: 'event_not_used' };
  }

  const ids = runs.map(() => crypto.randomUUID());
  try {
    await db.batch([recordDelivery, ...runs.map((run, i) => insertRunStatement(ctx, run, ids[i]!, now))]);
  } catch (error) {
    // A concurrent redelivery won the race.
    if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) {
      return { event, runs: [], ignored: 'duplicate_delivery' };
    }
    throw error;
  }
  for (const id of ids) await sendRun(ctx.env, id, WEBHOOK_DELAY_SECONDS);
  return { event, runs: ids };
}

async function applyInstallationEvent(
  ctx: ServiceContext,
  event: string,
  payload: InstallationPayload,
): Promise<void> {
  const installationId = payload.installation?.id;
  if (typeof installationId !== 'number') return;
  const now = ctx.var.deps.now();
  const account = payload.installation?.account;
  if (event === 'installation') {
    const action = payload.action;
    await ctx.env.DB.prepare(
      `INSERT INTO github_installations (installation_id, account_login, account_id, account_type,
         suspended_at, deleted_at, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)
       ON CONFLICT (installation_id) DO UPDATE SET
         account_login = excluded.account_login, account_id = excluded.account_id,
         account_type = excluded.account_type, suspended_at = excluded.suspended_at,
         deleted_at = excluded.deleted_at, updated_at = excluded.updated_at`,
    )
      .bind(
        installationId,
        account?.login ?? '',
        account?.id ?? null,
        account?.type ?? '',
        action === 'suspend' ? now : null,
        action === 'deleted' ? now : null,
        now,
      )
      .run();
    if (action === 'deleted' || action === 'suspend') {
      await pauseLinks(
        ctx,
        { sql: 'installation_id = ?3', params: [installationId] },
        action === 'deleted' ? 'installation_removed' : 'installation_suspended',
        null,
      );
    }
    return;
  }
  if (payload.action === 'removed') {
    for (const repository of payload.repositories_removed ?? []) {
      if (typeof repository.id !== 'number') continue;
      await pauseLinks(
        ctx,
        { sql: 'installation_id = ?3 AND repository_id = ?4', params: [installationId, repository.id] },
        'repository_removed',
        null,
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Reading the repository
// ---------------------------------------------------------------------------

export interface RepoReader {
  token: string;
  base: string;
  repository: GitHubRepository;
}

export type RepositorySource = Pick<GitHubLinkRow, 'installation_id' | 'repository_id'>;

export async function openRepository(
  ctx: ServiceContext,
  config: GitHubConfig,
  link: RepositorySource,
): Promise<RepoReader> {
  const installation = await ctx.env.DB.prepare(
    'SELECT suspended_at, deleted_at FROM github_installations WHERE installation_id = ?',
  )
    .bind(link.installation_id)
    .first<{ suspended_at: number | null; deleted_at: number | null }>();
  if (installation?.deleted_at) {
    throw new SyncError('installation_removed', 'The GitHub App was uninstalled from this account', { pause: true });
  }
  if (installation?.suspended_at) {
    throw new SyncError('installation_suspended', 'The GitHub App installation is suspended', { pause: true });
  }
  let token: string;
  try {
    token = await installationToken(ctx.var.deps, config, link.installation_id, link.repository_id);
  } catch (error) {
    if (error instanceof GitHubError && !error.retryable) {
      // The installation or its access to the repository is gone.
      throw new SyncError(
        'repository_access_lost',
        'The GitHub App can no longer read this repository; reinstall it or grant it access again',
        { pause: true },
      );
    }
    throw error;
  }
  const repository = await githubRequest<GitHubRepository>(ctx.var.deps, `/repositories/${link.repository_id}`, { token });
  if (repository.id !== link.repository_id) {
    throw new SyncError('repository_mismatch', 'GitHub returned a different repository', { pause: true });
  }
  return { token, base: `/repos/${encodePath(repository.full_name)}`, repository };
}

const get = <T>(ctx: ServiceContext, reader: RepoReader, path: string) =>
  githubRequest<T>(ctx.var.deps, `${reader.base}${path}`, { token: reader.token });

/** The commit a ref points to, following annotated tags. */
export async function resolveRef(ctx: ServiceContext, reader: RepoReader, ref: string): Promise<string> {
  let object: { type: string; sha: string };
  try {
    ({ object } = await get<{ object: { type: string; sha: string } }>(ctx, reader, `/git/ref/${encodePath(ref)}`));
  } catch (error) {
    if (error instanceof GitHubError && error.status === 404) {
      throw new SyncError('ref_not_found', `${ref} does not exist in ${reader.repository.full_name}`, { source: true });
    }
    throw error;
  }
  for (let depth = 0; object.type === 'tag' && depth < 5; depth += 1) {
    ({ object } = await get<{ object: { type: string; sha: string } }>(ctx, reader, `/git/tags/${object.sha}`));
  }
  if (object.type !== 'commit' || !SHA.test(object.sha)) {
    throw new SyncError('ref_not_a_commit', `${ref} does not point to a commit`);
  }
  return object.sha;
}

/** The tree SHA of `directory` at `commitSha`. */
export async function directoryTree(
  ctx: ServiceContext,
  reader: RepoReader,
  commitSha: string,
  directory: string,
): Promise<{ treeSha: string; message: string }> {
  const commit = await get<{ tree: { sha: string }; message?: string }>(ctx, reader, `/git/commits/${commitSha}`);
  let treeSha = commit.tree.sha;
  for (const segment of directory === '' ? [] : directory.split('/')) {
    const tree = await get<GitHubTree>(ctx, reader, `/git/trees/${treeSha}`);
    const entry = tree.tree.find((e) => e.path === segment && e.type === 'tree');
    if (!entry) {
      throw new SyncError('directory_not_found', `${directory}/ does not exist at ${commitSha.slice(0, 7)}`, { source: true });
    }
    treeSha = entry.sha;
  }
  return { treeSha, message: commit.message ?? '' };
}

/** Reads the balancing files under a tree, by blob SHA, within the bundle limits. */
export async function readBalancingFiles(
  ctx: ServiceContext,
  reader: RepoReader,
  treeSha: string,
  maxBytes: number,
): Promise<BalancingFileMap> {
  const tree = await get<GitHubTree>(ctx, reader, `/git/trees/${treeSha}?recursive=1`);
  if (tree.truncated) {
    throw new SyncError('tree_too_large', 'The directory has too many entries for GitHub to list; use a smaller directory', { source: true });
  }
  // Symbolic links (mode 120000) and submodules are never followed.
  const blobs = tree.tree.filter((e) => e.type === 'blob' && e.mode !== '120000' && isBalancingPath(e.path));
  if (!blobs.some((e) => e.path === 'manifest.yaml')) {
    throw new SyncError('missing_manifest', 'The directory has no manifest.yaml', { source: true });
  }
  if (blobs.length > MAX_SYNC_FILES) {
    throw new SyncError('too_many_files', `The directory has more than ${MAX_SYNC_FILES} balancing files`, { source: true });
  }
  let total = 0;
  for (const blob of blobs) {
    const size = blob.size ?? 0;
    if (size > BUNDLE_LIMITS.maxFileBytes) {
      throw new SyncError('file_too_large', `${blob.path} exceeds ${BUNDLE_LIMITS.maxFileBytes} bytes`, { source: true });
    }
    total += size;
  }
  if (total > maxBytes) {
    throw new SyncError('bundle_too_large', `The balancing files exceed ${maxBytes} bytes`, { source: true });
  }

  const decoder = new TextDecoder('utf-8', { fatal: true });
  const files: BalancingFileMap = {};
  const CONCURRENCY = 6;
  for (let i = 0; i < blobs.length; i += CONCURRENCY) {
    await Promise.all(
      blobs.slice(i, i + CONCURRENCY).map(async (entry) => {
        const blob = await get<{ content?: string; encoding?: string; size?: number }>(ctx, reader, `/git/blobs/${entry.sha}`);
        const bytes = blob.encoding === 'base64' ? decodeBase64((blob.content ?? '').replace(/\s+/g, '')) : null;
        if (!bytes || bytes.byteLength > BUNDLE_LIMITS.maxFileBytes) {
          throw new SyncError('invalid_blob', `${entry.path} could not be read`, { source: true });
        }
        try {
          files[entry.path] = decoder.decode(bytes);
        } catch {
          throw new SyncError('invalid_encoding', `${entry.path} is not valid UTF-8 text`, { source: true });
        }
      }),
    );
  }
  return files;
}

// ---------------------------------------------------------------------------
// Gatekeeping
// ---------------------------------------------------------------------------

interface SyncSubject {
  project: ProjectRow;
  /** `null` for a personal project. */
  org: OrgRow | null;
  responsible: UserRow;
}

/**
 * The project must still be managed by GitHub, and the link's responsible person must still meet the
 * requirements for GitHub: personal projects 180 days and MFA; organizations an owner or manager who
 * may publish, and a current representative. Otherwise the link pauses.
 */
async function requireSyncAllowed(ctx: ServiceContext, link: GitHubLinkRow): Promise<SyncSubject> {
  const project = await findProject(ctx.env.DB, link.project_id);
  if (!project || project.management !== 'github') {
    throw new SyncError('project_not_github_managed', 'GitHub no longer manages this project', { pause: true });
  }
  const responsible = link.responsible_user_id
    ? await ctx.env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(link.responsible_user_id).first<UserRow>()
    : null;
  const access = responsible && (await projectAccess(ctx, project, responsible));
  if (!access) {
    throw new SyncError(
      'responsible_not_manager',
      'The person responsible for this link can no longer manage the project',
      { pause: true },
    );
  }
  try {
    await requireAuthoring(ctx, access, { publishes: true, github: true });
  } catch (error) {
    if (error instanceof ApiError) {
      const code =
        error.code === 'forbidden'
          ? 'responsible_not_manager'
          : ['org_suspended', 'org_representative_recheck_required', 'project_inactive'].includes(error.code)
            ? error.code
            : 'responsible_ineligible';
      throw new SyncError(code, error.message, { pause: true });
    }
    throw error;
  }
  return { project, org: access.org, responsible: access.user };
}

// ---------------------------------------------------------------------------
// Processing one run
// ---------------------------------------------------------------------------

export type RunOutcome = { kind: 'done'; status?: GitHubRunStatus } | { kind: 'retry'; delaySeconds: number };

async function finishRun(
  ctx: ServiceContext,
  runId: string,
  status: GitHubRunStatus,
  fields: Partial<
    Pick<
      GitHubRunRow,
      | 'error_code'
      | 'error_message'
      | 'diagnostics_json'
      | 'version_tag'
      | 'version_id'
      | 'base_version_id'
      | 'approval_reasons_json'
      | 'review_json'
      | 'diff_json'
      | 'review_fingerprint'
      | 'staging_r2_key'
      | 'decided_by_user_id'
      | 'decided_at'
      | 'superseded_by_run_id'
    >
  > = {},
): Promise<void> {
  const now = ctx.var.deps.now();
  const entries = Object.entries(fields);
  const terminal = status !== 'awaiting_approval' && status !== 'queued' && status !== 'running';
  await ctx.env.DB.prepare(
    `UPDATE github_sync_runs SET status = ?1, updated_at = ?2, finished_at = ?3
       ${entries.map(([key], i) => `, ${key} = ?${i + 5}`).join('')}
     WHERE id = ?4 AND status != 'cancelled'`,
  )
    .bind(status, now, terminal ? now : null, runId, ...entries.map(([, value]) => value ?? null))
    .run();
}

/**
 * True while what an approval of a draft run would publish is the project's current, usable draft.
 * Takes the SQL parameters of the run's ID and of the hash of its staged files.
 */
const approvesCurrentDraft = (runParam: string, hashParam: string) => `EXISTS (SELECT 1 FROM github_sync_runs r
  JOIN github_project_links l ON l.id = r.link_id
  JOIN projects p ON p.id = l.project_id
  JOIN project_snapshots s ON s.id = p.source_snapshot_id
  WHERE r.id = ${runParam} AND l.deleted_at IS NULL AND l.source_error_code IS NULL AND p.management = 'github'
    AND s.valid = 1 AND s.content_hash = ${hashParam})`;

/**
 * Ends the waiting approvals of a link's pushes, because the draft has moved on to another state,
 * good or bad. Releases are published from their own commits, so they keep waiting. The hourly
 * recovery deletes the staged files.
 */
const outdateApprovals = (ctx: ServiceContext, link: GitHubLinkRow, runId: string | null, onlyIf: OnlyIf) =>
  ctx.env.DB
    .prepare(
      `UPDATE github_sync_runs SET status = 'superseded', superseded_by_run_id = ?1, updated_at = ?2, finished_at = ?2
       WHERE link_id = ?3 AND id IS NOT ?1 AND purpose = 'draft' AND status = 'awaiting_approval'
         AND EXISTS (${onlyIf.sql(4)})`,
    )
    .bind(runId, ctx.var.deps.now(), link.id, ...onlyIf.params);

/** Marks other queued runs of the link (and older approvals) as covered by `runId`. */
async function supersedeOthers(
  ctx: ServiceContext,
  link: GitHubLinkRow,
  runId: string,
  /** Runs of the other purpose are never covered: a push does not replace a release. */
  purpose: GitHubRunPurpose,
  statuses: GitHubRunStatus[],
  extraSql = '',
  extraParams: unknown[] = [],
): Promise<void> {
  const now = ctx.var.deps.now();
  const { results } = await ctx.env.DB.prepare(
    `UPDATE github_sync_runs SET status = 'superseded', superseded_by_run_id = ?1, updated_at = ?2,
       finished_at = ?2
     WHERE link_id = ?3 AND id != ?1 AND purpose = '${purpose}' AND status IN (${statuses.map((s) => `'${s}'`).join(', ')})
       ${extraSql}
     RETURNING staging_r2_key`,
  )
    .bind(runId, now, link.id, ...extraParams)
    .all<{ staging_r2_key: string | null }>();
  const staged = results.map((r) => r.staging_r2_key).filter((key): key is string => key !== null);
  if (staged.length > 0) await ctx.env.STORAGE.delete(staged);
}

function changelogFor(compiled: CompiledRuleset, versionTag: string, baseTag: string | null): LocalizedText | undefined {
  if (versionTag === compiled.version) return undefined;
  const newest = compiled.changelog[0];
  return newest && newest.version === baseTag ? newest.body : '';
}

/** Picks the version tag, or `null` when this exact commit is already published. */
function chooseVersionTag(
  compiled: CompiledRuleset,
  commitSha: string,
  releaseTag: string | null,
  existing: Set<string>,
): { versionTag: string | null; baseTag: string | null } {
  if (releaseTag !== null) {
    if (!versionTagSchema.safeParse(releaseTag).success) {
      throw new SyncError('invalid_version_tag', `The release tag "${releaseTag}" cannot be used as a version tag`);
    }
    return { versionTag: existing.has(releaseTag) ? null : releaseTag, baseTag: releaseTag };
  }
  const base = compiled.version && versionTagSchema.safeParse(compiled.version).success ? compiled.version : null;
  if (base && !existing.has(base)) return { versionTag: base, baseTag: base };
  const suffix = `+gh.${commitSha.slice(0, 7)}`;
  const candidate = `${(base ?? 'github').slice(0, 64 - suffix.length)}${suffix}`;
  return { versionTag: existing.has(candidate) ? null : candidate, baseTag: base };
}

interface Evaluation {
  files: BalancingFileMap;
  compiled: CompiledRuleset;
  diagnostics: ValidationDiagnostic[];
  liveRow: VersionRow | null;
  live: CompiledRuleset | null;
  reasons: GitHubApprovalReason[];
  review: ReturnType<typeof reviewPublication>;
  /** Identifies what an approval would be about: see `reviewFingerprint`. */
  fingerprint: string;
  changelogMd: LocalizedText | undefined;
}

/**
 * Identifies what a person approves: these files under this tag, over these live files and rulings, with this
 * review. The live version itself is not part of it, nor are the reasons of its rulings, so that editing a
 * reason leaves a waiting approval valid. Everything else that changes needs another look.
 */
const reviewFingerprint = async (
  files: BalancingFileMap,
  versionTag: string,
  liveRow: VersionRow | null,
  reasons: readonly GitHubApprovalReason[],
  review: PublicationReview,
): Promise<string> => {
  // "previous" names the live version. Comments in the files are covered by the hashes of the files.
  const { previous: _, ...content } = review;
  const withoutReasons = JSON.stringify(content, (key, value: unknown) => (key === 'reason' || key === 'causes' ? undefined : value));
  const sourceHash = await sha256Hex(packBundleZip(files) as Uint8Array<ArrayBuffer>);
  return sha256Hex(
    JSON.stringify([versionTag, sourceHash, liveRow?.source_hash ?? null, hotfixSubstance(parseHotfix(liveRow?.hotfix_json)), reasons, withoutReasons]),
  );
};

/** What a run that waits for approval records about its review. */
const reviewColumns = (evaluation: Evaluation) => ({
  base_version_id: evaluation.liveRow?.id ?? null,
  approval_reasons_json: JSON.stringify(evaluation.reasons),
  review_json: storableJson(evaluation.review),
  diff_json: evaluation.live ? storableJson(diffCompiledRulesets(evaluation.live, evaluation.compiled)) : null,
  review_fingerprint: evaluation.fingerprint,
});

/**
 * Whether the run still shows the approver what the evaluation says now. A run from before fingerprints is
 * current when nothing was published since and its review had no live hotfix: then the review assumed that
 * the hotfix would go.
 */
function showsCurrentReview(run: GitHubRunRow, evaluation: Evaluation): boolean {
  if (run.review_fingerprint !== null) return run.review_fingerprint === evaluation.fingerprint;
  const reasons = JSON.parse(run.approval_reasons_json ?? '[]') as GitHubApprovalReason[];
  const review = run.review_json ? (JSON.parse(run.review_json) as PublicationReview) : null;
  return (
    run.base_version_id === (evaluation.liveRow?.id ?? null) &&
    !evaluation.liveRow?.hotfix_json &&
    !reasons.includes('hotfix_conflict') &&
    review?.acknowledgement.token === evaluation.review.acknowledgement.token
  );
}

/** Compiles `files` for the project's ruleset and decides whether a person must approve it. */
async function evaluate(
  ctx: ServiceContext,
  org: OrgRow,
  project: ProjectRow,
  files: BalancingFileMap,
  versionTag: string,
  baseTag: string | null,
  precompiled: ReturnType<typeof compileFor>,
): Promise<Evaluation> {
  const ruleset = await findRuleset(ctx.env.DB, org.id, project.slug);
  const liveRow = ruleset && (await latestVersion(ctx.env.DB, ruleset));
  // A live hotfix stays in force on the new version, so the review is about both together.
  const hotfix = parseHotfix(liveRow?.hotfix_json);
  const { ruleset: compiled, diagnostics } = hotfix && precompiled.ruleset ? compileFor(project.slug, files, hotfix) : precompiled;
  if (!compiled) {
    throw new SyncError('invalid_ruleset', 'The ruleset has errors', {
      diagnostics: diagnostics.filter((d) => d.severity === 'error').slice(0, 50),
    });
  }
  const live = liveRow ? await loadCompiled(ctx.env.STORAGE, liveRow) : null;
  const next = { ...compiled, version: versionTag };
  const review = reviewPublication(live, next, { diagnostics });
  const reasons: GitHubApprovalReason[] = [];
  if (review.acknowledgement.required) reasons.push('review_acknowledgement');
  return {
    files,
    compiled: next,
    diagnostics,
    liveRow: liveRow ?? null,
    live,
    reasons,
    review,
    fingerprint: await reviewFingerprint(files, versionTag, liveRow ?? null, reasons, review),
    changelogMd: changelogFor(compiled, versionTag, baseTag),
  };
}

/**
 * What the draft now holds. A manual sync that brought something new leaves a mark for the recovery
 * when the link publishes pushes, because a manual sync itself does not publish; an automatic run
 * goes on to publish and removes the mark.
 */
const draftSynced = (
  ctx: ServiceContext,
  { link, run }: Pick<RunContext, 'link' | 'run'>,
  state: { sha: string; treeSha: string; changed: boolean },
  onlyIf: OnlyIf,
) =>
  ctx.env.DB
    .prepare(
      `UPDATE github_project_links SET last_synced_sha = ?1, last_synced_tree_sha = ?2, last_synced_at = ?3,
         publish_pending = CASE WHEN ?5 = 0 OR publish_mode != 'push' THEN 0
           WHEN ?6 = 1 OR source_error_code IS NOT NULL THEN 1 ELSE publish_pending END,
         source_error_code = NULL, last_error_code = NULL, last_error_message = NULL,
         last_checked_at = ?3, updated_at = ?3 WHERE id = ?4 AND EXISTS (${onlyIf.sql(7)})`,
    )
    .bind(
      state.sha,
      state.treeSha,
      ctx.var.deps.now(),
      link.id,
      Number(run.source === 'manual'),
      Number(state.changed),
      ...onlyIf.params,
    );

/** What was published from the repository, by a push or a release. */
async function recordPublished(
  ctx: ServiceContext,
  link: GitHubLinkRow,
  run: Pick<GitHubRunRow, 'release_tag' | 'release_published_at'>,
  versionId: string | null,
): Promise<void> {
  await ctx.env.DB.prepare(
    `UPDATE github_project_links SET last_version_id = COALESCE(?1, last_version_id),
       last_release_tag = COALESCE(?2, last_release_tag),
       last_release_published_at = COALESCE(?3, last_release_published_at),
       last_error_code = NULL, last_error_message = NULL, updated_at = ?4 WHERE id = ?5`,
  )
    .bind(versionId, run.release_tag, run.release_published_at, ctx.var.deps.now(), link.id)
    .run();
}

const stagingKey = (link: GitHubLinkRow, runId: string) => `github-staging/${link.project_id}/${runId}/source.zip`;

/** True while the run is still wanted: nobody paused, removed or redirected its link. One parameter. */
export const RUN_ACTIVE = `EXISTS (SELECT 1 FROM github_sync_runs r JOIN github_project_links l ON l.id = r.link_id
  WHERE r.id = ? AND r.status = 'running' AND l.enabled = 1 AND l.deleted_at IS NULL)`;

const invalidRuleset = (diagnostics: readonly ValidationDiagnostic[]) =>
  new SyncError('invalid_ruleset', 'The ruleset has errors', {
    diagnostics: diagnostics.filter((d) => d.severity === 'error').slice(0, 50),
  });

/** Applies the same bundle checks as an upload, with their codes. */
function packSynced(project: ProjectRow, files: BalancingFileMap): Uint8Array<ArrayBuffer> {
  try {
    return packProjectFiles(project, files);
  } catch (error) {
    if (error instanceof BundleError || error instanceof ApiError) {
      throw new SyncError(error.code, error.message, { source: true });
    }
    throw error;
  }
}

async function syncRun(ctx: ServiceContext, link: GitHubLinkRow, run: GitHubRunRow): Promise<GitHubRunStatus> {
  const config = githubConfig(ctx.env);
  if (!config) throw new SyncError('github_not_configured', 'The GitHub App is not configured on this server', { retryable: true });
  const subject = await requireSyncAllowed(ctx, link);
  const reader = await openRepository(ctx, config, link);
  if (reader.repository.full_name !== link.repository_full_name) {
    await ctx.env.DB
      .prepare('UPDATE github_project_links SET repository_full_name = ? WHERE id = ?')
      .bind(reader.repository.full_name, link.id)
      .run();
  }
  return run.purpose === 'draft'
    ? syncDraft(ctx, { subject, link, run, reader })
    : syncRelease(ctx, { subject, link, run, reader });
}

interface RunContext {
  subject: SyncSubject;
  link: GitHubLinkRow;
  run: GitHubRunRow;
  reader: RepoReader;
}

/** Pins the commit in the run row, then finds the directory's tree. */
async function pinCommit(
  ctx: ServiceContext,
  { link, run, reader }: RunContext,
  sha: string,
  release: { tag: string; publishedAt: number | null } | null,
): Promise<string> {
  const db = ctx.env.DB;
  await db
    .prepare(
      `UPDATE github_sync_runs SET commit_sha = ?1, release_tag = COALESCE(?2, release_tag),
         release_published_at = COALESCE(?3, release_published_at), updated_at = ?4 WHERE id = ?5`,
    )
    .bind(sha, release?.tag ?? null, release?.publishedAt ?? null, ctx.var.deps.now(), run.id)
    .run();
  // Everything queued for this purpose until now is covered by this run. A manual run only drafts (or
  // publishes a release on request), so it covers other manual runs but never an automatic one.
  await supersedeOthers(
    ctx,
    link,
    run.id,
    run.purpose,
    ['queued'],
    `AND created_at <= ?4${release ? ' AND COALESCE(release_published_at, 0) <= ?5' : ''}${
      run.source === 'manual' ? " AND source = 'manual'" : release ? " AND source != 'manual'" : ''
    }`,
    release ? [ctx.var.deps.now(), release.publishedAt ?? 0] : [ctx.var.deps.now()],
  );
  const { treeSha, message } = await directoryTree(ctx, reader, sha, link.directory);
  await db
    .prepare('UPDATE github_sync_runs SET tree_sha = ?, commit_message = COALESCE(commit_message, ?) WHERE id = ?')
    .bind(treeSha, message.split('\n')[0]!.slice(0, 200), run.id)
    .run();
  return treeSha;
}

/**
 * Brings the project's draft to the branch head. An automatic run then publishes it when the
 * organization chose that; a manual sync never does.
 */
async function syncDraft(ctx: ServiceContext, context: RunContext): Promise<GitHubRunStatus> {
  const { link, run, reader, subject } = context;
  const { project } = subject;
  // The branch head now, not the SHA in the event: later pushes and out-of-order deliveries all
  // collapse into the newest state of the branch.
  const sha = await resolveRef(ctx, reader, `heads/${link.branch}`);
  const treeSha = await pinCommit(ctx, context, sha, null);

  const source = await findSnapshot(ctx, project, project.source_snapshot_id);
  if (!source) throw new SyncError('project_changed', 'The project changed meanwhile', { retryable: true });
  let files: BalancingFileMap;
  let changed = false;
  const synced = { sha, treeSha };
  if (treeSha === link.last_synced_tree_sha && source.via === 'github') {
    files = await loadSnapshotFiles(ctx, source);
  } else {
    files = await readBalancingFiles(ctx, reader, treeSha, maxProjectBytes(project));
    const hash = await sha256Hex(packSynced(project, files));
    if (hash !== source.content_hash || source.via !== 'github') {
      const written = await writeSource(ctx, project, files, {
        via: 'github',
        label: sha,
        actorUserId: null,
        guard: { sql: RUN_ACTIVE, params: [run.id] },
        // Together with the new draft, whether or not it compiles: what waited was an older one.
        also: (committed) => [
          outdateApprovals(ctx, link, run.id, committed),
          draftSynced(ctx, context, { ...synced, changed: true }, committed),
        ],
      });
      if (!written) {
        // Paused or redirected meanwhile: the retry finds out. Otherwise another write won.
        throw new SyncError('project_changed', 'The project changed meanwhile', { retryable: true, retryAfterSeconds: 30 });
      }
      changed = true;
    }
  }
  if (!changed) {
    await draftSynced(ctx, context, { ...synced, changed }, { sql: (n) => `SELECT ?${n}`, params: [1] }).run();
  }

  const compiled = compileProject(project, files);
  // The draft shows the errors; its last version without errors stays available for previews.
  if (!compiled.ruleset) throw invalidRuleset(compiled.diagnostics);
  if (run.source !== 'manual' && link.publish_mode === 'push' && subject.org) {
    return publishRun(ctx, { ...context, org: subject.org, sha, releaseTag: null, files, compiled });
  }
  const status = changed ? 'drafted' : 'unchanged';
  await finishRun(ctx, run.id, status);
  return status;
}

/** Publishes one GitHub Release from its own commit. The draft is not touched, whatever it holds. */
async function syncRelease(ctx: ServiceContext, context: RunContext): Promise<GitHubRunStatus> {
  const { link, run, reader, subject } = context;
  const { project, org } = subject;
  if (!org || link.publish_mode !== 'release') {
    await finishRun(ctx, run.id, 'cancelled', { error_code: 'release_publishing_off' });
    return 'cancelled';
  }
  let release: GitHubRelease;
  try {
    release = await get<GitHubRelease>(
      ctx,
      reader,
      run.release_tag ? `/releases/tags/${encodeURIComponent(run.release_tag)}` : '/releases/latest',
    );
  } catch (error) {
    if (error instanceof GitHubError && error.status === 404) {
      throw new SyncError('release_not_found', run.release_tag ? `Release ${run.release_tag} was not found` : 'The repository has no published release');
    }
    throw error;
  }
  if (release.draft || release.prerelease) {
    throw new SyncError('release_not_published', `${release.tag_name} is a draft or a pre-release`);
  }
  if (!matchesReleaseBranch(release.target_commitish, link.branch)) {
    await finishRun(ctx, run.id, 'superseded', { error_code: 'release_branch_mismatch' });
    return 'superseded';
  }
  const releaseTag = release.tag_name;
  const publishedAt = release.published_at ? Date.parse(release.published_at) : null;
  const pendingRelease = await ctx.env.DB.prepare(
    `SELECT MAX(release_published_at) AS at FROM github_sync_runs
     WHERE link_id = ? AND purpose = 'release' AND status = 'awaiting_approval'`,
  ).bind(link.id).first<number | null>('at');
  // Someone who asks for the latest release means it, even if it is from before automation started.
  const publishedUntil = run.source === 'manual' ? 0 : (link.last_release_published_at ?? 0);
  if (publishedAt !== null && publishedAt < Math.max(publishedUntil, pendingRelease ?? 0)) {
    await finishRun(ctx, run.id, 'superseded', {
      error_code: 'older_release',
      error_message: `${releaseTag} is older than a synced or pending release`,
    });
    return 'superseded';
  }
  const sha = await resolveRef(ctx, reader, `tags/${releaseTag}`);
  const treeSha = await pinCommit(ctx, context, sha, { tag: releaseTag, publishedAt });
  const files = await readBalancingFiles(ctx, reader, treeSha, maxProjectBytes(project));
  packSynced(project, files);
  const compiled = compileProject(project, files);
  if (!compiled.ruleset) throw invalidRuleset(compiled.diagnostics);
  return publishRun(ctx, {
    ...context,
    run: { ...run, release_tag: releaseTag, release_published_at: publishedAt },
    org,
    sha,
    releaseTag,
    files,
    compiled,
  });
}

/** Publishes the run's files, or stages them when a person must decide. */
async function publishRun(
  ctx: ServiceContext,
  context: RunContext & {
    org: OrgRow;
    sha: string;
    releaseTag: string | null;
    files: BalancingFileMap;
    compiled: ReturnType<typeof compileFor>;
  },
): Promise<GitHubRunStatus> {
  const { subject, link, run, reader, org, sha, releaseTag, files, compiled } = context;
  const { project, responsible } = subject;
  const db = ctx.env.DB;
  const zip = packSynced(project, files);
  const sourceHash = await sha256Hex(zip);
  const ruleset = await findRuleset(db, org.id, project.slug);
  const liveRow = ruleset && (await latestVersion(db, ruleset));
  const supersedeApprovals = () => supersedeOthers(ctx, link, run.id, run.purpose, ['awaiting_approval']);

  // Same files as the live version, with or without a hotfix on top: there is nothing to publish,
  // and the hotfix stays.
  if (liveRow && liveRow.source_hash === sourceHash) {
    await supersedeApprovals();
    await recordPublished(ctx, link, run, liveRow.id);
    await finishRun(ctx, run.id, 'unchanged', { version_tag: liveRow.version_tag, version_id: liveRow.id });
    return 'unchanged';
  }

  // Other files, but nothing that players or the rules would notice, such as YAML comments. The draft
  // has them, and the next real change publishes them.
  if (
    ruleset &&
    liveRow &&
    onlyFilesDiffer(project, await loadSourceZip(ctx.env.STORAGE, liveRow), compiled.ruleset!, effectiveVisibility(ruleset))
  ) {
    await supersedeApprovals();
    await recordPublished(ctx, link, run, liveRow.id);
    await finishRun(ctx, run.id, 'unchanged', {
      version_tag: liveRow.version_tag,
      version_id: liveRow.id,
      error_code: 'content_unchanged',
    });
    return 'unchanged';
  }

  const existingTags = new Set(ruleset ? (await listVersions(db, ruleset.id)).map((v) => v.version_tag) : []);
  const { versionTag, baseTag } = chooseVersionTag(compiled.ruleset!, sha, releaseTag, existingTags);
  if (versionTag === null) {
    await supersedeApprovals();
    await recordPublished(ctx, link, run, null);
    await finishRun(ctx, run.id, 'unchanged', { error_code: 'version_already_published' });
    return 'unchanged';
  }

  const evaluation = await evaluate(ctx, org, project, files, versionTag, baseTag, compiled);
  if (evaluation.reasons.length > 0) {
    const key = stagingKey(link, run.id);
    await ctx.env.STORAGE.put(key, zip, { httpMetadata: { contentType: 'application/zip' } });
    await finishRun(ctx, run.id, 'awaiting_approval', {
      version_tag: versionTag,
      ...reviewColumns(evaluation),
      staging_r2_key: key,
    });
    // Only the newest change can be approved.
    await supersedeApprovals();
    await auditStatement(db, {
      actorUserId: null,
      action: 'github.sync.await_approval',
      targetType: 'github_link',
      targetId: link.id,
      metadata: { orgSlug: org.slug, rulesetSlug: project.slug, runId: run.id, commitSha: sha, reasons: evaluation.reasons },
      now: ctx.var.deps.now(),
    }).run();
    return 'awaiting_approval';
  }

  const result = await publishGitHubVersion(ctx, {
    org,
    project,
    link,
    run,
    files,
    versionTag,
    changelogMd: evaluation.changelogMd,
    actorUserId: responsible.id,
    expectedLiveVersionId: evaluation.liveRow?.id ?? null,
    acknowledgement: undefined,
    repositoryFullName: reader.repository.full_name,
    commitSha: sha,
  });
  await recordPublished(ctx, link, run, result.version.id);
  await finishRun(ctx, run.id, 'published', { version_tag: result.version.versionTag, version_id: result.version.id });
  await supersedeApprovals();
  return 'published';
}

async function publishGitHubVersion(
  ctx: ServiceContext,
  input: {
    org: OrgRow;
    project: ProjectRow;
    link: GitHubLinkRow;
    run: GitHubRunRow;
    files: BalancingFileMap;
    versionTag: string;
    changelogMd: LocalizedText | undefined;
    actorUserId: string;
    expectedLiveVersionId: string | null;
    acknowledgement: string | undefined;
    repositoryFullName: string;
    commitSha: string;
    approved?: boolean;
    /** Another condition for the publication. */
    guard?: { sql: string; params: unknown[] };
  },
) {
  try {
    return await publishVersion(ctx, {
      files: input.files,
      org: input.org,
      rulesetSlug: input.project.slug,
      actorUserId: input.actorUserId,
      via: 'github',
      versionTag: input.versionTag,
      ...(input.changelogMd !== undefined && { changelogMd: input.changelogMd }),
      acknowledgeNewlyAllowed: input.acknowledgement,
      expectedLiveVersionId: input.expectedLiveVersionId,
      guard: {
        sql: input.guard ? `${RUN_ACTIVE} AND ${input.guard.sql}` : RUN_ACTIVE,
        params: [input.run.id, ...(input.guard?.params ?? [])],
      },
      auditMetadata: {
        github: {
          linkId: input.link.id,
          runId: input.run.id,
          repository: input.repositoryFullName,
          repositoryId: input.link.repository_id,
          commitSha: input.commitSha,
          source: input.run.source,
          ...(input.approved && { approved: true }),
        },
      },
    });
  } catch (error) {
    if (!(error instanceof ApiError) || input.approved) throw error;
    // The live version changed between the check and the write: evaluate again.
    if (['publish_conflict', 'review_acknowledgement_required', 'version_exists'].includes(error.code)) {
      throw new SyncError(error.code, error.message, { retryable: true, retryAfterSeconds: 30 });
    }
    throw new SyncError(error.code, error.message, {
      diagnostics: Array.isArray(error.details.diagnostics)
        ? (error.details.diagnostics as ValidationDiagnostic[]).slice(0, 50)
        : undefined,
    });
  }
}

/** Seconds until the responsible account may start another sync; 0 when it may now. */
async function accountSyncDelay(ctx: ServiceContext, link: GitHubLinkRow): Promise<number> {
  if (!link.responsible_user_id) return 0;
  const now = ctx.var.deps.now();
  const recent = await ctx.env.DB.prepare(
    `SELECT COUNT(*) AS n, MIN(r.started_at) AS oldest FROM github_sync_runs r
     JOIN github_project_links l ON l.id = r.link_id
     WHERE l.responsible_user_id = ? AND r.started_at > ?`,
  )
    .bind(link.responsible_user_id, now - HOUR_MS)
    .first<{ n: number; oldest: number | null }>();
  if (!recent || recent.n < ACCOUNT_SYNCS_PER_HOUR) return 0;
  return Math.min(900, Math.max(30, Math.ceil(((recent.oldest ?? now) + HOUR_MS - now) / 1000)));
}

const backoffSeconds = (attempt: number) => Math.min(30 * 2 ** attempt, 900);

/**
 * Processes one queued run. Returns whether the queue should retry the message later. Safe to call
 * twice for the same run: finished runs are left alone, and a lease keeps one link to one consumer.
 */
export async function processRun(ctx: ServiceContext, runId: string): Promise<RunOutcome> {
  const db = ctx.env.DB;
  const now = ctx.var.deps.now();
  const run = await getRun(ctx, runId);
  if (!run || run.status !== 'queued') return { kind: 'done' };
  const link = await getLink(ctx, run.link_id);
  if (!link || link.deleted_at !== null || link.enabled !== 1) {
    await finishRun(ctx, run.id, 'cancelled', {
      error_code: link && link.deleted_at === null ? 'link_paused' : 'link_deleted',
      error_message: link && link.deleted_at === null ? 'The link is paused' : 'The link was removed',
    });
    return { kind: 'done', status: 'cancelled' };
  }
  const waitSeconds = await accountSyncDelay(ctx, link);
  // Nothing is lost: the run stays queued, and later pushes are folded into it.
  if (waitSeconds > 0) return { kind: 'retry', delaySeconds: waitSeconds };
  const leased = await db
    .prepare(
      `UPDATE github_project_links SET lock_run_id = ?1, lock_expires_at = ?2
       WHERE id = ?3 AND (lock_run_id IS NULL OR lock_expires_at < ?4) RETURNING id`,
    )
    .bind(run.id, now + LOCK_MS, link.id, now)
    .first();
  if (!leased) return { kind: 'retry', delaySeconds: 30 };

  const attempt = run.attempts + 1;
  try {
    const claimed = await db
      .prepare(
        "UPDATE github_sync_runs SET status = 'running', attempts = ?1, started_at = ?2, updated_at = ?2 WHERE id = ?3 AND status = 'queued' RETURNING id",
      )
      .bind(attempt, now, run.id)
      .first();
    if (!claimed) return { kind: 'done' };
    const status = await syncRun(ctx, link, { ...run, attempts: attempt });
    return { kind: 'done', status };
  } catch (error) {
    const sync =
      error instanceof SyncError
        ? error
        : error instanceof GitHubError
          ? new SyncError(error.code, error.message, {
              retryable: error.retryable,
              retryAfterSeconds: error.retryAfterSeconds,
            })
          : new SyncError('internal_error', 'Unexpected error while syncing', { retryable: true });
    if (!(error instanceof SyncError) && !(error instanceof GitHubError)) console.error(error);
    if (sync.options.retryable && attempt < MAX_ATTEMPTS) {
      await db
        .prepare(
          `UPDATE github_sync_runs SET status = 'queued', error_code = ?1, error_message = ?2,
             updated_at = ?3 WHERE id = ?4 AND status = 'running'`,
        )
        .bind(sync.code, sync.message.slice(0, 500), ctx.var.deps.now(), run.id)
        .run();
      return { kind: 'retry', delaySeconds: sync.options.retryAfterSeconds ?? backoffSeconds(attempt) };
    }
    await finishRun(ctx, run.id, 'failed', {
      error_code: sync.code,
      error_message: sync.message.slice(0, 500),
      diagnostics_json: sync.options.diagnostics ? storableJson(sync.options.diagnostics) : null,
    });
    const sourceError = sync.options.source === true && run.purpose === 'draft';
    // Not for a run whose link was paused or redirected while it read the repository.
    const failed: OnlyIf = {
      sql: (n) => `SELECT 1 FROM github_sync_runs WHERE id = ?${n} AND status = 'failed'`,
      params: [run.id],
    };
    await db.batch([
      db
        .prepare(
          `UPDATE github_project_links SET last_error_code = ?1, last_error_message = ?2, updated_at = ?3,
             source_error_code = COALESCE(?4, source_error_code) WHERE id = ?5`,
        )
        .bind(sync.code, sync.message.slice(0, 500), ctx.var.deps.now(), sourceError ? sync.code : null, link.id),
      // The branch is now at a state that cannot be used at all; an older one must not go live.
      ...(sourceError ? [outdateApprovals(ctx, link, run.id, failed)] : []),
    ]);
    if (sync.options.pause) {
      await pauseLinks(ctx, { sql: 'id = ?3', params: [link.id] }, sync.code, null);
    }
    return { kind: 'done', status: 'failed' };
  } finally {
    await db
      .prepare('UPDATE github_project_links SET lock_run_id = NULL, lock_expires_at = NULL WHERE id = ? AND lock_run_id = ?')
      .bind(link.id, run.id)
      .run();
  }
}

/** Minimal shapes of the Workers queue types, so that tests can drive the consumer directly. */
export interface SyncQueueMessage {
  body: { runId?: unknown };
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
}

export async function handleSyncBatch(
  messages: readonly SyncQueueMessage[],
  env: Env,
  deps: AppDeps,
): Promise<void> {
  const ctx = serviceContext(env, deps);
  for (const message of messages) {
    const runId = message.body?.runId;
    if (typeof runId !== 'string') {
      message.ack();
      continue;
    }
    try {
      const outcome = await processRun(ctx, runId);
      if (outcome.kind === 'retry') message.retry({ delaySeconds: outcome.delaySeconds });
      else message.ack();
    } catch (error) {
      console.error('GitHub sync run failed unexpectedly', runId, error);
      message.retry({ delaySeconds: 60 });
    }
  }
}

// ---------------------------------------------------------------------------
// Approval
// ---------------------------------------------------------------------------

export interface Decision {
  run: GitHubRunRow;
  link: GitHubLinkRow;
  project: ProjectRow;
  org: OrgRow;
  user: UserRow;
  acknowledgement?: string;
}

const approvalOutdated = () =>
  new ApiError(
    409,
    'approval_outdated',
    'The repository has moved on since this change was reviewed; review its newest state instead',
  );

const reviewChanged = (review: PublicationReview | null, approvalReasons: GitHubApprovalReason[]) =>
  new ApiError(409, 'review_changed', 'The review is no longer current; review the changes again', { review, approvalReasons });

/** Why a run could not be changed as it was read: someone decided about it, or it has a newer review, which is shown. */
async function reviewedMeanwhile(ctx: ServiceContext, runId: string): Promise<ApiError> {
  const newer = await ctx.env.DB
    .prepare(`SELECT review_json, approval_reasons_json FROM github_sync_runs WHERE id = ? AND status = 'awaiting_approval'`)
    .bind(runId)
    .first<Pick<GitHubRunRow, 'review_json' | 'approval_reasons_json'>>();
  if (!newer) return new ApiError(409, 'run_not_awaiting_approval', 'This sync is not waiting for approval');
  return reviewChanged(parseJson<PublicationReview>(newer.review_json), parseJson<GitHubApprovalReason[]>(newer.approval_reasons_json) ?? []);
}

/**
 * Publishes a run that waits for approval, from the files staged when it was reviewed. If the review is
 * another one by now, because of what was published since or of a run from before a hotfix stayed in force,
 * the new one is stored and the approver must look again, once. Edited reasons of rulings do not count. If the
 * draft that a push run was reviewed as changed since, the approval is over.
 */
export async function approveRun(ctx: ServiceContext, decision: Decision) {
  const { run, link, project, org, user } = decision;
  const db = ctx.env.DB;
  if (run.status !== 'awaiting_approval' || !run.staging_r2_key || !run.version_tag) {
    throw new ApiError(409, 'run_not_awaiting_approval', 'This sync is not waiting for approval');
  }
  if (link.deleted_at !== null || link.enabled !== 1) {
    throw new ApiError(409, 'link_paused', 'Resume the GitHub link before approving its changes');
  }
  try {
    await requireSyncAllowed(ctx, link);
  } catch (error) {
    if (!(error instanceof SyncError)) throw error;
    if (error.options.pause) await pauseLinks(ctx, { sql: 'id = ?3', params: [link.id] }, error.code, null);
    throw new ApiError(403, error.code, error.message);
  }
  const staged = await ctx.env.STORAGE.get(run.staging_r2_key);
  if (!staged) {
    // Whoever decided about the run, or replaced it, since it was read also deleted its files.
    if ((await getRun(ctx, run.id))?.status !== 'awaiting_approval') throw await reviewedMeanwhile(ctx, run.id);
    throw new ApiError(409, 'staging_missing', 'The reviewed files are no longer available; sync again');
  }
  const zip = new Uint8Array(await staged.arrayBuffer());
  // A push is approved as the draft it is in. A release stands for itself, whatever the draft holds.
  const draftHash = run.purpose === 'draft' ? await sha256Hex(zip) : null;
  if (draftHash !== null) {
    const superseded = await db
      .prepare(
        `UPDATE github_sync_runs SET status = 'superseded', updated_at = ?1, finished_at = ?1
         WHERE id = ?2 AND status = 'awaiting_approval' AND NOT ${approvesCurrentDraft('?2', '?3')} RETURNING id`,
      )
      .bind(ctx.var.deps.now(), run.id, draftHash)
      .first();
    if (superseded) throw approvalOutdated();
  }
  const files = unpackBundleZip(zip);
  const compileResult = compileFor(project.slug, files);
  const compiled = compileResult.ruleset;
  if (!compiled) throw new ApiError(409, 'staging_invalid', 'The reviewed files no longer compile; sync again');
  const baseTag = run.release_tag ?? (compiled.version && run.version_tag.startsWith(compiled.version) ? compiled.version : null);
  const evaluation = await evaluate(ctx, org, project, files, run.version_tag, baseTag, compileResult);

  if (!showsCurrentReview(run, evaluation)) {
    // Store the new review and ask again, unless another approver did so since the run was read: their review
    // may be about something newer, and nobody may be shown an older one after it.
    const columns = Object.entries(reviewColumns(evaluation));
    const stored = await db
      .prepare(
        `UPDATE github_sync_runs SET updated_at = ?1${columns.map(([key], i) => `, ${key} = ?${i + 3}`).join('')}
         WHERE id = ?2 AND status = 'awaiting_approval'
           AND review_fingerprint IS ?${columns.length + 3} AND base_version_id IS ?${columns.length + 4} RETURNING id`,
      )
      .bind(ctx.var.deps.now(), run.id, ...columns.map(([, value]) => value), run.review_fingerprint, run.base_version_id)
      .first();
    if (!stored) throw await reviewedMeanwhile(ctx, run.id);
    throw reviewChanged(evaluation.review, evaluation.reasons);
  }

  // Claim the run, so that two approvals cannot both publish it, nor one publish what another found outdated.
  // The live version may be a newer one with the same review: publishing is conditional on that one.
  const claimed = await db
    .prepare(
      `UPDATE github_sync_runs SET status = 'running', decided_by_user_id = ?1, decided_at = ?2,
         updated_at = ?2, base_version_id = ?4, review_fingerprint = ?5
       WHERE id = ?3 AND status = 'awaiting_approval' AND review_fingerprint IS ?6 RETURNING id`,
    )
    .bind(user.id, ctx.var.deps.now(), run.id, evaluation.liveRow?.id ?? null, evaluation.fingerprint, run.review_fingerprint)
    .first();
  if (!claimed) throw await reviewedMeanwhile(ctx, run.id);

  let result: Awaited<ReturnType<typeof publishVersion>>;
  try {
    result = await publishGitHubVersion(ctx, {
      org,
      project,
      link,
      run,
      files,
      versionTag: run.version_tag,
      changelogMd: evaluation.changelogMd,
      actorUserId: user.id,
      expectedLiveVersionId: evaluation.liveRow?.id ?? null,
      acknowledgement: decision.acknowledgement,
      repositoryFullName: link.repository_full_name,
      commitSha: run.commit_sha ?? '',
      approved: true,
      // A sync may replace the draft at this very moment.
      ...(draftHash !== null && { guard: { sql: approvesCurrentDraft('?', '?'), params: [run.id, draftHash] } }),
    });
  } catch (error) {
    // Back to waiting: the approver can read the reason and try again. A sync that replaced the draft
    // meanwhile could not end this approval while it was claimed, so that is made up for here.
    const waiting = draftHash === null ? '1' : approvesCurrentDraft('?2', '?3');
    const status = await db
      .prepare(
        `UPDATE github_sync_runs SET status = CASE WHEN ${waiting} THEN 'awaiting_approval' ELSE 'superseded' END,
           finished_at = CASE WHEN ${waiting} THEN NULL ELSE ?1 END,
           decided_by_user_id = NULL, decided_at = NULL, updated_at = ?1
         WHERE id = ?2 AND status = 'running' RETURNING status`,
      )
      .bind(ctx.var.deps.now(), run.id, ...(draftHash === null ? [] : [draftHash]))
      .first<GitHubRunStatus>('status');
    if (status === 'superseded') throw approvalOutdated();
    throw error;
  }
  await finishRun(ctx, run.id, 'published', {
    version_tag: result.version.versionTag,
    version_id: result.version.id,
    staging_r2_key: null,
    decided_by_user_id: user.id,
    decided_at: ctx.var.deps.now(),
  });
  await ctx.env.STORAGE.delete(run.staging_r2_key);
  await recordPublished(ctx, link, run, result.version.id);
  await auditStatement(db, {
    actorUserId: user.id,
    action: 'github.sync.approve',
    targetType: 'github_link',
    targetId: link.id,
    metadata: {
      orgSlug: org.slug,
      rulesetSlug: project.slug,
      runId: run.id,
      commitSha: run.commit_sha,
      versionTag: result.version.versionTag,
      reasons: evaluation.reasons,
    },
    now: ctx.var.deps.now(),
  }).run();
  return result;
}

export async function rejectRun(ctx: ServiceContext, decision: Decision & { reason?: string }) {
  const { run, link, project, org, user } = decision;
  const now = ctx.var.deps.now();
  const rejected = await ctx.env.DB.prepare(
    `UPDATE github_sync_runs SET status = 'rejected', decided_by_user_id = ?1, decided_at = ?2,
       updated_at = ?2, finished_at = ?2, staging_r2_key = NULL, error_message = ?3
     WHERE id = ?4 AND status = 'awaiting_approval' RETURNING id`,
  )
    .bind(user.id, now, decision.reason ? decision.reason.slice(0, 500) : null, run.id)
    .first();
  if (!rejected) throw new ApiError(409, 'run_not_awaiting_approval', 'This sync is not waiting for approval');
  if (run.staging_r2_key) await ctx.env.STORAGE.delete(run.staging_r2_key);
  await auditStatement(ctx.env.DB, {
    actorUserId: user.id,
    action: 'github.sync.reject',
    targetType: 'github_link',
    targetId: link.id,
    metadata: { orgSlug: org.slug, rulesetSlug: project.slug, runId: run.id, commitSha: run.commit_sha },
    now,
  }).run();
}

// ---------------------------------------------------------------------------
// Hourly recovery
// ---------------------------------------------------------------------------

export interface RecoveryReport {
  requeued: number;
  checked: number;
  created: number;
  errors: number;
}

/**
 * Runs from the existing hourly cron:
 * - removes expired grants, old delivery IDs, stale leases and old finished history;
 * - sends runs again that sat in the queue state for too long (lost message, DLQ, crash);
 * - compares each enabled link with GitHub and creates a `recovery` run for a missed change.
 */
export async function recoverGitHubSync(ctx: ServiceContext): Promise<RecoveryReport> {
  const db = ctx.env.DB;
  const now = ctx.var.deps.now();
  const report: RecoveryReport = { requeued: 0, checked: 0, created: 0, errors: 0 };

  const { results: oldStaging } = await db
    .prepare(
      `SELECT staging_r2_key FROM github_sync_runs
       WHERE staging_r2_key IS NOT NULL AND finished_at IS NOT NULL LIMIT 100`,
    )
    .all<{ staging_r2_key: string }>();
  if (oldStaging.length > 0) await ctx.env.STORAGE.delete(oldStaging.map((r) => r.staging_r2_key));
  await db.batch([
    db.prepare('DELETE FROM github_access_grants WHERE expires_at < ?').bind(now),
    db.prepare('DELETE FROM github_link_candidates WHERE expires_at < ?').bind(now),
    db.prepare('DELETE FROM github_webhook_deliveries WHERE received_at < ?').bind(now - 7 * 24 * 60 * 60_000),
    db
      .prepare('UPDATE github_project_links SET lock_run_id = NULL, lock_expires_at = NULL WHERE lock_expires_at < ?')
      .bind(now),
    db
      .prepare(
        `UPDATE github_sync_runs SET staging_r2_key = NULL
         WHERE finished_at IS NOT NULL AND staging_r2_key IN (SELECT value FROM json_each(?))`,
      ).bind(JSON.stringify(oldStaging.map((row) => row.staging_r2_key))),
    db
      .prepare(
        `DELETE FROM github_sync_runs WHERE staging_r2_key IS NULL AND finished_at IS NOT NULL AND finished_at < ?
           AND status IN ('drafted', 'unchanged', 'superseded', 'cancelled')`,
      )
      .bind(now - HISTORY_DAYS * 24 * 60 * 60_000),
  ]);

  if (!githubConfig(ctx.env)) return report;

  const { results: stuck } = await db
    .prepare(
      `UPDATE github_sync_runs SET status = 'queued', updated_at = ?1
       WHERE id IN (SELECT id FROM github_sync_runs
                    WHERE status IN ('queued', 'running') AND updated_at < ?2 LIMIT 50)
       RETURNING id`,
    )
    .bind(now, now - STUCK_MS)
    .all<{ id: string }>();
  for (const { id } of stuck) {
    if (await sendRun(ctx.env, id)) report.requeued += 1;
  }

  const config = githubConfig(ctx.env)!;
  const { results: links } = await db
    .prepare(
      `SELECT l.* FROM github_project_links l JOIN projects p ON p.id = l.project_id
       LEFT JOIN organizations o ON o.id = p.org_id
       WHERE l.deleted_at IS NULL AND l.enabled = 1 AND o.suspended_at IS NULL
         AND (l.sync_mode = 'push' OR l.publish_mode = 'release')
         AND (l.last_checked_at IS NULL OR l.last_checked_at < ?1)
         AND NOT EXISTS (SELECT 1 FROM github_sync_runs r
                         WHERE r.link_id = l.id AND r.status IN ('queued', 'running'))
       ORDER BY COALESCE(l.last_checked_at, 0) LIMIT ?2`,
    )
    .bind(now - RECOVERY_INTERVAL_MS, RECOVERY_BATCH)
    .all<GitHubLinkRow>();
  for (const link of links) {
    report.checked += 1;
    try {
      const created = await checkLinkForMissedChange(ctx, config, link);
      if (created) report.created += 1;
      await db
        .prepare('UPDATE github_project_links SET last_checked_at = ? WHERE id = ?')
        .bind(ctx.var.deps.now(), link.id)
        .run();
    } catch (error) {
      report.errors += 1;
      const code = error instanceof SyncError || error instanceof GitHubError ? error.code : 'internal_error';
      const message = error instanceof Error ? error.message.slice(0, 500) : 'Unexpected error';
      await db
        .prepare(
          `UPDATE github_project_links SET last_checked_at = ?1, last_error_code = ?2,
             last_error_message = ?3 WHERE id = ?4`,
        )
        .bind(ctx.var.deps.now(), code, message, link.id)
        .run();
      if (error instanceof SyncError && error.options.source) {
        // Only the branch is checked this way: it is gone, or no longer has the folder.
        const active = { sql: (n: number) => `SELECT 1 FROM github_project_links WHERE id = ?${n} AND deleted_at IS NULL`, params: [link.id] };
        await db.batch([
          db.prepare('UPDATE github_project_links SET source_error_code = ? WHERE id = ?').bind(code, link.id),
          outdateApprovals(ctx, link, null, active),
        ]);
      }
      if (error instanceof SyncError && error.options.pause) {
        await pauseLinks(ctx, { sql: 'id = ?3', params: [link.id] }, error.code, null);
      }
    }
  }
  return report;
}

async function checkLinkForMissedChange(
  ctx: ServiceContext,
  config: GitHubConfig,
  link: GitHubLinkRow,
): Promise<boolean> {
  const reader = await openRepository(ctx, config, link);
  const draft = link.sync_mode === 'push' && (await checkBranch(ctx, reader, link));
  const release = link.publish_mode === 'release' && (await checkLatestRelease(ctx, reader, link));
  return draft || release;
}

async function checkBranch(ctx: ServiceContext, reader: RepoReader, link: GitHubLinkRow): Promise<boolean> {
  const db = ctx.env.DB;
  const sha = await resolveRef(ctx, reader, `heads/${link.branch}`);
  // Also when the branch returned to the synced commit: an approval of a newer one is then outdated,
  // and an error of a newer one no longer holds. Or a manual sync drafted what is still to publish.
  const outdated =
    link.source_error_code !== null ||
    link.publish_pending === 1 ||
    (await db
      .prepare(
        `SELECT 1 AS hit FROM github_sync_runs
         WHERE link_id = ? AND purpose = 'draft' AND status = 'awaiting_approval' LIMIT 1`,
      )
      .bind(link.id)
      .first<number>('hit')) !== null;
  if (!outdated && sha === link.last_synced_sha) return false;
  // A manual sync only drafts, so it never settles a commit for automatic publication.
  const known = await db
    .prepare(
      `SELECT 1 AS hit FROM github_sync_runs WHERE link_id = ?1 AND purpose = 'draft' AND source != 'manual'
         AND COALESCE(commit_sha, event_sha) = ?2
         AND status IN ('awaiting_approval', 'rejected', 'failed') LIMIT 1`,
    )
    .bind(link.id, sha)
    .first<number>('hit');
  if (known) return false;
  if (!outdated) {
    // A commit outside the directory: remember it without a run.
    const { treeSha } = await directoryTree(ctx, reader, sha, link.directory);
    if (treeSha === link.last_synced_tree_sha) {
      await db
        .prepare('UPDATE github_project_links SET last_synced_sha = ? WHERE id = ?')
        .bind(sha, link.id)
        .run();
      return false;
    }
  }
  await createRun(ctx, { link, source: 'recovery', purpose: 'draft', eventSha: sha });
  return true;
}

async function checkLatestRelease(ctx: ServiceContext, reader: RepoReader, link: GitHubLinkRow): Promise<boolean> {
  let release: GitHubRelease;
  try {
    release = await get<GitHubRelease>(ctx, reader, '/releases/latest');
  } catch (error) {
    if (error instanceof GitHubError && error.status === 404) return false;
    throw error;
  }
  if (!matchesReleaseBranch(release.target_commitish, link.branch)) return false;
  if (release.tag_name === link.last_release_tag) return false;
  const publishedAt = release.published_at ? Date.parse(release.published_at) : Number.NaN;
  // Turning release publishing on must not publish the releases that existed before.
  if (Number.isFinite(publishedAt) && publishedAt <= (link.last_release_published_at ?? 0)) return false;
  const known = await ctx.env.DB.prepare(
    `SELECT 1 AS hit FROM github_sync_runs WHERE link_id = ? AND purpose = 'release' AND release_tag = ?
       AND status IN ('awaiting_approval', 'rejected', 'failed', 'superseded') LIMIT 1`,
  )
    .bind(link.id, release.tag_name)
    .first<number>('hit');
  if (known) return false;
  await createRun(ctx, {
    link,
    source: 'recovery',
    purpose: 'release',
    releaseTag: release.tag_name,
    releasePublishedAt: Number.isFinite(publishedAt) ? publishedAt : null,
  });
  return true;
}
