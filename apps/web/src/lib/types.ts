import type { LocalizedText } from '@rbd/catalog';
import type {
  CompiledRuleset,
  HotfixOverlay,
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

export interface OrgRequestItem {
  id: string;
  proposedSlug: string;
  proposedName: string;
  description: string;
  contactUrl: string;
  applicantNotes: string;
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
  };
  reviewerUsername: string | null;
}

export interface AuthMeResponse {
  authenticated: boolean;
  user: AuthUser | null;
  memberships: OrgMembership[];
  pendingRequests: OrgRequestItem[];
  devAuthEnabled: boolean;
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

export interface OrgApiKeyItem {
  id: string;
  name: string;
  keyPrefix: string;
  rulesetSlug: string | null;
  expiresAt: number;
  minIntervalSeconds: number;
  lastUsedAt: number | null;
  createdAt: number;
}

export interface OrgDetailsResponse {
  org: PublicOrgSummary;
  role: OrgRole;
  members: OrgMemberItem[];
  rulesets: RulesetSummaryItem[];
  invites?: OrgInviteItem[];
  apiKeys?: OrgApiKeyItem[];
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
}

export interface PublishBundleResponse {
  ok: true;
  version: OrgVersionItem;
  diagnostics: ValidationDiagnostic[];
  diff: RulesetDiff | null;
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
  activeApiKeyCount: number;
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
  ruleset: CompiledRuleset | null;
  diagnostics: ValidationDiagnostic[];
  diff: RulesetDiff | null;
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
