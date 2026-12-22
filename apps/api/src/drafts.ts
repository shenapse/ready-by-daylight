import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';
import {
  type BalancingFileMap,
  type CompiledRuleset,
  createStarterWorkspace,
  diffCompiledRulesets,
  normalizeFileMap,
  packBundleZip,
  reviewPublication,
  SAFE_SLUG,
  unpackBundleZip,
} from '@rbd/core';
import {
  changedPaths,
  diagnosticsSummary,
  type McpWorkspace,
  type MutationOutcome,
  SandboxError,
  type WorkspaceSnapshot,
} from '@rbd/mcp';
import { sha256Hex } from './crypto.js';
import { ApiError } from './http.js';
import { deleteListedNow, keepIfCommitted, listForDeletion, PENDING_WRITE_GRACE_MS } from './storage-gc.js';
import { compileFor, findRuleset, latestVersion, loadCompiled, loadSourceZip } from './rulesets.js';
import type { OrgRow, ServiceContext, VersionRow } from './types.js';

/**
 * Shared ruleset drafts for Remote MCP. One shared draft per organization ruleset: the files sit
 * in R2 as one zip per revision (the same limits as an upload), and D1 holds the revision, so two
 * edits racing each other never overwrite one another. A draft is never public and never becomes a
 * version by itself: an organizer publishes it on the website, through the usual preview and review.
 */

export type DraftUpdatedVia = 'create' | 'mcp' | 'reset';

export interface DraftRow {
  id: string;
  org_id: string;
  ruleset_slug: string;
  revision: number;
  content_hash: string;
  files_r2_key: string;
  base_version_id: string | null;
  created_by_user_id: string | null;
  updated_by_user_id: string | null;
  updated_via: DraftUpdatedVia;
  created_at: number;
  updated_at: number;
}

/** Edits retried after losing a race with another edit of the same draft. */
const MAX_EDIT_ATTEMPTS = 3;

export function requireDraftSlug(rulesetSlug: string): void {
  if (rulesetSlug.length > 64 || !SAFE_SLUG.test(rulesetSlug)) {
    throw new ApiError(400, 'invalid_slug', 'Use lowercase words joined by "-" as the ruleset slug');
  }
}

export const DRAFT_TTL_MS = 7 * 24 * 60 * 60_000;
const MAX_ORG_DRAFTS = 10;

export async function purgeExpiredDrafts(db: D1Database, now: number): Promise<void> {
  // The delete trigger queues each ZIP for the existing R2 cleanup job.
  await db.prepare('DELETE FROM ruleset_drafts WHERE updated_at <= ?').bind(now - DRAFT_TTL_MS).run();
}

export const findDraft = (c: ServiceContext, orgId: string, rulesetSlug: string): Promise<DraftRow | null> =>
  c.env.DB.prepare('SELECT * FROM ruleset_drafts WHERE org_id = ? AND ruleset_slug = ? AND updated_at > ?')
    .bind(orgId, rulesetSlug, c.var.deps.now() - DRAFT_TTL_MS)
    .first<DraftRow>();

export interface LiveState {
  version: VersionRow | null;
  /** The live version as players see it, hotfix included. */
  compiled: CompiledRuleset | null;
}

export async function liveState(c: ServiceContext, org: OrgRow, rulesetSlug: string): Promise<LiveState> {
  const ruleset = await findRuleset(c.env.DB, org.id, rulesetSlug);
  const version = ruleset?.latest_version_id ? await latestVersion(c.env.DB, ruleset) : null;
  return { version, compiled: version && (await loadCompiled(c.env.STORAGE, version)) };
}

/** The files a new or reset draft starts from: the live version's source, or a starter ruleset. */
async function startingFiles(c: ServiceContext, rulesetSlug: string, live: LiveState): Promise<BalancingFileMap> {
  if (live.version) return unpackBundleZip(await loadSourceZip(c.env.STORAGE, live.version));
  return createStarterWorkspace({ slug: rulesetSlug, name: rulesetSlug });
}

export async function loadDraftFiles(c: ServiceContext, draft: DraftRow): Promise<BalancingFileMap> {
  const object = await c.env.STORAGE.get(draft.files_r2_key);
  if (!object) throw new ApiError(500, 'storage_error', 'The stored draft is missing');
  return unpackBundleZip(new Uint8Array(await object.arrayBuffer()));
}

/**
 * Zips and stores one revision. The bundle limits apply, so a draft can always be published. The
 * object is listed for deletion before it is uploaded; committing the row that uses it takes it off
 * the list (`keepIfCommitted`), so an upload that is never committed is cleaned up by the cron.
 */
async function storeRevision(
  c: ServiceContext,
  orgId: string,
  draftId: string,
  files: BalancingFileMap,
): Promise<{ key: string; hash: string }> {
  const zip = packBundleZip(files) as Uint8Array<ArrayBuffer>;
  const key = `orgs/${orgId}/drafts/${draftId}/${crypto.randomUUID()}.zip`;
  await listForDeletion(c.env.DB, key, 'draft_write', PENDING_WRITE_GRACE_MS).run();
  await c.env.STORAGE.put(key, zip, { httpMetadata: { contentType: 'application/zip' } });
  return { key, hash: await sha256Hex(zip) };
}

/** Runs `statement` and `keepIfCommitted` in one transaction; on failure, cleans the upload up early. */
async function commitWithObject<T>(
  c: ServiceContext,
  key: string,
  statement: D1PreparedStatement,
): Promise<T | null> {
  try {
    const [result] = await c.env.DB.batch<T>([statement, keepIfCommitted(c.env.DB, key)]);
    const row = result?.results[0] ?? null;
    if (!row) await deleteListedNow(c.env, [key]);
    return row;
  } catch (error) {
    // For example, the organization was deleted meanwhile.
    await deleteListedNow(c.env, [key]);
    throw error;
  }
}

/** Returns the draft, creating it from the live version (or a starter ruleset) when there is none. */
export async function ensureDraft(
  c: ServiceContext,
  org: OrgRow,
  rulesetSlug: string,
  actorUserId: string,
): Promise<DraftRow> {
  const existing = await findDraft(c, org.id, rulesetSlug);
  if (existing) return existing;
  requireDraftSlug(rulesetSlug);
  const limitError = new ApiError(
    409,
    'draft_limit_reached',
    `This organization already has ${MAX_ORG_DRAFTS} drafts. Publish or discard one first.`,
  );
  // Free expired slots before the hourly job and avoid uploading at capacity.
  const db = c.env.DB;
  await db.prepare('DELETE FROM ruleset_drafts WHERE org_id = ? AND updated_at <= ?')
    .bind(org.id, c.var.deps.now() - DRAFT_TTL_MS).run();
  const count = await db.prepare('SELECT COUNT(*) AS n FROM ruleset_drafts WHERE org_id = ?')
    .bind(org.id).first<number>('n');
  if (count !== null && count >= MAX_ORG_DRAFTS) {
    const raced = await findDraft(c, org.id, rulesetSlug);
    if (raced) return raced;
    throw limitError;
  }
  const live = await liveState(c, org, rulesetSlug);
  const files = await startingFiles(c, rulesetSlug, live);
  const id = crypto.randomUUID();
  const { key, hash } = await storeRevision(c, org.id, id, files);
  const now = c.var.deps.now();
  const inserted = await commitWithObject<DraftRow>(
    c,
    key,
    c.env.DB.prepare(
      `INSERT INTO ruleset_drafts (id, org_id, ruleset_slug, revision, content_hash, files_r2_key,
         base_version_id, created_by_user_id, updated_by_user_id, updated_via, created_at, updated_at)
       SELECT ?1, ?2, ?3, 1, ?4, ?5, ?6, ?7, ?7, 'create', ?8, ?8
       WHERE (SELECT COUNT(*) FROM ruleset_drafts WHERE org_id = ?2) < ?9
       ON CONFLICT (org_id, ruleset_slug) DO NOTHING
       RETURNING *`,
    ).bind(id, org.id, rulesetSlug, hash, key, live.version?.id ?? null, actorUserId, now, MAX_ORG_DRAFTS),
  );
  if (inserted) return inserted;
  // A concurrent insert created this slug or took the last slot.
  const raced = await findDraft(c, org.id, rulesetSlug);
  if (!raced) throw limitError;
  return raced;
}

/**
 * Replaces the draft's files with `next` when the draft is still at `expectedRevision`. Returns the
 * new row, or `null` when another edit got there first (nothing is changed then).
 */
async function writeRevision(
  c: ServiceContext,
  draft: DraftRow,
  next: BalancingFileMap,
  actorUserId: string,
  via: DraftUpdatedVia,
  baseVersionId: string | null = draft.base_version_id,
): Promise<DraftRow | null> {
  const { key, hash } = await storeRevision(c, draft.org_id, draft.id, next);
  // A trigger lists the previous revision's zip; the cron deletes it after a short delay, so that
  // requests still reading it are not cut off.
  return commitWithObject<DraftRow>(
    c,
    key,
    c.env.DB.prepare(
      `UPDATE ruleset_drafts SET revision = revision + 1, content_hash = ?, files_r2_key = ?,
         base_version_id = ?, updated_by_user_id = ?, updated_via = ?, updated_at = ?
       WHERE id = ? AND revision = ?
       RETURNING *`,
    ).bind(hash, key, baseVersionId, actorUserId, via, c.var.deps.now(), draft.id, draft.revision),
  );
}

/** Starts the draft over from the live version (or a starter ruleset). */
export async function resetDraft(
  c: ServiceContext,
  org: OrgRow,
  rulesetSlug: string,
  actorUserId: string,
): Promise<DraftRow> {
  const draft = await ensureDraft(c, org, rulesetSlug, actorUserId);
  const live = await liveState(c, org, rulesetSlug);
  const updated = await writeRevision(
    c,
    draft,
    await startingFiles(c, rulesetSlug, live),
    actorUserId,
    'reset',
    live.version?.id ?? null,
  );
  if (!updated) throw new ApiError(409, 'draft_conflict', 'The draft changed meanwhile; try again');
  return updated;
}

/** A trigger lists the zip for deletion with the row, so a failed R2 call is retried by the cron. */
export async function deleteDraft(c: ServiceContext, draft: DraftRow): Promise<void> {
  const { results } = await c.env.DB.prepare('DELETE FROM ruleset_drafts WHERE id = ? RETURNING files_r2_key')
    .bind(draft.id)
    .all<{ files_r2_key: string }>();
  await deleteListedNow(c.env, results.map((row) => row.files_r2_key));
}

function snapshotOf(
  org: OrgRow,
  rulesetSlug: string,
  files: BalancingFileMap,
  live: LiveState,
  revision: number,
  updatedAt: number,
): WorkspaceSnapshot {
  const compileResult = compileFor(rulesetSlug, files);
  return {
    dirPath: `rbd://drafts/${org.slug}/${rulesetSlug}`,
    files,
    compileResult,
    lastGoodRuleset: compileResult.ruleset,
    baselineRuleset: live.compiled,
    revision,
    updatedAt: new Date(updatedAt).toISOString(),
  };
}

/** A ruleset draft as the MCP tools see it. */
export class DraftWorkspace implements McpWorkspace {
  constructor(
    private readonly c: ServiceContext,
    private readonly org: OrgRow,
    private readonly rulesetSlug: string,
    private readonly actorUserId: string,
  ) {}

  /**
   * Reading never creates a draft: without one, the tools see the live version (or a starter
   * ruleset) at revision 0, which the first edit turns into the draft.
   */
  async refresh(): Promise<WorkspaceSnapshot> {
    const { c, org, rulesetSlug } = this;
    const [draft, live] = await Promise.all([
      findDraft(c, org.id, rulesetSlug),
      liveState(c, org, rulesetSlug),
    ]);
    if (draft) {
      return snapshotOf(org, rulesetSlug, await loadDraftFiles(c, draft), live, draft.revision, draft.updated_at);
    }
    requireDraftSlug(rulesetSlug);
    const files = await startingFiles(c, rulesetSlug, live);
    return snapshotOf(org, rulesetSlug, files, live, 0, live.version?.created_at ?? c.var.deps.now());
  }

  async applyMutation(mutatorFn: (files: BalancingFileMap) => BalancingFileMap): Promise<MutationOutcome> {
    const { c, org, rulesetSlug, actorUserId } = this;
    for (let attempt = 1; attempt <= MAX_EDIT_ATTEMPTS; attempt += 1) {
      const draft = await ensureDraft(c, org, rulesetSlug, actorUserId).catch((error: unknown) => {
        if (error instanceof ApiError && error.status === 409) {
          throw new SandboxError(409, error.code, error.message);
        }
        throw error;
      });
      const [current, live] = await Promise.all([loadDraftFiles(c, draft), liveState(c, org, rulesetSlug)]);
      const next = normalizeFileMap(mutatorFn(current));
      const changedFiles = changedPaths(current, next);
      if (changedFiles.length === 0) {
        return { changedFiles, snapshot: snapshotOf(org, rulesetSlug, current, live, draft.revision, draft.updated_at) };
      }
      const updated = await writeRevision(c, draft, next, actorUserId, 'mcp');
      if (updated) {
        return {
          changedFiles,
          snapshot: snapshotOf(org, rulesetSlug, next, live, updated.revision, updated.updated_at),
        };
      }
    }
    // Reported to the agent as a tool error, so that it can retry.
    throw new SandboxError(409, 'draft_conflict', 'The draft is being edited by someone else; try again');
  }
}

/** What the Organizer page shows about a draft. */
export async function draftStatusJson(c: ServiceContext, org: OrgRow, draft: DraftRow) {
  const [files, live] = await Promise.all([loadDraftFiles(c, draft), liveState(c, org, draft.ruleset_slug)]);
  const compileResult = compileFor(draft.ruleset_slug, files);
  const review = compileResult.ruleset
    ? reviewPublication(live.compiled, compileResult.ruleset, { diagnostics: compileResult.diagnostics })
    : null;
  const [updatedBy, baseVersion] = await Promise.all([
    draft.updated_by_user_id
      ? c.env.DB.prepare('SELECT discord_username FROM users WHERE id = ?')
          .bind(draft.updated_by_user_id)
          .first<string>('discord_username')
      : null,
    draft.base_version_id
      ? c.env.DB.prepare('SELECT version_tag FROM ruleset_versions WHERE id = ?')
          .bind(draft.base_version_id)
          .first<string>('version_tag')
      : null,
  ]);
  return {
    rulesetSlug: draft.ruleset_slug,
    revision: draft.revision,
    fileCount: Object.keys(files).length,
    createdAt: draft.created_at,
    updatedAt: draft.updated_at,
    expiresAt: draft.updated_at + DRAFT_TTL_MS,
    updatedVia: draft.updated_via,
    updatedBy: updatedBy ?? null,
    baseVersionTag: baseVersion ?? null,
    liveVersionTag: live.version?.version_tag ?? null,
    /** Another version became live after the draft started from (or was reset to) its base. */
    behindLive: (live.version?.id ?? null) !== draft.base_version_id,
    /** Whether publishing the draft would change anything (always, before the first publication). */
    hasChanges:
      !live.compiled ||
      !compileResult.ruleset ||
      // The version tag is chosen when publishing, so it is not a change of the draft.
      diffCompiledRulesets(live.compiled, { ...compileResult.ruleset, version: live.compiled.version })
        .hasChanges,
    ...diagnosticsSummary(compileResult),
    review: review && {
      newlyAllowedCount: review.newlyAllowed.length,
      relaxedComboCount: review.relaxedCombos.length,
      relaxedLimitCount: review.relaxedLimits.length,
    },
  };
}
