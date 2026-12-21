import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { getCatalog, resolveEntityName, resolveLocalizedText, searchCatalog, type EntityCategory } from '@rbd/catalog';
import {
  type BalancingFileMap,
  type HotfixOverlay,
  importLegacyBbdJson,
  packBundleZip,
  unpackBundleZip,
  type ValidationDiagnostic,
  type VisibilityPolicy,
} from '@rbd/core';
import {
  AlertTriangle,
  Archive,
  Building2,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Eye,
  FileJson,
  Flame,
  KeyRound,
  Link2,
  Loader2,
  LogOut,
  Plus,
  Send,
  Sparkles,
  Trash2,
  Upload,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { ChangelogEditor } from '../components/ChangelogEditor';
import {
  DiscordEligibilityPanel,
  EligibilityReasons,
  GuildVerificationPicker,
  useDiscordRedirectNotice,
} from '../components/DiscordEligibilityPanel';
import { MemberRoleControls, MethodChooser, OrgRepresentativePanel } from '../components/OrgGovernance';
import { OrganizerGuide } from '../components/OrganizerGuide';
import { RulesetDiffView } from '../components/RulesetDiffView';
import { PublicationReviewPanel, useReviewAcknowledgement } from '../components/PublicationReview';
import { SearchInput } from '../components/SearchInput';
import { TemporaryEventsPanel } from '../components/TemporaryEventsPanel';
import { useI18n } from '../i18n';
import {
  acceptInvite,
  ApiClientError,
  applyHotfix,
  createApiKey,
  createInvite,
  devLogin,
  getMyOrgRequests,
  getOrgDetails,
  listRulesetVersions,
  orgDumpUrl,
  previewBundle,
  publishBundle,
  reviewToAcknowledge,
  removeOrgMember,
  revokeApiKey,
  revokeInvite,
  seedDevSample,
  submitOrgRequest,
  updateRulesetSettings,
} from '../lib/api';
import { downloadBlob } from '../lib/buildState';
import { buildChangelogPayload } from '../lib/changelog';
import { useApp } from '../lib/context';
import { useErrorMessage } from '../lib/eligibility';
import type {
  OrgDetailsResponse,
  OrgRequestItem,
  OrgVersionItem,
  PreviewBundleResponse,
  RulesetLifecycleMode,
} from '../lib/types';

function toDateTimeLocalValue(timestamp: number | null | undefined): string {
  if (!timestamp) return '';
  const d = new Date(timestamp);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromDateTimeLocalValue(value: string): number | null {
  if (!value.trim()) return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

type OrgTab = 'publish' | 'hotfix' | 'visibility' | 'collaborators' | 'apikeys';

type HotfixField =
  | 'disabledKillers'
  | 'bannedSurvivorPerks'
  | 'bannedKillerPerks'
  | 'bannedItems'
  | 'bannedAddons'
  | 'bannedOfferings'
  | 'bannedMaps';

const HOTFIX_FIELD_META: Record<
  HotfixField,
  { label: string; category: EntityCategory | EntityCategory[]; role?: 'killer' | 'survivor' }
> = {
  disabledKillers: { label: 'Disable Killers', category: 'killer', role: 'killer' },
  bannedSurvivorPerks: { label: 'Ban Survivor Perks', category: 'perk', role: 'survivor' },
  bannedKillerPerks: { label: 'Ban Killer Perks', category: 'perk', role: 'killer' },
  bannedItems: { label: 'Ban Survivor Items', category: 'item', role: 'survivor' },
  bannedAddons: { label: 'Ban Add-ons', category: ['item_addon', 'power_addon'] },
  bannedOfferings: { label: 'Ban Offerings', category: 'offering' },
  bannedMaps: { label: 'Ban Maps', category: 'map' },
};

export function OrganizerPage(): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale, auth, refreshAuth, signOut, refreshPublicRulesets, refreshHumanStatus, showToast } =
    useApp();
  const catalog = getCatalog();
  const errorMessage = useErrorMessage();
  useDiscordRedirectNotice();

  // Read optional ?invite=... from URL
  const initialInvite = useMemo(() => {
    if (typeof window === 'undefined') return '';
    return new URLSearchParams(window.location.search).get('invite') ?? '';
  }, []);

  const [inviteTokenInput, setInviteTokenInput] = useState(initialInvite);
  const [acceptingInvite, setAcceptingInvite] = useState(false);

  // Selected view: '__events__', an orgSlug, or '__register__'
  const [selectedView, setSelectedView] = useState<string>('__events__');
  const [orgDetails, setOrgDetails] = useState<OrgDetailsResponse | null>(null);
  const [orgLoading, setOrgLoading] = useState(false);
  const [orgTab, setOrgTab] = useState<OrgTab>('publish');

  // My org requests
  const [myRequests, setMyRequests] = useState<OrgRequestItem[]>([]);
  const [reqForm, setReqForm] = useState({
    proposedSlug: '',
    proposedName: '',
    contactUrl: '',
    description: '',
    activityEvidence: '',
    representativeMethod: 'discord_guild' as 'discord_guild' | 'manual',
    verificationId: '',
    manualEvidence: '',
    applicantNotes: '',
  });
  const [submittingReq, setSubmittingReq] = useState(false);

  // Publish state
  const [pubRulesetSlug, setPubRulesetSlug] = useState('season-1');
  const [pubVersionTag, setPubVersionTag] = useState('');
  const [pubChangelog, setPubChangelog] = useState<Record<string, string>>({});
  const [stagedFiles, setStagedFiles] = useState<BalancingFileMap | null>(null);
  const [stagedFileName, setStagedFileName] = useState('');
  const [localUnpackError, setLocalUnpackError] = useState<string | null>(null);
  const [previewResult, setPreviewResult] = useState<PreviewBundleResponse | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [publishing, setPublishing] = useState(false);

  // Legacy BBD JSON migration state
  const [bbdConverted, setBbdConverted] = useState<{
    files: BalancingFileMap;
    warnings: string[];
    filename: string;
  } | null>(null);
  const [bbdError, setBbdError] = useState<string | null>(null);

  // Hotfix state
  const [hotfixRulesetSlug, setHotfixRulesetSlug] = useState('');
  const [hotfixField, setHotfixField] = useState<HotfixField>('bannedSurvivorPerks');
  const [hotfixSearch, setHotfixSearch] = useState('');
  const [hotfixReason, setHotfixReason] = useState('');
  const [hotfixVersionTag, setHotfixVersionTag] = useState('');
  const [hotfixSelections, setHotfixSelections] = useState<Record<HotfixField, string[]>>({
    disabledKillers: [],
    bannedSurvivorPerks: [],
    bannedKillerPerks: [],
    bannedItems: [],
    bannedAddons: [],
    bannedOfferings: [],
    bannedMaps: [],
  });
  const [applyingHotfix, setApplyingHotfix] = useState(false);

  // Visibility & Dump state
  const [visRulesetSlug, setVisRulesetSlug] = useState('');
  const [visPolicy, setVisPolicy] = useState<VisibilityPolicy>({
    showGeneralRules: true,
    showTiers: false,
    showTierAssignments: false,
    showKillerOverrides: true,
    allowDataDownload: false,
  });
  const [visListed, setVisListed] = useState(true);
  const [visLifecycleMode, setVisLifecycleMode] = useState<RulesetLifecycleMode>('permanent');
  const [visEndsAtInput, setVisEndsAtInput] = useState('');
  const [visArchived, setVisArchived] = useState(false);
  const [savingVis, setSavingVis] = useState(false);
  const [rulesetVersions, setRulesetVersions] = useState<OrgVersionItem[]>([]);
  const [dumpVersion, setDumpVersion] = useState('');

  // Invites state
  const [invRole, setInvRole] = useState<'editor' | 'admin'>('editor');
  const [invExpiresHours, setInvExpiresHours] = useState(72);
  const [invMaxUses, setInvMaxUses] = useState(1);
  const [createdInviteUrl, setCreatedInviteUrl] = useState('');
  const [creatingInvite, setCreatingInvite] = useState(false);

  // API keys state
  const [keyName, setKeyName] = useState('Claude Code Release Key');
  const [keyRulesetSlug, setKeyRulesetSlug] = useState('');
  const [keyTtlHours, setKeyTtlHours] = useState(1);
  const [keyMinInterval, setKeyMinInterval] = useState(300);
  const [mintedKeyToken, setMintedKeyToken] = useState<{ token: string; rulesetSlug: string } | null>(
    null,
  );
  const [mintingKey, setMintingKey] = useState(false);

  const [devBusy, setDevBusy] = useState(false);

  const loadMyRequests = useCallback(async () => {
    if (!auth.authenticated) return;
    try {
      setMyRequests(await getMyOrgRequests());
    } catch {
      // ignore
    }
  }, [auth.authenticated]);

  const loadOrg = useCallback(
    async (slug: string) => {
      setOrgLoading(true);
      try {
        const data = await getOrgDetails(slug);
        setOrgDetails(data);
        const firstRs = data.rulesets[0];
        if (firstRs) {
          setPubRulesetSlug(firstRs.slug);
          setHotfixRulesetSlug(firstRs.slug);
          setVisRulesetSlug(firstRs.slug);
          setVisPolicy(firstRs.visibility);
          setVisListed(firstRs.isListed);
          setVisLifecycleMode(firstRs.lifecycleMode ?? 'permanent');
          setVisEndsAtInput(toDateTimeLocalValue(firstRs.endsAt));
          setVisArchived(Boolean(firstRs.archivedAt));
        }
      } catch (err) {
        showToast(errorMessage(err, 'Failed to load organization.'), 'error');
      } finally {
        setOrgLoading(false);
      }
    },
    [showToast],
  );

  // Auto-select first org membership when logged in
  useEffect(() => {
    if (!auth.authenticated) {
      setOrgDetails(null);
      return;
    }
    void loadMyRequests();
    if (selectedView === '__register__' && auth.memberships.length > 0) {
      const firstOrg = auth.memberships[0]!.orgSlug;
      setSelectedView(firstOrg);
    }
  }, [auth.authenticated, auth.memberships, loadMyRequests, selectedView]);

  // Fetch org details when selectedView changes to an org slug
  useEffect(() => {
    if (
      auth.authenticated &&
      selectedView &&
      selectedView !== '__register__' &&
      selectedView !== '__events__'
    ) {
      void loadOrg(selectedView);
    }
  }, [auth.authenticated, selectedView, loadOrg]);

  // Sync visibility form & load versions when visRulesetSlug changes
  useEffect(() => {
    if (!orgDetails || !visRulesetSlug) {
      setRulesetVersions([]);
      setDumpVersion('');
      return;
    }
    const rs = orgDetails.rulesets.find((r) => r.slug === visRulesetSlug);
    if (rs) {
      setVisPolicy(rs.visibility);
      setVisListed(rs.isListed);
      setVisLifecycleMode(rs.lifecycleMode ?? 'permanent');
      setVisEndsAtInput(toDateTimeLocalValue(rs.endsAt));
      setVisArchived(Boolean(rs.archivedAt));
    }
    void listRulesetVersions(orgDetails.org.slug, visRulesetSlug)
      .then((versions) => {
        setRulesetVersions(versions);
        setDumpVersion(versions[0]?.versionTag ?? '');
      })
      .catch(() => setRulesetVersions([]));
  }, [orgDetails, visRulesetSlug]);

  const handleDevLogin = async (
    persona: 'organizer' | 'collaborator' | 'applicant' | 'reviewer' | 'admin',
  ) => {
    setDevBusy(true);
    try {
      await devLogin(persona);
      await Promise.all([refreshAuth(), refreshHumanStatus()]);
      await refreshPublicRulesets();
      showToast(`Signed in as dev ${persona}.`, 'success');
    } catch (err) {
      showToast(errorMessage(err, 'Dev login failed.'), 'error');
    } finally {
      setDevBusy(false);
    }
  };

  const handleSeedDev = async () => {
    setDevBusy(true);
    try {
      const res = await seedDevSample();
      await Promise.all([refreshAuth(), refreshHumanStatus()]);
      await refreshPublicRulesets();
      showToast(
        res.seeded
          ? `Seeded ${res.orgSlug}/${res.rulesetSlug}@${res.versionTag}!`
          : `Sample league already exists (${res.orgSlug}).`,
        'success',
      );
    } catch (err) {
      showToast(errorMessage(err, 'Seed failed.'), 'error');
    } finally {
      setDevBusy(false);
    }
  };

  const handleAcceptInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteTokenInput.trim()) return;
    setAcceptingInvite(true);
    try {
      const res = await acceptInvite(inviteTokenInput.trim());
      showToast(`Joined ${res.org.name} as ${res.role}!`, 'success');
      setInviteTokenInput('');
      await refreshAuth();
      setSelectedView(res.org.slug);
    } catch (err) {
      showToast(errorMessage(err, 'Failed to accept invite.'), 'error');
    } finally {
      setAcceptingInvite(false);
    }
  };

  const handleSubmitOrgRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmittingReq(true);
    try {
      const { representativeMethod, verificationId, manualEvidence, ...fields } = reqForm;
      await submitOrgRequest({
        ...fields,
        representative:
          representativeMethod === 'discord_guild'
            ? { method: 'discord_guild', verificationId }
            : { method: 'manual', evidence: manualEvidence.trim() },
      });
      showToast(t('organizer.register.submitted'), 'success');
      setReqForm({
        proposedSlug: '',
        proposedName: '',
        contactUrl: '',
        description: '',
        activityEvidence: '',
        representativeMethod: 'discord_guild',
        verificationId: '',
        manualEvidence: '',
        applicantNotes: '',
      });
      await loadMyRequests();
      await refreshAuth();
    } catch (err) {
      showToast(errorMessage(err, 'Submission failed.'), 'error');
    } finally {
      setSubmittingReq(false);
    }
  };

  const handleZipFileSelect = async (file: File) => {
    setLocalUnpackError(null);
    setPreviewResult(null);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const files = unpackBundleZip(bytes);
      setStagedFiles(files);
      setStagedFileName(file.name);
      showToast(`Unpacked ${Object.keys(files).length} files from ${file.name}.`, 'success');
    } catch (err) {
      setStagedFiles(null);
      setStagedFileName('');
      setLocalUnpackError(errorMessage(err, 'Invalid ZIP bundle.'));
    }
  };

  const handlePreviewBundle = async () => {
    if (!orgDetails || !stagedFiles || !pubRulesetSlug.trim()) return;
    setPreviewing(true);
    const changelogMd = buildChangelogPayload(pubChangelog);
    try {
      const res = await previewBundle(orgDetails.org.slug, pubRulesetSlug.trim(), {
        files: stagedFiles,
        ...(pubVersionTag.trim() ? { versionTag: pubVersionTag.trim() } : {}),
        ...(changelogMd ? { changelogMd } : {}),
      });
      setPreviewResult(res);
      if (res.summary?.versionTag && !pubVersionTag.trim()) {
        setPubVersionTag(res.summary.versionTag);
      }
    } catch (err) {
      if (err instanceof ApiClientError && err.details?.diagnostics) {
        setPreviewResult({
          ok: false,
          diagnostics: err.details.diagnostics,
          summary: null,
          diff: null,
          review: null,
        });
      } else {
        showToast(errorMessage(err, 'Preview failed.'), 'error');
      }
    } finally {
      setPreviewing(false);
    }
  };

  const {
    acknowledged: publishAcknowledged,
    setAcknowledged: setPublishAcknowledged,
    acknowledgement: publishAcknowledgement,
    ready: publishReviewReady,
  } = useReviewAcknowledgement(previewResult?.review);

  const handlePublishBundle = async () => {
    if (!orgDetails || !stagedFiles || !pubRulesetSlug.trim()) return;
    setPublishing(true);
    const changelogMd = buildChangelogPayload(pubChangelog);
    try {
      const res = await publishBundle(orgDetails.org.slug, pubRulesetSlug.trim(), {
        files: stagedFiles,
        ...(pubVersionTag.trim() ? { versionTag: pubVersionTag.trim() } : {}),
        ...(changelogMd ? { changelogMd } : {}),
        ...(publishAcknowledgement ? { acknowledgeNewlyAllowed: publishAcknowledgement } : {}),
      });
      showToast(`Published ${pubRulesetSlug}@${res.version.versionTag}!`, 'success');
      setPreviewResult(null);
      setStagedFiles(null);
      setStagedFileName('');
      setPubVersionTag('');
      setPubChangelog({});
      await loadOrg(orgDetails.org.slug);
      await refreshPublicRulesets();
    } catch (err) {
      const review = reviewToAcknowledge(err);
      if (review) {
        // The live version or the bundle differs from what was reviewed: review it again.
        setPreviewResult((previous) => ({
          ok: true,
          diagnostics: previous?.diagnostics ?? [],
          summary: previous?.summary ?? null,
          diff: previous?.diff ?? null,
          review,
        }));
        showToast(t('review.required'), 'info');
        return;
      }
      if (err instanceof ApiClientError && err.details?.diagnostics) {
        setPreviewResult({
          ok: false,
          diagnostics: err.details.diagnostics,
          summary: null,
          diff: null,
          review: null,
        });
      }
      showToast(errorMessage(err, 'Publish failed.'), 'error');
    } finally {
      setPublishing(false);
    }
  };

  const handleBbdJsonSelect = async (file: File) => {
    setBbdError(null);
    setBbdConverted(null);
    try {
      const rawText = await file.text();
      const parsed: unknown = JSON.parse(rawText);
      const result = importLegacyBbdJson(parsed);
      setBbdConverted({
        files: result.files,
        warnings: result.warnings,
        filename: file.name.replace(/\.json$/i, '') + '-rbd-bundle.zip',
      });
      showToast(`Converted legacy BBD JSON into ${Object.keys(result.files).length} YAML files.`, 'success');
    } catch (err) {
      setBbdError(errorMessage(err, 'Could not parse Legacy BBD JSON.'));
    }
  };

  const handleDownloadBbdZip = () => {
    if (!bbdConverted) return;
    const bytes = packBundleZip(bbdConverted.files);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    downloadBlob(new Blob([copy], { type: 'application/zip' }), bbdConverted.filename);
  };

  const hotfixCandidates = useMemo(() => {
    const meta = HOTFIX_FIELD_META[hotfixField];
    return searchCatalog(hotfixSearch, {
      category: meta.category,
      role: meta.role,
      locale: gameLocale,
      limit: Infinity,
    });
  }, [hotfixField, hotfixSearch, gameLocale]);

  const toggleHotfixSlug = (field: HotfixField, slug: string) => {
    setHotfixSelections((prev) => {
      const exists = prev[field].includes(slug);
      return {
        ...prev,
        [field]: exists ? prev[field].filter((s) => s !== slug) : [...prev[field], slug],
      };
    });
  };

  const handleApplyHotfix = async () => {
    if (!orgDetails || !hotfixRulesetSlug) return;
    const overlay: HotfixOverlay = {
      ...(hotfixSelections.disabledKillers.length > 0
        ? { disabledKillers: hotfixSelections.disabledKillers }
        : {}),
      ...(hotfixSelections.bannedSurvivorPerks.length > 0
        ? { bannedSurvivorPerks: hotfixSelections.bannedSurvivorPerks }
        : {}),
      ...(hotfixSelections.bannedKillerPerks.length > 0
        ? { bannedKillerPerks: hotfixSelections.bannedKillerPerks }
        : {}),
      ...(hotfixSelections.bannedItems.length > 0
        ? { bannedItems: hotfixSelections.bannedItems }
        : {}),
      ...(hotfixSelections.bannedAddons.length > 0
        ? { bannedAddons: hotfixSelections.bannedAddons }
        : {}),
      ...(hotfixSelections.bannedOfferings.length > 0
        ? { bannedOfferings: hotfixSelections.bannedOfferings }
        : {}),
      ...(hotfixSelections.bannedMaps.length > 0
        ? { bannedMaps: hotfixSelections.bannedMaps }
        : {}),
      ...(hotfixReason.trim() ? { reason: hotfixReason.trim() } : {}),
    };

    setApplyingHotfix(true);
    try {
      const res = await applyHotfix(orgDetails.org.slug, hotfixRulesetSlug, {
        ...(hotfixVersionTag.trim() ? { versionTag: hotfixVersionTag.trim() } : {}),
        hotfix: overlay,
        ...(hotfixReason.trim() ? { changelogMd: hotfixReason.trim() } : {}),
      });
      showToast(`Hotfix published as ${res.version.versionTag}!`, 'success');
      setHotfixSelections({
        disabledKillers: [],
        bannedSurvivorPerks: [],
        bannedKillerPerks: [],
        bannedItems: [],
        bannedAddons: [],
        bannedOfferings: [],
        bannedMaps: [],
      });
      setHotfixReason('');
      setHotfixVersionTag('');
      await loadOrg(orgDetails.org.slug);
      await refreshPublicRulesets();
    } catch (err) {
      showToast(errorMessage(err, 'Hotfix failed.'), 'error');
    } finally {
      setApplyingHotfix(false);
    }
  };

  const handleSaveVisibility = async () => {
    if (!orgDetails || !visRulesetSlug) return;
    const endsAt = visLifecycleMode === 'event' ? fromDateTimeLocalValue(visEndsAtInput) : null;
    if (visLifecycleMode === 'event' && endsAt === null) {
      showToast(t('organizer.lifecycle.endsAtRequired'), 'error');
      return;
    }
    setSavingVis(true);
    try {
      await updateRulesetSettings(orgDetails.org.slug, visRulesetSlug, {
        visibility: visPolicy,
        allowDataDownload: visPolicy.allowDataDownload,
        isListed: visListed,
        lifecycleMode: visLifecycleMode,
        endsAt,
        archived: visArchived,
      });
      showToast('Visibility settings saved.', 'success');
      await loadOrg(orgDetails.org.slug);
      await refreshPublicRulesets();
    } catch (err) {
      showToast(errorMessage(err, 'Failed to save settings.'), 'error');
    } finally {
      setSavingVis(false);
    }
  };

  const handleCreateInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!orgDetails) return;
    setCreatingInvite(true);
    try {
      const res = await createInvite(orgDetails.org.slug, {
        role: invRole,
        expiresInHours: invExpiresHours,
        maxUses: invMaxUses,
      });
      const origin = typeof window !== 'undefined' ? window.location.origin : '';
      setCreatedInviteUrl(`${origin}/organizer?invite=${res.inviteToken}`);
      await loadOrg(orgDetails.org.slug);
      showToast('Invite link generated.', 'success');
    } catch (err) {
      showToast(errorMessage(err, 'Failed to generate invite.'), 'error');
    } finally {
      setCreatingInvite(false);
    }
  };

  const handleMintKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!orgDetails) return;
    setMintingKey(true);
    try {
      const res = await createApiKey(orgDetails.org.slug, {
        name: keyName.trim() || 'LLM Publish Key',
        ...(keyRulesetSlug ? { rulesetSlug: keyRulesetSlug } : {}),
        ttlHours: keyTtlHours,
        minIntervalSeconds: Math.max(300, keyMinInterval),
      });
      setMintedKeyToken({
        token: res.apiKey,
        rulesetSlug: keyRulesetSlug || orgDetails.rulesets[0]?.slug || 'season-1',
      });
      await loadOrg(orgDetails.org.slug);
      showToast('Short-lived API key minted.', 'success');
    } catch (err) {
      showToast(errorMessage(err, 'Failed to mint key.'), 'error');
    } finally {
      setMintingKey(false);
    }
  };

  const canManageOrg = orgDetails?.role === 'owner' || orgDetails?.role === 'admin';

  if (auth.loading) {
    return (
      <div className="flex items-center justify-center py-20 text-slate-400">
        <Loader2 className="mr-2 h-5 w-5 animate-spin" />
        <span>{t('common.loading')}</span>
      </div>
    );
  }

  // LOGGED OUT VIEW
  if (!auth.authenticated || !auth.user) {
    return (
      <div className="space-y-5">
        <OrganizerGuide />

        {auth.devAuthEnabled && (
          <div className="mx-auto max-w-xl rounded-2xl border border-amber-500/35 bg-[#111623] p-5">
            <h2 className="mb-3 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-amber-400">
              <Sparkles className="h-4 w-4" />
              {t('organizer.devLoginHeading')}
            </h2>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {(['organizer', 'collaborator', 'applicant', 'reviewer', 'admin'] as const).map(
                (persona) => (
                  <button
                    key={persona}
                    type="button"
                    disabled={devBusy}
                    onClick={() => void handleDevLogin(persona)}
                    className="rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-xs font-semibold capitalize text-slate-200 transition hover:border-amber-500/70 hover:text-white disabled:opacity-50"
                  >
                    {persona}
                  </button>
                ),
              )}
            </div>
            <button
              type="button"
              disabled={devBusy}
              onClick={() => void handleSeedDev()}
              className="mt-3 w-full rounded-xl border border-emerald-500/40 bg-emerald-950/35 px-3 py-2 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-900/40"
            >
              {t('organizer.devSeedButton')}
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Authenticated Organizer Header */}
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-[#111623] p-4 sm:p-5">
        <div className="flex items-center gap-3">
          {auth.user.avatarUrl ? (
            <img
              src={auth.user.avatarUrl}
              alt={auth.user.username}
              className="h-10 w-10 rounded-full border border-slate-700"
            />
          ) : (
            <div className="flex h-10 w-10 items-center justify-center rounded-full border border-rose-500/40 bg-rose-950/50 text-sm font-bold text-rose-300">
              {auth.user.username.slice(0, 2).toUpperCase()}
            </div>
          )}
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-base font-bold text-slate-100 sm:text-lg">
                {auth.user.displayName || auth.user.username}
              </h1>
              <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[10px] uppercase text-slate-300">
                {auth.user.platformRole}
              </span>
            </div>
            <p className="text-xs text-slate-400">@{auth.user.username}</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {auth.devAuthEnabled && (
            <button
              type="button"
              disabled={devBusy}
              onClick={() => void handleSeedDev()}
              className="rounded-xl border border-emerald-500/40 bg-emerald-950/35 px-3 py-1.5 text-xs font-semibold text-emerald-200 hover:bg-emerald-900/40"
            >
              {t('organizer.devSeedButton')}
            </button>
          )}
          <button
            type="button"
            onClick={() => void signOut()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800/80 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-rose-500/60"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>{t('organizer.logout')}</span>
          </button>
        </div>
      </section>

      {/* Discord verification and what each role needs */}
      <DiscordEligibilityPanel />

      {/* Accept Collaborator Invite Bar (highlighted if ?invite= present) */}
      <form
        onSubmit={(e) => void handleAcceptInvite(e)}
        className={`flex flex-col gap-2 rounded-2xl border p-4 sm:flex-row sm:items-center ${
          initialInvite
            ? 'border-sky-500/60 bg-sky-950/25'
            : 'border-slate-800 bg-[#111623]'
        }`}
      >
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
          <UserPlus className="h-4 w-4 text-sky-400" />
          <span>{t('organizer.invites.acceptHeading')}</span>
        </div>
        <input
          type="text"
          value={inviteTokenInput}
          onChange={(e) => setInviteTokenInput(e.target.value)}
          placeholder="Paste invite token..."
          className="flex-1 rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-1.5 font-mono text-xs text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none"
        />
        <button
          type="submit"
          disabled={acceptingInvite || !inviteTokenInput.trim()}
          className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-sky-600 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-sky-500 disabled:opacity-50"
        >
          {acceptingInvite ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
          <span>{t('organizer.invites.acceptButton')}</span>
        </button>
      </form>

      {/* Organization Switcher Pills */}
      <div className="flex gap-2 overflow-x-auto pb-1">
        <button
          type="button"
          onClick={() => setSelectedView('__events__')}
          className={`inline-flex shrink-0 items-center gap-2 rounded-xl border px-4 py-2 text-xs font-semibold transition sm:text-sm ${
            selectedView === '__events__'
              ? 'border-violet-500 bg-violet-600 text-white'
              : 'border-slate-800 bg-[#111623] text-slate-300 hover:border-slate-600'
          }`}
        >
          <Sparkles className="h-4 w-4" />
          <span>{t('events.manager.tabLabel')}</span>
        </button>

        {auth.memberships.map((m) => (
          <button
            key={m.orgId}
            type="button"
            onClick={() => setSelectedView(m.orgSlug)}
            className={`inline-flex shrink-0 items-center gap-2 rounded-xl border px-4 py-2 text-xs font-semibold transition sm:text-sm ${
              selectedView === m.orgSlug
                ? 'border-rose-500 bg-rose-600 text-white'
                : 'border-slate-800 bg-[#111623] text-slate-300 hover:border-slate-600'
            }`}
          >
            <Building2 className="h-4 w-4" />
            <span>{m.orgName}</span>
            <span className="rounded bg-black/25 px-1.5 py-0.5 text-[10px] uppercase">
              {m.role}
            </span>
          </button>
        ))}

        <button
          type="button"
          onClick={() => setSelectedView('__register__')}
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-4 py-2 text-xs font-semibold transition sm:text-sm ${
            selectedView === '__register__'
              ? 'border-rose-500 bg-rose-600 text-white'
              : 'border-slate-800 bg-[#111623] text-slate-300 hover:border-slate-600'
          }`}
        >
          <Plus className="h-4 w-4" />
          <span>{t('organizer.register.heading')}</span>
        </button>
      </div>

      {/* TEMPORARY EVENTS VIEW (NO REVIEW REQUIRED) */}
      {selectedView === '__events__' && <TemporaryEventsPanel />}

      {/* REGISTER ORGANIZATION & MY REQUESTS VIEW */}
      {selectedView === '__register__' && (
        <div className="grid gap-5 lg:grid-cols-12">
          <form
            onSubmit={(e) => void handleSubmitOrgRequest(e)}
            className="space-y-4 rounded-2xl border border-slate-800 bg-[#111623] p-5 lg:col-span-6"
          >
            <h2 className="text-base font-bold text-slate-100">
              {t('organizer.register.heading')}
            </h2>
            <p className="text-xs text-slate-400">{t('organizer.register.policy')}</p>
            {auth.eligibility && !auth.eligibility.orgApplication.eligible && (
              <div
                role="alert"
                className="space-y-1 rounded-xl border border-amber-500/40 bg-amber-950/25 p-3 text-xs"
              >
                <p className="font-semibold text-amber-100">{t('organizer.register.notEligible')}</p>
                <EligibilityReasons eligibility={auth.eligibility.orgApplication} />
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-400">
                  {t('organizer.register.slug')}
                </label>
                <input
                  required
                  type="text"
                  pattern="^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$"
                  value={reqForm.proposedSlug}
                  onChange={(e) =>
                    setReqForm((p) => ({ ...p, proposedSlug: e.target.value.toLowerCase() }))
                  }
                  placeholder="my-dbd-league"
                  className="w-full rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 font-mono text-xs text-slate-100"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-400">
                  {t('organizer.register.name')}
                </label>
                <input
                  required
                  type="text"
                  value={reqForm.proposedName}
                  onChange={(e) => setReqForm((p) => ({ ...p, proposedName: e.target.value }))}
                  placeholder="My Competitive League"
                  className="w-full rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-xs text-slate-100"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-400">
                {t('organizer.register.contactUrl')}
              </label>
              <input
                required
                type="url"
                value={reqForm.contactUrl}
                onChange={(e) => setReqForm((p) => ({ ...p, contactUrl: e.target.value }))}
                placeholder="https://discord.gg/..."
                className="w-full rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-xs text-slate-100"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-400">
                {t('organizer.register.description')}
              </label>
              <textarea
                rows={2}
                value={reqForm.description}
                onChange={(e) => setReqForm((p) => ({ ...p, description: e.target.value }))}
                className="w-full rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-xs text-slate-100"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-400">
                {t('organizer.register.activityEvidence')}
              </label>
              <textarea
                required
                rows={3}
                minLength={20}
                maxLength={4000}
                value={reqForm.activityEvidence}
                onChange={(e) => setReqForm((p) => ({ ...p, activityEvidence: e.target.value }))}
                placeholder={t('organizer.register.activityEvidencePlaceholder')}
                className="w-full rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-xs text-slate-100"
              />
            </div>

            <div className="space-y-2 text-xs">
              <p className="font-semibold text-slate-400">{t('organizer.register.representative')}</p>
              <MethodChooser
                method={reqForm.representativeMethod}
                onChange={(representativeMethod) => setReqForm((p) => ({ ...p, representativeMethod }))}
              />
              {reqForm.representativeMethod === 'discord_guild' ? (
                <GuildVerificationPicker
                  selectedId={reqForm.verificationId}
                  onSelect={(verificationId) => setReqForm((p) => ({ ...p, verificationId }))}
                />
              ) : (
                <textarea
                  required
                  rows={3}
                  minLength={20}
                  maxLength={4000}
                  value={reqForm.manualEvidence}
                  onChange={(e) => setReqForm((p) => ({ ...p, manualEvidence: e.target.value }))}
                  placeholder={t('eligibility.representative.manualPlaceholder')}
                  className="w-full rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-xs text-slate-100"
                />
              )}
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-400">
                {t('organizer.register.notes')}
              </label>
              <textarea
                rows={3}
                value={reqForm.applicantNotes}
                onChange={(e) => setReqForm((p) => ({ ...p, applicantNotes: e.target.value }))}
                className="w-full rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-xs text-slate-100"
              />
            </div>

            <button
              type="submit"
              disabled={
                submittingReq ||
                (reqForm.representativeMethod === 'discord_guild' && !reqForm.verificationId)
              }
              className="inline-flex items-center gap-2 rounded-xl bg-rose-600 px-4 py-2.5 text-xs font-bold text-white hover:bg-rose-500 disabled:opacity-50"
            >
              {submittingReq ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              <span>{t('organizer.register.submit')}</span>
            </button>
          </form>

          <div className="space-y-3 rounded-2xl border border-slate-800 bg-[#111623] p-5 lg:col-span-6">
            <h2 className="text-base font-bold text-slate-100">
              {t('organizer.requests.heading')}
            </h2>
            {myRequests.length === 0 ? (
              <p className="text-sm text-slate-500">No registration requests submitted yet.</p>
            ) : (
              <div className="space-y-2.5">
                {myRequests.map((req) => (
                  <div
                    key={req.id}
                    className="rounded-xl border border-slate-800 bg-[#0b0f19] p-3.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-slate-100">
                        {req.proposedName}{' '}
                        <span className="font-mono text-slate-400">/{req.proposedSlug}</span>
                      </span>
                      <span
                        className={`rounded px-2 py-0.5 text-[10px] font-bold uppercase ${
                          req.status === 'approved'
                            ? 'bg-emerald-950/70 text-emerald-300'
                            : req.status === 'rejected'
                              ? 'bg-rose-950/70 text-rose-300'
                              : 'bg-amber-950/70 text-amber-300'
                        }`}
                      >
                        {req.status}
                      </span>
                    </div>
                    {req.reviewFeedback && (
                      <p className="mt-2 rounded-lg border border-slate-800 bg-[#111623] p-2 text-slate-300">
                        Reviewer feedback: {req.reviewFeedback}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ORGANIZATION MANAGEMENT DASHBOARD */}
      {selectedView !== '__register__' && selectedView !== '__events__' && (
        <div className="space-y-4">
          {orgLoading || !orgDetails ? (
            <div className="flex items-center justify-center py-14 text-slate-400">
              <Loader2 className="mr-2 h-5 w-5 animate-spin" />
              <span>{t('common.loading')}</span>
            </div>
          ) : (
            <>
              {orgDetails.org.suspendedAt && (
                <div
                  role="alert"
                  className="rounded-2xl border border-rose-500/45 bg-rose-950/35 p-4 text-sm text-rose-100"
                >
                  <p className="font-bold">{t('organizer.moderation.suspendedTitle')}</p>
                  <p className="mt-1 text-xs text-rose-200">
                    {orgDetails.org.suspendedReason || t('organizer.moderation.suspendedBody')}
                  </p>
                </div>
              )}

              <OrgRepresentativePanel
                orgSlug={orgDetails.org.slug}
                representative={orgDetails.org.representative}
                role={orgDetails.role}
                onChanged={() => loadOrg(orgDetails.org.slug)}
              />

              {/* Org Sub-navigation Tabs */}
              <div className="flex gap-1.5 overflow-x-auto pb-1">
                {(
                  [
                    { id: 'publish', icon: Upload, label: t('organizer.publish.heading') },
                    { id: 'hotfix', icon: Flame, label: t('organizer.hotfix.heading') },
                    { id: 'visibility', icon: Eye, label: t('organizer.visibility.heading') },
                    { id: 'collaborators', icon: Users, label: t('organizer.invites.heading') },
                    { id: 'apikeys', icon: KeyRound, label: t('organizer.apiKeys.heading') },
                  ] as const
                ).map((tab) => {
                  const Icon = tab.icon;
                  const active = orgTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setOrgTab(tab.id)}
                      className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-semibold ${
                        active
                          ? 'border-sky-500 bg-sky-600 text-white'
                          : 'border-slate-800 bg-[#111623] text-slate-300 hover:border-slate-600'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      <span>{tab.label}</span>
                    </button>
                  );
                })}
              </div>

              {/* TAB 1: PUBLISH BUNDLE + LEGACY BBD MIGRATION */}
              {orgTab === 'publish' && (
                <div className="grid gap-5 lg:grid-cols-12">
                  <div className="space-y-4 rounded-2xl border border-slate-800 bg-[#111623] p-5 lg:col-span-7">
                    <div>
                      <h2 className="text-base font-bold text-slate-100">
                        {t('organizer.publish.heading')}
                      </h2>
                      <p className="mt-1 text-xs text-slate-400">
                        {t('organizer.publish.sandboxNotice')}
                      </p>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-400">
                          {t('organizer.publish.rulesetSlug')}
                        </label>
                        <input
                          type="text"
                          value={pubRulesetSlug}
                          onChange={(e) => setPubRulesetSlug(e.target.value)}
                          list="existing-org-rulesets"
                          className="w-full rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 font-mono text-xs text-slate-100"
                        />
                        <datalist id="existing-org-rulesets">
                          {orgDetails.rulesets.map((r) => (
                            <option key={r.slug} value={r.slug} />
                          ))}
                        </datalist>
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-400">
                          {t('organizer.publish.versionTag')}
                        </label>
                        <input
                          type="text"
                          value={pubVersionTag}
                          onChange={(e) => setPubVersionTag(e.target.value)}
                          placeholder="v1.2.0"
                          className="w-full rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 font-mono text-xs text-slate-100"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-400">
                        {t('organizer.publish.selectZip')}
                      </label>
                      <input
                        type="file"
                        accept=".zip,application/zip"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) void handleZipFileSelect(file);
                        }}
                        className="w-full rounded-xl border border-dashed border-slate-700 bg-[#0b0f19] p-3 text-xs text-slate-300 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-800 file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-slate-200 hover:file:bg-slate-700"
                      />
                      {stagedFiles && (
                        <p className="mt-1.5 text-xs text-emerald-300">
                          Staged: <span className="font-mono">{stagedFileName}</span> (
                          {Object.keys(stagedFiles).length} files)
                        </p>
                      )}
                      {localUnpackError && (
                        <p className="mt-1.5 text-xs text-rose-300">{localUnpackError}</p>
                      )}
                    </div>

                    <ChangelogEditor value={pubChangelog} onChange={setPubChangelog} />

                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={!stagedFiles || previewing}
                        onClick={() => void handlePreviewBundle()}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-sky-500/50 bg-sky-950/40 px-4 py-2 text-xs font-semibold text-sky-200 hover:bg-sky-900/50 disabled:opacity-50"
                      >
                        {previewing ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <CheckCircle2 className="h-4 w-4" />
                        )}
                        <span>{t('organizer.publish.previewDiff')}</span>
                      </button>

                      <button
                        type="button"
                        disabled={!stagedFiles || publishing || !publishReviewReady}
                        title={publishReviewReady ? undefined : t('review.required')}
                        onClick={() => void handlePublishBundle()}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-bold text-white hover:bg-rose-500 disabled:opacity-50"
                      >
                        {publishing ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Upload className="h-4 w-4" />
                        )}
                        <span>{t('organizer.publish.confirmPublish')}</span>
                      </button>
                    </div>

                    {/* Preview diagnostics & diff */}
                    {previewResult && (
                      <div className="space-y-3 border-t border-slate-800 pt-4">
                        <div className="flex items-center gap-2 text-xs font-bold">
                          {previewResult.ok ? (
                            <span className="text-emerald-400">✓ Bundle validated cleanly</span>
                          ) : (
                            <span className="text-rose-400">✗ Bundle has validation errors</span>
                          )}
                        </div>
                        {previewResult.diagnostics.length > 0 && (
                          <ul className="space-y-1.5 text-xs">
                            {previewResult.diagnostics.map((d: ValidationDiagnostic, idx) => (
                              <li
                                key={idx}
                                className={`rounded-lg border px-3 py-2 ${
                                  d.severity === 'error'
                                    ? 'border-rose-500/40 bg-rose-950/30 text-rose-200'
                                    : 'border-amber-500/40 bg-amber-950/25 text-amber-200'
                                }`}
                              >
                                <span className="font-mono">{d.file}: </span>
                                {d.message}
                              </li>
                            ))}
                          </ul>
                        )}
                        {previewResult.review && (
                          <PublicationReviewPanel
                            review={previewResult.review}
                            locale={gameLocale}
                            acknowledged={publishAcknowledged}
                            onAcknowledgedChange={setPublishAcknowledged}
                          />
                        )}
                        {previewResult.diff && (
                          <RulesetDiffView diff={previewResult.diff} locale={gameLocale} />
                        )}
                      </div>
                    )}
                  </div>

                  {/* Legacy BBD JSON Migration Helper */}
                  <div className="space-y-4 rounded-2xl border border-slate-800 bg-[#111623] p-5 lg:col-span-5">
                    <div className="flex items-center gap-2">
                      <FileJson className="h-5 w-5 text-amber-400" />
                      <h3 className="text-base font-bold text-slate-100">
                        {t('organizer.bbd.heading')}
                      </h3>
                    </div>
                    <p className="text-xs leading-relaxed text-slate-400">
                      {t('organizer.bbd.description')}
                    </p>

                    <input
                      type="file"
                      accept=".json,application/json"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) void handleBbdJsonSelect(file);
                      }}
                      className="w-full rounded-xl border border-dashed border-slate-700 bg-[#0b0f19] p-3 text-xs text-slate-300 file:mr-3 file:rounded-lg file:border-0 file:bg-amber-600/80 file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-white"
                    />

                    {bbdError && (
                      <p className="rounded-lg border border-rose-500/40 bg-rose-950/30 p-2.5 text-xs text-rose-200">
                        {bbdError}
                      </p>
                    )}

                    {bbdConverted && (
                      <div className="space-y-3 rounded-xl border border-emerald-500/35 bg-emerald-950/20 p-3.5 text-xs">
                        <p className="font-semibold text-emerald-300">
                          Generated {Object.keys(bbdConverted.files).length} YAML files.
                        </p>
                        {bbdConverted.warnings.length > 0 && (
                          <ul className="max-h-32 space-y-1 overflow-y-auto text-[11px] text-amber-200">
                            {bbdConverted.warnings.map((w, i) => (
                              <li key={i}>• {w}</li>
                            ))}
                          </ul>
                        )}
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={handleDownloadBbdZip}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-500"
                          >
                            <Download className="h-3.5 w-3.5" />
                            {t('organizer.bbd.downloadZip')}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setStagedFiles(bbdConverted.files);
                              setStagedFileName(bbdConverted.filename);
                              setPreviewResult(null);
                              showToast('Staged converted BBD bundle for publishing.', 'success');
                            }}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-600 bg-slate-800 px-3 py-1.5 font-semibold text-slate-200 hover:border-slate-400"
                          >
                            {t('organizer.bbd.useForPublish')}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* TAB 2: EMERGENCY QUICK HOTFIX */}
              {orgTab === 'hotfix' && (
                <div className="space-y-4 rounded-2xl border border-rose-500/30 bg-[#111623] p-5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="flex items-center gap-2 text-base font-bold text-slate-100">
                        <Flame className="h-5 w-5 text-rose-400" />
                        {t('organizer.hotfix.heading')}
                      </h2>
                      <p className="mt-0.5 text-xs text-slate-400">
                        Immediately ban bugged killers, perks, items, or add-ons on top of the live
                        version.
                      </p>
                    </div>

                    <select
                      value={hotfixRulesetSlug}
                      onChange={(e) => setHotfixRulesetSlug(e.target.value)}
                      className="rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-xs text-slate-100"
                    >
                      {orgDetails.rulesets.map((rs) => (
                        <option key={rs.slug} value={rs.slug}>
                          {resolveLocalizedText(rs.name, gameLocale) || rs.slug} (
                          {rs.latestVersionTag ?? 'unpublished'})
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Field selector + Search */}
                  <div className="grid gap-3 md:grid-cols-3">
                    <select
                      value={hotfixField}
                      onChange={(e) => {
                        setHotfixField(e.target.value as HotfixField);
                        setHotfixSearch('');
                      }}
                      className="rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-xs text-slate-100"
                    >
                      {(Object.keys(HOTFIX_FIELD_META) as HotfixField[]).map((f) => (
                        <option key={f} value={f}>
                          {HOTFIX_FIELD_META[f].label} ({hotfixSelections[f].length})
                        </option>
                      ))}
                    </select>
                    <SearchInput
                      value={hotfixSearch}
                      onChange={setHotfixSearch}
                      className="md:col-span-2"
                    />
                  </div>

                  {/* Quick-select grid */}
                  <div className="grid max-h-56 grid-cols-2 gap-1.5 overflow-y-auto rounded-xl border border-slate-800 bg-[#0b0f19] p-3 sm:grid-cols-3 lg:grid-cols-4">
                    {hotfixCandidates.length === 0 && (
                      <p role="status" className="col-span-full py-4 text-center text-xs text-slate-400">
                        {t('common.noMatches', { query: hotfixSearch.trim() })}
                      </p>
                    )}
                    {hotfixCandidates.map((item) => {
                      const picked = hotfixSelections[hotfixField].includes(item.slug);
                      return (
                        <button
                          key={item.slug}
                          type="button"
                          aria-pressed={picked}
                          title={item.displayName}
                          onClick={() => toggleHotfixSlug(hotfixField, item.slug)}
                          className={`truncate rounded-lg border px-2.5 py-1.5 text-left text-xs transition ${
                            picked
                              ? 'border-rose-500 bg-rose-600 text-white font-semibold'
                              : 'border-slate-800 bg-[#111623] text-slate-300 hover:border-slate-600'
                          }`}
                        >
                          {item.displayName}
                        </button>
                      );
                    })}
                  </div>

                  {/* Selected Hotfix Chips */}
                  <div className="flex flex-wrap gap-1.5">
                    {(Object.entries(hotfixSelections) as [HotfixField, string[]][]).flatMap(
                      ([field, slugs]) =>
                        slugs.map((slug) => {
                          const entity =
                            catalog.killers[slug] ??
                            catalog.perks[slug] ??
                            catalog.items[slug] ??
                            catalog.itemAddons[slug] ??
                            catalog.powerAddons[slug] ??
                            catalog.offerings[slug] ??
                            catalog.maps[slug];
                          return (
                            <span
                              key={`${field}-${slug}`}
                              className="inline-flex items-center gap-1 rounded-full border border-rose-500/40 bg-rose-950/50 px-2.5 py-1 text-xs text-rose-200"
                            >
                              <span>
                                {entity ? resolveEntityName(entity, gameLocale) : slug}
                              </span>
                              <button
                                type="button"
                                onClick={() => toggleHotfixSlug(field, slug)}
                                className="hover:text-white"
                              >
                                <X className="h-3 w-3" />
                              </button>
                            </span>
                          );
                        }),
                    )}
                  </div>

                  <div className="grid gap-3 sm:grid-cols-3">
                    <input
                      type="text"
                      value={hotfixReason}
                      onChange={(e) => setHotfixReason(e.target.value)}
                      placeholder="Hotfix reason (e.g. Killswitch bug in patch 8.x)"
                      className="rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-xs text-slate-100 sm:col-span-2"
                    />
                    <input
                      type="text"
                      value={hotfixVersionTag}
                      onChange={(e) => setHotfixVersionTag(e.target.value)}
                      placeholder="Auto tag (e.g. v1.0.0-hotfix.1)"
                      className="rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 font-mono text-xs text-slate-100"
                    />
                  </div>

                  <button
                    type="button"
                    disabled={applyingHotfix || !hotfixRulesetSlug}
                    onClick={() => void handleApplyHotfix()}
                    className="inline-flex items-center gap-2 rounded-xl bg-rose-600 px-4 py-2.5 text-xs font-bold text-white hover:bg-rose-500 disabled:opacity-50"
                  >
                    {applyingHotfix ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Flame className="h-4 w-4" />
                    )}
                    <span>{t('organizer.hotfix.publish')}</span>
                  </button>
                </div>
              )}

              {/* TAB 3: VISIBILITY & DUMP DATA */}
              {orgTab === 'visibility' && (
                <div className="grid gap-5 lg:grid-cols-12">
                  <div className="space-y-4 rounded-2xl border border-slate-800 bg-[#111623] p-5 lg:col-span-7">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h2 className="text-base font-bold text-slate-100">
                        {t('organizer.visibility.heading')}
                      </h2>
                      <select
                        value={visRulesetSlug}
                        onChange={(e) => setVisRulesetSlug(e.target.value)}
                        className="rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-1.5 text-xs text-slate-100"
                      >
                        {orgDetails.rulesets.map((rs) => (
                          <option key={rs.slug} value={rs.slug}>
                            {resolveLocalizedText(rs.name, gameLocale) || rs.slug}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="space-y-2.5 text-sm">
                      {(() => {
                        const activeRs = orgDetails.rulesets.find(
                          (r) => r.slug === visRulesetSlug,
                        );
                        if (!activeRs || !activeRs.moderationStatus || activeRs.moderationStatus === 'active') {
                          return null;
                        }
                        return (
                          <div
                            role="alert"
                            className={`rounded-xl border p-3 text-xs ${
                              activeRs.moderationStatus === 'hidden'
                                ? 'border-rose-500/45 bg-rose-950/30 text-rose-200'
                                : 'border-amber-500/45 bg-amber-950/25 text-amber-200'
                            }`}
                          >
                            <p className="font-semibold">
                              {activeRs.moderationStatus === 'hidden'
                                ? t('organizer.moderation.rulesetHidden')
                                : t('organizer.moderation.rulesetUnlisted')}
                            </p>
                            {activeRs.moderationReason && (
                              <p className="mt-0.5">{activeRs.moderationReason}</p>
                            )}
                          </div>
                        );
                      })()}
                      {(
                        [
                          ['showGeneralRules', t('organizer.visibility.showGeneral')],
                          ['showTiers', t('organizer.visibility.showTiers')],
                          ['showTierAssignments', t('organizer.visibility.showTierAssignments')],
                          ['showKillerOverrides', t('organizer.visibility.showKillerOverrides')],
                          ['allowDataDownload', t('organizer.visibility.allowDownload')],
                        ] as const
                      ).map(([field, label]) => (
                        <label
                          key={field}
                          className="flex cursor-pointer items-center gap-3 rounded-xl border border-slate-800 bg-[#0b0f19] px-3.5 py-2.5 text-xs text-slate-200 hover:border-slate-700"
                        >
                          <input
                            type="checkbox"
                            checked={visPolicy[field]}
                            onChange={(e) =>
                              setVisPolicy((prev) => ({ ...prev, [field]: e.target.checked }))
                            }
                            className="h-4 w-4 rounded accent-rose-500"
                          />
                          <span>{label}</span>
                        </label>
                      ))}

                      <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-slate-800 bg-[#0b0f19] px-3.5 py-2.5 text-xs text-slate-200 hover:border-slate-700">
                        <input
                          type="checkbox"
                          checked={visListed}
                          onChange={(e) => setVisListed(e.target.checked)}
                          className="h-4 w-4 rounded accent-rose-500"
                        />
                        <span>{t('organizer.visibility.isListed')}</span>
                      </label>

                      {/* Lifecycle & Archive settings */}
                      <div className="space-y-3 rounded-xl border border-slate-800 bg-[#0b0f19] p-3.5 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-slate-200">
                            {t('organizer.lifecycle.heading')}
                          </span>
                          {(() => {
                            const activeRs = orgDetails.rulesets.find(
                              (r) => r.slug === visRulesetSlug,
                            );
                            if (!activeRs) return null;
                            const isArch = activeRs.effectiveStatus === 'archived';
                            return (
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                                  isArch
                                    ? 'border border-amber-500/40 bg-amber-950/40 text-amber-200'
                                    : 'border border-emerald-500/40 bg-emerald-950/40 text-emerald-200'
                                }`}
                              >
                                {isArch
                                  ? t('explorer.status.archived')
                                  : t('organizer.lifecycle.activeBadge')}
                              </span>
                            );
                          })()}
                        </div>

                        <div className="grid gap-2 sm:grid-cols-2">
                          <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-800 bg-[#111623] px-3 py-2 text-slate-200">
                            <input
                              type="radio"
                              name="lifecycleMode"
                              checked={visLifecycleMode === 'permanent'}
                              onChange={() => setVisLifecycleMode('permanent')}
                              className="accent-rose-500"
                            />
                            <span>{t('organizer.lifecycle.permanent')}</span>
                          </label>
                          <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-800 bg-[#111623] px-3 py-2 text-slate-200">
                            <input
                              type="radio"
                              name="lifecycleMode"
                              checked={visLifecycleMode === 'event'}
                              onChange={() => setVisLifecycleMode('event')}
                              className="accent-rose-500"
                            />
                            <span>{t('organizer.lifecycle.event')}</span>
                          </label>
                        </div>

                        {visLifecycleMode === 'event' && (
                          <div>
                            <label className="mb-1 block text-[11px] font-medium text-slate-400">
                              {t('organizer.lifecycle.endsAtLabel')}
                            </label>
                            <input
                              type="datetime-local"
                              value={visEndsAtInput}
                              onChange={(e) => setVisEndsAtInput(e.target.value)}
                              className="w-full rounded-lg border border-slate-700 bg-[#111623] px-3 py-1.5 text-xs text-slate-100 focus:border-rose-500/70 focus:outline-none"
                            />
                            <p className="mt-1 text-[11px] text-slate-400">
                              {t('organizer.lifecycle.endsAtHelp')}
                            </p>
                          </div>
                        )}

                        <label className="flex cursor-pointer items-center gap-2.5 pt-1 text-slate-200">
                          <input
                            type="checkbox"
                            checked={visArchived}
                            onChange={(e) => setVisArchived(e.target.checked)}
                            className="h-4 w-4 rounded accent-amber-500"
                          />
                          <span>{t('organizer.lifecycle.manualArchive')}</span>
                        </label>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={savingVis || !visRulesetSlug}
                        onClick={() => void handleSaveVisibility()}
                        className="inline-flex items-center gap-2 rounded-xl bg-rose-600 px-4 py-2 text-xs font-bold text-white hover:bg-rose-500 disabled:opacity-50"
                      >
                        {savingVis && <Loader2 className="h-4 w-4 animate-spin" />}
                        <span>{t('organizer.visibility.save')}</span>
                      </button>

                      {visRulesetSlug && (
                        <button
                          type="button"
                          onClick={() => {
                            const origin =
                              typeof window !== 'undefined' ? window.location.origin : '';
                            const url = `${origin}/rules/${encodeURIComponent(orgDetails.org.slug)}/${encodeURIComponent(visRulesetSlug)}`;
                            void navigator.clipboard
                              .writeText(url)
                              .then(() => showToast(t('explorer.share.copied'), 'success'))
                              .catch(() => showToast(url, 'info'));
                          }}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800/80 px-3 py-2 text-xs font-medium text-slate-200 hover:border-slate-500"
                        >
                          <Link2 className="h-3.5 w-3.5" />
                          <span>{t('explorer.share.copyLink')}</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Dump Balancing Data */}
                  <div className="space-y-4 rounded-2xl border border-slate-800 bg-[#111623] p-5 lg:col-span-5">
                    <h3 className="flex items-center gap-2 text-base font-bold text-slate-100">
                      <Archive className="h-5 w-5 text-sky-400" />
                      {t('organizer.dump.heading')}
                    </h3>
                    {rulesetVersions.length > 0 && (
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-400">
                          {t('explorer.version')}
                        </label>
                        <select
                          value={dumpVersion}
                          onChange={(e) => setDumpVersion(e.target.value)}
                          className="w-full rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 font-mono text-xs text-slate-100"
                        >
                          {rulesetVersions.map((v) => (
                            <option key={v.id} value={v.versionTag}>
                              {v.versionTag} ({v.publishedVia})
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    {visRulesetSlug ? (
                      <div className="grid grid-cols-1 gap-2">
                        {(
                          [
                            ['markdown', 'Discord Markdown (.md)'],
                            ['text', 'Plain Text (.txt)'],
                            ['json', 'Compiled Full IR (.json)'],
                            ['zip', 'Multi-file YAML Bundle (.zip)'],
                          ] as const
                        ).map(([format, label]) => (
                          <a
                            key={format}
                            href={orgDumpUrl(
                              orgDetails.org.slug,
                              visRulesetSlug,
                              format,
                              gameLocale,
                              dumpVersion || undefined,
                            )}
                            download
                            className="inline-flex items-center justify-between rounded-xl border border-slate-700 bg-[#0b0f19] px-3.5 py-2.5 text-xs font-semibold text-slate-200 transition hover:border-sky-500/60 hover:text-white"
                          >
                            <span>{label}</span>
                            <Download className="h-4 w-4 text-sky-400" />
                          </a>
                        ))}
                      </div>
                    ) : (
                      <p className="text-xs text-slate-500">Publish a ruleset first to dump data.</p>
                    )}
                  </div>
                </div>
              )}

              {/* TAB 4: COLLABORATORS & INVITES */}
              {orgTab === 'collaborators' && (
                <div className="grid gap-5 lg:grid-cols-12">
                  <div className="space-y-3 rounded-2xl border border-slate-800 bg-[#111623] p-5 lg:col-span-6">
                    <h2 className="text-base font-bold text-slate-100">
                      Members ({orgDetails.members.length})
                    </h2>
                    <div className="space-y-2">
                      {orgDetails.members.map((m) => (
                        <div
                          key={m.userId}
                          className="flex items-center justify-between rounded-xl border border-slate-800 bg-[#0b0f19] px-3.5 py-2.5 text-xs"
                        >
                          <div>
                            <div className="font-semibold text-slate-100">
                              {m.displayName || m.username}
                            </div>
                            <div className="text-[11px] text-slate-400">
                              @{m.username} • <span className="uppercase">{m.role}</span>
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5">
                          {orgDetails.role === 'owner' && (
                            <MemberRoleControls
                              orgSlug={orgDetails.org.slug}
                              member={m}
                              onChanged={() => loadOrg(orgDetails.org.slug)}
                            />
                          )}
                          {canManageOrg && m.role !== 'owner' && (
                            <button
                              type="button"
                              onClick={() =>
                                void removeOrgMember(orgDetails.org.slug, m.userId)
                                  .then(() => loadOrg(orgDetails.org.slug))
                                  .catch((err) =>
                                    showToast(
                                      errorMessage(err, 'Remove failed.'),
                                      'error',
                                    ),
                                  )
                              }
                              className="rounded-lg border border-rose-500/30 bg-rose-950/30 p-1.5 text-rose-300 hover:bg-rose-900/40"
                              title={t('common.remove')}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-4 rounded-2xl border border-slate-800 bg-[#111623] p-5 lg:col-span-6">
                    <h2 className="text-base font-bold text-slate-100">
                      {t('organizer.invites.heading')}
                    </h2>

                    {canManageOrg ? (
                      <>
                        <form onSubmit={(e) => void handleCreateInvite(e)} className="space-y-3">
                          <div className="grid grid-cols-3 gap-2">
                            <div>
                              <label className="mb-1 block text-[11px] text-slate-400">Role</label>
                              <select
                                value={invRole}
                                onChange={(e) => setInvRole(e.target.value as 'editor' | 'admin')}
                                className="w-full rounded-lg border border-slate-700 bg-[#0b0f19] px-2 py-1.5 text-xs text-slate-100"
                              >
                                <option value="editor">editor</option>
                                <option value="admin">admin</option>
                              </select>
                            </div>
                            <div>
                              <label className="mb-1 block text-[11px] text-slate-400">
                                Expires (h)
                              </label>
                              <input
                                type="number"
                                min={1}
                                max={168}
                                value={invExpiresHours}
                                onChange={(e) => setInvExpiresHours(Number(e.target.value))}
                                className="w-full rounded-lg border border-slate-700 bg-[#0b0f19] px-2 py-1.5 text-xs text-slate-100"
                              />
                            </div>
                            <div>
                              <label className="mb-1 block text-[11px] text-slate-400">
                                Max uses
                              </label>
                              <input
                                type="number"
                                min={1}
                                max={25}
                                value={invMaxUses}
                                onChange={(e) => setInvMaxUses(Number(e.target.value))}
                                className="w-full rounded-lg border border-slate-700 bg-[#0b0f19] px-2 py-1.5 text-xs text-slate-100"
                              />
                            </div>
                          </div>
                          <button
                            type="submit"
                            disabled={creatingInvite}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-sky-500"
                          >
                            <Link2 className="h-3.5 w-3.5" />
                            <span>{t('organizer.invites.create')}</span>
                          </button>
                        </form>

                        {createdInviteUrl && (
                          <div className="rounded-xl border border-emerald-500/40 bg-emerald-950/25 p-3 text-xs">
                            <div className="mb-1 font-semibold text-emerald-300">
                              Shareable Invite URL (copy now):
                            </div>
                            <div className="flex items-center gap-2">
                              <input
                                readOnly
                                value={createdInviteUrl}
                                className="flex-1 rounded bg-[#070a10] px-2 py-1 font-mono text-[11px] text-slate-200"
                              />
                              <button
                                type="button"
                                onClick={() => {
                                  void navigator.clipboard.writeText(createdInviteUrl);
                                  showToast(t('common.copied'), 'success');
                                }}
                                className="rounded-lg bg-emerald-600 px-2.5 py-1 font-semibold text-white"
                              >
                                <Copy className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                        )}

                        <div className="space-y-2">
                          {(orgDetails.invites ?? []).map((inv) => (
                            <div
                              key={inv.id}
                              className="flex items-center justify-between rounded-xl border border-slate-800 bg-[#0b0f19] px-3 py-2 text-xs"
                            >
                              <div>
                                <span className="font-semibold uppercase text-slate-200">
                                  {inv.role}
                                </span>{' '}
                                • {inv.useCount}/{inv.maxUses} uses • expires{' '}
                                {new Date(inv.expiresAt).toLocaleString()}
                              </div>
                              <button
                                type="button"
                                onClick={() =>
                                  void revokeInvite(orgDetails.org.slug, inv.id).then(() =>
                                    loadOrg(orgDetails.org.slug),
                                  )
                                }
                                className="text-rose-400 hover:text-rose-300"
                              >
                                {t('common.revoke')}
                              </button>
                            </div>
                          ))}
                        </div>
                      </>
                    ) : (
                      <p className="text-xs text-slate-400">
                        Only organization owners and admins can manage collaborator invites.
                      </p>
                    )}
                  </div>
                </div>
              )}

              {/* TAB 5: SHORT-LIVED LLM PUBLISH API KEYS */}
              {orgTab === 'apikeys' && (
                <div className="space-y-4 rounded-2xl border border-slate-800 bg-[#111623] p-5">
                  <div>
                    <h2 className="text-base font-bold text-slate-100">
                      {t('organizer.apiKeys.heading')}
                    </h2>
                    <p className="mt-1 text-xs text-slate-400">
                      {t('organizer.apiKeys.description')}
                    </p>
                  </div>

                  {canManageOrg ? (
                    <>
                      <form
                        onSubmit={(e) => void handleMintKey(e)}
                        className="grid gap-3 md:grid-cols-5"
                      >
                        <input
                          required
                          type="text"
                          value={keyName}
                          onChange={(e) => setKeyName(e.target.value)}
                          placeholder="Key name"
                          className="rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-xs text-slate-100 md:col-span-2"
                        />
                        <select
                          value={keyRulesetSlug}
                          onChange={(e) => setKeyRulesetSlug(e.target.value)}
                          className="rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-xs text-slate-100"
                        >
                          <option value="">All org rulesets</option>
                          {orgDetails.rulesets.map((rs) => (
                            <option key={rs.slug} value={rs.slug}>
                              {rs.slug}
                            </option>
                          ))}
                        </select>
                        <select
                          value={keyTtlHours}
                          onChange={(e) => setKeyTtlHours(Number(e.target.value))}
                          className="rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-xs text-slate-100"
                        >
                          <option value={1}>TTL: 1 hour</option>
                          <option value={6}>TTL: 6 hours</option>
                          <option value={24}>TTL: 24 hours (max)</option>
                        </select>
                        <input
                          type="number"
                          min={300}
                          max={86400}
                          value={keyMinInterval}
                          onChange={(e) => setKeyMinInterval(Number(e.target.value))}
                          title="Minimum cooldown seconds (>= 300)"
                          className="rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 font-mono text-xs text-slate-100"
                        />
                        <button
                          type="submit"
                          disabled={mintingKey}
                          className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-bold text-white hover:bg-rose-500 md:col-span-5 sm:w-fit"
                        >
                          <KeyRound className="h-4 w-4" />
                          <span>{t('organizer.apiKeys.mint')}</span>
                        </button>
                      </form>

                      {mintedKeyToken && (
                        <div className="space-y-2 rounded-xl border border-amber-500/45 bg-amber-950/25 p-4 text-xs">
                          <div className="flex items-center gap-2 font-bold text-amber-300">
                            <AlertTriangle className="h-4 w-4" />
                            Plaintext API Key (shown once — copy it now!)
                          </div>
                          <pre className="overflow-x-auto rounded-lg bg-[#070a10] p-2.5 font-mono text-emerald-300">
                            {mintedKeyToken.token}
                          </pre>
                          <pre className="overflow-x-auto rounded-lg bg-[#070a10] p-2.5 font-mono text-sky-200">
                            {`pnpm rbd publish ./my-balancing --url ${window.location.origin} --org ${orgDetails.org.slug} --ruleset ${mintedKeyToken.rulesetSlug} --version v1.0.1 --api-key ${mintedKeyToken.token}\n# If content becomes newly allowed, review the printed list, then add: --acknowledge <token>`}
                          </pre>
                          <button
                            type="button"
                            onClick={() => {
                              void navigator.clipboard.writeText(mintedKeyToken.token);
                              showToast(t('common.copied'), 'success');
                            }}
                            className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-3 py-1.5 font-bold text-slate-950"
                          >
                            <Copy className="h-3.5 w-3.5" />
                            Copy Token
                          </button>
                        </div>
                      )}

                      <div className="space-y-2">
                        {(orgDetails.apiKeys ?? []).map((k) => (
                          <div
                            key={k.id}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-[#0b0f19] px-3.5 py-2.5 text-xs"
                          >
                            <div>
                              <span className="font-semibold text-slate-100">{k.name}</span>{' '}
                              <span className="font-mono text-slate-400">({k.keyPrefix}...)</span>
                              <div className="text-[11px] text-slate-400">
                                Scope: {k.rulesetSlug ?? 'all rulesets'} • Cooldown:{' '}
                                {k.minIntervalSeconds}s • Expires:{' '}
                                {new Date(k.expiresAt).toLocaleString()}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                void revokeApiKey(orgDetails.org.slug, k.id).then(() =>
                                  loadOrg(orgDetails.org.slug),
                                )
                              }
                              className="rounded-lg border border-rose-500/35 px-2.5 py-1 font-semibold text-rose-300 hover:bg-rose-950/50"
                            >
                              {t('common.revoke')}
                            </button>
                          </div>
                        ))}
                      </div>
                    </>
                  ) : (
                    <p className="text-xs text-slate-400">
                      Only organization owners and admins can mint or revoke publish API keys.
                    </p>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
