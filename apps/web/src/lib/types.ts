import type { LocalizedText } from '@rbd/catalog';
import type {
  BuildLoadout,
  BuildViolation,
  CompiledRuleset,
  HotfixKillerState,
  HotfixLogEntry,
  HotfixOverlay,
  HotfixRulingState,
  NormalOverview,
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
  | 'personal_project'
  | 'temporary_event'
  | 'org_application'
  | 'org_owner'
  | 'org_manager'
  | 'org_collaborator'
  | 'personal_watchlist'
  | 'watchlist_member';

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
  personalProject: Eligibility;
  /** The same with MFA, for everything that uses GitHub. */
  personalGithub: Eligibility;
  temporaryEvent: Eligibility;
  orgApplication: Eligibility;
  orgOwner: Eligibility;
  orgManager: Eligibility;
  orgCollaborator: Eligibility;
  orgCollaboratorPublishing: Eligibility;
  /** Joining one project by invite, and editing its files. */
  projectCollaborator: Eligibility;
  /** Owning a personal watchlist. */
  personalWatchlist: Eligibility;
  /** Joining somebody's personal watchlist, and editing its builds. */
  watchlistMember: Eligibility;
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
  /** To quote when saving. Only for those who manage the ruleset. */
  settingsVersion?: string;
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
  hasHotfix: boolean;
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
  groups: number;
  changedKillers: number;
}

export interface PreviewBundleResponse {
  ok: boolean;
  diagnostics: ValidationDiagnostic[];
  summary: PreviewBundleSummary | null;
  diff: RulesetDiff | null;
  /** Compared with the live version, hotfix included. `null` when the bundle does not compile. */
  review: PublicationReview | null;
  /** The live hotfix, which stays in force on the new version. */
  hotfix: HotfixOverlay | null;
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
  targetType: 'ephemeral_ruleset' | 'ruleset' | 'organization' | 'build_gallery';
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
  /** Of a reported gallery that still exists. Visitors never learn who owns it. */
  gallery: {
    moderationStatus: GalleryModerationStatus;
    owner: { kind: 'user'; id: string; name: string } | { kind: 'org'; slug: string };
  } | null;
}

export type GalleryModerationStatus = 'active' | 'hidden';

export interface SandboxStateResponse {
  ok: boolean;
  workspaceDir?: string;
  files: string[];
  /** File contents by path. */
  rawFiles?: Record<string, string>;
  ruleset: CompiledRuleset | null;
  /** Of the newest files, also when `ruleset` is the last valid version. */
  diagnostics: ValidationDiagnostic[];
  /** Of the last valid version. */
  lastGoodDiagnostics?: ValidationDiagnostic[];
  /** What `diff` and `review` compare with, without the reasons behind its rulings. */
  baseline?: CompiledRuleset | null;
  /** ISO 8601. */
  baselineAt?: string;
  /** Somebody set the baseline; otherwise it is what the server read first. */
  baselineChosen?: boolean;
  revision?: number;
  diff: RulesetDiff | null;
  /** What publishing over the baseline would newly allow or prohibit. */
  review?: PublicationReview | null;
  updatedAt?: number | string;
  snapshotAt?: number | string | null;
}

export interface EphemeralEventLimits {
  maxActivePerUser: number;
  maxDurationDays: number;
  defaultDurationDays: number;
  graceDays: number;
  maxBytes: number;
  /** The shortest time between two formal updates; hotfixes do not wait. */
  updateIntervalMs: number;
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
  /** When temporary rulings were last changed, while any is in force. */
  hotfixAt: number | null;
  /** To quote when saving settings. Only for the event's owner and platform admins. */
  settingsVersion?: string;
  /** The project that publishes the event. Only for the event's owner and platform admins. */
  projectId?: string | null;
  projectRevision?: number | null;
  hotfix?: HotfixOverlay | null;
  lastFormalUpdateAt?: number | null;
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
// Projects
// ---------------------------------------------------------------------------

export type ProjectManagement = 'rbd' | 'github';
/** Who did something to a temporary ruling, and when. `by` is `null` for a deleted account. */
export interface HotfixAct {
  at: number;
  by: { username: string; displayName: string | null } | null;
}

export interface HotfixOrigin {
  /** `null` when it was applied before changes were recorded. */
  applied: HotfixAct | null;
  reasonEdited: HotfixAct | null;
}

/** The temporary rulings of a ruleset or event, for the people who manage it. */
export interface HotfixManagement {
  /** For an organization's ruleset: the live version. */
  versionId?: string;
  versionTag?: string;
  /** For an event. */
  revision?: number;
  rulings: (HotfixRulingState & HotfixOrigin)[];
  disabledKillers: (HotfixKillerState & HotfixOrigin)[];
  /** The replacement notes for the whole ruleset, with their reason. */
  notes: ({ text: LocalizedText; reason?: string } & HotfixOrigin) | null;
  /** What the files alone say. What is not listed is allowed everywhere. */
  normal: NormalOverview;
  legacy: boolean;
  /** Newest first. */
  history: (HotfixAct & { versionLabel: string | null; changes: HotfixLogEntry[] })[];
}
export type SnapshotName = 'source' | 'good' | 'previous_good' | 'baseline';
export type CompareBase = 'previous_good' | 'baseline' | 'published';
/** Any version of the project's history: a UUID, which none of the names looks like. */
export type SnapshotId = `${string}-${string}-${string}-${string}-${string}`;
export type SnapshotRef = SnapshotName | SnapshotId;
export type CompareRef = CompareBase | SnapshotId;

export type ProjectOwner =
  /** `suspended` is told to invited editors only: the owner's account is, and the project is read-only for them. */
  | { kind: 'personal'; suspended?: boolean }
  | { kind: 'org'; orgSlug: string; orgName: string; role: OrgRole; suspended: boolean };

export interface ProjectSummary {
  id: string;
  slug: string;
  name: string;
  owner: ProjectOwner;
  /** Invited to edit this one project only: `role` of an organization's project is then `editor`. */
  isGuest: boolean;
  management: ProjectManagement;
  /** Changes with every switch of the management; sent back to prove what was seen. */
  managementEpoch: number;
  revision: number;
  sourceValid: boolean;
  maxBytes: number;
  /** Personal projects only: they become inactive, then are deleted, when nobody uses them. */
  inactivity: { inactive: boolean; inactiveAt: number; deletedAt: number } | null;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectSnapshot {
  id: string;
  revision: number;
  valid: boolean;
  errorCount: number;
  warningCount: number;
  fileCount: number;
  diagnostics: ValidationDiagnostic[];
  via: 'create' | 'upload' | 'mcp' | 'github' | 'restore' | 'copy' | 'baseline' | 'publish';
  /** The commit, version, event or published ruleset the files came from, if any; `web_edit` for an edit on the website. */
  label: string | null;
  createdAt: number;
}

/** A version in the project's history. */
export interface HistorySnapshot extends Omit<ProjectSnapshot, 'id' | 'diagnostics'> {
  id: SnapshotId;
  /** `null` for syncs from GitHub and deleted accounts. */
  createdBy: { username: string; displayName: string | null } | null;
}

export interface ProjectHistoryResponse {
  /** How many versions are kept. */
  limit: number;
  /** Newest first, without versions that have errors. */
  snapshots: HistorySnapshot[];
}

export interface ProjectEvent extends EphemeralEventItem {
  nextUpdateAt: number | null;
  hasUnpublishedChanges: boolean;
  /** `null`: not compared. */
  onlyFilesChanged: boolean | null;
}

/** An event that players can open now. Invited editors get no more than this about the owner's events. */
export type LiveProjectEvent = Pick<ProjectEvent, 'id' | 'name' | 'endsAt' | 'hasUnpublishedChanges' | 'onlyFilesChanged'>;

export interface ProjectDetail extends ProjectSummary {
  source: ProjectSnapshot | null;
  good: ProjectSnapshot | null;
  previousGood: ProjectSnapshot | null;
  baseline: ProjectSnapshot | null;
  /** Why the newest repository state could not be read, while GitHub manages the project. */
  sourceErrorCode: string | null;
  share: { createdAt: number; expiresAt: number } | null;
  published: {
    version: OrgVersionItem;
    hasUnpublishedChanges: boolean;
    /** The unpublished changes make no difference to the rules or to what players see. `null`: not compared. */
    onlyFilesChanged: boolean | null;
    behindLive: boolean;
  } | null;
  /** Empty for invited editors, who do not manage them. */
  events: ProjectEvent[];
  liveEvents: LiveProjectEvent[];
}

export interface ProjectInvite {
  id: string;
  expiresAt: number;
  maxUses: number;
  useCount: number;
  createdAt: number;
}

export interface ProjectMember extends WatchPerson {
  joinedAt: number;
}

export interface ProjectMembersResponse {
  canManage: boolean;
  /** Invited editors that a project can have. */
  limit: number;
  members: ProjectMember[];
  /** Empty for those who do not manage the project. */
  invites: ProjectInvite[];
}

/** What an invite link shows before the person joins. */
export interface ProjectInvitePreview {
  project: { name: string };
  org?: { name: string };
  invitedBy: WatchPerson | null;
  expiresAt: number;
}

export interface OrgBaseRuleset {
  slug: string;
  name: LocalizedText;
  latestVersionTag: string | null;
  hasHotfix: boolean;
  /** Whether a new project can start from it. */
  usableAsBase: boolean;
}

/** Whether the person may start projects from a GitHub repository for this owner. */
export interface GitHubCreation {
  canConnectGitHub: boolean;
  /** Why not, as the server would refuse it. */
  gitHubBlocker: {
    error: string;
    message: string;
    eligibility?: Eligibility;
    representative?: OrgRepresentativeStatus;
  } | null;
}

export interface ProjectListResponse {
  github: { configured: boolean; canInstall: boolean };
  personal: GitHubCreation & { limit: number; maxBytes: number; projects: ProjectSummary[] };
  /** Projects of others that the person was invited to edit. */
  shared: ProjectSummary[];
  organizations: Array<GitHubCreation & {
    slug: string;
    name: string;
    role: OrgRole;
    suspended: boolean;
    unpublishedLimit: number;
    unpublishedCount: number;
    maxBytes: number;
    projects: Array<ProjectSummary & { isPublished: boolean }>;
    /** Everything published, unlisted rulesets and those without a project included. */
    rulesets: OrgBaseRuleset[];
  }>;
}

export interface ProjectPreviewResponse {
  snapshot: ProjectSnapshot;
  isLatest: boolean;
  /** What players would see. */
  projection: PublicRulesetProjection;
  /** Everything, hidden groups and reasons included. For the project's own people only. */
  ruleset: CompiledRuleset;
  /** Of the displayed version, warnings included. */
  diagnostics: ValidationDiagnostic[];
  /** The newest files, when another version is displayed. */
  sourceSnapshot: ProjectSnapshot | null;
  sourceDiagnostics: ValidationDiagnostic[];
  availableCompareBases: CompareBase[];
}

export interface SharedPreviewResponse {
  preview: true;
  expiresAt: number;
  updatedAt: number;
  projection: PublicRulesetProjection;
}

export interface ProjectComparison {
  snapshot: ProjectSnapshot;
  /** The version of the project compared with, if it is one. */
  base?: Omit<ProjectSnapshot, 'diagnostics'> | null;
  diff: RulesetDiff;
  review: PublicationReview;
  /** The reference itself, without the reasons behind its rulings. */
  before: CompiledRuleset;
}

export type PublishTarget =
  | { kind: 'ruleset' }
  | { kind: 'new_event' }
  | { kind: 'event'; eventId: string };

/** What was compared. Publishing sends the pinned ids back, so that nothing unseen goes live. */
export interface ProjectReview {
  snapshotId: string;
  revision: number;
  expectedVersionId?: string | null;
  expectedRevision?: number | null;
  liveVersionTag?: string | null;
  suggestedVersionTag?: string | null;
  nextUpdateAt?: number | null;
  /** The live hotfix, which stays in force on the new version. */
  hotfix: HotfixOverlay | null;
  diagnostics: ValidationDiagnostic[];
  diff: RulesetDiff | null;
  review: PublicationReview;
  /** What the files allow, for the settings of a new event. */
  visibility?: VisibilityPolicy;
}

// ---------------------------------------------------------------------------
// GitHub App sync
// ---------------------------------------------------------------------------

export type GitHubSyncMode = 'push' | 'manual';
export type GitHubPublishMode = 'manual' | 'push' | 'release';
/** `draft` updates the project; `release` publishes a pinned release without touching the draft. */
export type GitHubRunPurpose = 'draft' | 'release';
export type GitHubRunStatus =
  | 'queued'
  | 'running'
  | 'drafted'
  | 'published'
  | 'unchanged'
  | 'awaiting_approval'
  | 'superseded'
  | 'failed'
  | 'rejected'
  | 'cancelled';
/** `hotfix_conflict` is only found on older runs. */
export type GitHubApprovalReason = 'review_acknowledgement' | 'hotfix_conflict';

export interface GitHubSyncRun {
  id: string;
  linkId: string;
  purpose: GitHubRunPurpose;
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
  projectId: string;
  installationId: number;
  repositoryId: number;
  repositoryFullName: string;
  branch: string;
  directory: string;
  syncMode: GitHubSyncMode;
  publishMode: GitHubPublishMode;
  enabled: boolean;
  /** To quote when saving modes or resuming. */
  settingsVersion: string;
  pausedReason: string | null;
  pausedAt: number | null;
  responsibleUserId: string | null;
  responsibleUsername: string | null;
  linkedGithubLogin: string;
  lastSyncedSha: string | null;
  lastSyncedAt: number | null;
  /** Why the newest repository state is unusable; manual publication waits until it is fixed. */
  sourceErrorCode: string | null;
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

/** What the person can reach on GitHub, for one project or for creating projects. */
export interface GitHubAccess {
  configured: boolean;
  canInstall: boolean;
  canManage: boolean;
  grant: { githubLogin: string; expiresAt: number; repositories: GitHubGrantRepository[] } | null;
}

export interface GitHubSyncStatus extends GitHubAccess {
  /** Organizations may publish pushes or releases automatically; personal projects never do. */
  canAutoPublish: boolean;
  link: GitHubLink | null;
}

/** A checked repository state. Nothing changes until it is confirmed. */
export interface GitHubAutoPublish {
  linkId: string;
  publishMode: Exclude<GitHubPublishMode, 'manual'>;
}

export type AutoPublishDecision = 'continue' | 'manual';

/** What the person confirmed about a new source. */
export interface GitHubSourceConfirmation {
  candidateId: string;
  syncMode: GitHubSyncMode;
  publishMode: GitHubPublishMode;
  autoPublish?: GitHubAutoPublish & { decision: AutoPublishDecision };
}

export interface GitHubCandidateResponse {
  candidate: {
    id: string;
    repositoryFullName: string;
    branch: string;
    directory: string;
    commitSha: string;
    fileCount: number;
    expiresAt: number;
  };
  /** Confirming ends the preview link and every MCP connection of the project. */
  endsAccess: boolean;
  /** The replaced link publishes automatically: confirming needs a separate decision about it. */
  autoPublish: GitHubAutoPublish | null;
  replacesUnusableDraft: boolean;
  diagnostics: ValidationDiagnostic[];
  diff: RulesetDiff | null;
  review: PublicationReview;
}

// ---------------------------------------------------------------------------
// Remote MCP (project editing over MCP; never publishes)
// ---------------------------------------------------------------------------

export type McpAccess = 'read' | 'edit';

export interface McpTokenItem {
  id: string;
  name: string;
  projectId: string;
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
  projects: Array<Pick<ProjectSummary, 'id' | 'slug' | 'name' | 'management' | 'owner' | 'isGuest'>>;
}

export interface CreatedMcpToken {
  token: string;
  endpoint: string;
  mcpToken: McpTokenItem;
}

// ---------------------------------------------------------------------------
// Build Watch
// ---------------------------------------------------------------------------

export type WatchTargetType = 'ruleset' | 'ephemeral_ruleset';
export type WatchNotifyMode = 'regression' | 'all_changes' | 'ruleset_updates';
/** `owner` of a personal watchlist, `manager` as an organization's owner or admin, or `editor`. */
export type WatchRole = 'owner' | 'manager' | 'editor';
export type WatchBuildStatus = 'unchecked' | 'valid' | 'invalid';
export type WatchTargetUnavailableReason =
  | 'target_deleted'
  | 'target_hidden'
  | 'target_archived'
  | 'target_ended'
  | 'org_suspended'
  | 'not_published';

/** What a new watchlist checks its builds against. It cannot be changed later. */
export type WatchTargetInput =
  | { type: 'ruleset'; orgSlug: string; rulesetSlug: string }
  | { type: 'ephemeral_ruleset'; id: string };

export interface WatchLimits {
  watchlists: number;
  builds: number;
  /** Of all personal watchlists together. */
  totalBuilds: number | null;
  webhooks: number;
  members: number | null;
  /** People who joined by an invite link. An organization's own members need no such seat. */
  editors: number;
  tokens: number;
}

interface WatchlistBase {
  id: string;
  name: string;
  kind: 'personal' | 'org';
  role: WatchRole;
  canManage: boolean;
  /** Invited as an editor of this one list, without belonging to the organization that owns it. */
  isGuest: boolean;
  org: { id: string; slug: string; name: string; isSuspended: boolean } | null;
  notifyMode: WatchNotifyMode;
  notifyOnTeamFix: boolean;
  status: 'active' | 'target_unavailable';
  statusReason: WatchTargetUnavailableReason | null;
  lastEvaluatedAt: number | null;
  totalBuilds: number;
  invalidBuilds: number;
  createdAt: number;
  updatedAt: number;
}

export interface WatchlistSummary extends WatchlistBase {
  /** What adding a build to this list means for its gallery. Null without one. */
  gallery: {
    autoPublish: AutoPublishStatus;
    pauseReason: AutoPublishPause | null;
    showPlayerNames: boolean;
    /** Whether what this person saves is published. Not for editors. */
    canAutoPublish: boolean;
  } | null;
  target: {
    type: WatchTargetType;
    /** `null` once the target is deleted. */
    id: string | null;
    /** `null` while a moderator hides the target. */
    name: LocalizedText | null;
    /** `/rules/<org>/<ruleset>` or `/e/<event>`; `null` while it cannot be opened. */
    path: string | null;
    checkedVersionLabel: string | null;
  };
}

export interface WatchlistListResponse {
  watchlists: WatchlistSummary[];
  limits: { personal: WatchLimits; org: WatchLimits };
}

export interface WatchPerson {
  id: string;
  username: string;
  displayName: string | null;
  avatarUrl: string | null;
}

/** `null` when the account was deleted. */
export type WatchActor = { kind: 'user'; user: WatchPerson } | { kind: 'token'; name: string } | null;

export interface WatchBuild {
  id: string;
  title: string;
  build: BuildLoadout;
  /** Set by the Sync API, which then manages the build. */
  externalId: string | null;
  externalUrl: string | null;
  note: string | null;
  revision: number;
  status: WatchBuildStatus;
  violationCount: number;
  /** Without provenance, and with names in English. */
  violations: BuildViolation[];
  checkedVersionKey: string | null;
  checkedAt: number | null;
  updatedBy: WatchActor;
  createdAt: number;
  updatedAt: number;
}

export interface WatchBuildInput {
  title: string;
  build: BuildLoadout;
}

export interface WatchMember extends WatchPerson {
  role: WatchRole;
  /** An editor of this one list of an organization, from outside of it. */
  isGuest: boolean;
  joinedAt: number;
}

export type WatchWebhookKind = 'discord' | 'generic';

export interface WatchWebhook {
  id: string;
  kind: WatchWebhookKind;
  label: string;
  maskedUrl: string;
  enabled: boolean;
  pausedAt: number | null;
  pausedReason: string | null;
  consecutiveFailures: number;
  lastDeliveredAt: number | null;
  lastStatusCode: number | null;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface WatchDelivery {
  id: string;
  webhookId: string | null;
  eventType: 'build_regression' | 'build_resolved' | 'ruleset_updated' | 'team_fix' | 'gallery_sheets_removed' | 'test';
  versionKey: string | null;
  status: 'sent' | 'failed';
  httpStatus: number | null;
  error: string | null;
  createdAt: number;
}

export type WatchTokenAccess = 'read' | 'sync';

export interface WatchToken {
  id: string;
  name: string;
  access: WatchTokenAccess;
  tokenPrefix: string;
  createdByUserId: string;
  expiresAt: number;
  lastUsedAt: number | null;
  createdAt: number;
}

export interface WatchInvite {
  id: string;
  expiresAt: number;
  maxUses: number;
  useCount: number;
  createdAt: number;
}

/** What an invite link shows before the person joins. */
export interface WatchInvitePreview {
  watchlist: { name: string };
  /** For an organization's watchlist only. */
  org?: { name: string };
  /** Null once the account that made the invite is gone. */
  invitedBy: WatchPerson | null;
  expiresAt: number;
}

export interface WatchlistDetails {
  watchlist: WatchlistBase & {
    validBuilds: number;
    uncheckedBuilds: number;
    /** Of the organization that owns the list. Null for personal lists, and for those who only edit. */
    representativeStatus: OrgRepresentativeStatus['status'] | null;
  };
  target: {
    type: WatchTargetType;
    id: string | null;
    available: boolean;
    reason: WatchTargetUnavailableReason | null;
    name: LocalizedText | null;
    path: string | null;
    versionKey: string | null;
    versionLabel: string | null;
    checkedVersionKey: string | null;
    checkedVersionLabel: string | null;
    /** The rules are open to people with the link only. */
    isUnlisted: boolean;
  };
  /** Null until somebody publishes it. Withdrawing it keeps its address and sheets. */
  gallery: WatchGallery | null;
  limits: WatchLimits;
  builds: WatchBuild[];
  /** A guest gets only the invited editors, and neither webhooks nor deliveries. */
  members: WatchMember[];
  webhooks: WatchWebhook[];
  deliveries: WatchDelivery[];
  /** Empty for editors, as are the invites. */
  tokens: WatchToken[];
  invites: WatchInvite[];
}

export interface WatchHistoryEntry {
  id: string;
  revision: number;
  action: 'created' | 'updated' | 'deleted';
  title: string;
  build: BuildLoadout;
  actor: WatchActor;
  createdAt: number;
}

export interface CreatedWatchToken {
  token: string;
  /** Such as `https://example.com/api/watch/v1/lists/<id>`. */
  endpoint: string;
  apiToken: WatchToken;
}

// ---------------------------------------------------------------------------
// Build Gallery
// ---------------------------------------------------------------------------

/** What visitors see of a sheet that breaks the current rules. */
export type GalleryViolationDisplay = 'warn' | 'collapse' | 'hide';

/** How far the publisher's name can be trusted. An organization has been reviewed, a person has not. */
export type GalleryPublisherType = 'anonymous' | 'unverified' | 'organization';

/** What the publisher chose to show. Everything about themselves is optional. */
export interface GallerySettings {
  /** A person's choice, or the registered name of the organization. */
  teamName: string | null;
  /** No longer supported. */
  logo: null;
  /** This and the links are for organizations only, as are the descriptions of sheets. */
  introduction: string | null;
  websiteUrl: string | null;
  discordUrl: string | null;
  showPlayerNames: boolean;
  showDates: boolean;
  violationDisplay: GalleryViolationDisplay;
}

/** Why a gallery that publishes by itself does not do so now. */
export type AutoPublishPause = 'hidden' | 'withdrawn' | 'target_unavailable' | 'representative' | 'enabler_lost';
export type AutoPublishStatus = 'active' | 'paused' | 'off';
/** Why something was saved without being published. `guest`: a manager has to do that. */
export type AutoPublishSkip = AutoPublishPause | 'off' | 'guest' | 'opted_out';

export interface GalleryAddResult {
  added: number;
  skipped: number;
  reason?: AutoPublishSkip;
}

export interface GalleryEditResult {
  /** `unchanged`: visitors see the same as before. `none`: the build is not in the gallery. */
  outcome: 'updated' | 'unchanged' | 'none' | 'skipped';
  reason?: AutoPublishSkip;
}

/** The published copy of a watched build. It changes when somebody publishes again, or by auto-publish. */
export interface WatchGallerySheet {
  buildId: string;
  title: string;
  description: string | null;
  build: BuildLoadout;
  /** Of the watched build that was copied. */
  revision: number;
  status: Exclude<WatchBuildStatus, 'unchecked'>;
  violationCount: number;
  violations: BuildViolation[];
  checkedVersionKey: string;
  updatedAt: number;
}

/** The gallery as the people of its watchlist see it. */
export interface WatchGallery {
  id: string;
  path: string;
  /** Counts every change, also by auto-publish. */
  revision: number;
  /** Counts what people decide: publications, withdrawals and moderation. */
  epoch: number;
  autoPublish: { enabled: boolean; status: AutoPublishStatus; pauseReason: AutoPublishPause | null };
  /** Whether what this person saves is published by it. */
  canAutoPublish: boolean;
  isPublished: boolean;
  /** Sheets that left it since the last publication, because their builds were deleted. */
  endedSheets: number;
  isHiddenByModerator: boolean;
  moderationReason: string | null;
  settings: GallerySettings;
  publisherType: GalleryPublisherType;
  /** Still stored from before it was ruled out, but shown to nobody. The next publication removes it. */
  withheld: Array<'teamName' | 'logo' | 'introduction' | 'websiteUrl' | 'discordUrl' | 'description'>;
  publishedAt: number;
  updatedAt: number;
  sheets: WatchGallerySheet[];
}

/** The whole gallery as it should be: sheets that are not named are withdrawn. */
export interface GalleryContent {
  settings: GallerySettings;
  sheets: Array<{ buildId: string; revision: number; description: string | null }>;
}

export interface PublicGallerySheet {
  id: string;
  title: string;
  description: string | null;
  build: BuildLoadout;
  /** `checking` while the result is of an earlier version of the rules. */
  status: 'valid' | 'invalid' | 'checking';
  violationCount: number;
  violations: BuildViolation[];
  dates: { publishedAt: number; updatedAt: number; checkedAt: number } | null;
}

/** All that visitors get. */
export interface PublicGallery {
  gallery: {
    /** Null in the preview of a gallery that was never published. */
    id: string | null;
    teamName: string | null;
    publisherType: GalleryPublisherType;
    logo: null;
    introduction: string | null;
    websiteUrl: string | null;
    discordUrl: string | null;
    collapseViolations: boolean;
    updatedAt: number | null;
  };
  ruleset: { name: LocalizedText; orgName: string; path: string; versionLabel: string };
  sheets: PublicGallerySheet[];
}

export type GalleryKind = 'killer' | 'survivor';

/** Names a sheet in a list of changes. */
export interface GallerySheetRef {
  /** As in the preview, which lacks sheets that are hidden now. */
  id: string;
  title: string;
  kind: GalleryKind;
  /** Who is played or faced. Null for common rules only. */
  killer: string | null;
}

type GallerySheetContent = Pick<PublicGallerySheet, 'title' | 'description' | 'build'>;

/** What a publication changes for visitors. Without a public gallery, there is nothing to compare with. */
export interface GalleryChanges {
  /** `republish` opens a gallery that was withdrawn. */
  mode: 'first' | 'republish' | 'update';
  added: GallerySheetRef[];
  updated: Array<GallerySheetRef & { before: GallerySheetContent; after: GallerySheetContent }>;
  removed: GallerySheetRef[];
  unchangedCount: number;
  settings: Array<{
    field: Exclude<keyof GallerySettings, 'logo'>;
    before: string | boolean | null;
    after: string | boolean | null;
    /** Only where `showPlayerNames` is turned on: the names that become public. */
    playerNames?: string[];
  }>;
  /** The ruleset is unlisted, which the gallery has not revealed yet. */
  newlyUnlisted: boolean;
}

/** The answer to a preview. Nothing is stored. */
export interface GalleryPreview {
  preview: PublicGallery;
  hiddenSheets: number;
  changes: GalleryChanges;
}
