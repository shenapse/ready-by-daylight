import {
  compileFor,
  diffCompiledRulesets,
  localizedDescriptionSchema,
  localizedNameSchema,
  normalizeFileMap,
  projectPublicRuleset,
  reviewPublication,
  unpackBundleZip,
  type ValidationDiagnostic,
  type VisibilityPolicy,
  withoutProvenance,
} from '@rbd/core';
import { changedPaths } from '@rbd/mcp';
import type { LocalizedText } from '@rbd/catalog';
import { Hono } from 'hono';
import { z } from 'zod';
import { decodeBase64, randomToken, sha256Hex } from '../crypto.js';
import { auditStatement, ephemeralEffectiveStatus, ephemeralEventAdminJson, ifAudited, versionJson } from '../db.js';
import { ownsSuspendedOrg, requireEligible, requireOrgWriteEligible } from '../eligibility.js';
import {
  compileAndPackEphemeral,
  createEvent,
  effectiveEphemeralVisibility,
  ephemeralLimits,
  loadEphemeralCompiled,
  loadEphemeralSourceZip,
  readCurrentEvent,
  requireWritableEvent,
  UPDATE_INTERVAL_MS,
  updateEvent,
} from '../ephemeral.js';
import {
  insertLink,
  linkAudit,
  newProjectBlocker,
  newProjectScope,
  type NewLink,
  readRepositoryVersion,
  repositorySourceSchema,
  type RepositorySourceInput,
  requireDirectory,
  requireGrantedRepository,
  stillOwner,
} from '../github/access.js';
import { githubConfig } from '../github/client.js';
import { parseHotfix } from '../hotfixes.js';
import { ApiError, notFound, parseWith, readJson } from '../http.js';
import {
  accountRateLimit,
  ORG_MANAGERS,
  requireActiveOrg,
  requireUser,
} from '../middleware.js';
import {
  baselineInvalid,
  compileProject,
  compileSnapshot,
  createProject,
  deleteFromHistory,
  findProject,
  findSnapshot,
  inactiveAt,
  INACTIVE_GRACE_MS,
  isInactive,
  isNewestContent,
  listHistory,
  liveState,
  publishedFiles,
  loadSnapshotFiles,
  loadSnapshotZip,
  managesProject,
  maxProjectBytes,
  type NewProject,
  onlyFilesDiffer,
  pointBaseline,
  PROJECT_LIMITS,
  type ProjectAccess,
  projectAccess,
  projectConflict,
  type ProjectOwner,
  type ProjectOwnerAccess,
  publishedVisibility,
  readProjectSource,
  rebaseSource,
  requireAuthoring,
  requireNoGuest,
  requireOrgForProjects,
  requireOwnerAuthoring,
  requireProject,
  requireProjectRoom,
  requireRbdManaged,
  revokeProjectAccessStatements,
  sourceSnapshot,
  startingFiles,
  stillAccessible,
  touchProject,
  WEB_EDIT_LABEL,
  writeBaseline,
  writeSource,
} from '../projects.js';
import {
  acknowledgementSchema,
  changelogSchema,
  findRuleset,
  getVersion,
  hotfixResolutionSchema,
  refuseHotfixDiscard,
  loadSourceZip,
  publishVersion,
  readBundleUpload,
  versionTagSchema,
} from '../rulesets.js';
import { maxHistory } from '../snapshot-history.js';
import type {
  AppContext,
  AppEnv,
  EphemeralRulesetRow,
  GitHubLinkRow,
  OrgRole,
  OrgRow,
  ProjectRow,
  RulesetRow,
  ServiceContext,
  ShareLinkRow,
  SnapshotRow,
  UserRow,
} from '../types.js';
import { visibilityPatchSchema } from './events.js';

/** Preview links live this long and are never extended: issue a new one instead. */
export const SHARE_TTL_MS = 7 * 24 * 60 * 60_000;
const SHARE_TOKEN = /^[A-Za-z0-9_-]{20,64}$/;

// ---------------------------------------------------------------------------
// JSON
// ---------------------------------------------------------------------------

const snapshotSummaryJson = (snapshot: Omit<SnapshotRow, 'diagnostics_json'>) => ({
  id: snapshot.id,
  revision: snapshot.revision,
  valid: snapshot.valid === 1,
  errorCount: snapshot.error_count,
  warningCount: snapshot.warning_count,
  fileCount: snapshot.file_count,
  via: snapshot.via,
  label: snapshot.label,
  createdAt: snapshot.created_at,
});

const snapshotJson = (snapshot: SnapshotRow | null) =>
  snapshot && {
    ...snapshotSummaryJson(snapshot),
    diagnostics: JSON.parse(snapshot.diagnostics_json) as ValidationDiagnostic[],
  };

type Owner = { org: OrgRow; role: OrgRole } | null;

const projectBaseJson = (project: ProjectRow, owner: Owner, now: number, guest: { ownerSuspended: boolean } | null = null) => {
  const inactive = inactiveAt(project);
  return {
    id: project.id,
    slug: project.slug,
    name: project.name,
    owner: owner
      ? {
          kind: 'org' as const,
          orgSlug: owner.org.slug,
          orgName: owner.org.name,
          role: owner.role,
          suspended: owner.org.suspended_at !== null,
        }
      : { kind: 'personal' as const, ...(guest && { suspended: guest.ownerSuspended }) },
    /** Invited to edit this one project only. */
    isGuest: guest !== null,
    management: project.management,
    managementEpoch: project.management_epoch,
    revision: project.revision,
    sourceValid: project.source_snapshot_id === project.good_snapshot_id,
    maxBytes: maxProjectBytes(project),
    inactivity: inactive === null ? null : {
      inactive: isInactive(project, now),
      inactiveAt: inactive,
      deletedAt: inactive + INACTIVE_GRACE_MS,
    },
    createdAt: project.created_at,
    updatedAt: project.updated_at,
  };
};

/**
 * `compare: false` answers `onlyFilesChanged: null` instead of compiling both sides. For writes that leave
 * the newest files alone: the page already has the comparison, and the Worker's CPU time is limited.
 */
export async function projectDetailJson(c: ServiceContext, access: ProjectAccess, { compare = true } = {}) {
  const { project, org, role, isGuest = false, ownerSuspended = false } = access;
  const db = c.env.DB;
  const now = c.var.deps.now();
  const [source, good, previousGood, baseline, share, link, live, events] = await Promise.all([
    findSnapshot(c, project, project.source_snapshot_id),
    findSnapshot(c, project, project.good_snapshot_id),
    findSnapshot(c, project, project.previous_good_snapshot_id),
    findSnapshot(c, project, project.baseline_snapshot_id),
    db.prepare('SELECT * FROM project_share_links WHERE project_id = ? AND expires_at > ?')
      .bind(project.id, now).first<ShareLinkRow>(),
    db.prepare('SELECT * FROM github_project_links WHERE project_id = ? AND deleted_at IS NULL')
      .bind(project.id).first<GitHubLinkRow>(),
    org ? publishedVersion(c, org, project.slug) : null,
    org
      ? []
      : db.prepare('SELECT * FROM ephemeral_rulesets WHERE project_id = ? AND purge_at > ? ORDER BY created_at DESC')
          .bind(project.id, now).all<EphemeralRulesetRow>().then(({ results }) => results),
  ]);
  const onlyFilesChanged = fileOnlyChanges(c, project, source, compare);
  /** One event with its comparison, both of the same revision; `null` when it was deleted meanwhile. */
  const compareEvent = async (listed: EphemeralRulesetRow) => {
    let event: EphemeralRulesetRow | null = listed;
    const onlyFiles = await orFalse(project, () =>
      readCurrentEvent(
        () =>
          db.prepare('SELECT * FROM ephemeral_rulesets WHERE id = ? AND project_id = ? AND purge_at > ?')
            .bind(listed.id, project.id, now).first<EphemeralRulesetRow>(),
        async (current) => {
          event = current;
          if (!current || ephemeralEffectiveStatus(current, now) !== 'active') return false;
          return onlyFilesChanged(
            current.source_hash,
            () => loadEphemeralSourceZip(c.env.STORAGE, current),
            async () => effectiveEphemeralVisibility(current),
          );
        },
        listed,
      ),
    );
    return event && {
      event,
      changes: {
        hasUnpublishedChanges: source !== null && source.content_hash !== event.source_hash,
        onlyFilesChanged: onlyFiles,
      },
    };
  };
  const compared = (await Promise.all(events.map(compareEvent))).filter((item) => item !== null);
  return {
    ...projectBaseJson(project, org && role && { org, role }, now, isGuest ? { ownerSuspended } : null),
    /** The newest files, which may have errors. */
    source: snapshotJson(source),
    /** The newest files that compile: what previews and preview links show. */
    good: snapshotJson(good),
    previousGood: snapshotJson(previousGood),
    baseline: snapshotJson(baseline),
    /** Why the newest repository state could not be read at all, while GitHub manages the project. */
    sourceErrorCode: project.management === 'github' ? (link?.source_error_code ?? null) : null,
    share: share && { createdAt: share.created_at, expiresAt: share.expires_at },
    published: live && {
      version: versionJson(live),
      hasUnpublishedChanges: source !== null && source.content_hash !== live.source_hash,
      /** The unpublished changes make no difference to the rules or to what players see. */
      onlyFilesChanged: await orFalse(project, () =>
        onlyFilesChanged(
          live.source_hash,
          () => loadSourceZip(c.env.STORAGE, live),
          () => publishedVisibility(c, project),
        ),
      ),
      /** Something else became live after the draft started from (or was published as) its base. */
      behindLive: project.base_version_id !== live.id,
    },
    /** To manage them. They belong to the project's owner alone. */
    events: isGuest
      ? []
      : compared.map(({ event, changes }) => ({
          ...ephemeralEventAdminJson(event, now),
          nextUpdateAt: event.last_formal_update_at === null ? null : event.last_formal_update_at + UPDATE_INTERVAL_MS,
          ...changes,
        })),
    /** The events that players can open now, also for invited editors: only what a link to them needs. */
    liveEvents: compared
      .filter(({ event }) => isLiveEvent(event, now))
      .map(({ event, changes }) => ({
        id: event.id,
        name: JSON.parse(event.name_json) as LocalizedText,
        endsAt: event.ends_at,
        ...changes,
      })),
  };
}

const isLiveEvent = (event: EphemeralRulesetRow, now: number): boolean =>
  ephemeralEffectiveStatus(event, now) === 'active' && event.moderation_status !== 'hidden';

/** `false` also when a comparison cannot be made: the changes are then shown as ordinary ones. */
const orFalse = (project: ProjectRow, compare: () => Promise<boolean | null>): Promise<boolean | null> =>
  compare().catch((error: unknown) => {
    console.error('Could not compare a project with its published files', project.id, error);
    return false;
  });

/** Compares the newest files with published ones, compiling only when they differ. */
function fileOnlyChanges(c: ServiceContext, project: ProjectRow, source: SnapshotRow | null, compare: boolean) {
  let compiled: ReturnType<typeof compileSnapshot> | undefined;
  return async (
    publishedHash: string,
    loadPublished: () => Promise<Uint8Array<ArrayBuffer>>,
    loadVisibility: () => Promise<VisibilityPolicy | null>,
  ): Promise<boolean | null> => {
    if (!source || source.valid !== 1 || source.content_hash === publishedHash) return false;
    if (!compare) return null;
    compiled ??= compileSnapshot(c, project, source);
    const [{ ruleset }, zip, visibility] = await Promise.all([compiled, loadPublished(), loadVisibility()]);
    return ruleset !== null && visibility !== null && onlyFilesDiffer(project, zip, ruleset, visibility);
  };
}

async function publishedVersion(c: ServiceContext, org: OrgRow, slug: string) {
  const ruleset = await findRuleset(c.env.DB, org.id, slug);
  return ruleset?.latest_version_id ? getVersion(c.env.DB, ruleset) : null;
}

const respond = async (c: AppContext, access: ProjectAccess, project: ProjectRow = access.project) =>
  c.json({ project: await projectDetailJson(c, { ...access, project }) });

const projectAudit = (
  c: ServiceContext,
  access: Pick<ProjectOwnerAccess, 'user' | 'org'>,
  project: Pick<ProjectRow, 'id' | 'slug'>,
  action: string,
  metadata: Record<string, unknown> = {},
  onlyIfExists?: { sql: string; params: unknown[] },
) =>
  auditStatement(
    c.env.DB,
    {
      actorUserId: access.user.id,
      action,
      targetType: 'project',
      targetId: project.id,
      metadata: { slug: project.slug, ...(access.org && { orgSlug: access.org.slug }), ...metadata },
      now: c.var.deps.now(),
    },
    onlyIfExists,
  );

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

const nameSchema = z.string().trim().min(1).max(100);
const slugSchema = z.string().min(1).max(64);

const createSchema = z
  .object({
    /** Leave out for a personal project. */
    orgSlug: z.string().min(1).max(64).optional(),
    name: nameSchema,
    /** Organization projects: the slug of the ruleset it publishes. Optional for personal ones. */
    slug: slugSchema.optional(),
    files: z.record(z.string(), z.string()).optional(),
    zipBase64: z.string().optional(),
    /**
     * Without files: no rules (`empty`), the live version of the ruleset with this slug (`live`), or
     * another published ruleset. Left out: the live version if there is one, otherwise no rules.
     */
    base: z
      .union([
        z.enum(['empty', 'live']),
        z.object({ orgSlug: z.string().min(1).max(64), rulesetSlug: z.string().min(1).max(64) }).strict(),
      ])
      .optional(),
    /** The repository that manages the files from the start. It syncs pushes; a person publishes. */
    github: repositorySourceSchema.strict().optional(),
  })
  .refine(
    ({ files, zipBase64, base, github }) =>
      [files, zipBase64, base, github].filter((given) => given !== undefined).length <= 1,
    { message: 'Provide only one of "files", "zipBase64", "base" and "github"' },
  );

const revisionSchema = z.number().int().positive();
const snapshotIdSchema = z.uuid();
const restoreSchema = z.discriminatedUnion('from', [
  z.object({ from: z.enum(['good', 'previous_good', 'baseline', 'published']), expectedRevision: revisionSchema }),
  z.object({ from: z.literal('snapshot'), snapshotId: snapshotIdSchema, expectedRevision: revisionSchema }),
]);
const saveFilesSchema = z.object({ files: z.record(z.string(), z.string()), expectedRevision: revisionSchema }).strict();
/** Paths named in the audit entry of a web edit. */
const MAX_AUDITED_PATHS = 50;
const baselineSchema = z.discriminatedUnion('from', [
  z.object({ from: z.literal('good') }),
  z.object({ from: z.literal('previous_good') }),
  z.object({ from: z.literal('snapshot'), snapshotId: snapshotIdSchema }),
  z.object({ from: z.literal('published') }),
  z.object({ from: z.literal('event'), eventId: z.string().min(1).max(64) }),
]);
const copySchema = z.object({ orgSlug: z.string().min(1).max(64), slug: slugSchema, name: nameSchema.optional() });

const targetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('ruleset') }),
  z.object({ kind: z.literal('new_event') }),
  z.object({ kind: z.literal('event'), eventId: z.string().min(1).max(64) }),
]);

const reviewSchema = z.object({
  target: targetSchema,
  hotfixResolution: hotfixResolutionSchema.optional(),
});

const publishSchema = z.object({
  /** The snapshot that was previewed and reviewed. Anything newer needs a new review. */
  snapshotId: z.string().min(1).max(64),
  acknowledgeNewlyAllowed: acknowledgementSchema.optional(),
  hotfixResolution: hotfixResolutionSchema.optional(),
  target: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('ruleset'),
      /** The live version that was compared with; `null` for the first publication. */
      expectedVersionId: z.string().max(64).nullable(),
      versionTag: versionTagSchema.optional(),
      changelogMd: changelogSchema.optional(),
    }),
    z.object({
      kind: z.literal('new_event'),
      durationDays: z.number().positive().optional(),
      endsAt: z.number().int().positive().optional(),
      visibility: visibilityPatchSchema.optional(),
      allowDataDownload: z.boolean().optional(),
      name: localizedNameSchema.optional(),
      description: localizedDescriptionSchema.optional(),
    }),
    z.object({
      kind: z.literal('event'),
      eventId: z.string().min(1).max(64),
      expectedRevision: revisionSchema,
    }),
  ]),
});

function uploadedFiles(input: { files?: Record<string, string>; zipBase64?: string }) {
  if (input.zipBase64 !== undefined) {
    const bytes = decodeBase64(input.zipBase64);
    if (!bytes) throw new ApiError(400, 'invalid_request', 'zipBase64 is not valid base64');
    return unpackBundleZip(bytes);
  }
  if (input.files === undefined) return null;
  try {
    return normalizeFileMap(input.files);
  } catch (error) {
    throw new ApiError(400, 'invalid_bundle', (error as Error).message, { reason: 'unsafe_path' });
  }
}

// ---------------------------------------------------------------------------
// Creating
// ---------------------------------------------------------------------------

/** What a new project starts with, and how the audit log describes it. */
interface NewProjectSource extends Pick<NewProject, 'files' | 'baseVersionId' | 'via' | 'label' | 'management' | 'guard'> {
  audit?: Record<string, unknown>;
  link?: NewLink;
}

/**
 * Reads the repository that a new project starts from. Whatever can be refused without GitHub is
 * refused first, because reading a repository takes up to 160 requests.
 */
async function repositoryStart(
  c: AppContext,
  owner: ProjectOwnerAccess,
  projectOwner: ProjectOwner,
  slug: string,
  input: RepositorySourceInput,
): Promise<NewProjectSource> {
  const config = githubConfig(c.env);
  if (!config) throw new ApiError(503, 'not_configured', 'GitHub sync is not configured');
  const { user, org } = owner;
  const source = { ...input, directory: requireDirectory(input.directory) };
  await requireProjectRoom(c, projectOwner, slug);
  const { repository, grant } = await requireGrantedRepository(
    c,
    user.id,
    newProjectScope(org),
    source.installationId,
    source.repositoryId,
  );
  await accountRateLimit(c, 'github-prepare', user.id, 20);
  const { sha, treeSha, files } = await readRepositoryVersion(c, config, { slug, org_id: org?.id ?? null }, source);
  const now = c.var.deps.now();
  const allowed = stillOwner(owner);
  const link: NewLink = {
    id: crypto.randomUUID(),
    ...source,
    repositoryFullName: repository.fullName,
    syncMode: 'push',
    publishMode: 'manual',
    sha,
    treeSha,
    githubLogin: grant.github_login,
    userId: user.id,
    now,
    // A push while the repository was read found no link: the next hourly check looks for it.
    lastCheckedAt: null,
  };
  return {
    files,
    baseVersionId: org ? ((await publishedVersion(c, org, slug))?.id ?? null) : null,
    via: 'github',
    label: sha,
    management: 'github',
    guard: {
      sql: `${allowed.sql} AND EXISTS (SELECT 1 FROM github_access_grants WHERE id = ? AND expires_at > ?)
        AND EXISTS (SELECT 1 FROM github_installations
                    WHERE installation_id = ? AND deleted_at IS NULL AND suspended_at IS NULL)`,
      params: [...allowed.params, grant.id, now, source.installationId],
    },
    audit: linkAudit(link),
    link,
  };
}

/** The files of a new project that does not start from a repository. */
async function filesStart(
  c: AppContext,
  { user, org }: ProjectOwnerAccess,
  slug: string,
  input: z.infer<typeof createSchema>,
): Promise<NewProjectSource> {
  const files = uploadedFiles(input);
  if (files) {
    return { files, baseVersionId: org ? ((await publishedVersion(c, org, slug))?.id ?? null) : null, via: 'upload' };
  }
  const { basedOn, ...start } = await startingFiles(c, { user, org, slug, name: input.name }, input.base);
  return { ...start, ...(basedOn && { audit: { basedOn } }) };
}

/**
 * For each owner, whether the person may start projects from GitHub there, and otherwise why not. The
 * number of queries does not grow with the owners.
 */
async function gitHubCreationJson(c: AppContext, user: UserRow, owners: ProjectOwnerAccess[]) {
  if (!githubConfig(c.env)) return owners.map(() => ({ canConnectGitHub: false, gitHubBlocker: null }));
  const known = { ownsSuspendedOrg: await ownsSuspendedOrg(c.env.DB, user.id) };
  return Promise.all(
    owners.map(async (owner) => {
      const blocker = await newProjectBlocker(c, owner, known);
      return {
        canConnectGitHub: blocker === null,
        gitHubBlocker: blocker && { ...blocker.details, error: blocker.code, message: blocker.message },
      };
    }),
  );
}

// ---------------------------------------------------------------------------
// Publishing
// ---------------------------------------------------------------------------

/**
 * The project's newest snapshot, if it may be published by hand: it compiles, and with GitHub it is
 * the newest usable state of the repository. An older state is never published in its place.
 */
async function publishableSnapshot(c: ServiceContext, project: ProjectRow): Promise<SnapshotRow> {
  const source = await sourceSnapshot(c, project);
  const linkError =
    project.management === 'github'
      ? await c.env.DB.prepare(
          'SELECT source_error_code FROM github_project_links WHERE project_id = ? AND deleted_at IS NULL',
        )
          .bind(project.id)
          .first<string>('source_error_code')
      : null;
  if (source.valid !== 1 || linkError) {
    throw new ApiError(
      409,
      'source_invalid',
      'The newest version has errors; fix it before publishing. The last version without errors stays available as a preview.',
      { diagnostics: JSON.parse(source.diagnostics_json) as ValidationDiagnostic[], sourceErrorCode: linkError },
    );
  }
  return source;
}

/** Personal projects publish events, organization projects their ruleset; never across owners. */
function requireTargetOwner(project: ProjectRow, kind: z.infer<typeof targetSchema>['kind']): void {
  if ((project.org_id === null) !== (kind !== 'ruleset')) {
    throw new ApiError(
      403,
      'cross_owner_publication',
      project.org_id === null
        ? 'A personal project publishes temporary events only; copy its source to an organization project first'
        : 'An organization project publishes its own ruleset only',
    );
  }
}

async function requireProjectEvent(c: AppContext, access: ProjectAccess, eventId: string) {
  const event = await requireWritableEvent(c, access.user, eventId);
  // An event whose project was deleted, or that was uploaded directly, can be taken over.
  if (event.project_id !== null && event.project_id !== access.project.id) {
    throw new ApiError(409, 'event_managed_by_project', 'Another project publishes this event', {
      projectId: event.project_id,
    });
  }
  return event;
}

/** What players could see of the project: the published ruleset's settings, else the manifest's. */
const previewVisibility = async (c: ServiceContext, project: ProjectRow, manifest: VisibilityPolicy) =>
  (await publishedVisibility(c, project)) ?? manifest;

const PREVIEW_SNAPSHOTS = {
  source: 'source_snapshot_id',
  good: 'good_snapshot_id',
  previous_good: 'previous_good_snapshot_id',
  baseline: 'baseline_snapshot_id',
} as const;
const COMPARE_BASES = ['previous_good', 'baseline', 'published'] as const;
type CompareBase = (typeof COMPARE_BASES)[number];
type SnapshotName = keyof typeof PREVIEW_SNAPSHOTS;
const isSnapshotName = (ref: string): ref is SnapshotName => Object.hasOwn(PREVIEW_SNAPSHOTS, ref);
/** One of the versions that the project points to by name, or any of its versions by ID. */
const snapshotRefSchema = z.union([z.enum(['source', 'good', 'previous_good', 'baseline']), snapshotIdSchema]);

/** Versions of other projects look like missing ones. */
async function requireSnapshot(c: ServiceContext, project: ProjectRow, ref: string) {
  const snapshot = await findSnapshot(c, project, isSnapshotName(ref) ? project[PREVIEW_SNAPSHOTS[ref]] : ref);
  if (!snapshot) throw notFound('Snapshot');
  return snapshot;
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

/** Mounted at `/api/projects`. */
export const projectRoutes = new Hono<AppEnv>()
  .get('/', async (c) => {
    const user = await requireUser(c);
    const db = c.env.DB;
    const now = c.var.deps.now();
    const [personal, orgs, orgProjects, orgRulesets, invited] = await Promise.all([
      db.prepare('SELECT * FROM projects WHERE owner_user_id = ? ORDER BY updated_at DESC').bind(user.id).all<ProjectRow>(),
      db
        .prepare(
          `SELECT o.*, m.role AS member_role FROM org_members m JOIN organizations o ON o.id = m.org_id
           WHERE m.user_id = ? ORDER BY o.name`,
        )
        .bind(user.id)
        .all<OrgRow & { member_role: OrgRole }>(),
      db
        .prepare(
          `SELECT p.*, EXISTS (SELECT 1 FROM rulesets r WHERE r.org_id = p.org_id AND r.slug = p.slug) AS is_published
           FROM projects p JOIN org_members m ON m.org_id = p.org_id
           WHERE m.user_id = ? ORDER BY p.updated_at DESC`,
        )
        .bind(user.id)
        .all<ProjectRow & { is_published: number }>(),
      db
        .prepare(
          `SELECT r.*, v.version_tag, v.hotfix_json IS NOT NULL AS has_hotfix
           FROM rulesets r JOIN org_members m ON m.org_id = r.org_id
           LEFT JOIN ruleset_versions v ON v.id = (
             SELECT rv.id FROM ruleset_versions rv WHERE rv.ruleset_id = r.id AND rv.hidden_at IS NULL
             ORDER BY rv.version_number DESC LIMIT 1)
           WHERE m.user_id = ? AND r.latest_version_id IS NOT NULL ORDER BY r.updated_at DESC`,
        )
        .bind(user.id)
        .all<RulesetRow & { version_tag: string | null; has_hotfix: number }>(),
      // Members of the organization find the project under it.
      db
        .prepare(
          `SELECT p.*, u.suspended_at IS NOT NULL AS owner_suspended
           FROM project_members g JOIN projects p ON p.id = g.project_id LEFT JOIN users u ON u.id = p.owner_user_id
           WHERE g.user_id = ?1 AND NOT EXISTS (SELECT 1 FROM org_members m WHERE m.org_id = p.org_id AND m.user_id = ?1)
           ORDER BY p.updated_at DESC`,
        )
        .bind(user.id)
        .all<ProjectRow & { owner_suspended: number }>(),
    ]);
    const { results: hosts } = await db
      .prepare('SELECT * FROM organizations WHERE id IN (SELECT value FROM json_each(?))')
      .bind(JSON.stringify(invited.results.flatMap((project) => project.org_id ?? [])))
      .all<OrgRow>();
    const config = githubConfig(c.env);
    const [personalGitHub, ...orgGitHub] = await gitHubCreationJson(c, user, [
      { user, org: null, role: null },
      ...orgs.results.map((org) => ({ user, org, role: org.member_role })),
    ]);
    return c.json({
      /** Starting projects from a repository; `canConnectGitHub` below says for whom the person may. */
      github: { configured: config !== null, canInstall: config?.appSlug != null },
      personal: {
        ...personalGitHub!,
        limit: PROJECT_LIMITS.personal.maxProjects,
        maxBytes: PROJECT_LIMITS.personal.maxBytes,
        projects: personal.results.map((project) => projectBaseJson(project, null, now)),
      },
      /** Projects of other people and organizations that the person was invited to edit. */
      shared: invited.results.map((project) => {
        const org = hosts.find(({ id }) => id === project.org_id);
        return projectBaseJson(project, org ? { org, role: 'editor' } : null, now, { ownerSuspended: project.owner_suspended === 1 });
      }),
      organizations: orgs.results.map((org, index) => {
        const own = orgProjects.results.filter((project) => project.org_id === org.id);
        return {
          slug: org.slug,
          name: org.name,
          role: org.member_role,
          ...orgGitHub[index]!,
          suspended: org.suspended_at !== null,
          unpublishedLimit: PROJECT_LIMITS.org.maxUnpublished,
          unpublishedCount: own.filter((project) => !project.is_published).length,
          maxBytes: PROJECT_LIMITS.org.maxBytes,
          projects: own.map((project) => ({
            ...projectBaseJson(project, { org, role: org.member_role }, now),
            isPublished: project.is_published === 1,
          })),
          /** Everything published, unlisted rulesets and those without a project included. */
          rulesets: orgRulesets.results
            .filter((ruleset) => ruleset.org_id === org.id)
            .map((ruleset) => ({
              slug: ruleset.slug,
              name: JSON.parse(ruleset.name_json) as LocalizedText,
              latestVersionTag: ruleset.version_tag,
              hasHotfix: ruleset.has_hotfix === 1,
              usableAsBase:
                ruleset.version_tag !== null && ruleset.moderation_status !== 'hidden' && org.suspended_at === null,
            })),
        };
      }),
    });
  })

  .post('/', async (c) => {
    const user = await requireUser(c);
    const input = await readJson(c, createSchema);
    const usesGitHub = input.github !== undefined;
    const access: ProjectOwnerAccess =
      input.orgSlug === undefined ? { user, org: null, role: null } : await requireOrgForProjects(c, input.orgSlug);
    await requireOwnerAuthoring(c, access, { publishes: usesGitHub, github: usesGitHub });
    if (access.org && input.slug === undefined) {
      throw new ApiError(400, 'invalid_request', 'slug: Choose the ruleset slug');
    }
    const slug = input.slug ?? `project-${crypto.randomUUID().slice(0, 8)}`;
    await accountRateLimit(c, 'project-create', user.id, 20);
    const owner: ProjectOwner = access.org ? { kind: 'org', org: access.org } : { kind: 'personal', user };
    const { audit, link, ...start } = input.github
      ? await repositoryStart(c, access, owner, slug, input.github)
      : await filesStart(c, access, slug, input);
    const project = await createProject(c, {
      ...start,
      owner,
      slug,
      name: input.name,
      actorUserId: user.id,
      also: (id, committed) => {
        const onlyIf = { sql: committed.sql(8), params: committed.params };
        const created = { id, slug };
        return [
          projectAudit(c, access, created, 'project.create', audit, onlyIf),
          ...(link
            ? [
                insertLink(c.env.DB, id, link, committed),
                projectAudit(
                  c,
                  access,
                  created,
                  'project.management.github',
                  { epoch: 1, ...linkAudit(link), endsAccess: false },
                  onlyIf,
                ),
              ]
            : []),
        ];
      },
    });
    return c.json({ project: await projectDetailJson(c, { ...access, project }) }, 201);
  })

  .get('/:projectId', async (c) => {
    const access = await requireProject(c, c.req.param('projectId'));
    await touchProject(c, access.project);
    // Read again: the visit itself moves the inactivity dates.
    return respond(c, access, (await findProject(c.env.DB, access.project.id)) ?? access.project);
  })

  .patch('/:projectId', async (c) => {
    const access = await requireProject(c, c.req.param('projectId'));
    requireNoGuest(access);
    await requireAuthoring(c, access);
    const { name } = await readJson(c, z.object({ name: nameSchema }).strict());
    const project = await c.env.DB.prepare(
      'UPDATE projects SET name = ?1, updated_at = ?2, last_used_at = ?2 WHERE id = ?3 RETURNING *',
    )
      .bind(name, c.var.deps.now(), access.project.id)
      .first<ProjectRow>();
    if (!project) throw notFound('Project');
    return respond(c, access, project);
  })

  /** Deleting never touches what was published. In an organization it needs an owner or manager. */
  .delete('/:projectId', async (c) => {
    const access = await requireProject(c, c.req.param('projectId'));
    const { project, role } = access;
    if (role && !ORG_MANAGERS.includes(role)) {
      throw new ApiError(403, 'forbidden', `Requires organization role: ${ORG_MANAGERS.join(' or ')}`);
    }
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM projects WHERE id = ?').bind(project.id),
      projectAudit(c, access, project, 'project.delete', { revision: project.revision }),
    ]);
    return c.json({ ok: true });
  })

  /** An inactive personal project comes back only by this explicit step; paused syncs stay paused. */
  .post('/:projectId/reactivate', async (c) => {
    const access = await requireProject(c, c.req.param('projectId'));
    const { project, user } = access;
    requireNoGuest(access);
    if (project.owner_user_id === null || !isInactive(project, c.var.deps.now())) {
      throw new ApiError(409, 'project_active', 'This project is not inactive');
    }
    await requireEligible(c, user, 'personal_project');
    const now = c.var.deps.now();
    const db = c.env.DB;
    const [updated] = await db.batch<ProjectRow>([
      db.prepare('UPDATE projects SET last_used_at = ? WHERE id = ? RETURNING *').bind(now, project.id),
      db
        .prepare(
          `UPDATE github_project_links SET enabled = 0, paused_reason = 'project_inactive', paused_at = ?1, updated_at = ?1
           WHERE project_id = ?2 AND enabled = 1 AND deleted_at IS NULL`,
        )
        .bind(now, project.id),
      db.prepare('DELETE FROM project_share_links WHERE project_id = ?').bind(project.id),
      projectAudit(c, access, project, 'project.reactivate'),
    ]);
    const row = updated!.results[0];
    if (!row) throw notFound('Project');
    return respond(c, access, row);
  })

  // --- Source ---------------------------------------------------------------

  .post('/:projectId/upload', async (c) => {
    const access = await requireProject(c, c.req.param('projectId'));
    const { project, user } = access;
    await requireAuthoring(c, access);
    requireRbdManaged(project);
    await accountRateLimit(c, 'project-upload', user.id, 60);
    const upload = await readBundleUpload(c);
    if (upload.expectedRevision === undefined) {
      throw new ApiError(400, 'invalid_request', 'expectedRevision: Send the project revision you edited');
    }
    if (upload.expectedRevision !== project.revision) throw projectConflict();
    if (await isNewestContent(c, project, upload.files)) {
      await touchProject(c, project);
      return respond(c, access);
    }
    const updated = await writeSource(c, project, upload.files, {
      via: 'upload',
      actorUserId: user.id,
      guard: stillAccessible(access),
    });
    if (!updated) throw projectConflict();
    await projectAudit(c, access, updated, 'project.upload', { revision: updated.revision }).run();
    return respond(c, access, updated);
  })

  /** The newest files, for the website's editor. Whoever may export them may read them. */
  .get('/:projectId/files', async (c) => {
    const { project } = await requireProject(c, c.req.param('projectId'));
    await touchProject(c, project);
    const current = await readProjectSource(c, project.id);
    if (!current) throw notFound('Project');
    return c.json({ revision: current.project.revision, files: await loadSnapshotFiles(c, current.source) });
  })

  /** Saves a batch of web edits as one snapshot, if nobody changed the project since. Never publishes. */
  .put('/:projectId/files', async (c) => {
    const access = await requireProject(c, c.req.param('projectId'));
    const { project, user } = access;
    await requireAuthoring(c, access);
    requireRbdManaged(project);
    await accountRateLimit(c, 'project-upload', user.id, 60);
    const input = await readJson(c, saveFilesSchema);
    const files = uploadedFiles(input)!;
    if (input.expectedRevision !== project.revision) throw projectConflict();
    const before = await loadSnapshotFiles(c, await sourceSnapshot(c, project));
    const changed = changedPaths(before, files);
    // An empty batch would only push the previous version without errors out of the history.
    if (changed.length === 0) return respond(c, access);
    const updated = await writeSource(c, project, files, {
      via: 'upload',
      label: WEB_EDIT_LABEL,
      actorUserId: user.id,
      guard: stillAccessible(access),
    });
    if (!updated) throw projectConflict();
    await projectAudit(c, access, updated, 'project.edit', {
      revision: updated.revision,
      changedFiles: changed.slice(0, MAX_AUDITED_PATHS),
      changedFileCount: changed.length,
    }).run();
    return respond(c, access, updated);
  })

  .post('/:projectId/restore', async (c) => {
    const access = await requireProject(c, c.req.param('projectId'));
    const { project, user, org } = access;
    await requireAuthoring(c, access);
    requireRbdManaged(project);
    const input = await readJson(c, restoreSchema);
    if (input.expectedRevision !== project.revision) throw projectConflict();
    let files;
    let baseVersionId: string | undefined;
    let label: string = input.from;
    if (input.from === 'published') {
      const version = org && (await publishedVersion(c, org, project.slug));
      if (!version) throw notFound('Published version');
      files = unpackBundleZip(await loadSourceZip(c.env.STORAGE, version));
      baseVersionId = version.id;
    } else {
      const snapshot = await requireSnapshot(c, project, input.from === 'snapshot' ? input.snapshotId : input.from);
      files = await loadSnapshotFiles(c, snapshot);
      if (input.from === 'snapshot') label = `#${snapshot.revision}`;
    }
    const guard = stillAccessible(access);
    let updated: ProjectRow | null;
    if (await isNewestContent(c, project, files)) {
      // The files stay as they are, but going back to what is live also means to build on it.
      if (!baseVersionId || baseVersionId === project.base_version_id) {
        await touchProject(c, project);
        return respond(c, access);
      }
      updated = await rebaseSource(c, project, baseVersionId, guard);
    } else {
      updated = await writeSource(c, project, files, {
        via: 'restore',
        label,
        actorUserId: user.id,
        guard,
        ...(baseVersionId && { baseVersionId }),
      });
    }
    if (!updated) throw projectConflict();
    await projectAudit(c, access, updated, 'project.restore', { from: label, revision: updated.revision }).run();
    return respond(c, access, updated);
  })

  // --- History --------------------------------------------------------------

  /** The versions without errors that are kept, newest first. Whoever may see the project may see them. */
  .get('/:projectId/snapshots', async (c) => {
    const { project } = await requireProject(c, c.req.param('projectId'));
    await touchProject(c, project);
    const history = await listHistory(c, project);
    return c.json({
      /** How many are kept. One more may be listed: a baseline from the history stays, however old. */
      limit: maxHistory(project),
      snapshots: history.map((row) => ({
        ...snapshotSummaryJson(row),
        /** `null` for syncs from GitHub and deleted accounts. */
        createdBy:
          row.discord_username === null ? null : { username: row.discord_username, displayName: row.discord_display_name },
      })),
    });
  })

  /** For those who manage the project. What it points to cannot be deleted. */
  .delete('/:projectId/snapshots/:snapshotId', async (c) => {
    const access = await requireProject(c, c.req.param('projectId'));
    const { project } = access;
    requireNoGuest(access);
    if (!managesProject(access)) {
      throw new ApiError(403, 'forbidden', `Requires organization role: ${ORG_MANAGERS.join(' or ')}`);
    }
    await requireAuthoring(c, access);
    requireRbdManaged(project);
    const snapshot = await requireSnapshot(c, project, parseWith(snapshotIdSchema, c.req.param('snapshotId')));
    if (!(await deleteFromHistory(c, access, snapshot.id))) {
      // Gone meanwhile, or in use: a baseline from a publication is not part of the history, but in use as well.
      await requireSnapshot(c, project, snapshot.id);
      const current = await findProject(c.env.DB, project.id);
      if (!current || current.management_epoch !== project.management_epoch) throw projectConflict();
      throw new ApiError(409, 'snapshot_in_use', 'The project uses this version, so it cannot be deleted');
    }
    await projectAudit(c, access, project, 'project.snapshot.delete', { revision: snapshot.revision }).run();
    return c.json({ ok: true });
  })

  /** Always available to whoever may see the project, whatever manages it. */
  .get('/:projectId/export', async (c) => {
    const { project } = await requireProject(c, c.req.param('projectId'));
    await touchProject(c, project);
    const { snapshot: name } = parseWith(z.object({ snapshot: snapshotRefSchema.default('source') }), c.req.query());
    const snapshot = await requireSnapshot(c, project, name);
    return c.body(await loadSnapshotZip(c, snapshot), 200, {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${project.slug}-r${snapshot.revision}.zip"`,
    });
  })

  // --- Previews and differences ----------------------------------------------

  /**
   * The ruleset as players would see it (`projection`), and for the project's own people everything
   * behind it. `ruleset` and the diagnostics hold hidden groups and file contents: they belong to this
   * route, never to a preview link.
   */
  .get('/:projectId/preview', async (c) => {
    const { project, org } = await requireProject(c, c.req.param('projectId'));
    await touchProject(c, project);
    const { snapshot: name } = parseWith(z.object({ snapshot: snapshotRefSchema.default('good') }), c.req.query());
    const snapshot = await requireSnapshot(c, project, name);
    const { ruleset, diagnostics } = await compileSnapshot(c, project, snapshot);
    if (!ruleset) throw new ApiError(409, 'source_invalid', 'This version has errors and cannot be previewed');
    const isLatest = snapshot.id === project.source_snapshot_id;
    const [source, published] = await Promise.all([
      isLatest ? null : findSnapshot(c, project, project.source_snapshot_id),
      org ? publishedVersion(c, org, project.slug) : null,
    ]);
    const bases: Record<CompareBase, boolean> = {
      previous_good: project.previous_good_snapshot_id !== null,
      baseline: project.baseline_snapshot_id !== null,
      published: published !== null,
    };
    // By name, or by the ID of a version that also has that name.
    const isShown = (base: CompareBase) => base === name || (base !== 'published' && project[PREVIEW_SNAPSHOTS[base]] === name);
    return c.json({
      snapshot: snapshotJson(snapshot),
      isLatest,
      projection: projectPublicRuleset(ruleset, await previewVisibility(c, project, ruleset.visibility)),
      ruleset,
      diagnostics,
      /** The newest files, when the displayed version is an older one. */
      sourceSnapshot: snapshotJson(source),
      sourceDiagnostics: source ? (JSON.parse(source.diagnostics_json) as ValidationDiagnostic[]) : [],
      availableCompareBases: COMPARE_BASES.filter((base) => bases[base] && !isShown(base)),
    });
  })

  /** What changed in a version (the newest without errors), compared with one of the project's references. */
  .get('/:projectId/compare', async (c) => {
    const access = await requireProject(c, c.req.param('projectId'));
    const { project } = access;
    await touchProject(c, project);
    const { base, snapshot: name } = parseWith(
      z.object({ base: z.union([z.enum(COMPARE_BASES), snapshotIdSchema]), snapshot: snapshotRefSchema.default('good') }),
      c.req.query(),
    );
    const snapshot = await requireSnapshot(c, project, name);
    const { ruleset: next, diagnostics } = await compileSnapshot(c, project, snapshot);
    const reference = base === 'published' ? null : await requireSnapshot(c, project, base);
    const before = reference ? (await compileSnapshot(c, project, reference)).ruleset : await publishedFiles(c, project);
    if (!next || !before) throw notFound('Comparison');
    return c.json({
      snapshot: snapshotJson(snapshot),
      /** The version compared with, unless it is the published one. */
      base: reference && snapshotSummaryJson(reference),
      diff: diffCompiledRulesets(before, { ...next, version: before.version }),
      review: reviewPublication(before, next, { diagnostics }),
      /** The reference itself, for checking builds against it. */
      before: withoutProvenance(before),
    });
  })

  .put('/:projectId/baseline', async (c) => {
    const access = await requireProject(c, c.req.param('projectId'));
    const { project, user, org } = access;
    await requireAuthoring(c, access);
    const input = await readJson(c, baselineSchema);
    let updated: ProjectRow | null;
    if (input.from === 'good' || input.from === 'previous_good' || input.from === 'snapshot') {
      const snapshot = await requireSnapshot(c, project, input.from === 'snapshot' ? input.snapshotId : input.from);
      if (snapshot.valid !== 1) throw baselineInvalid();
      updated = await pointBaseline(c, project, snapshot.id);
    } else if (input.from === 'published') {
      const version = org && (await publishedVersion(c, org, project.slug));
      if (!version) throw notFound('Published version');
      updated = await writeBaseline(c, project, unpackBundleZip(await loadSourceZip(c.env.STORAGE, version)), {
        label: version.version_tag,
        actorUserId: user.id,
      });
    } else {
      const find = async () => {
        const event = await c.env.DB.prepare(
          'SELECT * FROM ephemeral_rulesets WHERE id = ? AND project_id = ? AND purge_at > ?',
        )
          .bind(input.eventId, project.id, c.var.deps.now())
          .first<EphemeralRulesetRow>();
        if (!event) throw notFound('Event');
        return event;
      };
      const { zip, label } = await readCurrentEvent(find, async (event) => ({
        zip: await loadEphemeralSourceZip(c.env.STORAGE, event),
        label: `${event.id} rev-${event.revision}`,
      }));
      updated = await writeBaseline(c, project, unpackBundleZip(zip), { label, actorUserId: user.id });
    }
    if (!updated) throw projectConflict();
    return c.json({ project: await projectDetailJson(c, { ...access, project: updated }, { compare: false }) });
  })

  .delete('/:projectId/baseline', async (c) => {
    const access = await requireProject(c, c.req.param('projectId'));
    await requireAuthoring(c, access);
    const updated = await pointBaseline(c, access.project, null);
    if (!updated) throw notFound('Project');
    return c.json({ project: await projectDetailJson(c, { ...access, project: updated }, { compare: false }) });
  })

  // --- Publishing --------------------------------------------------------------

  /** Differences and the review of the newest version against the target, before publishing it. */
  .post('/:projectId/review', async (c) => {
    const access = await requireProject(c, c.req.param('projectId'));
    const { project, user, org } = access;
    requireNoGuest(access);
    await requireAuthoring(c, access);
    await touchProject(c, project);
    await accountRateLimit(c, 'project-review', user.id, 240);
    const { target, hotfixResolution } = await readJson(c, reviewSchema);
    refuseHotfixDiscard(hotfixResolution);
    requireTargetOwner(project, target.kind);
    const snapshot = await publishableSnapshot(c, project);
    const files = await loadSnapshotFiles(c, snapshot);
    const pinned = { snapshotId: snapshot.id, revision: snapshot.revision };

    if (target.kind === 'ruleset') {
      const live = await liveState(c, org!.id, project.slug);
      const hotfix = parseHotfix(live.version?.hotfix_json);
      const { ruleset, diagnostics } = compileFor(project.slug, files, hotfix ?? undefined);
      if (!ruleset) throw new ApiError(400, 'invalid_ruleset', 'The ruleset has errors', { diagnostics });
      return c.json({
        ...pinned,
        expectedVersionId: live.version?.id ?? null,
        liveVersionTag: live.version?.version_tag ?? null,
        suggestedVersionTag: ruleset.version ?? null,
        hotfix,
        diagnostics,
        diff: live.compiled && diffCompiledRulesets(live.compiled, ruleset),
        review: reviewPublication(live.compiled, ruleset, { diagnostics }),
      });
    }
    const find = async () => (target.kind === 'event' ? requireProjectEvent(c, access, target.eventId) : null);
    // The revision, its rulings and the review must belong together: the publication relies on it.
    return readCurrentEvent(find, async (event) => {
      const live = event && (await loadEphemeralCompiled(c.env.STORAGE, event));
      const hotfix = parseHotfix(event?.hotfix_json);
      const { compiled, diagnostics } = await compileAndPackEphemeral(
        files,
        event?.id ?? 'preview',
        (event?.revision ?? 0) + 1,
        ephemeralLimits(c.env).maxBytes,
        hotfix ?? undefined,
      );
      return c.json({
        ...pinned,
        expectedRevision: event?.revision ?? null,
        nextUpdateAt: event?.last_formal_update_at == null ? null : event.last_formal_update_at + UPDATE_INTERVAL_MS,
        hotfix,
        diagnostics,
        diff: live && diffCompiledRulesets(live, compiled),
        review: reviewPublication(live, compiled, { diagnostics }),
        /** What a new event shows unless its settings say otherwise. */
        visibility: compiled.visibility,
      });
    });
  })

  /** Publishes exactly the reviewed snapshot over exactly the reviewed target, or nothing. */
  .post('/:projectId/publish', async (c) => {
    const access = await requireProject(c, c.req.param('projectId'));
    const { project, user, org } = access;
    await requireAuthoring(c, access, { publishes: true });
    await accountRateLimit(c, 'project-publish', user.id, 60);
    const input = await readJson(c, publishSchema);
    refuseHotfixDiscard(input.hotfixResolution);
    const { target } = input;
    requireTargetOwner(project, target.kind);
    const snapshot = await publishableSnapshot(c, project);
    if (snapshot.id !== input.snapshotId) throw projectConflict();
    const files = await loadSnapshotFiles(c, snapshot);
    const common = {
      files,
      project: { id: project.id, revision: snapshot.revision, snapshotId: snapshot.id },
      acknowledgement: input.acknowledgeNewlyAllowed,
    };

    let result: object;
    if (target.kind === 'ruleset') {
      result = await publishVersion(c, {
        files,
        org: org!,
        rulesetSlug: project.slug,
        actorUserId: user.id,
        via: project.management === 'github' ? 'github' : 'web_upload',
        versionTag: target.versionTag,
        changelogMd: target.changelogMd,
        expectedLiveVersionId: target.expectedVersionId,
        acknowledgeNewlyAllowed: input.acknowledgeNewlyAllowed,
        guard: {
          sql: 'EXISTS (SELECT 1 FROM projects WHERE id = ? AND source_snapshot_id = ? AND good_snapshot_id = source_snapshot_id)',
          params: [project.id, snapshot.id],
        },
        auditMetadata: {
          projectId: project.id,
          projectRevision: snapshot.revision,
          ...(snapshot.via === 'github' && { commitSha: snapshot.label }),
        },
      });
    } else {
      // The publication's own requirements, which the server may raise separately.
      await requireEligible(c, user, 'temporary_event');
      if (target.kind === 'new_event') {
        await accountRateLimit(c, 'event-create', user.id, 5);
        const { kind: _kind, ...options } = target;
        const { event, ...rest } = await createEvent(c, user, { ...options, ...common });
        result = { ok: true, event: ephemeralEventAdminJson(event, c.var.deps.now()), ...rest };
      } else {
        const existing = await requireProjectEvent(c, access, target.eventId);
        const { event, ...rest } = await updateEvent(c, user, existing, {
          ...common,
          expectedRevision: target.expectedRevision,
        });
        result = { ok: true, event: ephemeralEventAdminJson(event, c.var.deps.now()), ...rest };
      }
    }
    await touchProject(c, project);
    const latest = (await findProject(c.env.DB, project.id)) ?? project;
    return c.json({ ...result, project: await projectDetailJson(c, { ...access, project: latest }, { compare: false }) });
  })

  /** Copies a personal project's source, and nothing else, into a new organization project. */
  .post('/:projectId/copy', async (c) => {
    const access = await requireProject(c, c.req.param('projectId'));
    const { project, user } = access;
    requireNoGuest(access);
    if (project.org_id !== null) {
      throw new ApiError(403, 'cross_owner_publication', 'Only personal projects can be copied to an organization');
    }
    await requireAuthoring(c, access);
    const input = await readJson(c, copySchema);
    const target = await requireOrgForProjects(c, input.orgSlug);
    requireActiveOrg(target.org);
    await requireOrgWriteEligible(c, target);
    await accountRateLimit(c, 'project-create', user.id, 20);
    const copy = await createProject(c, {
      owner: { kind: 'org', org: target.org },
      slug: input.slug,
      name: input.name ?? project.name,
      files: await loadSnapshotFiles(c, await sourceSnapshot(c, project)),
      baseVersionId: (await publishedVersion(c, target.org, input.slug))?.id ?? null,
      via: 'copy',
      actorUserId: user.id,
    });
    await touchProject(c, project);
    await projectAudit(c, target, copy, 'project.copy', { fromProjectId: project.id }).run();
    return c.json({ project: await projectDetailJson(c, { ...target, project: copy }) }, 201);
  })

  // --- Management -----------------------------------------------------------------

  /**
   * Hands the files back to web uploads and MCP. Only this explicit step does: pausing, removing or
   * breaking the GitHub link never does. The files stay as last synced; the preview link and every MCP
   * connection end, and have to be granted anew.
   */
  .post('/:projectId/management/rbd', async (c) => {
    const access = await requireProject(c, c.req.param('projectId'));
    const { project, role } = access;
    await requireAuthoring(c, access, { publishes: true });
    if (role && !ORG_MANAGERS.includes(role)) {
      throw new ApiError(403, 'forbidden', `Requires organization role: ${ORG_MANAGERS.join(' or ')}`);
    }
    const { expectedEpoch } = await readJson(c, z.object({ expectedEpoch: revisionSchema }));
    if (project.management !== 'github' || expectedEpoch !== project.management_epoch) throw projectConflict();
    const db = c.env.DB;
    const now = c.var.deps.now();
    // The audit entry is unique to this request and is written only while the project is still as it
    // was read; everything else depends on it. Another switch that reaches the same epoch first is
    // therefore never mistaken for this one.
    const auditId = crypto.randomUUID();
    const switched = ifAudited(auditId);
    const [, updated] = await db.batch<ProjectRow>([
      auditStatement(
        db,
        {
          id: auditId,
          actorUserId: access.user.id,
          action: 'project.management.rbd',
          targetType: 'project',
          targetId: project.id,
          metadata: { slug: project.slug, epoch: expectedEpoch + 1 },
          now,
        },
        {
          sql: "SELECT 1 FROM projects WHERE id = ?8 AND management = 'github' AND management_epoch = ?9",
          params: [project.id, expectedEpoch],
        },
      ),
      db
        .prepare(
          `UPDATE projects SET management = 'rbd', management_epoch = management_epoch + 1, updated_at = ?1,
             last_used_at = ?1
           WHERE id = ?2 AND EXISTS (${switched.sql(3)}) RETURNING *`,
        )
        .bind(now, project.id, ...switched.params),
      ...revokeProjectAccessStatements(db, project.id, now, access.user.id, switched),
      db
        .prepare(
          `UPDATE github_sync_runs SET status = 'cancelled', error_code = 'link_deleted', updated_at = ?1, finished_at = ?1
           WHERE link_id IN (SELECT id FROM github_project_links WHERE project_id = ?2)
             AND status IN ('queued', 'running', 'awaiting_approval') AND EXISTS (${switched.sql(3)})`,
        )
        .bind(now, project.id, ...switched.params),
      db
        .prepare(
          `UPDATE github_project_links SET deleted_at = ?1, enabled = 0, paused_reason = 'deleted', updated_at = ?1
           WHERE project_id = ?2 AND deleted_at IS NULL AND EXISTS (${switched.sql(3)})`,
        )
        .bind(now, project.id, ...switched.params),
    ]);
    const row = updated!.results[0];
    if (!row) throw projectConflict();
    return respond(c, access, row);
  })

  // --- Preview link ------------------------------------------------------------------

  /**
   * Issues the project's one preview link; an earlier one stops working. Shown once. It reaches people
   * outside the organization, so members who are not managers need MFA here as they do to publish.
   */
  .post('/:projectId/share', async (c) => {
    const access = await requireProject(c, c.req.param('projectId'));
    const { project, user } = access;
    await requireAuthoring(c, access, { publishes: true });
    if (project.good_snapshot_id === null) {
      throw new ApiError(409, 'source_invalid', 'There is no version without errors to share yet');
    }
    await accountRateLimit(c, 'project-share', user.id, 20);
    const token = randomToken(24);
    const now = c.var.deps.now();
    const db = c.env.DB;
    const tokenHash = await sha256Hex(token);
    const accessible = stillAccessible(access);
    const [shared] = await db.batch([
      db
        .prepare(
          `INSERT INTO project_share_links (project_id, token_hash, created_by_user_id, created_at, expires_at)
           SELECT ?, ?, ?, ?, ? WHERE ${accessible.sql}
           ON CONFLICT (project_id) DO UPDATE SET token_hash = excluded.token_hash,
             created_by_user_id = excluded.created_by_user_id, created_at = excluded.created_at,
             expires_at = excluded.expires_at
           RETURNING project_id`,
        )
        .bind(project.id, tokenHash, user.id, now, now + SHARE_TTL_MS, ...accessible.params),
      projectAudit(c, access, project, 'project.share.create', { expiresAt: now + SHARE_TTL_MS }, {
        sql: 'SELECT 1 FROM project_share_links WHERE token_hash = ?8',
        params: [tokenHash],
      }),
    ]);
    // The files' source changed, or the person was removed, while this ran.
    if (shared!.results.length === 0) throw projectConflict();
    await touchProject(c, project);
    return c.json({ token, path: `/preview/${token}`, createdAt: now, expiresAt: now + SHARE_TTL_MS }, 201);
  })

  .delete('/:projectId/share', async (c) => {
    const access = await requireProject(c, c.req.param('projectId'));
    requireNoGuest(access);
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM project_share_links WHERE project_id = ?').bind(access.project.id),
      projectAudit(c, access, access.project, 'project.share.revoke'),
    ]);
    return c.json({ ok: true });
  });

// ---------------------------------------------------------------------------
// The shared preview (mounted at /api/shared)
// ---------------------------------------------------------------------------

/**
 * Needs only the link, no login. It follows the newest version without errors and contains only what
 * players would see: no source, download, repository, owner, revision or history. Never cached, so
 * that a revoked or expired link stops working at once.
 */
export const sharedRoutes = new Hono<AppEnv>()
  .get('/:token', async (c) => {
    const token = c.req.param('token');
    const now = c.var.deps.now();
    const db = c.env.DB;
    const gone = () => notFound('Preview');
    if (!SHARE_TOKEN.test(token)) throw gone();
    const share = await db
      .prepare('SELECT * FROM project_share_links WHERE token_hash = ? AND expires_at > ?')
      .bind(await sha256Hex(token), now)
      .first<ShareLinkRow>();
    const project = share && (await findProject(db, share.project_id));
    if (!share || !project || isInactive(project, now)) throw gone();
    // A sanction against the person who shared it, or the organization, ends the preview too.
    const [creator, org] = await Promise.all([
      db.prepare('SELECT * FROM users WHERE id = ?').bind(share.created_by_user_id).first<UserRow>(),
      project.org_id === null
        ? null
        : db.prepare('SELECT * FROM organizations WHERE id = ?').bind(project.org_id).first<OrgRow>(),
    ]);
    if (!creator || creator.suspended_at !== null || (project.org_id !== null && org?.suspended_at !== null)) throw gone();
    if (!(await projectAccess(c, project, creator))) throw gone();
    const good = await findSnapshot(c, project, project.good_snapshot_id);
    const ruleset = good && compileProject(project, await loadSnapshotFiles(c, good)).ruleset;
    if (!good || !ruleset) throw gone();
    const visibility = {
      ...(await previewVisibility(c, project, ruleset.visibility)),
      allowDataDownload: false,
    };
    return c.json({
      preview: true,
      expiresAt: share.expires_at,
      updatedAt: good.created_at,
      projection: projectPublicRuleset({ ...ruleset, slug: 'preview' }, visibility),
    });
  });
