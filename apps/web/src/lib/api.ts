import type { LocalizedText } from '@rbd/catalog';
import type {
  BalancingFileMap,
  HotfixChange,
  PublicationReview,
  ValidationDiagnostic,
  VisibilityPolicy,
} from '@rbd/core';
import { isEmbedPage } from './embed';
import type {
  AbuseReportReasonCategory,
  AbuseReportStatus,
  AdminAbuseReportItem,
  AdminAuditLogItem,
  AdminEphemeralEventItem,
  AdminModerationOrgItem,
  AdminOrgRequestItem,
  AdminRepresentativeRecheckItem,
  AuthMeResponse,
  AuthUser,
  Eligibility,
  GuildVerificationItem,
  OrgRepresentativeStatus,
  RepresentativeMethod,
  EphemeralEventItem,
  EphemeralModerationStatus,
  HumanStatusResponse,
  MyEphemeralEventsResponse,
  GalleryAddResult,
  GalleryContent,
  GalleryEditResult,
  GalleryModerationStatus,
  GitHubAccess,
  GitHubLink,
  GitHubSyncRun,
  GitHubSyncRunDetail,
  GitHubSyncStatus,
  GitHubCandidateResponse,
  GitHubPublishMode,
  GitHubSourceConfirmation,
  GitHubSyncMode,
  CompareRef,
  HotfixManagement,
  ProjectComparison,
  ProjectDetail,
  ProjectInvite,
  ProjectInvitePreview,
  ProjectListResponse,
  ProjectMembersResponse,
  ProjectPreviewResponse,
  ProjectReview,
  PublishTarget,
  SharedPreviewResponse,
  ProjectHistoryResponse,
  SnapshotId,
  SnapshotName,
  SnapshotRef,
  CreatedMcpToken,
  McpAccess,
  McpTokenListResponse,
  OAuthRequestDetails,
  OrgDetailsResponse,
  OrgInviteItem,
  OrgRequestItem,
  OrgRequestStatus,
  OrgVersionItem,
  PlatformRole,
  PreviewBundleResponse,
  PublicEphemeralEventDetailResponse,
  PublicGallery,
  PublicOrgSummary,
  PublicRulesetDetailResponse,
  PublicRulesetListResponse,
  PublishBundleResponse,
  RulesetLifecycleMode,
  RulesetModerationStatus,
  RulesetSummaryItem,
  SandboxStateResponse,
  CreatedWatchToken,
  WatchBuild,
  WatchBuildInput,
  WatchHistoryEntry,
  WatchInvite,
  WatchInvitePreview,
  WatchlistDetails,
  WatchlistListResponse,
  WatchNotifyMode,
  WatchTargetInput,
  WatchTokenAccess,
  WatchWebhook,
  WatchWebhookKind,
} from './types';

export const CLOUDFLARE_TEST_SITE_KEY = '1x00000000000000000000AA';
export const CLOUDFLARE_DUMMY_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';

export class ApiClientError extends Error {
  override readonly name = 'ApiClientError';

  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: {
      diagnostics?: ValidationDiagnostic[];
      retryAfter?: number;
      reason?: string;
      path?: string;
      eligibility?: Eligibility;
      representative?: OrgRepresentativeStatus;
      /** With `review_acknowledgement_required`: the review to acknowledge. */
      review?: PublicationReview;
      /** With `update_too_soon`: when the event can be updated again. */
      nextUpdateAt?: number;
      /** With `source_invalid`: why the repository could not be read. */
      sourceErrorCode?: string;
      /** With `build_changed`: the build as it is now. */
      build?: WatchBuild;
      /** With `already_member` of a watchlist invite. */
      watchlistId?: string;
      projectId?: string;
    },
  ) {
    super(message);
  }
}

/** The review the server wants acknowledged before it publishes, if that is why it refused. */
export function reviewToAcknowledge(error: unknown): PublicationReview | null {
  return error instanceof ApiClientError && error.code === 'review_acknowledgement_required'
    ? (error.details?.review ?? null)
    : null;
}

/** The settings are no longer those on display: read them again before anything else is saved. */
export const isStaleSettings = (error: unknown): boolean =>
  error instanceof ApiClientError && (error.code === 'settings_changed' || error.code === 'export_policy_conflict');

/** The build as somebody else saved it meanwhile, if that is why the server refused. */
export function buildToReconcile(error: unknown): WatchBuild | null {
  return error instanceof ApiClientError && error.code === 'build_changed' ? (error.details?.build ?? null) : null;
}

/** The host gave up before the API could answer: whether the request took effect is unknown. */
export const isUnanswered = (error: unknown): boolean =>
  error instanceof ApiClientError && /^http_5\d\d$/.test(error.code);

async function requestJson<T>(input: string, init?: RequestInit): Promise<T> {
  const response = await fetch(input, {
    // A gallery on somebody else's page never acts for the person who is logged in here.
    credentials: isEmbedPage() ? 'omit' : 'same-origin',
    ...init,
    headers: {
      ...(init?.body && !(init.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  });

  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) {
    const body = (parsed && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown>;
    const code = typeof body.error === 'string' ? body.error : `http_${response.status}`;
    // Without JSON it is not the API that answered, but for example an HTML error page of the host.
    const message = typeof body.message === 'string' ? body.message : `Request failed with status ${response.status}`;
    const retryAfterHeader = response.headers.get('Retry-After');
    const retryAfter = retryAfterHeader ? Number(retryAfterHeader) : undefined;

    throw new ApiClientError(response.status, code, message, {
      diagnostics: Array.isArray(body.diagnostics)
        ? (body.diagnostics as ValidationDiagnostic[])
        : undefined,
      retryAfter: Number.isFinite(retryAfter) ? retryAfter : undefined,
      reason: typeof body.reason === 'string' ? body.reason : undefined,
      path: typeof body.path === 'string' ? body.path : undefined,
      eligibility:
        body.eligibility && typeof body.eligibility === 'object'
          ? (body.eligibility as Eligibility)
          : undefined,
      representative:
        body.representative && typeof body.representative === 'object'
          ? (body.representative as OrgRepresentativeStatus)
          : undefined,
      review:
        body.review && typeof body.review === 'object' ? (body.review as PublicationReview) : undefined,
      nextUpdateAt: typeof body.nextUpdateAt === 'number' ? body.nextUpdateAt : undefined,
      sourceErrorCode: typeof body.sourceErrorCode === 'string' ? body.sourceErrorCode : undefined,
      build: body.build && typeof body.build === 'object' ? (body.build as WatchBuild) : undefined,
      watchlistId: typeof body.watchlistId === 'string' ? body.watchlistId : undefined,
    });
  }

  return parsed as T;
}

// ---------------------------------------------------------------------------
// Public & Human Session
// ---------------------------------------------------------------------------

export function getHumanStatus(): Promise<HumanStatusResponse> {
  return requestJson<HumanStatusResponse>('/api/public/human-status');
}

export function verifyHuman(token: string): Promise<{ verified: true; expiresAt: number }> {
  return requestJson('/api/public/human-verify', {
    method: 'POST',
    body: JSON.stringify({ token }),
  });
}

export async function listPublicRulesets(options?: {
  status?: 'active' | 'archived' | 'all';
  org?: string;
  /** The server lets browsers keep the list for a moment; `reload` skips that copy. */
  cache?: RequestCache;
}): Promise<PublicRulesetListResponse> {
  const params = new URLSearchParams();
  if (options?.status) params.set('status', options.status);
  if (options?.org) params.set('org', options.org);
  const query = params.toString();
  const data = await requestJson<PublicRulesetListResponse>(
    query ? `/api/public/rulesets?${query}` : '/api/public/rulesets',
    { cache: options?.cache },
  );
  return {
    rulesets: data.rulesets,
    organizations: data.organizations ?? [],
  };
}

export function getPublicRuleset(
  orgSlug: string,
  rulesetSlug: string,
  versionTag?: string,
): Promise<PublicRulesetDetailResponse> {
  const base = `/api/public/rulesets/${encodeURIComponent(orgSlug)}/${encodeURIComponent(rulesetSlug)}`;
  const url = versionTag ? `${base}/versions/${encodeURIComponent(versionTag)}` : base;
  return requestJson<PublicRulesetDetailResponse>(url);
}

export function publicExportUrl(
  orgSlug: string,
  rulesetSlug: string,
  versionTag: string,
  format: 'markdown' | 'text' | 'json' | 'zip',
  locale = 'en',
): string {
  const params = new URLSearchParams({ format, locale });
  return `/api/public/rulesets/${encodeURIComponent(orgSlug)}/${encodeURIComponent(rulesetSlug)}/versions/${encodeURIComponent(versionTag)}/export?${params.toString()}`;
}

export function getPublicEphemeralEvent(
  eventId: string,
): Promise<PublicEphemeralEventDetailResponse> {
  return requestJson<PublicEphemeralEventDetailResponse>(
    `/api/public/events/${encodeURIComponent(eventId)}`,
  );
}

export function publicEventExportUrl(
  eventId: string,
  format: 'markdown' | 'text' | 'json' | 'zip',
  locale = 'en',
): string {
  const params = new URLSearchParams({ format, locale });
  return `/api/public/events/${encodeURIComponent(eventId)}/export?${params.toString()}`;
}

/** For the event's creator only. */
export function eventDumpUrl(
  eventId: string,
  format: 'markdown' | 'text' | 'json' | 'zip',
  locale = 'en',
): string {
  const params = new URLSearchParams({ format, locale });
  return `/api/events/${encodeURIComponent(eventId)}/dump?${params.toString()}`;
}

export function submitAbuseReport(payload: {
  targetType: 'ephemeral_ruleset' | 'ruleset' | 'build_gallery';
  targetId: string;
  reasonCategory: AbuseReportReasonCategory;
  details: string;
}): Promise<{ ok: true; reportId: string }> {
  return requestJson('/api/public/reports', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

// ---------------------------------------------------------------------------
// Temporary (Ephemeral) Events
// ---------------------------------------------------------------------------

export function listMyEphemeralEvents(): Promise<MyEphemeralEventsResponse> {
  return requestJson<MyEphemeralEventsResponse>('/api/events/mine');
}

export function createEphemeralEvent(payload: {
  files?: BalancingFileMap;
  zipBase64?: string;
  durationDays?: number;
  endsAt?: number;
  visibility?: Partial<VisibilityPolicy>;
  allowDataDownload?: boolean;
  name?: LocalizedText;
  description?: LocalizedText;
  acknowledgeNewlyAllowed?: string;
}): Promise<{ ok: true; event: EphemeralEventItem; diagnostics: ValidationDiagnostic[] }> {
  return requestJson('/api/events', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updateEphemeralEventBundle(
  eventId: string,
  payload: {
    files?: BalancingFileMap;
    zipBase64?: string;
    acknowledgeNewlyAllowed?: string;
    expectedRevision?: number;
  },
): Promise<{ ok: true; event: EphemeralEventItem; diagnostics: ValidationDiagnostic[] }> {
  return requestJson(`/api/events/${encodeURIComponent(eventId)}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

/** The temporary rulings of an event, for its creator. */
export const getEventHotfix = (eventId: string): Promise<HotfixManagement> =>
  requestJson(`/api/events/${encodeURIComponent(eventId)}/hotfix`);

/** Edits the temporary rulings on the published files; `hotfix: null` withdraws everything. */
export function hotfixEphemeralEvent(
  eventId: string,
  payload: { change?: HotfixChange; hotfix?: null; expectedRevision?: number; acknowledgeNewlyAllowed?: string },
): Promise<{ ok: true; event: EphemeralEventItem; diagnostics: ValidationDiagnostic[] }> {
  return requestJson(`/api/events/${encodeURIComponent(eventId)}/hotfix`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updateEphemeralEventSettings(
  eventId: string,
  payload: {
    /** The version of the settings on display. The server refuses to build on any other. */
    expectedSettingsVersion: string | undefined;
    visibility?: Partial<VisibilityPolicy>;
    allowDataDownload?: boolean;
    endsAt?: number | null;
    archived?: boolean;
    name?: LocalizedText;
    description?: LocalizedText;
  },
): Promise<{ event: EphemeralEventItem }> {
  return requestJson(`/api/events/${encodeURIComponent(eventId)}/settings`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export function deleteEphemeralEvent(eventId: string): Promise<{ ok: true }> {
  return requestJson(`/api/events/${encodeURIComponent(eventId)}`, {
    method: 'DELETE',
  });
}

// ---------------------------------------------------------------------------
// Auth & Dev
// ---------------------------------------------------------------------------

export function getAuthMe(): Promise<AuthMeResponse> {
  return requestJson<AuthMeResponse>('/api/auth/me');
}

/** A development account, and the Discord facts to simulate for it. */
export interface DevLogin {
  persona: 'admin' | 'reviewer' | 'organizer' | 'collaborator' | 'applicant';
  username?: string;
  accountAgeDays?: number;
  emailVerified?: boolean;
  mfaEnabled?: boolean;
  verifiedDaysAgo?: number;
}

export function devLogin(login: DevLogin): Promise<{ user: AuthUser }> {
  return requestJson('/api/auth/dev-login', {
    method: 'POST',
    body: JSON.stringify(login),
  });
}

/** Full-page navigation to Discord; `reconfirm` and `guild` stay bound to the current account. */
export function discordAuthUrl(
  purpose: 'login' | 'reconfirm' | 'guild' = 'login',
  guildId?: string,
  /** For `login` and `reconfirm`: the same-site page to return to, such as the OAuth consent page. */
  returnTo?: string,
  /** `returnTo` is the page of an invite: join by it as soon as the login is done. */
  join = false,
): string {
  const params = new URLSearchParams();
  if (purpose !== 'login') params.set('purpose', purpose);
  if (guildId) params.set('guildId', guildId.trim());
  if (returnTo) params.set('returnTo', returnTo);
  if (returnTo && join) params.set('join', '1');
  const query = params.toString();
  return `/api/auth/discord${query ? `?${query}` : ''}`;
}

export function devGuildVerify(guildId: string, guildName?: string): Promise<{
  verification: GuildVerificationItem;
}> {
  return requestJson('/api/auth/dev-guild-verify', {
    method: 'POST',
    body: JSON.stringify({ guildId: guildId.trim(), ...(guildName ? { guildName } : {}) }),
  });
}

export function updateOrgMemberRole(
  orgSlug: string,
  userId: string,
  role: 'admin' | 'editor',
): Promise<{ ok: true; role: 'admin' | 'editor' }> {
  return requestJson(
    `/api/orgs/${encodeURIComponent(orgSlug)}/members/${encodeURIComponent(userId)}/role`,
    { method: 'PATCH', body: JSON.stringify({ role }) },
  );
}

export function transferOrgOwnership(orgSlug: string, userId: string): Promise<{ ok: true }> {
  return requestJson(`/api/orgs/${encodeURIComponent(orgSlug)}/transfer-ownership`, {
    method: 'POST',
    body: JSON.stringify({ userId }),
  });
}

export function submitOrgRepresentative(
  orgSlug: string,
  payload: RepresentativeInput,
): Promise<{ outcome: 'verified' | 'pending_review'; org: PublicOrgSummary }> {
  return requestJson(`/api/orgs/${encodeURIComponent(orgSlug)}/representative`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function getAdminRepresentativeRechecks(): Promise<AdminRepresentativeRecheckItem[]> {
  const data = await requestJson<{ rechecks: AdminRepresentativeRecheckItem[] }>(
    '/api/admin/representative-rechecks',
  );
  return data.rechecks;
}

export function reviewAdminRepresentative(
  orgId: string,
  decision: 'confirm' | 'reject',
  feedback: string,
  submittedAt: number,
): Promise<{ org: PublicOrgSummary }> {
  return requestJson(`/api/admin/organizations/${encodeURIComponent(orgId)}/representative/review`, {
    method: 'POST',
    body: JSON.stringify({ decision, feedback, submittedAt }),
  });
}

export function logout(): Promise<{ ok: true }> {
  return requestJson('/api/auth/logout', { method: 'POST' });
}

/** Deletes the logged-in person's account; `username` confirms it. */
export function deleteAccount(username: string): Promise<{ ok: true }> {
  return requestJson('/api/auth/me', { method: 'DELETE', body: JSON.stringify({ username }) });
}

export function seedDevSample(): Promise<{
  seeded: boolean;
  orgSlug: string;
  rulesetSlug: string;
  versionTag: string;
}> {
  return requestJson('/api/dev/seed', { method: 'POST' });
}

// ---------------------------------------------------------------------------
// Organizer Portal
// ---------------------------------------------------------------------------

export type RepresentativeInput =
  | { method: Extract<RepresentativeMethod, 'discord_guild'>; verificationId: string }
  | { method: Extract<RepresentativeMethod, 'manual'>; evidence: string };

export function submitOrgRequest(payload: {
  proposedSlug: string;
  proposedName: string;
  description: string;
  contactUrl: string;
  activityEvidence: string;
  representative: RepresentativeInput;
  applicantNotes: string;
}): Promise<{ request: OrgRequestItem }> {
  return requestJson('/api/org-requests', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function getMyOrgRequests(): Promise<OrgRequestItem[]> {
  const data = await requestJson<{ requests: OrgRequestItem[] }>('/api/org-requests/mine');
  return data.requests;
}

export function acceptInvite(token: string): Promise<{ org: PublicOrgSummary; role: 'admin' | 'editor' }> {
  return requestJson(`/api/invites/${encodeURIComponent(token.trim())}/accept`, {
    method: 'POST',
  });
}

export function getOrgDetails(orgSlug: string): Promise<OrgDetailsResponse> {
  return requestJson<OrgDetailsResponse>(`/api/orgs/${encodeURIComponent(orgSlug)}`);
}

export function createInvite(
  orgSlug: string,
  payload: { role: 'admin' | 'editor'; expiresInHours: number; maxUses: number },
): Promise<{ inviteToken: string; invite: OrgInviteItem }> {
  return requestJson(`/api/orgs/${encodeURIComponent(orgSlug)}/invites`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function revokeInvite(orgSlug: string, inviteId: string): Promise<{ ok: true }> {
  return requestJson(
    `/api/orgs/${encodeURIComponent(orgSlug)}/invites/${encodeURIComponent(inviteId)}`,
    { method: 'DELETE' },
  );
}

export function removeOrgMember(orgSlug: string, userId: string): Promise<{ ok: true }> {
  return requestJson(
    `/api/orgs/${encodeURIComponent(orgSlug)}/members/${encodeURIComponent(userId)}`,
    { method: 'DELETE' },
  );
}

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------

const projectBase = (projectId: string) => `/api/projects/${encodeURIComponent(projectId)}`;
const send = <T>(url: string, method: string, body?: unknown): Promise<T> =>
  requestJson<T>(url, { method, ...(body !== undefined && { body: JSON.stringify(body) }) });
const projectOf = async (response: Promise<{ project: ProjectDetail }>): Promise<ProjectDetail> =>
  (await response).project;

export const listProjects = (): Promise<ProjectListResponse> => requestJson('/api/projects');

export interface GitHubSourcePayload {
  installationId: number;
  repositoryId: number;
  branch: string;
  directory: string;
}

/** No rules, the live version of the ruleset with the project's slug, or another published ruleset. */
export type ProjectBase = 'empty' | 'live' | { orgSlug: string; rulesetSlug: string };

export const createProject = (payload: {
  /** Leave out for a personal project. */
  orgSlug?: string;
  name: string;
  slug?: string;
  /** At most one of these. Without any: the live version if there is one, otherwise no rules. */
  files?: BalancingFileMap;
  base?: ProjectBase;
  /** GitHub manages the files from the start: pushes are synced, and a person publishes. */
  github?: GitHubSourcePayload;
}): Promise<ProjectDetail> => projectOf(send('/api/projects', 'POST', payload));

export const getProject = (projectId: string): Promise<ProjectDetail> =>
  projectOf(requestJson(projectBase(projectId)));

export const renameProject = (projectId: string, name: string): Promise<ProjectDetail> =>
  projectOf(send(projectBase(projectId), 'PATCH', { name }));

export const deleteProject = (projectId: string): Promise<{ ok: true }> => send(projectBase(projectId), 'DELETE');

export const getProjectMembers = (projectId: string): Promise<ProjectMembersResponse> =>
  requestJson(`${projectBase(projectId)}/members`);

/** The owner or a manager removes an invited editor, or an editor leaves. */
export const removeProjectMember = (projectId: string, userId: string): Promise<{ ok: true }> =>
  send(`${projectBase(projectId)}/members/${encodeURIComponent(userId)}`, 'DELETE');

export const createProjectInvite = (
  projectId: string,
  payload: { maxUses: number; expiresInHours?: number },
): Promise<{ inviteToken: string; invite: ProjectInvite }> => send(`${projectBase(projectId)}/invites`, 'POST', payload);

export const revokeProjectInvite = (projectId: string, inviteId: string): Promise<{ ok: true }> =>
  send(`${projectBase(projectId)}/invites/${encodeURIComponent(inviteId)}`, 'DELETE');

/** What an invite is to. Refused like `acceptProjectInvite` when it cannot be used. */
export const getProjectInvite = (token: string): Promise<ProjectInvitePreview> =>
  requestJson(`/api/project-invites/${encodeURIComponent(token)}`);

export const acceptProjectInvite = (token: string): Promise<{ project: { id: string; name: string } }> =>
  send(`/api/project-invites/${encodeURIComponent(token)}/accept`, 'POST');

export const reactivateProject = (projectId: string): Promise<ProjectDetail> =>
  projectOf(send(`${projectBase(projectId)}/reactivate`, 'POST'));

export const uploadProject = (
  projectId: string,
  payload: { files: BalancingFileMap; expectedRevision: number },
): Promise<ProjectDetail> => projectOf(send(`${projectBase(projectId)}/upload`, 'POST', payload));

export interface ProjectFiles {
  /** The revision the files belong to; sent back when saving. */
  revision: number;
  files: BalancingFileMap;
}

/** The newest files, which may have errors. */
export const getProjectFiles = (projectId: string): Promise<ProjectFiles> =>
  requestJson(`${projectBase(projectId)}/files`);

/** Saves edited files as one new version. It stays unpublished. */
export const saveProjectFiles = (
  projectId: string,
  payload: { files: BalancingFileMap; expectedRevision: number },
): Promise<ProjectDetail> => projectOf(send(`${projectBase(projectId)}/files`, 'PUT', payload));

export const restoreProject = (
  projectId: string,
  payload: ({ from: Exclude<SnapshotName, 'source'> | 'published' } | { from: 'snapshot'; snapshotId: SnapshotId }) & { expectedRevision: number },
): Promise<ProjectDetail> => projectOf(send(`${projectBase(projectId)}/restore`, 'POST', payload));

/** The versions that the project keeps. */
export const listProjectHistory = (projectId: string): Promise<ProjectHistoryResponse> =>
  requestJson(`${projectBase(projectId)}/snapshots`);

export const deleteProjectSnapshot = (projectId: string, snapshotId: SnapshotId): Promise<{ ok: true }> =>
  send(`${projectBase(projectId)}/snapshots/${snapshotId}`, 'DELETE');

export const projectExportUrl = (projectId: string, snapshot: SnapshotRef = 'source'): string =>
  `${projectBase(projectId)}/export?snapshot=${snapshot}`;

export const getProjectPreview = (projectId: string, snapshot: SnapshotRef = 'good'): Promise<ProjectPreviewResponse> =>
  requestJson(`${projectBase(projectId)}/preview?snapshot=${snapshot}`);

export const compareProject = (
  projectId: string,
  base: CompareRef,
  snapshot: SnapshotRef = 'good',
): Promise<ProjectComparison> => requestJson(`${projectBase(projectId)}/compare?base=${base}&snapshot=${snapshot}`);

export const setProjectBaseline = (
  projectId: string,
  payload: { from: 'good' | 'previous_good' | 'published' } | { from: 'snapshot'; snapshotId: SnapshotId } | { from: 'event'; eventId: string },
): Promise<ProjectDetail> => projectOf(send(`${projectBase(projectId)}/baseline`, 'PUT', payload));

export const clearProjectBaseline = (projectId: string): Promise<ProjectDetail> =>
  projectOf(send(`${projectBase(projectId)}/baseline`, 'DELETE'));

export const reviewProject = (
  projectId: string,
  payload: { target: PublishTarget },
): Promise<ProjectReview> => send(`${projectBase(projectId)}/review`, 'POST', payload);

export interface ProjectPublishPayload {
  snapshotId: string;
  acknowledgeNewlyAllowed?: string;
  target:
    | { kind: 'ruleset'; expectedVersionId: string | null; versionTag?: string; changelogMd?: LocalizedText }
    | {
        kind: 'new_event';
        durationDays?: number;
        visibility?: Partial<VisibilityPolicy>;
        allowDataDownload?: boolean;
        name?: LocalizedText;
      }
    | { kind: 'event'; eventId: string; expectedRevision: number };
}

export const publishProject = (
  projectId: string,
  payload: ProjectPublishPayload,
): Promise<{ version?: OrgVersionItem; event?: EphemeralEventItem; project: ProjectDetail }> =>
  send(`${projectBase(projectId)}/publish`, 'POST', payload);

export const copyProject = (
  projectId: string,
  payload: { orgSlug: string; slug: string; name?: string },
): Promise<ProjectDetail> => projectOf(send(`${projectBase(projectId)}/copy`, 'POST', payload));

export const returnProjectToRbd = (projectId: string, expectedEpoch: number): Promise<ProjectDetail> =>
  projectOf(send(`${projectBase(projectId)}/management/rbd`, 'POST', { expectedEpoch }));

export const createShareLink = (
  projectId: string,
): Promise<{ token: string; path: string; createdAt: number; expiresAt: number }> =>
  send(`${projectBase(projectId)}/share`, 'POST');

export const revokeShareLink = (projectId: string): Promise<{ ok: true }> =>
  send(`${projectBase(projectId)}/share`, 'DELETE');

export const getSharedPreview = (token: string): Promise<SharedPreviewResponse> =>
  requestJson(`/api/shared/${encodeURIComponent(token)}`);

// ---------------------------------------------------------------------------
// GitHub App sync
// ---------------------------------------------------------------------------

const githubBase = (projectId: string) => `${projectBase(projectId)}/github`;

/** Full-page navigation: GitHub authorization (or App installation) for this project. */
export const githubConnectUrl = (projectId: string, install = false): string =>
  `/api/github/connect?${new URLSearchParams({ project: projectId, ...(install && { install: '1' }) })}`;

/** The same for creating projects from GitHub: personal ones, or those of an organization. */
export const githubCreateConnectUrl = (orgSlug: string | undefined, install = false): string =>
  `/api/github/connect?${new URLSearchParams({ new: '1', ...(orgSlug !== undefined && { org: orgSlug }), ...(install && { install: '1' }) })}`;

export const getGitHubCreationAccess = (orgSlug: string | undefined): Promise<GitHubAccess> =>
  requestJson(`/api/github/grant${orgSlug === undefined ? '' : `?${new URLSearchParams({ org: orgSlug })}`}`);

export const getGitHubSync = (projectId: string): Promise<GitHubSyncStatus> => requestJson(githubBase(projectId));

/** Reads and checks a branch. The project changes only with `confirmGitHubSource`. */
export const prepareGitHubSource = (
  projectId: string,
  payload: GitHubSourcePayload,
): Promise<GitHubCandidateResponse> => send(`${githubBase(projectId)}/prepare`, 'POST', payload);

export const confirmGitHubSource = (
  projectId: string,
  payload: GitHubSourceConfirmation,
): Promise<ProjectDetail> =>
  projectOf(send(`${githubBase(projectId)}/confirm`, 'POST', { ...payload, confirm: true }));

export const updateGitHubLink = (
  projectId: string,
  payload:
    | { enabled: false }
    | { syncMode?: GitHubSyncMode; publishMode?: GitHubPublishMode; enabled?: boolean; expectedSettingsVersion: string },
): Promise<{ link: GitHubLink }> => send(githubBase(projectId), 'PATCH', payload);

export const deleteGitHubLink = (projectId: string): Promise<{ ok: true }> => send(githubBase(projectId), 'DELETE');

/** Brings the draft to the branch head. Never publishes. */
export const syncGitHubLink = (projectId: string): Promise<{ run: GitHubSyncRun; alreadyQueued?: boolean }> =>
  send(`${githubBase(projectId)}/sync`, 'POST', {});

/** Publishes the repository's latest release. Call it only after the person confirmed that. */
export const publishLatestRelease = (projectId: string): Promise<{ run: GitHubSyncRun; alreadyQueued?: boolean }> =>
  send(`${githubBase(projectId)}/publish-release`, 'POST', { confirm: true });

export async function listGitHubRuns(projectId: string, limit = 20): Promise<GitHubSyncRun[]> {
  return (await requestJson<{ runs: GitHubSyncRun[] }>(`${githubBase(projectId)}/runs?limit=${limit}`)).runs;
}

export async function getGitHubRun(projectId: string, runId: string): Promise<GitHubSyncRunDetail> {
  const url = `${githubBase(projectId)}/runs/${encodeURIComponent(runId)}`;
  return (await requestJson<{ run: GitHubSyncRunDetail }>(url)).run;
}

export const approveGitHubRun = (
  projectId: string,
  runId: string,
  payload: { acknowledgeNewlyAllowed?: string },
): Promise<PublishBundleResponse & { run: GitHubSyncRun }> =>
  send(`${githubBase(projectId)}/runs/${encodeURIComponent(runId)}/approve`, 'POST', payload);

export const rejectGitHubRun = (projectId: string, runId: string): Promise<{ run: GitHubSyncRun }> =>
  send(`${githubBase(projectId)}/runs/${encodeURIComponent(runId)}/reject`, 'POST', {});

export interface BundleUploadPayload {
  files?: BalancingFileMap;
  zipBase64?: string;
  versionTag?: string;
  changelogMd?: LocalizedText;
  /** Token of the publication review whose newly allowed list was acknowledged. */
  acknowledgeNewlyAllowed?: string;
}

export function previewBundle(
  orgSlug: string,
  rulesetSlug: string,
  payload: BundleUploadPayload,
): Promise<PreviewBundleResponse> {
  return requestJson(
    `/api/orgs/${encodeURIComponent(orgSlug)}/rulesets/${encodeURIComponent(rulesetSlug)}/preview`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}

export function publishBundle(
  orgSlug: string,
  rulesetSlug: string,
  payload: BundleUploadPayload,
): Promise<PublishBundleResponse> {
  return requestJson(
    `/api/orgs/${encodeURIComponent(orgSlug)}/rulesets/${encodeURIComponent(rulesetSlug)}/publish`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}

/** The temporary rulings of the live version, for the organization's members. */
export const getRulesetHotfix = (orgSlug: string, rulesetSlug: string): Promise<HotfixManagement> =>
  requestJson(`/api/orgs/${encodeURIComponent(orgSlug)}/rulesets/${encodeURIComponent(rulesetSlug)}/hotfix`);

/** Edits the temporary rulings of the live version; `hotfix: null` withdraws everything. */
export function applyHotfix(
  orgSlug: string,
  rulesetSlug: string,
  payload: {
    versionTag?: string;
    change?: HotfixChange;
    hotfix?: null;
    expectedVersionId?: string;
    acknowledgeNewlyAllowed?: string;
  },
): Promise<PublishBundleResponse> {
  return requestJson(
    `/api/orgs/${encodeURIComponent(orgSlug)}/rulesets/${encodeURIComponent(rulesetSlug)}/hotfix`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}

export function updateRulesetSettings(
  orgSlug: string,
  rulesetSlug: string,
  payload: {
    /** The version of the settings on display. The server refuses to build on any other. */
    expectedSettingsVersion: string | undefined;
    visibility?: Partial<VisibilityPolicy>;
    allowDataDownload?: boolean;
    isListed?: boolean;
    lifecycleMode?: RulesetLifecycleMode;
    endsAt?: number | null;
    archived?: boolean;
    name?: LocalizedText;
    description?: LocalizedText;
  },
): Promise<{ ruleset: RulesetSummaryItem }> {
  return requestJson(
    `/api/orgs/${encodeURIComponent(orgSlug)}/rulesets/${encodeURIComponent(rulesetSlug)}/settings`,
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
    },
  );
}

export async function listRulesetVersions(
  orgSlug: string,
  rulesetSlug: string,
): Promise<OrgVersionItem[]> {
  const data = await requestJson<{ versions: OrgVersionItem[] }>(
    `/api/orgs/${encodeURIComponent(orgSlug)}/rulesets/${encodeURIComponent(rulesetSlug)}/versions`,
  );
  return data.versions;
}

export function orgDumpUrl(
  orgSlug: string,
  rulesetSlug: string,
  format: 'markdown' | 'text' | 'json' | 'zip',
  locale = 'en',
  version?: string,
): string {
  const params = new URLSearchParams({ format, locale });
  if (version) params.set('version', version);
  return `/api/orgs/${encodeURIComponent(orgSlug)}/rulesets/${encodeURIComponent(rulesetSlug)}/dump?${params.toString()}`;
}

// ---------------------------------------------------------------------------
// Admin Console
// ---------------------------------------------------------------------------

export async function getAdminOrgRequests(
  status?: OrgRequestStatus,
): Promise<AdminOrgRequestItem[]> {
  const query = status ? `?status=${encodeURIComponent(status)}` : '';
  const data = await requestJson<{ requests: AdminOrgRequestItem[] }>(
    `/api/admin/org-requests${query}`,
  );
  return data.requests;
}

export function reviewAdminOrgRequest(
  requestId: string,
  decision: 'approve' | 'reject',
  feedback: string,
): Promise<{ request: OrgRequestItem; org: PublicOrgSummary | null }> {
  return requestJson(`/api/admin/org-requests/${encodeURIComponent(requestId)}/review`, {
    method: 'POST',
    body: JSON.stringify({ decision, feedback }),
  });
}

export async function getAdminUsers(): Promise<AuthUser[]> {
  const data = await requestJson<{ users: AuthUser[] }>('/api/admin/users');
  return data.users;
}

export function updateAdminUserRole(
  userId: string,
  platformRole: PlatformRole,
): Promise<{ user: AuthUser }> {
  return requestJson(`/api/admin/users/${encodeURIComponent(userId)}/role`, {
    method: 'PATCH',
    body: JSON.stringify({ platformRole }),
  });
}

export function suspendAdminUser(
  userId: string,
  reason: string,
  deleteEphemeralEvents = false,
): Promise<{ user: AuthUser; deletedEvents: number }> {
  return requestJson(`/api/admin/users/${encodeURIComponent(userId)}/suspend`, {
    method: 'POST',
    body: JSON.stringify({ reason, deleteEphemeralEvents }),
  });
}

export function restoreAdminUser(
  userId: string,
  reason = '',
): Promise<{ user: AuthUser }> {
  return requestJson(`/api/admin/users/${encodeURIComponent(userId)}/restore`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
}

export async function getAdminEvents(q?: string): Promise<AdminEphemeralEventItem[]> {
  const qs = q?.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
  const data = await requestJson<{ events: AdminEphemeralEventItem[] }>(`/api/admin/events${qs}`);
  return data.events;
}

export function moderateAdminEvent(
  eventId: string,
  status: EphemeralModerationStatus,
  reason = '',
): Promise<{ event: EphemeralEventItem }> {
  return requestJson(`/api/admin/events/${encodeURIComponent(eventId)}/moderation`, {
    method: 'PATCH',
    body: JSON.stringify({ status, reason }),
  });
}

export function deleteAdminEvent(eventId: string): Promise<{ ok: true }> {
  return requestJson(`/api/admin/events/${encodeURIComponent(eventId)}`, {
    method: 'DELETE',
  });
}

export async function getAdminReports(status?: AbuseReportStatus): Promise<AdminAbuseReportItem[]> {
  const qs = status ? `?status=${encodeURIComponent(status)}` : '';
  const data = await requestJson<{ reports: AdminAbuseReportItem[] }>(`/api/admin/reports${qs}`);
  return data.reports;
}

/** Takes a gallery off the web, or gives it back to its owner. Hiding needs a reason, which the owner sees. */
export const moderateAdminGallery = (
  galleryId: string,
  status: GalleryModerationStatus,
  reason: string,
): Promise<{ galleryId: string; moderationStatus: GalleryModerationStatus }> =>
  requestJson(`/api/admin/galleries/${encodeURIComponent(galleryId)}/moderation`, {
    method: 'PATCH',
    body: JSON.stringify({ status, reason }),
  });

export function updateAdminReport(
  reportId: string,
  status: AbuseReportStatus,
  resolutionNote = '',
): Promise<{ report: AdminAbuseReportItem }> {
  return requestJson(`/api/admin/reports/${encodeURIComponent(reportId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ status, resolutionNote }),
  });
}

export async function getAdminAuditLogs(limit = 100): Promise<AdminAuditLogItem[]> {
  const data = await requestJson<{ auditLogs: AdminAuditLogItem[] }>(
    `/api/admin/audit-logs?limit=${encodeURIComponent(String(limit))}`,
  );
  return data.auditLogs;
}

export async function getAdminOrganizations(): Promise<AdminModerationOrgItem[]> {
  const data = await requestJson<{ organizations: AdminModerationOrgItem[] }>(
    '/api/admin/organizations',
  );
  return data.organizations;
}

export function suspendAdminOrganization(
  orgId: string,
  reason: string,
): Promise<{ org: PublicOrgSummary; revokedInvites: number; pausedGithubLinks: number }> {
  return requestJson(`/api/admin/organizations/${encodeURIComponent(orgId)}/suspend`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
}

export function restoreAdminOrganization(
  orgId: string,
  reason = '',
): Promise<{ org: PublicOrgSummary }> {
  return requestJson(`/api/admin/organizations/${encodeURIComponent(orgId)}/restore`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
}

export function pauseAdminOrgGithubSync(
  orgId: string,
  reason = '',
): Promise<{ ok: true; pausedCount: number }> {
  return requestJson(`/api/admin/organizations/${encodeURIComponent(orgId)}/pause-github-sync`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
}

export function moderateAdminRuleset(
  rulesetId: string,
  status: RulesetModerationStatus,
  reason: string,
): Promise<{ ruleset: RulesetSummaryItem }> {
  return requestJson(`/api/admin/rulesets/${encodeURIComponent(rulesetId)}/moderation`, {
    method: 'PATCH',
    body: JSON.stringify({ status, reason }),
  });
}

export async function getAdminRulesetVersions(rulesetId: string): Promise<OrgVersionItem[]> {
  const data = await requestJson<{ versions: OrgVersionItem[] }>(
    `/api/admin/rulesets/${encodeURIComponent(rulesetId)}/versions`,
  );
  return data.versions;
}

export function moderateAdminVersion(
  rulesetId: string,
  versionId: string,
  hidden: boolean,
  reason: string,
): Promise<{ version: OrgVersionItem }> {
  return requestJson(
    `/api/admin/rulesets/${encodeURIComponent(rulesetId)}/versions/${encodeURIComponent(versionId)}/moderation`,
    {
      method: 'PATCH',
      body: JSON.stringify({ hidden, reason }),
    },
  );
}

// ---------------------------------------------------------------------------
// Local Sandbox
// ---------------------------------------------------------------------------

export function normalizeSandboxState(raw: unknown): SandboxStateResponse {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const rawFiles = Array.isArray(obj.files)
    ? obj.files.filter((x): x is string => typeof x === 'string')
    : obj.files && typeof obj.files === 'object'
      ? Object.keys(obj.files as Record<string, unknown>)
      : Array.isArray(obj.filePaths)
        ? obj.filePaths.filter((x): x is string => typeof x === 'string')
        : [];
  return {
    ok: Boolean(obj.ok),
    workspaceDir:
      typeof obj.workspaceDir === 'string'
        ? obj.workspaceDir
        : typeof obj.dirPath === 'string'
          ? obj.dirPath
          : undefined,
    files: rawFiles.sort(),
    ruleset: (obj.ruleset as SandboxStateResponse['ruleset']) ?? null,
    diagnostics: Array.isArray(obj.diagnostics)
      ? (obj.diagnostics as ValidationDiagnostic[])
      : [],
    lastGoodDiagnostics: Array.isArray(obj.lastGoodDiagnostics) ? (obj.lastGoodDiagnostics as ValidationDiagnostic[]) : undefined,
    baseline: (obj.baseline as SandboxStateResponse['baseline']) ?? null,
    baselineAt: typeof obj.baselineAt === 'string' ? obj.baselineAt : undefined,
    baselineChosen: obj.baselineChosen === true,
    revision: typeof obj.revision === 'number' ? obj.revision : undefined,
    diff: (obj.diff as SandboxStateResponse['diff']) ?? null,
    review: (obj.review as SandboxStateResponse['review']) ?? null,
    rawFiles:
      obj.rawFiles && typeof obj.rawFiles === 'object'
        ? Object.fromEntries(
            Object.entries(obj.rawFiles as Record<string, unknown>).filter(
              (entry): entry is [string, string] => typeof entry[1] === 'string',
            ),
          )
        : undefined,
    updatedAt:
      typeof obj.updatedAt === 'number' || typeof obj.updatedAt === 'string'
        ? obj.updatedAt
        : undefined,
    snapshotAt:
      typeof obj.snapshotAt === 'number' || typeof obj.snapshotAt === 'string'
        ? obj.snapshotAt
        : null,
  };
}

export async function getSandboxState(): Promise<SandboxStateResponse> {
  const raw = await requestJson<unknown>('/api/sandbox/state');
  return normalizeSandboxState(raw);
}

export async function resetSandboxSnapshot(): Promise<SandboxStateResponse | { ok: true }> {
  const raw = await requestJson<unknown>('/api/sandbox/snapshot', { method: 'POST' });
  if (raw && typeof raw === 'object' && 'diagnostics' in raw) {
    return normalizeSandboxState(raw);
  }
  return { ok: true };
}

export function sandboxExportMarkdownUrl(locale = 'en'): string {
  return `/api/sandbox/export/markdown?locale=${encodeURIComponent(locale)}`;
}

export function getSandboxWsUrl(): string {
  if (typeof window === 'undefined') return 'ws://localhost:4321/ws';
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws`;
}

// ---------------------------------------------------------------------------
// Remote MCP tokens
// ---------------------------------------------------------------------------

export const listMcpTokens = (projectId: string): Promise<McpTokenListResponse> =>
  requestJson(`${projectBase(projectId)}/mcp-tokens`);

export const createMcpToken = (
  projectId: string,
  payload: { access: McpAccess; name: string; expiresInDays: number },
): Promise<CreatedMcpToken> => send(`${projectBase(projectId)}/mcp-tokens`, 'POST', payload);

export const revokeMcpToken = (projectId: string, tokenId: string): Promise<{ ok: true }> =>
  send(`${projectBase(projectId)}/mcp-tokens/${encodeURIComponent(tokenId)}`, 'DELETE');

// ---------------------------------------------------------------------------
// Remote MCP OAuth consent
// ---------------------------------------------------------------------------

export function getOAuthRequest(request: string): Promise<OAuthRequestDetails> {
  return requestJson(`/api/oauth/requests?request=${encodeURIComponent(request)}`);
}

export function approveOAuthRequest(payload: {
  request: string;
  projectId: string;
  access: McpAccess;
  expiresInDays: number;
}): Promise<{ redirectTo: string }> {
  return requestJson('/api/oauth/requests/approve', { method: 'POST', body: JSON.stringify(payload) });
}

export function denyOAuthRequest(request: string): Promise<{ redirectTo: string }> {
  return requestJson('/api/oauth/requests/deny', { method: 'POST', body: JSON.stringify({ request }) });
}

// ---------------------------------------------------------------------------
// Build Watch
// ---------------------------------------------------------------------------

const watchBase = (listId: string) => `/api/watch/lists/${encodeURIComponent(listId)}`;
const watchBuildBase = (listId: string, buildId: string) => `${watchBase(listId)}/builds/${encodeURIComponent(buildId)}`;

export const listWatchlists = (): Promise<WatchlistListResponse> => requestJson('/api/watch/lists');

export const createWatchlist = (payload: {
  name: string;
  /** Leave out for a personal watchlist. */
  orgSlug?: string;
  target: WatchTargetInput;
  notifyMode?: WatchNotifyMode;
}): Promise<WatchlistDetails> => send('/api/watch/lists', 'POST', payload);

export const getWatchlist = (listId: string): Promise<WatchlistDetails> => requestJson(watchBase(listId));

export const updateWatchlist = (
  listId: string,
  payload: { name?: string; notifyMode?: WatchNotifyMode; notifyOnTeamFix?: boolean },
): Promise<WatchlistDetails> => send(watchBase(listId), 'PATCH', payload);

export const deleteWatchlist = (listId: string): Promise<{ ok: true }> => send(watchBase(listId), 'DELETE');

/** Checks every build again now. This also happens by itself after every update of the target. */
export const evaluateWatchlist = (listId: string): Promise<WatchlistDetails> => send(`${watchBase(listId)}/evaluate`, 'POST');

/** All of them or none. With `publish`, also to the gallery if that publishes by itself. */
export const addWatchBuilds = (
  listId: string,
  builds: WatchBuildInput[],
  publish: boolean,
): Promise<{ builds: WatchBuild[]; gallery: GalleryAddResult }> => send(`${watchBase(listId)}/builds`, 'POST', { builds, publish });

/** Refused with `409 build_changed` when `expectedRevision` is no longer the current one. */
export const updateWatchBuild = (
  listId: string,
  buildId: string,
  payload: Partial<WatchBuildInput> & { expectedRevision: number; publish: boolean },
): Promise<{ build: WatchBuild; gallery: GalleryEditResult }> => send(watchBuildBase(listId, buildId), 'PATCH', payload);

export const deleteWatchBuild = (listId: string, buildId: string, expectedRevision: number): Promise<{ ok: true }> =>
  send(`${watchBuildBase(listId, buildId)}?expectedRevision=${expectedRevision}`, 'DELETE');

/** Newest first. The server keeps the last 20 revisions. */
export const getWatchBuildHistory = async (listId: string, buildId: string): Promise<WatchHistoryEntry[]> =>
  (await requestJson<{ history: WatchHistoryEntry[] }>(`${watchBuildBase(listId, buildId)}/history`)).history;

export const createWatchInvite = (
  listId: string,
  payload: { maxUses: number; expiresInHours?: number },
): Promise<{ inviteToken: string; invite: WatchInvite }> => send(`${watchBase(listId)}/invites`, 'POST', payload);

export const revokeWatchInvite = (listId: string, inviteId: string): Promise<{ ok: true }> =>
  send(`${watchBase(listId)}/invites/${encodeURIComponent(inviteId)}`, 'DELETE');

/** What an invite is to. Refused like `acceptWatchInvite` when it cannot be used. */
export const getWatchInvite = (token: string): Promise<WatchInvitePreview> =>
  requestJson(`/api/watch/invites/${encodeURIComponent(token)}`);

export const acceptWatchInvite = (token: string): Promise<{ watchlist: { id: string; name: string } }> =>
  send(`/api/watch/invites/${encodeURIComponent(token)}/accept`, 'POST');

/** The owner removes a teammate, or a teammate leaves. */
export const removeWatchMember = (listId: string, userId: string): Promise<{ ok: true }> =>
  send(`${watchBase(listId)}/members/${encodeURIComponent(userId)}`, 'DELETE');

/** `signingSecret` comes only with an HTTPS webhook, and only this once. */
export const createWatchWebhook = (
  listId: string,
  payload: { kind: WatchWebhookKind; url: string; label?: string },
): Promise<{ webhook: WatchWebhook; signingSecret?: string }> => send(`${watchBase(listId)}/webhooks`, 'POST', payload);

const watchWebhookBase = (listId: string, webhookId: string) =>
  `${watchBase(listId)}/webhooks/${encodeURIComponent(webhookId)}`;

/** Enabling a webhook also ends its pause. */
export const resumeWatchWebhook = (listId: string, webhookId: string): Promise<{ webhook: WatchWebhook }> =>
  send(watchWebhookBase(listId, webhookId), 'PATCH', { enabled: true });

export const deleteWatchWebhook = (listId: string, webhookId: string): Promise<{ ok: true }> =>
  send(watchWebhookBase(listId, webhookId), 'DELETE');

export const testWatchWebhook = (
  listId: string,
  webhookId: string,
): Promise<{ ok: boolean; httpStatus: number | null; error: string | null; webhook: WatchWebhook }> =>
  send(`${watchWebhookBase(listId, webhookId)}/test`, 'POST');

export const createWatchToken = (
  listId: string,
  payload: { name: string; access: WatchTokenAccess; expiresInDays: number },
): Promise<CreatedWatchToken> => send(`${watchBase(listId)}/tokens`, 'POST', payload);

export const revokeWatchToken = (listId: string, tokenId: string): Promise<{ ok: true }> =>
  send(`${watchBase(listId)}/tokens/${encodeURIComponent(tokenId)}`, 'DELETE');

// ---------------------------------------------------------------------------
// Build Gallery
// ---------------------------------------------------------------------------

/** What anyone with the link sees, so it is asked for without the session. */
export const getPublicGallery = (galleryId: string): Promise<PublicGallery> =>
  requestJson(`/api/public/galleries/${encodeURIComponent(galleryId)}`, { credentials: 'omit' });

/** The watchlist of a gallery that the signed-in person may manage, else null. */
export const getGalleryWatchlistId = async (galleryId: string): Promise<string | null> =>
  (await requestJson<{ watchlistId: string | null }>(`/api/watch/galleries/${encodeURIComponent(galleryId)}`)).watchlistId;

/** Exactly what visitors would see after publishing. Stores nothing. */
export const previewWatchGallery = (
  listId: string,
  content: GalleryContent,
): Promise<{ preview: PublicGallery; hiddenSheets: number }> => send(`${watchBase(listId)}/gallery/preview`, 'POST', content);

/** Refused with `409 gallery_changed` when the gallery or a chosen build is no longer the one that was reviewed. */
export const publishWatchGallery = (
  listId: string,
  content: GalleryContent & { expectedRevision: number },
): Promise<WatchlistDetails> => send(`${watchBase(listId)}/gallery`, 'PUT', content);

export const withdrawWatchGallery = (listId: string): Promise<WatchlistDetails> => send(`${watchBase(listId)}/gallery`, 'DELETE');

/** Off always works. On needs a public gallery, and takes over from a manager who can no longer publish. */
export const setGalleryAutoPublish = (listId: string, enabled: boolean): Promise<WatchlistDetails> =>
  send(`${watchBase(listId)}/gallery/auto-publish`, 'PATCH', { enabled });
