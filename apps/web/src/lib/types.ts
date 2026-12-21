import type { LocalizedText } from '@rbd/catalog';
import type {
  CompiledRuleset,
  HotfixOverlay,
  PublicationReview,
  PublicRulesetProjection,
  RulesetDiff,
  ValidationDiagnostic,
  VisibilityPolicy,
} from '@rbd/core';

export type PlatformRole = 'user' | 'reviewer' | 'admin';
export type OrgRole = 'owner' | 'admin' | 'editor';
export type OrgRequestStatus = 'pending' | 'approved' | 'rejected';
export type RulesetModerationStatus = 'active' | 'unlisted' | 'hidden';
export type RulesetLifecycleMode = 'permanent' | 'event';
export type RulesetEffectiveStatus = 'active' | 'archived';
export type EphemeralModerationStatus = 'active' | 'hidden';
export type AbuseReportReasonCategory = 'spam' | 'impersonation' | 'inappropriate' | 'other';
export type AbuseReportStatus = 'open' | 'resolved' | 'dismissed';

export interface HumanStatusResponse {
  verified: boolean;
  siteKey: string;
  expiresAt?: number;
}

export interface AuthUser {
  id: string;
  discordId: string;
  username: string;
  displayName: string | null;
  avatarUrl: string | null;
  platformRole: PlatformRole;
  suspendedAt?: number | null;
  suspendedReason?: string | null;
  createdAt: number;
}

export interface OrgMembership {
  orgId: string;
  orgSlug: string;
  orgName: string;
  orgAvatarUrl: string | null;
  suspendedAt?: number | null;
  suspendedReason?: string | null;
  role: OrgRole;
  joinedAt: number;
}

// ---------------------------------------------------------------------------
// Discord eligibility
// ---------------------------------------------------------------------------

export type EligibilityCapability =
  | 'temporary_event'
  | 'org_application'
  | 'org_owner'
  | 'org_manager'
  | 'org_collaborator';

export type EligibilityUnmetCode =
  | 'user_suspended'
  | 'owns_suspended_organization'
  | 'bot_or_system_account'
  | 'discord_reconfirm_required'
  | 'discord_reconfirm_expired'
  | 'email_unverified'
  | 'mfa_required'
  | 'account_too_new';

export interface EligibilityUnmetReason {
  code: EligibilityUnmetCode;
  eligibleAt?: number;
  requiredDays?: number;
  currentDays?: number;
}

export interface Eligibility {
  capability: EligibilityCapability;
  eligible: boolean;
  unmet: EligibilityUnmetReason[];
  requiredAccountAgeDays: number;
  accountAgeDays: number | null;
  accountCreatedAt: number | null;
  mfaRequired: boolean;
  ageEligibleAt: number | null;
  verifiedAt: number | null;
  reconfirmBy: number | null;
}

export interface EligibilitySummary {
  temporaryEvent: Eligibility;
  orgApplication: Eligibility;
  orgOwner: Eligibility;
  orgManager: Eligibility;
  orgCollaborator: Eligibility;
  orgCollaboratorPublishing: Eligibility;
}

export interface DiscordVerificationStatus {
  verifiedAt: number | null;
  reconfirmBy: number | null;
  reconfirmSoon: boolean;
  accountCreatedAt: number | null;
  emailVerified: boolean | null;
  mfaEnabled: boolean | null;
  botOrSystem: boolean;
}

export type GuildPermissionBasis = 'owner' | 'administrator' | 'manage_guild';
export type RepresentativeMethod = 'discord_guild' | 'manual';

export interface GuildVerificationItem {
  id: string;
  guildId: string;
  guildName: string;
  basis: GuildPermissionBasis;
  verifiedAt: number;
}

export interface OrgRepresentativeStatus {
  status: 'verified' | 'missing' | 'expired' | 'owner_changed';
  /** How the current owner proved it; `null` when there is no current proof. */
  method: RepresentativeMethod | null;
  /** The reviewer-approved Discord server: a fresh check of it renews automatically. */
  guildId: string | null;
  guildName: string | null;
  basis: GuildPermissionBasis | null;
  verifiedAt: number | null;
  recheckBy: number | null;
  recheckSoon: boolean;
  ownerChangedAt: number | null;
  pendingReview: boolean;
  pendingMethod: RepresentativeMethod | null;
  pendingGuildId: string | null;
  pendingGuildName: string | null;
  pendingAt: number | null;
  reviewFeedback: string | null;
}

export interface OrgRequestRepresentative {
  method: RepresentativeMethod | null;
  guildId: string | null;
  guildName: string | null;
  basis: GuildPermissionBasis | null;
  verifiedAt: number | null;
  manualEvidence: string;
}

export interface OrgRequestItem {
  id: string;
  proposedSlug: string;
  proposedName: string;
  description: string;
  contactUrl: string;
  applicantNotes: string;
  activityEvidence?: string;
  representative?: OrgRequestRepresentative;
  status: OrgRequestStatus;
  reviewFeedback: string;
  createdAt: number;
  reviewedAt: number | null;
}

export interface AdminOrgRequestItem extends OrgRequestItem {
  applicant: {
    id: string;
    username: string;
    displayName: string | null;
    discord?: DiscordVerificationStatus;
    eligibilityNow?: Eligibility | null;
    eligibilityAtApplication?: Eligibility | null;
  };
  reviewerUsername: string | null;
}

export interface AuthMeResponse {
  authenticated: boolean;
  user: AuthUser | null;
  memberships: OrgMembership[];
  pendingRequests: OrgRequestItem[];
  discord?: DiscordVerificationStatus;
  eligibility?: EligibilitySummary;
  guildVerifications?: GuildVerificationItem[];
  devAuthEnabled: boolean;
}

export interface AdminRepresentativeRecheckItem {
  org: PublicOrgSummary & { id: string; representative: OrgRepresentativeStatus };
  ownerUsername: string;
  /** False when the submission predates an ownership change: it can only be rejected. */
  submittedByOwner: boolean;
  method: RepresentativeMethod | null;
  evidence: string | null;
  guild: {
    guildId: string | null;
    guildName: string | null;
    basis: GuildPermissionBasis | null;
    checkedAt: number | null;
  } | null;
  approvedGuild: { guildId: string; guildName: string | null } | null;
  submittedAt: number;
}

export interface PublicOrgSummary {
  id?: string;
  slug: string;
  name: string;
  description?: string;
  contactUrl?: string;
  avatarUrl: string | null;
  suspendedAt?: number | null;
  suspendedReason?: string | null;
  createdAt?: number;
  /** Members and platform staff only. */
  ownerUserId?: string;
  representative?: OrgRepresentativeStatus;
}

export interface PublicOrgFilterItem {
  slug: string;
  name: string;
  avatarUrl: string | null;
  activeCount: number;
  archivedCount: number;
}

export interface RulesetSummaryItem {
  id: string;
  slug: string;
  name: LocalizedText;
  description: LocalizedText;
  isListed: boolean;
  allowDataDownload: boolean;
  visibility: VisibilityPolicy;
  lifecycleMode?: RulesetLifecycleMode;
  endsAt?: number | null;
  archivedAt?: number | null;
  effectiveStatus?: RulesetEffectiveStatus;
  moderationStatus?: RulesetModerationStatus;
  moderationReason?: string | null;
  moderatedAt?: number | null;
  createdAt: number;
  updatedAt: number;
  latestVersionTag: string | null;
}

export interface PublicRulesetListResponse {
  rulesets: PublicRulesetListItem[];
  organizations: PublicOrgFilterItem[];
}

export interface PublicRulesetListItem extends RulesetSummaryItem {
  org: PublicOrgSummary;
  latestVersionTag: string;
}

export interface PublicVersionSummary {
  versionTag: string;
  versionNumber: number;
  publishedVia: string;
  createdAt: number;
}

export interface OrgVersionItem extends PublicVersionSummary {
  id: string;
  contentHash: string;
  changelogMd: LocalizedText;
  hotfix: HotfixOverlay | null;
  hiddenAt?: number | null;
  hiddenReason?: string | null;
}

export interface PublicRulesetDetailResponse {
  org: PublicOrgSummary;
  ruleset: RulesetSummaryItem;
  versionTag: string;
  latestVersionTag: string;
  isOutdated: boolean;
  versions: PublicVersionSummary[];
  projection: PublicRulesetProjection;
  changelogMd: LocalizedText;
}

export interface OrgMemberItem {
  userId: string;
  username: string;
  displayName: string | null;
  avatarUrl: string | null;
  role: OrgRole;
  joinedAt: number;
}

export interface OrgInviteItem {
  id: string;
  role: 'admin' | 'editor';
  expiresAt: number;
  maxUses: number;
  useCount: number;
  createdAt: number;
}

export interface OrgDetailsResponse {
  org: PublicOrgSummary;
  role: OrgRole;
  members: OrgMemberItem[];
  rulesets: RulesetSummaryItem[];
  invites?: OrgInviteItem[];
}

export interface PreviewBundleSummary {
  name: LocalizedText;
  versionTag: string | null;
  liveVersionTag: string | null;
  isNewRuleset: boolean;
  availableKillers: number;
  tiers: number;
  changedKillers: number;
}

export interface PreviewBundleResponse {
  ok: boolean;
  diagnostics: ValidationDiagnostic[];
  summary: PreviewBundleSummary | null;
  diff: RulesetDiff | null;
  /** Compared with the live version, hotfix included. `null` when the bundle does not compile. */
  review: PublicationReview | null;
}

export interface PublishBundleResponse {
  ok: true;
  version: OrgVersionItem;
  diagnostics: ValidationDiagnostic[];
  diff: RulesetDiff | null;
  review?: PublicationReview;
}

export interface AdminAuditLogItem {
  id: string;
  actorUserId: string | null;
  actorUsername: string | null;
  action: string;
  targetType: string;
  targetId: string;
  metadata: unknown;
  createdAt: number;
}

export interface AdminModerationRulesetItem extends RulesetSummaryItem {
  moderationStatus: RulesetModerationStatus;
  moderationReason: string | null;
  moderatedAt: number | null;
  versionCount: number;
  hiddenVersionCount: number;
}

export interface AdminModerationOrgItem extends PublicOrgSummary {
  id: string;
  suspendedAt: number | null;
  suspendedReason: string | null;
  owner: {
    id: string;
    username: string;
    displayName: string | null;
  };
  memberCount: number;
  activeGithubLinkCount: number;
  rulesets: AdminModerationRulesetItem[];
}

export interface AdminEphemeralEventItem extends EphemeralEventItem {
  owner: {
    id: string;
    username: string;
    displayName: string | null;
    suspendedAt: number | null;
  };
}

export interface AdminAbuseReportItem {
  id: string;
  targetType: 'ephemeral_ruleset' | 'ruleset' | 'organization';
  targetId: string;
  targetLabel: string;
  reasonCategory: AbuseReportReasonCategory;
  details: string;
  status: AbuseReportStatus;
  resolutionNote: string | null;
  reporterUsername: string | null;
  resolverUsername: string | null;
  createdAt: number;
  resolvedAt: number | null;
}

export interface SandboxStateResponse {
  ok: boolean;
  workspaceDir?: string;
  files: string[];
  /** File contents, when the sandbox sends them; edits are previewed against these. */
  rawFiles?: Record<string, string>;
  ruleset: CompiledRuleset | null;
  diagnostics: ValidationDiagnostic[];
  diff: RulesetDiff | null;
  /** What publishing over the baseline would newly allow or prohibit. */
  review?: PublicationReview | null;
  updatedAt?: number | string;
  snapshotAt?: number | string | null;
}

export interface SandboxFileResponse {
  path: string;
  content: string;
}

export interface EphemeralEventLimits {
  maxActivePerUser: number;
  maxDurationDays: number;
  defaultDurationDays: number;
  graceDays: number;
  maxBytes: number;
  maxUpdates: number;
}

export interface EphemeralEventItem {
  id: string;
  name: LocalizedText;
  description: LocalizedText;
  revision: number;
  contentHash: string;
  visibility: VisibilityPolicy;
  allowDataDownload: boolean;
  endsAt: number;
  purgeAt: number;
  archivedAt: number | null;
  effectiveStatus: RulesetEffectiveStatus;
  isTemporary: true;
  isVerified: false;
  moderationStatus?: EphemeralModerationStatus;
  moderationReason?: string | null;
  moderatedAt?: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface MyEphemeralEventsResponse {
  events: EphemeralEventItem[];
  limits: EphemeralEventLimits;
  usage: {
    activeCount: number;
  };
}

export interface PublicEphemeralEventDetailResponse {
  event: EphemeralEventItem;
  projection: PublicRulesetProjection;
}

export type BalancingSelection =
  | { kind: 'unrestricted' }
  | { kind: 'sandbox' }
  | { kind: 'demo' }
  | {
      kind: 'public';
      orgSlug: string;
      orgName: string;
      rulesetSlug: string;
      rulesetName: LocalizedText;
      versionTag: string;
      latestVersionTag: string;
      isOutdated: boolean;
    }
  | {
      kind: 'event';
      eventId: string;
      eventName: LocalizedText;
      revision: number;
      endsAt: number;
      purgeAt: number;
      effectiveStatus: RulesetEffectiveStatus;
    };

// ---------------------------------------------------------------------------
// GitHub App sync
// ---------------------------------------------------------------------------

export type GitHubTrigger = 'push' | 'release';
export type GitHubRunStatus =
  | 'queued'
  | 'running'
  | 'published'
  | 'unchanged'
  | 'awaiting_approval'
  | 'superseded'
  | 'failed'
  | 'rejected'
  | 'cancelled';
export type GitHubApprovalReason = 'review_acknowledgement' | 'hotfix_conflict';

export interface GitHubSyncRun {
  id: string;
  linkId: string;
  source: 'push' | 'release' | 'manual' | 'recovery';
  status: GitHubRunStatus;
  eventSha: string | null;
  commitSha: string | null;
  releaseTag: string | null;
  commitMessage: string | null;
  attempts: number;
  errorCode: string | null;
  errorMessage: string | null;
  versionTag: string | null;
  versionId: string | null;
  approvalReasons: GitHubApprovalReason[];
  requestedByUserId: string | null;
  decidedByUserId: string | null;
  decidedAt: number | null;
  supersededByRunId: string | null;
  createdAt: number;
  updatedAt: number;
  finishedAt: number | null;
}

export interface GitHubSyncRunDetail extends GitHubSyncRun {
  diagnostics: ValidationDiagnostic[];
  review: PublicationReview | null;
  diff: RulesetDiff | null;
}

export interface GitHubLink {
  id: string;
  rulesetSlug: string;
  installationId: number;
  repositoryId: number;
  repositoryFullName: string;
  branch: string;
  directory: string;
  trigger: GitHubTrigger;
  enabled: boolean;
  pausedReason: string | null;
  pausedAt: number | null;
  responsibleUserId: string | null;
  responsibleUsername: string | null;
  linkedGithubLogin: string;
  lastSyncedSha: string | null;
  lastSyncedAt: number | null;
  lastVersionId: string | null;
  lastReleaseTag: string | null;
  lastCheckedAt: number | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  latestRun: GitHubSyncRun | null;
  pendingApprovals: number;
  createdAt: number;
  updatedAt: number;
}

export interface GitHubGrantRepository {
  installationId: number;
  repositoryId: number;
  fullName: string;
  defaultBranch: string;
  private: boolean;
}

export interface GitHubSyncStatus {
  configured: boolean;
  canInstall: boolean;
  canManage: boolean;
  links: GitHubLink[];
  grant: { githubLogin: string; expiresAt: number; repositories: GitHubGrantRepository[] } | null;
}

// ---------------------------------------------------------------------------
// Remote MCP (draft editing over MCP; never publishes)
// ---------------------------------------------------------------------------

export type McpAccess = 'read' | 'edit';

export interface McpTokenItem {
  id: string;
  name: string;
  rulesetSlug: string;
  access: McpAccess;
  /** `token`: created on this page. `oauth`: a connection approved for an app such as claude.ai. */
  kind: 'token' | 'oauth';
  /** The first characters of the token, to tell tokens apart; `null` for OAuth connections. */
  tokenPrefix: string | null;
  userId: string;
  username: string | null;
  createdAt: number;
  expiresAt: number;
  lastUsedAt: number | null;
  revokedAt: number | null;
}

export interface McpTokenListResponse {
  /** Where agents connect, such as `https://example.com/api/mcp`. */
  endpoint: string;
  /** Apps can connect with OAuth: only the endpoint URL is needed. */
  oauth: boolean;
  canManage: boolean;
  tokens: McpTokenItem[];
}

/** What the OAuth consent page shows about a pending Remote MCP authorization. */
export interface OAuthRequestDetails {
  client: {
    id: string;
    name: string;
    uri: string | null;
    /** The domain that published the client's metadata document; `null` for self-registered clients. */
    verifiedDomain: string | null;
  };
  redirect: { uri: string; host: string; loopback: boolean };
  scopes: McpAccess[];
  resource: string;
  maxDays: number;
  suspended: boolean;
  organizations: Array<{
    slug: string;
    name: string;
    role: OrgRole;
    suspended: boolean;
    rulesetSlugs: string[];
  }>;
}

export interface CreatedMcpToken {
  token: string;
  endpoint: string;
  mcpToken: McpTokenItem;
}

export interface RulesetDraftStatus {
  rulesetSlug: string;
  revision: number;
  fileCount: number;
  createdAt: number;
  updatedAt: number;
  updatedVia: 'create' | 'mcp' | 'reset';
  updatedBy: string | null;
  baseVersionTag: string | null;
  liveVersionTag: string | null;
  /** Another version became live after the draft started from its base. */
  behindLive: boolean;
  /** Whether publishing the draft would change anything. */
  hasChanges: boolean;
  ok: boolean;
  errorCount: number;
  warningCount: number;
  diagnostics: ValidationDiagnostic[];
  review: { newlyAllowedCount: number; relaxedComboCount: number; relaxedLimitCount: number } | null;
}
