import type { LocalizedText } from '@rbd/catalog';
import type {
  BalancingFileMap,
  HotfixOverlay,
  PublicationReview,
  ValidationDiagnostic,
  VisibilityPolicy,
} from '@rbd/core';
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
  GitHubLink,
  GitHubSyncRun,
  GitHubSyncRunDetail,
  GitHubSyncStatus,
  GitHubTrigger,
  CreatedMcpToken,
  McpAccess,
  McpTokenListResponse,
  OAuthRequestDetails,
  OrgDetailsResponse,
  RulesetDraftStatus,
  OrgInviteItem,
  OrgRequestItem,
  OrgRequestStatus,
  OrgVersionItem,
  PlatformRole,
  PreviewBundleResponse,
  PublicEphemeralEventDetailResponse,
  PublicOrgSummary,
  PublicRulesetDetailResponse,
  PublicRulesetListResponse,
  PublishBundleResponse,
  RulesetLifecycleMode,
  RulesetModerationStatus,
  RulesetSummaryItem,
  SandboxFileResponse,
  SandboxStateResponse,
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

async function requestJson<T>(input: string, init?: RequestInit): Promise<T> {
  const response = await fetch(input, {
    credentials: 'same-origin',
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
    const message =
      typeof body.message === 'string'
        ? body.message
        : text.trim() || `Request failed with status ${response.status}`;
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
}): Promise<PublicRulesetListResponse> {
  const params = new URLSearchParams();
  if (options?.status) params.set('status', options.status);
  if (options?.org) params.set('org', options.org);
  const query = params.toString();
  const data = await requestJson<PublicRulesetListResponse>(
    query ? `/api/public/rulesets?${query}` : '/api/public/rulesets',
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

export function submitAbuseReport(payload: {
  targetType: 'ephemeral_ruleset' | 'ruleset';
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
  payload: { files?: BalancingFileMap; zipBase64?: string; acknowledgeNewlyAllowed?: string },
): Promise<{ ok: true; event: EphemeralEventItem; diagnostics: ValidationDiagnostic[] }> {
  return requestJson(`/api/events/${encodeURIComponent(eventId)}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export function updateEphemeralEventSettings(
  eventId: string,
  payload: {
    visibility?: Partial<VisibilityPolicy>;
    allowDataDownload?: boolean;
    endsAt?: number;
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

export function devLogin(
  persona: 'admin' | 'reviewer' | 'organizer' | 'collaborator' | 'applicant',
  username?: string,
): Promise<{ user: AuthUser }> {
  return requestJson('/api/auth/dev-login', {
    method: 'POST',
    body: JSON.stringify({ persona, ...(username ? { username } : {}) }),
  });
}

/** Full-page navigation to Discord; `reconfirm` and `guild` stay bound to the current account. */
export function discordAuthUrl(
  purpose: 'login' | 'reconfirm' | 'guild' = 'login',
  guildId?: string,
  /** For `login`: the same-site page to return to, such as the OAuth consent page. */
  returnTo?: string,
): string {
  const params = new URLSearchParams();
  if (purpose !== 'login') params.set('purpose', purpose);
  if (guildId) params.set('guildId', guildId.trim());
  if (returnTo) params.set('returnTo', returnTo);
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
// GitHub App sync
// ---------------------------------------------------------------------------

const githubBase = (orgSlug: string) => `/api/orgs/${encodeURIComponent(orgSlug)}/github`;

/** Full-page navigation: GitHub authorization (or App installation) for this organization. */
export const githubConnectUrl = (orgSlug: string, install = false): string =>
  `/api/github/connect?${new URLSearchParams({ org: orgSlug, ...(install && { install: '1' }) })}`;

export function getGitHubSync(orgSlug: string): Promise<GitHubSyncStatus> {
  return requestJson(githubBase(orgSlug));
}

export interface GitHubLinkPayload {
  rulesetSlug: string;
  installationId: number;
  repositoryId: number;
  branch: string;
  directory: string;
  trigger: GitHubTrigger;
}

export function createGitHubLink(orgSlug: string, payload: GitHubLinkPayload): Promise<{ link: GitHubLink }> {
  return requestJson(`${githubBase(orgSlug)}/links`, { method: 'POST', body: JSON.stringify(payload) });
}

export function updateGitHubLink(
  orgSlug: string,
  linkId: string,
  payload: Partial<Pick<GitHubLinkPayload, 'branch' | 'directory' | 'trigger'>> & { enabled?: boolean },
): Promise<{ link: GitHubLink }> {
  return requestJson(`${githubBase(orgSlug)}/links/${encodeURIComponent(linkId)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export function deleteGitHubLink(orgSlug: string, linkId: string): Promise<{ ok: true }> {
  return requestJson(`${githubBase(orgSlug)}/links/${encodeURIComponent(linkId)}`, { method: 'DELETE' });
}

export function syncGitHubLink(orgSlug: string, linkId: string): Promise<{ run: GitHubSyncRun; alreadyQueued?: boolean }> {
  return requestJson(`${githubBase(orgSlug)}/links/${encodeURIComponent(linkId)}/sync`, { method: 'POST' });
}

export async function listGitHubRuns(orgSlug: string, linkId: string, limit = 20): Promise<GitHubSyncRun[]> {
  const data = await requestJson<{ runs: GitHubSyncRun[] }>(
    `${githubBase(orgSlug)}/links/${encodeURIComponent(linkId)}/runs?limit=${limit}`,
  );
  return data.runs;
}

export async function getGitHubRun(orgSlug: string, runId: string): Promise<GitHubSyncRunDetail> {
  const data = await requestJson<{ run: GitHubSyncRunDetail }>(`${githubBase(orgSlug)}/runs/${encodeURIComponent(runId)}`);
  return data.run;
}

export function approveGitHubRun(
  orgSlug: string,
  runId: string,
  payload: { acknowledgeNewlyAllowed?: string; overrideHotfix?: boolean },
): Promise<PublishBundleResponse & { run: GitHubSyncRun }> {
  return requestJson(`${githubBase(orgSlug)}/runs/${encodeURIComponent(runId)}/approve`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function rejectGitHubRun(orgSlug: string, runId: string, reason = ''): Promise<{ run: GitHubSyncRun }> {
  return requestJson(`${githubBase(orgSlug)}/runs/${encodeURIComponent(runId)}/reject`, {
    method: 'POST',
    body: JSON.stringify(reason ? { reason } : {}),
  });
}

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

export function applyHotfix(
  orgSlug: string,
  rulesetSlug: string,
  payload: { versionTag?: string; hotfix: HotfixOverlay; changelogMd?: LocalizedText },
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

export async function getSandboxFile(path: string): Promise<SandboxFileResponse> {
  const response = await fetch(`/api/sandbox/file?path=${encodeURIComponent(path)}`, {
    credentials: 'same-origin',
  });
  const text = await response.text();
  if (!response.ok) {
    throw new ApiClientError(response.status, `http_${response.status}`, text || 'Failed to read file');
  }
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    if (typeof parsed.content === 'string') {
      return {
        path: typeof parsed.path === 'string' ? parsed.path : path,
        content: parsed.content,
      };
    }
  } catch {
    // plain YAML/Markdown text response
  }
  return { path, content: text };
}

export async function resetSandboxSnapshot(): Promise<SandboxStateResponse | { ok: true }> {
  const raw = await requestJson<unknown>('/api/sandbox/snapshot', { method: 'POST' });
  if (raw && typeof raw === 'object' && 'diagnostics' in raw) {
    return normalizeSandboxState(raw);
  }
  return { ok: true };
}

/** Applies one mutation in the local sandbox; the server keeps YAML comments. */
export function mutateSandbox(
  type: string,
  input: Record<string, unknown>,
): Promise<{ changedFiles: string[]; revision: number; ok: boolean; diagnostics: ValidationDiagnostic[] }> {
  return requestJson('/api/sandbox/mutate', { method: 'POST', body: JSON.stringify({ type, ...input }) });
}

export function sandboxExportZipUrl(): string {
  return '/api/sandbox/export/zip';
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
// Remote MCP tokens and drafts
// ---------------------------------------------------------------------------

const orgBase = (orgSlug: string) => `/api/orgs/${encodeURIComponent(orgSlug)}`;
const draftBase = (orgSlug: string, rulesetSlug: string) =>
  `${orgBase(orgSlug)}/rulesets/${encodeURIComponent(rulesetSlug)}/draft`;

export function listMcpTokens(orgSlug: string): Promise<McpTokenListResponse> {
  return requestJson(`${orgBase(orgSlug)}/mcp-tokens`);
}

export function createMcpToken(
  orgSlug: string,
  payload: { rulesetSlug: string; access: McpAccess; name: string; expiresInDays: number },
): Promise<CreatedMcpToken> {
  return requestJson(`${orgBase(orgSlug)}/mcp-tokens`, { method: 'POST', body: JSON.stringify(payload) });
}

export function revokeMcpToken(orgSlug: string, tokenId: string): Promise<{ ok: true }> {
  return requestJson(`${orgBase(orgSlug)}/mcp-tokens/${encodeURIComponent(tokenId)}`, { method: 'DELETE' });
}

export async function getRulesetDraft(orgSlug: string, rulesetSlug: string): Promise<RulesetDraftStatus | null> {
  return (await requestJson<{ draft: RulesetDraftStatus | null }>(draftBase(orgSlug, rulesetSlug))).draft;
}

export function getRulesetDraftFiles(
  orgSlug: string,
  rulesetSlug: string,
): Promise<{ revision: number; files: BalancingFileMap }> {
  return requestJson(`${draftBase(orgSlug, rulesetSlug)}/files`);
}

export async function resetRulesetDraft(orgSlug: string, rulesetSlug: string): Promise<RulesetDraftStatus> {
  return (
    await requestJson<{ draft: RulesetDraftStatus }>(`${draftBase(orgSlug, rulesetSlug)}/reset`, { method: 'POST' })
  ).draft;
}

export function discardRulesetDraft(orgSlug: string, rulesetSlug: string): Promise<{ ok: true }> {
  return requestJson(draftBase(orgSlug, rulesetSlug), { method: 'DELETE' });
}

// ---------------------------------------------------------------------------
// Remote MCP OAuth consent
// ---------------------------------------------------------------------------

export function getOAuthRequest(request: string): Promise<OAuthRequestDetails> {
  return requestJson(`/api/oauth/requests?request=${encodeURIComponent(request)}`);
}

export function approveOAuthRequest(payload: {
  request: string;
  orgSlug: string;
  rulesetSlug: string;
  access: McpAccess;
  expiresInDays: number;
}): Promise<{ redirectTo: string }> {
  return requestJson('/api/oauth/requests/approve', { method: 'POST', body: JSON.stringify(payload) });
}

export function denyOAuthRequest(request: string): Promise<{ redirectTo: string }> {
  return requestJson('/api/oauth/requests/deny', { method: 'POST', body: JSON.stringify({ request }) });
}
