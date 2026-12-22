import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { getCatalog, resolveEntityName, resolveLocalizedText } from '@rbd/catalog';
import {
  type AnyRuleset,
  type CompiledKiller,
  type PublicRulesetProjection,
  exportRulesetText,
  RULE_CATEGORIES,
  type RuleCategory,
} from '@rbd/core';
import { Link, useNavigate, useRouterState } from '@tanstack/react-router';
import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  Ban,
  BookOpen,
  Building2,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronDown,
  Eye,
  Copy,
  FileText,
  Flag,
  History,
  Layers,
  Link2,
  Loader2,
  Lock,
  MapPin,
  Shield,
  Skull,
  Wrench,
} from 'lucide-react';
import { ChangelogCard } from '../components/ChangelogCard';
import { CollapsibleNotes } from '../components/CollapsibleNotes';
import { ColorBadge } from '../components/ColorBadge';
import { EntityIcon } from '../components/EntityIcon';
import { HumanGate } from '../components/HumanGate';
import { ReportModal } from '../components/ReportModal';
import {
  RuleCategoryPanel,
  type RuleCategoryPanelProps,
  type RuleListMode,
} from '../components/RuleCategoryPanel';
import { SearchInput } from '../components/SearchInput';
import { SlotPickerModal, type SlotPickerConfig } from '../components/SlotPickerModal';
import { useI18n } from '../i18n';
import { useErrorMessage } from '../lib/eligibility';
import {
  ApiClientError,
  getProjectPreview,
  getPublicEphemeralEvent,
  getPublicRuleset,
  getSharedPreview,
  publicEventExportUrl,
  publicExportUrl,
} from '../lib/api';
import { downloadText, getDemoRuleset } from '../lib/buildState';
import { mergeChangelog } from '../lib/changelog';
import { useApp } from '../lib/context';
import { loadDisplayScale, saveDisplayScale } from '../lib/displayScale';
import { createSlugFilter } from '../lib/entitySearch';
import { useEntityView } from '../lib/entityView';
import {
  ADDON_ITEM_TYPES,
  GENERAL_RULE_CATEGORIES,
  type AddonItemTypeFilter,
} from '../lib/ruleCategories';
import {
  loadRecentEvents,
  loadRecentRulesets,
  recordRecentEvent,
  recordRecentRuleset,
  removeRecentEvent,
  removeRecentRuleset,
  type RecentEventEntry,
  type RecentRulesetEntry,
} from '../lib/recentRulesets';
import { countRulesetsByStatus, filterPublicRulesets } from '../lib/rulesetFilter';
import type {
  PublicEphemeralEventDetailResponse,
  PublicRulesetDetailResponse,
  RulesetEffectiveStatus,
  SnapshotName,
} from '../lib/types';

/** An unpublished version: a project of the person, or what a preview link shows. */
interface PreviewDetail {
  projection: PublicRulesetProjection;
  updatedAt: number;
  /** Preview links only. */
  expiresAt?: number;
  /** The project's owner only: whether newer files exist. */
  isLatest?: boolean;
}

type ExplorerTab = 'killers' | 'general' | 'groups' | 'changelog';

export function BalancingExplorerPage(): React.JSX.Element {
  const { t, locale } = useI18n();
  const errorMessage = useErrorMessage();
  const navigate = useNavigate();
  const {
    gameLocale,
    human,
    markHumanRequired,
    sandbox,
    publicRulesets,
    publicOrgs,
    setCraftTarget,
    showToast,
  } = useApp();

  const catalog = getCatalog();

  const routeTarget = useRouterState({
    select: (s) => {
      const eventMatch = /^\/e\/([^/]+)$/.exec(s.location.pathname);
      if (eventMatch) {
        return {
          kind: 'event' as const,
          eventId: decodeURIComponent(eventMatch[1]!),
        };
      }
      const shared = /^\/preview\/([^/]+)$/.exec(s.location.pathname);
      if (shared) return { kind: 'shared' as const, token: decodeURIComponent(shared[1]!) };
      const project = /^\/workspace\/([^/]+)\/preview$/.exec(s.location.pathname);
      if (project) {
        return {
          kind: 'project' as const,
          projectId: decodeURIComponent(project[1]!),
          snapshot: (new URLSearchParams(s.location.searchStr).get('snapshot') ?? 'good') as SnapshotName,
        };
      }
      const match = /^\/rules\/([^/]+)\/([^/]+)$/.exec(s.location.pathname);
      if (!match) return null;
      const params = new URLSearchParams(s.location.searchStr);
      const versionTag = params.get('v')?.trim() || undefined;
      return {
        kind: 'public' as const,
        orgSlug: decodeURIComponent(match[1]!),
        rulesetSlug: decodeURIComponent(match[2]!),
        versionTag,
      };
    },
  });

  const [sourceKey, setSourceKey] = useState<string>(() => {
    if (routeTarget?.kind === 'shared' || routeTarget?.kind === 'project') return 'preview';
    if (routeTarget?.kind === 'event') return `event:${routeTarget.eventId}`;
    if (routeTarget?.kind === 'public') return `public:${routeTarget.orgSlug}/${routeTarget.rulesetSlug}`;
    return sandbox.state?.ruleset ? 'sandbox' : 'demo';
  });
  const [publicDetail, setPublicDetail] = useState<PublicRulesetDetailResponse | null>(null);
  const [eventDetail, setEventDetail] = useState<PublicEphemeralEventDetailResponse | null>(null);
  const [preview, setPreview] = useState<PreviewDetail | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [expiredEventNotice, setExpiredEventNotice] = useState<boolean>(false);
  const [loading, setLoading] = useState(false);
  const [statusFilter, setStatusFilter] = useState<RulesetEffectiveStatus>('active');
  const [orgFilter, setOrgFilter] = useState<string>('');
  const [listQuery, setListQuery] = useState<string>('');
  const [recentRulesets, setRecentRulesets] = useState<RecentRulesetEntry[]>(() =>
    loadRecentRulesets(),
  );
  const [recentEvents, setRecentEvents] = useState<RecentEventEntry[]>(() => loadRecentEvents());
  const [copiedLink, setCopiedLink] = useState(false);
  const [reportModalOpen, setReportModalOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<ExplorerTab>('killers');
  const [selectedKillerSlug, setSelectedKillerSlug] = useState<string>('the_trapper');
  const [selectedCategory, setSelectedCategory] = useState<RuleCategory>('survivor_perks');
  const [addonItemType, setAddonItemType] = useState<AddonItemTypeFilter>(
    ADDON_ITEM_TYPES[0] ?? 'med_kit',
  );
  const [showListMode, setShowListMode] = useState<RuleListMode>('banned');
  const [ruleQuery, setRuleQuery] = useState('');
  const [groupQuery, setGroupQuery] = useState('');
  const [displayScale, setDisplayScale] = useState(() => loadDisplayScale('explorer'));
  const [entityView, setEntityView] = useEntityView('explorer');
  const [killerPickerOpen, setKillerPickerOpen] = useState(false);
  const [hideBannedKillers, setHideBannedKillers] = useState(false);
  const [copiedMd, setCopiedMd] = useState(false);

  const loadPublic = useCallback(
    async (orgSlug: string, rulesetSlug: string, versionTag?: string) => {
      setLoading(true);
      setExpiredEventNotice(false);
      setEventDetail(null);
      try {
        const detail = await getPublicRuleset(orgSlug, rulesetSlug, versionTag);
        setPublicDetail(detail);
        setRecentRulesets(
          recordRecentRuleset({
            orgSlug: detail.org.slug,
            orgName: detail.org.name,
            rulesetSlug: detail.ruleset.slug,
            rulesetName: detail.ruleset.name,
            versionTag: detail.versionTag,
            isListed: detail.ruleset.isListed,
          }),
        );
      } catch (err) {
        if (err instanceof ApiClientError && err.status === 403) {
          markHumanRequired();
        } else if (err instanceof ApiClientError && (err.status === 404 || err.status === 410)) {
          setRecentRulesets(removeRecentRuleset(orgSlug, rulesetSlug));
        }
        showToast(err instanceof Error ? err.message : 'Failed to load ruleset.', 'error');
      } finally {
        setLoading(false);
      }
    },
    [markHumanRequired, showToast],
  );

  const loadEvent = useCallback(
    async (eventId: string) => {
      setLoading(true);
      setExpiredEventNotice(false);
      setPublicDetail(null);
      try {
        const detail = await getPublicEphemeralEvent(eventId);
        setEventDetail(detail);
        setRecentEvents(
          recordRecentEvent({
            eventId: detail.event.id,
            name: detail.event.name,
            revision: detail.event.revision,
            endsAt: detail.event.endsAt,
            purgeAt: detail.event.purgeAt,
          }),
        );
      } catch (err) {
        setEventDetail(null);
        if (err instanceof ApiClientError && err.status === 403) {
          markHumanRequired();
        } else if (err instanceof ApiClientError && (err.status === 410 || err.status === 404)) {
          setRecentEvents(removeRecentEvent(eventId));
          if (err.status === 410) {
            setExpiredEventNotice(true);
            return;
          }
        }
        showToast(err instanceof Error ? err.message : 'Failed to load event.', 'error');
      } finally {
        setLoading(false);
      }
    },
    [markHumanRequired, showToast],
  );

  // Load permalink target once human verification succeeds (or immediately when already verified)
  const routeKind = routeTarget?.kind;
  const routeOrgSlug = routeTarget?.kind === 'public' ? routeTarget.orgSlug : undefined;
  const routeRulesetSlug = routeTarget?.kind === 'public' ? routeTarget.rulesetSlug : undefined;
  const routeVersionTag = routeTarget?.kind === 'public' ? routeTarget.versionTag : undefined;
  const routeEventId = routeTarget?.kind === 'event' ? routeTarget.eventId : undefined;
  const sharedToken = routeTarget?.kind === 'shared' ? routeTarget.token : undefined;
  const previewProjectId = routeTarget?.kind === 'project' ? routeTarget.projectId : undefined;
  const previewSnapshot = routeTarget?.kind === 'project' ? routeTarget.snapshot : undefined;
  const isPreview = sharedToken !== undefined || previewProjectId !== undefined;

  // Previews are neither listed nor remembered, and the person who opens a link may not be logged in.
  useEffect(() => {
    if (!isPreview) {
      setPreview(null);
      setPreviewError(null);
      setSourceKey((key) => (key === 'preview' ? 'demo' : key));
      return;
    }
    setSourceKey('preview');
    setPublicDetail(null);
    setEventDetail(null);
    setPreview(null);
    setPreviewError(null);
    if (sharedToken !== undefined && !human.verified) return;
    let current = true;
    setLoading(true);
    const request: Promise<PreviewDetail> =
      sharedToken !== undefined
        ? getSharedPreview(sharedToken)
        : getProjectPreview(previewProjectId!, previewSnapshot).then(({ projection, snapshot, isLatest }) => ({
            projection,
            updatedAt: snapshot.createdAt,
            isLatest,
          }));
    request
      .then((detail) => {
        if (current) setPreview(detail);
      })
      .catch((err: unknown) => {
        if (!current) return;
        if (sharedToken !== undefined && err instanceof ApiClientError && err.status === 403) markHumanRequired();
        else if (sharedToken !== undefined && err instanceof ApiClientError && err.status === 404) {
          setPreviewError(t('preview.gone'));
        } else setPreviewError(errorMessage(err, t('workspace.loadFailed')));
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [isPreview, sharedToken, previewProjectId, previewSnapshot, human.verified, markHumanRequired, errorMessage, t]);

  useEffect(() => {
    if (routeKind === 'event' && routeEventId) {
      setSourceKey(`event:${routeEventId}`);
      if (!human.verified) return;
      void loadEvent(routeEventId);
      return;
    }
    if (routeKind === 'public' && routeOrgSlug && routeRulesetSlug) {
      setSourceKey(`public:${routeOrgSlug}/${routeRulesetSlug}`);
      if (!human.verified) return;
      void loadPublic(routeOrgSlug, routeRulesetSlug, routeVersionTag);
    }
  }, [
    routeKind,
    routeEventId,
    routeOrgSlug,
    routeRulesetSlug,
    routeVersionTag,
    human.verified,
    loadEvent,
    loadPublic,
  ]);

  const statusCounts = useMemo(
    () => countRulesetsByStatus(publicRulesets, orgFilter),
    [publicRulesets, orgFilter],
  );

  const filteredPublicRulesets = useMemo(
    () =>
      filterPublicRulesets(publicRulesets, {
        status: statusFilter,
        orgSlug: orgFilter,
        query: listQuery,
        locale: gameLocale,
      }),
    [publicRulesets, statusFilter, orgFilter, listQuery, gameLocale],
  );

  // Recent unlisted or out-of-filter rulesets so direct-link visitors can jump back easily
  const listedKeys = useMemo(
    () => new Set(filteredPublicRulesets.map((rs) => `${rs.org.slug}/${rs.slug}`)),
    [filteredPublicRulesets],
  );
  const recentExtraRulesets = useMemo(
    () => recentRulesets.filter((entry) => !listedKeys.has(`${entry.orgSlug}/${entry.rulesetSlug}`)),
    [recentRulesets, listedKeys],
  );

  // Auto-select first active published ruleset once available if still on demo and sandbox isn't active
  useEffect(() => {
    if (routeOrgSlug || routeRulesetSlug || routeEventId || isPreview) return;
    if (sourceKey === 'demo' && !sandbox.active && publicRulesets.length > 0) {
      const firstActive =
        publicRulesets.find((rs) => (rs.effectiveStatus ?? 'active') === 'active') ??
        publicRulesets[0]!;
      const nextKey = `public:${firstActive.org.slug}/${firstActive.slug}`;
      setSourceKey(nextKey);
      void loadPublic(firstActive.org.slug, firstActive.slug);
    }
  }, [routeOrgSlug, routeRulesetSlug, routeEventId, isPreview, publicRulesets, sandbox.active, sourceKey, loadPublic]);

  const activeRuleset: AnyRuleset | null = useMemo(() => {
    if (sourceKey === 'sandbox') return sandbox.state?.ruleset ?? null;
    if (sourceKey === 'preview') return preview?.projection ?? null;
    if (sourceKey === 'demo') return getDemoRuleset();
    if (sourceKey.startsWith('public:')) return publicDetail?.projection ?? null;
    if (sourceKey.startsWith('event:')) return eventDetail?.projection ?? null;
    return null;
  }, [sourceKey, sandbox.state?.ruleset, publicDetail, eventDetail, preview]);

  const showGeneral = Boolean(
    activeRuleset && activeRuleset.visibility.showGeneralRules && activeRuleset.general,
  );
  const showGroups = Boolean(
    activeRuleset &&
      activeRuleset.visibility.showGroups &&
      activeRuleset.groups,
  );
  const canDownloadZip = Boolean(activeRuleset?.visibility.allowDataDownload);

  // Guard activeTab if visibility changes
  useEffect(() => {
    if (activeTab === 'general' && !showGeneral) setActiveTab('killers');
    if (activeTab === 'groups' && !showGroups) setActiveTab('killers');
  }, [activeTab, showGeneral, showGroups]);

  const selectedKiller: CompiledKiller | null = useMemo(() => {
    if (!activeRuleset) return null;
    return (
      activeRuleset.killers[selectedKillerSlug] ??
      Object.values(activeRuleset.killers)[0] ??
      null
    );
  }, [activeRuleset, selectedKillerSlug]);

  const handleSourceChange = (val: string) => {
    setSourceKey(val);
    setExpiredEventNotice(false);
    if (val.startsWith('public:')) {
      const [orgSlug, rulesetSlug] = val.slice('public:'.length).split('/');
      if (orgSlug && rulesetSlug) {
        void navigate({
          to: '/rules/$orgSlug/$rulesetSlug',
          params: { orgSlug, rulesetSlug },
          search: {},
        });
        if (routeOrgSlug === orgSlug && routeRulesetSlug === rulesetSlug) {
          void loadPublic(orgSlug, rulesetSlug);
        }
      }
    } else if (val.startsWith('event:')) {
      const eventId = val.slice('event:'.length);
      if (eventId) {
        void navigate({ to: '/e/$eventId', params: { eventId } });
        if (routeEventId === eventId) {
          void loadEvent(eventId);
        }
      }
    } else {
      setPublicDetail(null);
      setEventDetail(null);
      if (routeOrgSlug || routeRulesetSlug || routeEventId) {
        void navigate({ to: '/rules' });
      }
    }
  };

  const handleCopyShareLink = async () => {
    if (typeof window === 'undefined') return;
    let url: URL | null = null;
    if (sourceKey.startsWith('event:') && eventDetail) {
      url = new URL(`/e/${encodeURIComponent(eventDetail.event.id)}`, window.location.origin);
    } else if (publicDetail) {
      url = new URL(
        `/rules/${encodeURIComponent(publicDetail.org.slug)}/${encodeURIComponent(publicDetail.ruleset.slug)}`,
        window.location.origin,
      );
      if (publicDetail.isOutdated) {
        url.searchParams.set('v', publicDetail.versionTag);
      }
    }
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url.toString());
      setCopiedLink(true);
      showToast(t('explorer.share.copied'), 'success');
      window.setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      showToast(url.toString(), 'info');
    }
  };

  const handleCopyMarkdown = async () => {
    if (!activeRuleset) return;
    const md = exportRulesetText(activeRuleset, {
      format: 'discord_markdown',
      locale: gameLocale,
      catalog,
    });
    try {
      await navigator.clipboard.writeText(md);
      setCopiedMd(true);
      showToast(t('common.copied'), 'success');
      window.setTimeout(() => setCopiedMd(false), 2000);
    } catch {
      downloadText(md, `${activeRuleset.slug}-rulebook.md`, 'text/markdown;charset=utf-8');
    }
  };

  const handleDownloadText = () => {
    if (!activeRuleset) return;
    const txt = exportRulesetText(activeRuleset, {
      format: 'plain_text',
      locale: gameLocale,
      catalog,
    });
    downloadText(txt, `${activeRuleset.slug}-rulebook.txt`);
  };

  const handleCraftWithThis = () => {
    if (sourceKey === 'sandbox') {
      setCraftTarget({ kind: 'sandbox' });
      void navigate({ to: '/', search: {} });
    } else if (sourceKey === 'demo') {
      setCraftTarget({ kind: 'demo' });
      void navigate({ to: '/', search: {} });
    } else if (sourceKey.startsWith('event:') && eventDetail) {
      setCraftTarget({ kind: 'event', eventId: eventDetail.event.id });
      void navigate({ to: '/e/$eventId/craft', params: { eventId: eventDetail.event.id } });
    } else if (publicDetail) {
      setCraftTarget({
        kind: 'public',
        orgSlug: publicDetail.org.slug,
        rulesetSlug: publicDetail.ruleset.slug,
        versionTag: publicDetail.versionTag,
      });
      void navigate({
        to: '/',
        search: {
          ruleset: `${publicDetail.org.slug}/${publicDetail.ruleset.slug}`,
          ...(publicDetail.isOutdated ? { v: publicDetail.versionTag } : {}),
        },
      });
    } else {
      void navigate({ to: '/', search: {} });
    }
  };

  const zipDownloadHref = useMemo(() => {
    if (!canDownloadZip) return null;
    // The studio, local or demo, only reviews: `rbd export` creates the bundle.
    if (sourceKey === 'sandbox') return null;
    if (sourceKey.startsWith('event:') && eventDetail) {
      return publicEventExportUrl(eventDetail.event.id, 'zip', gameLocale);
    }
    if (publicDetail) {
      return publicExportUrl(
        publicDetail.org.slug,
        publicDetail.ruleset.slug,
        publicDetail.versionTag,
        'zip',
        gameLocale,
      );
    }
    return null;
  }, [canDownloadZip, sourceKey, eventDetail, publicDetail, gameLocale]);

  const groupNameBySlug = useMemo(() => {
    const map = new Map<string, { name: string; color?: string }>();
    if (activeRuleset?.groups) {
      for (const group of activeRuleset.groups) {
        map.set(group.slug, {
          name: resolveLocalizedText(group.name, gameLocale) || group.slug,
          color: group.color,
        });
      }
    }
    return map;
  }, [activeRuleset, gameLocale]);

  const shownKillerSlug = selectedKiller?.killerSlug ?? null;
  const killerEntity = shownKillerSlug ? catalog.killers[shownKillerSlug] : undefined;
  const killerName = killerEntity
    ? resolveEntityName(killerEntity, gameLocale)
    : (shownKillerSlug ?? '');

  const getGroupBadges = useCallback(
    (killerSlug: string) =>
      (showGroups ? (activeRuleset?.killers[killerSlug]?.groupSlugs ?? []) : []).flatMap((slug) => {
        const group = groupNameBySlug.get(slug);
        return group ? [{ key: slug, label: group.name, color: group.color }] : [];
      }),
    [activeRuleset, showGroups, groupNameBySlug],
  );
  const selectedGroupBadges = shownKillerSlug ? getGroupBadges(shownKillerSlug) : [];

  const killerPickerConfig: SlotPickerConfig | null = useMemo(() => {
    if (!killerPickerOpen || !activeRuleset) return null;
    return {
      title: t('crafter.killer.selectKiller'),
      category: 'killer',
      role: 'killer',
      ruleCategory: 'killers',
      selectedSlug: shownKillerSlug,
      allowClear: false,
      allowedSlugs: new Set(Object.keys(activeRuleset.killers)),
      getBadges: getGroupBadges,
      onSelect: (slug) => {
        if (slug) setSelectedKillerSlug(slug);
      },
    };
  }, [killerPickerOpen, activeRuleset, shownKillerSlug, getGroupBadges, t]);
  const closeKillerPicker = useCallback(() => setKillerPickerOpen(false), []);

  const changelog = useMemo(
    () =>
      mergeChangelog(
        activeRuleset?.changelog ?? [],
        publicDetail?.versionTag,
        publicDetail?.changelogMd,
      ),
    [activeRuleset, publicDetail],
  );

  /** Groups with their matching killers. A search drops the groups without any. */
  const shownGroups = useMemo(() => {
    const groups = activeRuleset?.groups ?? [];
    const matches = createSlugFilter(
      groupQuery,
      'killer',
      groups.flatMap((group) => group.killerSlugs),
      gameLocale,
    );
    if (!matches) return groups;
    return groups
      .map((group) => ({ ...group, killerSlugs: group.killerSlugs.filter(matches) }))
      .filter((group) => group.killerSlugs.length > 0);
  }, [activeRuleset, groupQuery, gameLocale]);

  // Shared by the Per-Killer and General tabs, so that switching tabs keeps the view.
  const rulePanelProps: Omit<RuleCategoryPanelProps, 'scope' | 'categories'> = {
    category: selectedCategory,
    onCategoryChange: (next) => {
      setSelectedCategory(next);
      setRuleQuery('');
    },
    mode: showListMode,
    onModeChange: setShowListMode,
    query: ruleQuery,
    onQueryChange: setRuleQuery,
    scale: displayScale,
    onScaleChange: (next) => {
      setDisplayScale(next);
      saveDisplayScale('explorer', next);
    },
    view: entityView,
    onViewChange: setEntityView,
    addonItemType,
    onAddonItemTypeChange: (next) => {
      setAddonItemType(next);
      setRuleQuery('');
    },
    gameLocale,
  };

  return (
    <div className="space-y-5">
      {/* Human Gate when public backend requires verification */}
      {!human.loading && !human.verified && human.backendAvailable && !sandbox.active && !previewProjectId && (
        <HumanGate />
      )}

      {/* Header & Ruleset Picker */}
      <section className="rounded-2xl border border-slate-800/90 bg-[#111623] p-4 shadow-lg shadow-black/30 sm:p-5">
        {isPreview ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <Eye className="h-5 w-5 text-amber-300" />
              <h1 className="text-lg font-bold text-slate-100 sm:text-xl">
                {(activeRuleset && resolveLocalizedText(activeRuleset.name, gameLocale)) || t('preview.badge')}
              </h1>
              <span className="rounded-full border border-amber-500/50 bg-amber-950/40 px-2.5 py-0.5 text-[11px] font-bold text-amber-200">
                {t('preview.badge')}
              </span>
            </div>
            <div role="note" className="space-y-1 rounded-xl border border-amber-500/45 bg-amber-950/30 px-3.5 py-2.5 text-xs text-amber-100">
              <p className="font-bold">{t('preview.notice')}</p>
              {preview && (
                <p>
                  {t('preview.updatedAt', { date: new Date(preview.updatedAt).toLocaleString(locale) })}
                  {preview.expiresAt !== undefined &&
                    ` · ${t('preview.expiresAt', { date: new Date(preview.expiresAt).toLocaleString(locale) })}`}
                </p>
              )}
              {preview?.isLatest === false && <p>{t('preview.notLatest')}</p>}
            </div>
            {previewProjectId !== undefined && (
              <Link
                to="/workspace/$projectId"
                params={{ projectId: previewProjectId }}
                className="inline-flex items-center gap-1 text-xs font-semibold text-sky-300 hover:text-sky-200"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                {t('preview.back')}
              </Link>
            )}
          </div>
        ) : (
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div className="flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <BookOpen className="h-5 w-5 text-rose-400" />
              <h1 className="text-lg font-bold text-slate-100 sm:text-xl">
                {t('explorer.title')}
              </h1>
              {publicDetail && sourceKey.startsWith('public:') && (
                <>
                  {publicDetail.ruleset.effectiveStatus === 'archived' && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-950/40 px-2.5 py-0.5 text-[11px] font-semibold text-amber-200">
                      <Archive className="h-3 w-3" />
                      {t('explorer.status.archived')}
                    </span>
                  )}
                  {!publicDetail.ruleset.isListed && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-slate-700 bg-slate-800/80 px-2.5 py-0.5 text-[11px] font-semibold text-slate-300">
                      <Link2 className="h-3 w-3" />
                      {t('explorer.status.unlisted')}
                    </span>
                  )}
                  {publicDetail.ruleset.lifecycleMode === 'event' && publicDetail.ruleset.endsAt && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-sky-500/35 bg-sky-950/35 px-2.5 py-0.5 text-[11px] font-medium text-sky-200">
                      <CalendarClock className="h-3 w-3" />
                      {t('explorer.status.eventEnds', {
                        date: new Date(publicDetail.ruleset.endsAt).toLocaleDateString(),
                      })}
                    </span>
                  )}
                </>
              )}
            </div>

            {/* Public Ruleset Discovery Filters (Status + Verified Org + Search) */}
            {publicRulesets.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <div
                  className="inline-flex rounded-xl border border-slate-800 bg-[#0b0f19] p-0.5 text-xs"
                  role="group"
                  aria-label={t('explorer.filter.statusLabel')}
                >
                  <button
                    type="button"
                    onClick={() => setStatusFilter('active')}
                    className={`rounded-lg px-2.5 py-1 font-semibold transition ${
                      statusFilter === 'active'
                        ? 'bg-rose-600/25 text-rose-200 ring-1 ring-rose-500/40'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {t('explorer.filter.active', { count: statusCounts.active })}
                  </button>
                  <button
                    type="button"
                    onClick={() => setStatusFilter('archived')}
                    className={`rounded-lg px-2.5 py-1 font-semibold transition ${
                      statusFilter === 'archived'
                        ? 'bg-amber-600/25 text-amber-200 ring-1 ring-amber-500/40'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {t('explorer.filter.archived', { count: statusCounts.archived })}
                  </button>
                </div>

                {publicOrgs.length > 0 && (
                  <label className="inline-flex items-center gap-1.5 rounded-xl border border-slate-800 bg-[#0b0f19] px-2.5 py-1 text-xs text-slate-300">
                    <Building2 className="h-3.5 w-3.5 text-slate-400" />
                    <select
                      aria-label={t('explorer.filter.orgLabel')}
                      value={orgFilter}
                      onChange={(e) => setOrgFilter(e.target.value)}
                      className="bg-transparent text-xs font-medium text-slate-200 focus:outline-none"
                    >
                      <option value="" className="bg-[#0b0f19]">
                        {t('explorer.filter.allOrgs')}
                      </option>
                      {publicOrgs.map((org) => (
                        <option key={org.slug} value={org.slug} className="bg-[#0b0f19]">
                          {org.name} ({statusFilter === 'active' ? org.activeCount : org.archivedCount})
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                <div className="min-w-[180px] flex-1 sm:max-w-xs">
                  <SearchInput
                    value={listQuery}
                    onChange={setListQuery}
                    placeholder={t('explorer.filter.searchPlaceholder')}
                  />
                </div>
              </div>
            )}

            <div className="flex flex-col gap-2 sm:flex-row">
              <select
                aria-label={t('explorer.selectRuleset')}
                value={sourceKey}
                onChange={(e) => handleSourceChange(e.target.value)}
                className="flex-1 rounded-xl border border-slate-700/80 bg-[#0b0f19] px-3 py-2 text-sm text-slate-100 focus:border-rose-500/70 focus:outline-none"
              >
                {sandbox.state?.ruleset && (
                  <option value="sandbox">
                    ⚡{' '}
                    {sandbox.mode === 'demo'
                      ? t('crafter.balancing.demoSandbox')
                      : t('crafter.balancing.sandbox')}{' '}
                    ({sandbox.state.ruleset.slug})
                  </option>
                )}
                {sourceKey.startsWith('public:') &&
                  publicDetail &&
                  !listedKeys.has(`${publicDetail.org.slug}/${publicDetail.ruleset.slug}`) &&
                  !recentExtraRulesets.some(
                    (r) =>
                      r.orgSlug === publicDetail.org.slug &&
                      r.rulesetSlug === publicDetail.ruleset.slug,
                  ) && (
                    <option value={`public:${publicDetail.org.slug}/${publicDetail.ruleset.slug}`}>
                      {publicDetail.org.name} —{' '}
                      {resolveLocalizedText(publicDetail.ruleset.name, gameLocale) ||
                        publicDetail.ruleset.slug}{' '}
                      ({publicDetail.versionTag})
                    </option>
                  )}
                {filteredPublicRulesets.length > 0 && (
                  <optgroup
                    label={
                      statusFilter === 'active'
                        ? t('explorer.filter.groupActive')
                        : t('explorer.filter.groupArchived')
                    }
                  >
                    {filteredPublicRulesets.map((rs) => (
                      <option key={rs.id} value={`public:${rs.org.slug}/${rs.slug}`}>
                        {rs.org.name} — {resolveLocalizedText(rs.name, gameLocale) || rs.slug} (
                        {rs.latestVersionTag})
                      </option>
                    ))}
                  </optgroup>
                )}
                {recentExtraRulesets.length > 0 && (
                  <optgroup label={t('explorer.filter.groupRecent')}>
                    {recentExtraRulesets.map((entry) => (
                      <option
                        key={`${entry.orgSlug}/${entry.rulesetSlug}`}
                        value={`public:${entry.orgSlug}/${entry.rulesetSlug}`}
                      >
                        {entry.orgName} —{' '}
                        {resolveLocalizedText(entry.rulesetName, gameLocale) || entry.rulesetSlug} (
                        {entry.versionTag})
                      </option>
                    ))}
                  </optgroup>
                )}
                {sourceKey.startsWith('event:') &&
                  eventDetail &&
                  !recentEvents.some((e) => e.eventId === eventDetail.event.id) && (
                    <option value={`event:${eventDetail.event.id}`}>
                      {t('events.temporaryPrefix')}{' '}
                      {resolveLocalizedText(eventDetail.event.name, gameLocale) ||
                        eventDetail.event.id}{' '}
                      (rev-{eventDetail.event.revision})
                    </option>
                  )}
                {recentEvents.length > 0 && (
                  <optgroup label={t('events.recentGroup')}>
                    {recentEvents.map((entry) => (
                      <option key={entry.eventId} value={`event:${entry.eventId}`}>
                        {t('events.temporaryPrefix')}{' '}
                        {resolveLocalizedText(entry.name, gameLocale) || entry.eventId} (rev-
                        {entry.revision})
                      </option>
                    ))}
                  </optgroup>
                )}
                <option value="demo">✨ {t('crafter.balancing.demo')}</option>
              </select>

              {sourceKey.startsWith('public:') && publicDetail && (
                <select
                  aria-label={t('explorer.version')}
                  value={publicDetail.versionTag}
                  onChange={(e) => {
                    const nextTag = e.target.value;
                    void navigate({
                      to: '/rules/$orgSlug/$rulesetSlug',
                      params: {
                        orgSlug: publicDetail.org.slug,
                        rulesetSlug: publicDetail.ruleset.slug,
                      },
                      search: nextTag === publicDetail.latestVersionTag ? {} : { v: nextTag },
                    });
                    void loadPublic(
                      publicDetail.org.slug,
                      publicDetail.ruleset.slug,
                      nextTag,
                    );
                  }}
                  className="rounded-xl border border-slate-700/80 bg-[#0b0f19] px-3 py-2 font-mono text-xs text-slate-100 focus:border-rose-500/70 focus:outline-none sm:w-36"
                >
                  {publicDetail.versions.map((v) => (
                    <option key={v.versionTag} value={v.versionTag}>
                      {v.versionTag}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>

          {/* Action bar */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!activeRuleset}
              onClick={handleCraftWithThis}
              className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-rose-500 disabled:opacity-50 sm:text-sm"
            >
              <Wrench className="h-4 w-4" />
              <span>{t('explorer.export.craftWithThis')}</span>
            </button>

            {((sourceKey.startsWith('public:') && publicDetail) ||
              (sourceKey.startsWith('event:') && eventDetail)) && (
              <>
                <button
                  type="button"
                  onClick={() => void handleCopyShareLink()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800/80 px-3 py-2 text-xs font-medium text-slate-200 transition hover:border-slate-500"
                >
                  {copiedLink ? (
                    <Check className="h-4 w-4 text-emerald-400" />
                  ) : (
                    <Link2 className="h-4 w-4" />
                  )}
                  <span>{t('explorer.share.copyLink')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setReportModalOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-800 bg-[#0b0f19] px-3 py-2 text-xs font-medium text-slate-400 transition hover:border-rose-500/60 hover:text-rose-200"
                >
                  <Flag className="h-3.5 w-3.5" />
                  <span>{t('report.button')}</span>
                </button>
              </>
            )}

            <button
              type="button"
              disabled={!activeRuleset}
              onClick={() => void handleCopyMarkdown()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800/80 px-3 py-2 text-xs font-medium text-slate-200 transition hover:border-slate-500"
            >
              {copiedMd ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />}
              <span>{t('explorer.export.markdown')}</span>
            </button>

            <button
              type="button"
              disabled={!activeRuleset}
              onClick={handleDownloadText}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800/80 px-3 py-2 text-xs font-medium text-slate-200 transition hover:border-slate-500"
            >
              <FileText className="h-4 w-4" />
              <span>{t('explorer.export.text')}</span>
            </button>

            {zipDownloadHref ? (
              <a
                href={zipDownloadHref}
                download
                className="inline-flex items-center gap-1.5 rounded-xl border border-sky-500/40 bg-sky-950/40 px-3 py-2 text-xs font-semibold text-sky-200 transition hover:bg-sky-900/50"
              >
                <Archive className="h-4 w-4" />
                <span>{t('explorer.export.zip')}</span>
              </a>
            ) : sourceKey === 'sandbox' && sandbox.active ? null : (
              <span
                title={t('explorer.export.downloadDisabled')}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-800 bg-[#0b0f19] px-3 py-2 text-xs text-slate-500"
              >
                <Lock className="h-3.5 w-3.5" />
                <span>.zip</span>
              </span>
            )}
          </div>
        </div>
        )}

        {/* Outdated version warning */}
        {publicDetail?.isOutdated && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-950/35 px-3.5 py-2.5 text-xs text-amber-200">
            <span className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-400" />
              {t('crafter.balancing.outdatedWarning', {
                current: publicDetail.versionTag,
                latest: publicDetail.latestVersionTag,
              })}
            </span>
            <button
              type="button"
              onClick={() =>
                void loadPublic(
                  publicDetail.org.slug,
                  publicDetail.ruleset.slug,
                  publicDetail.latestVersionTag,
                )
              }
              className="rounded-lg bg-amber-500 px-2.5 py-1 text-xs font-bold text-slate-950"
            >
              {t('crafter.balancing.switchLatest', { latest: publicDetail.latestVersionTag })}
            </button>
          </div>
        )}

        {/* Temporary (unverified) event banner */}
        {sourceKey.startsWith('event:') && eventDetail && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-violet-500/40 bg-violet-950/30 px-3.5 py-2.5 text-xs text-violet-100">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full border border-violet-400/50 bg-violet-900/60 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-violet-200">
                {t('events.unverifiedBadge')}
              </span>
              <span>
                {eventDetail.event.effectiveStatus === 'archived'
                  ? t('events.gracePeriodNotice', {
                      purgeDate: new Date(eventDetail.event.purgeAt).toLocaleDateString(),
                    })
                  : t('events.activePeriodNotice', {
                      endDate: new Date(eventDetail.event.endsAt).toLocaleDateString(),
                    })}
              </span>
            </div>
            <span className="font-mono text-[11px] text-violet-300">
              rev-{eventDetail.event.revision}
            </span>
          </div>
        )}

        {/* Active hotfix notice */}
        {activeRuleset?.hotfix && (
          <div className="mt-3 rounded-xl border border-rose-500/35 bg-rose-950/25 px-3.5 py-2 text-xs text-rose-200">
            <span className="font-bold uppercase tracking-wider text-rose-400">Hotfix Active: </span>
            {activeRuleset.hotfix.reason || 'Emergency balance overlay applied.'}
          </div>
        )}
      </section>

      {loading && (
        <div className="flex items-center justify-center py-16 text-slate-400">
          <Loader2 className="mr-2 h-5 w-5 animate-spin" />
          <span>{t('common.loading')}</span>
        </div>
      )}

      {!loading && isPreview && previewError && (
        <section role="alert" className="rounded-2xl border border-amber-500/40 bg-amber-950/25 p-8 text-center text-sm text-amber-100">
          {previewError}
        </section>
      )}

      {!loading && expiredEventNotice && (
        <section className="rounded-2xl border border-amber-500/40 bg-amber-950/25 p-8 text-center">
          <CalendarClock className="mx-auto h-10 w-10 text-amber-400" />
          <h2 className="mt-3 text-lg font-bold text-amber-100">{t('events.expiredTitle')}</h2>
          <p className="mx-auto mt-2 max-w-md text-sm text-amber-200/80">
            {t('events.expiredDescription')}
          </p>
        </section>
      )}

      {!loading && activeRuleset && (
        <>
          {/* Section Tabs (strictly respecting VisibilityPolicy) */}
          <div className="flex gap-1.5 overflow-x-auto pb-1">
            <button
              type="button"
              onClick={() => setActiveTab('killers')}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-4 py-2 text-xs font-semibold sm:text-sm ${
                activeTab === 'killers'
                  ? 'border-rose-500 bg-rose-600 text-white'
                  : 'border-slate-800 bg-[#111623] text-slate-300 hover:border-slate-700'
              }`}
            >
              <Skull className="h-4 w-4" />
              {t('explorer.tab.killers')}
            </button>

            {showGeneral && (
              <button
                type="button"
                onClick={() => setActiveTab('general')}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-4 py-2 text-xs font-semibold sm:text-sm ${
                  activeTab === 'general'
                    ? 'border-rose-500 bg-rose-600 text-white'
                    : 'border-slate-800 bg-[#111623] text-slate-300 hover:border-slate-700'
                }`}
              >
                <Shield className="h-4 w-4" />
                {t('explorer.tab.general')}
              </button>
            )}

            {showGroups && (
              <button
                type="button"
                onClick={() => setActiveTab('groups')}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-4 py-2 text-xs font-semibold sm:text-sm ${
                  activeTab === 'groups'
                    ? 'border-rose-500 bg-rose-600 text-white'
                    : 'border-slate-800 bg-[#111623] text-slate-300 hover:border-slate-700'
                }`}
              >
                <Layers className="h-4 w-4" />
                {t('explorer.tab.groups')}
              </button>
            )}

            <button
              type="button"
              onClick={() => setActiveTab('changelog')}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-4 py-2 text-xs font-semibold sm:text-sm ${
                activeTab === 'changelog'
                  ? 'border-rose-500 bg-rose-600 text-white'
                  : 'border-slate-800 bg-[#111623] text-slate-300 hover:border-slate-700'
              }`}
            >
              <History className="h-4 w-4" />
              {t('explorer.tab.changelog')}
            </button>
          </div>

          {/* PER-KILLER RULES TAB */}
          {activeTab === 'killers' && selectedKiller && (
            <div className="space-y-4">
              <div className="rounded-2xl border border-slate-800 bg-[#111623] p-4 sm:p-5">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  <h2 className="min-w-0">
                    <button
                      type="button"
                      aria-haspopup="dialog"
                      title={t('explorer.killer.change')}
                      onClick={() => setKillerPickerOpen(true)}
                      className="group flex max-w-full items-center gap-3 rounded-xl border border-slate-700 bg-[#0b0f19] p-2 pr-3 text-left transition hover:border-rose-500/70 hover:bg-[#161d2e]"
                    >
                      <EntityIcon
                        category="killer"
                        slug={selectedKiller.killerSlug}
                        label={killerName}
                        alt=""
                        className="h-14 w-14 shrink-0"
                      />
                      <span className="min-w-0">
                        <span className="block break-words text-lg font-bold text-white">
                          {killerName}
                        </span>
                        <span className="block text-xs font-normal text-slate-400 group-hover:text-rose-300">
                          {t('explorer.killer.change')}
                        </span>
                      </span>
                      <ChevronDown
                        className="h-5 w-5 shrink-0 text-slate-400 group-hover:text-rose-300"
                        aria-hidden="true"
                      />
                    </button>
                  </h2>
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    {selectedGroupBadges.map(({ key, ...badge }) => (
                      <ColorBadge key={key} {...badge} />
                    ))}
                    <span
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-semibold ${
                        selectedKiller.status === 'allowed'
                          ? 'border-emerald-500/40 bg-emerald-950/40 text-emerald-300'
                          : 'border-rose-500/40 bg-rose-950/40 text-rose-300'
                      }`}
                    >
                      {selectedKiller.status === 'allowed' ? (
                        <>
                          <CheckCircle2 className="h-3 w-3" />
                          {t('explorer.killer.permitted')}
                        </>
                      ) : (
                        <>
                          <Ban className="h-3 w-3" />
                          {t('explorer.killer.disabled')}
                        </>
                      )}
                    </span>

                    <span className="rounded-md border border-slate-700 bg-slate-900 px-2 py-0.5 text-slate-300">
                      {t('explorer.killer.antiFacecamp')}:{' '}
                      <strong
                        className={
                          selectedKiller.antiFacecampPermitted
                            ? 'text-emerald-300'
                            : 'text-slate-400'
                        }
                      >
                        {selectedKiller.antiFacecampPermitted
                          ? t('explorer.killer.permitted')
                          : t('explorer.killer.disabled')}
                      </strong>
                    </span>
                  </div>
                </div>

                {/* Notes */}
                {selectedKiller.notes && (
                  <div className="mt-4">
                    <CollapsibleNotes
                      key={selectedKiller.killerSlug}
                      text={resolveLocalizedText(selectedKiller.notes, gameLocale)}
                    />
                  </div>
                )}

                {/* Maps */}
                <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-slate-800 pt-3 text-xs">
                  <h3 className="flex items-center gap-1.5 font-bold uppercase tracking-wider text-slate-400">
                    <MapPin className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
                    {t('explorer.killer.maps')}
                  </h3>
                  {!selectedKiller.mapsRestricted ? (
                    <p className="text-slate-300">{t('explorer.killer.allMaps')}</p>
                  ) : (
                    <ul className="flex flex-wrap gap-1.5">
                      {selectedKiller.maps.allowed.map((mapSlug) => (
                        <li
                          key={mapSlug}
                          className="rounded-md border border-sky-500/30 bg-sky-950/40 px-2 py-0.5 text-sky-200"
                        >
                          {catalog.maps[mapSlug]
                            ? resolveEntityName(catalog.maps[mapSlug]!, gameLocale)
                            : mapSlug}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              <RuleCategoryPanel
                {...rulePanelProps}
                scope={selectedKiller}
                categories={RULE_CATEGORIES}
              />
            </div>
          )}

          {/* GENERAL RULES TAB */}
          {activeTab === 'general' && showGeneral && activeRuleset.general && (
            <div className="space-y-4">
              {activeRuleset.general.notes && (
                <CollapsibleNotes
                  key={sourceKey}
                  text={resolveLocalizedText(activeRuleset.general.notes, gameLocale)}
                />
              )}

              {activeRuleset.baseline ? (
                <RuleCategoryPanel
                  {...rulePanelProps}
                  scope={activeRuleset.baseline}
                  categories={GENERAL_RULE_CATEGORIES}
                />
              ) : (
                <p className="rounded-2xl border border-slate-800 bg-[#111623] p-6 text-center text-sm text-slate-400">
                  {t('explorer.general.noBaseline')}
                </p>
              )}
            </div>
          )}

          {/* GROUPS TAB */}
          {activeTab === 'groups' && showGroups && activeRuleset.groups && (
            <div className="space-y-4">
              <SearchInput
                value={groupQuery}
                onChange={setGroupQuery}
                placeholder={t('explorer.groups.search')}
                className="sm:max-w-sm"
              />
              {shownGroups.length === 0 && (
                <p role="status" className="py-6 text-center text-sm text-slate-400">
                  {groupQuery.trim()
                    ? t('explorer.groups.noMatches', { query: groupQuery.trim() })
                    : t('common.none')}
                </p>
              )}
              <div className="grid gap-4 md:grid-cols-2">
                {shownGroups.map((group) => (
                  <div
                    key={group.slug}
                    className="rounded-2xl border border-slate-800 bg-[#111623] p-4"
                  >
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span
                          className="h-3 w-3 rounded-full"
                          style={{ backgroundColor: group.color ?? '#94a3b8' }}
                        />
                        <h3 className="text-base font-bold text-slate-100">
                          {resolveLocalizedText(group.name, gameLocale) || group.slug}
                        </h3>
                      </div>
                      <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-xs text-slate-300">
                        {t('explorer.groups.killerCount', { count: group.killerSlugs.length })}
                      </span>
                    </div>
                    {group.notes && (
                      <p className="mb-3 text-xs text-slate-400">
                        {resolveLocalizedText(group.notes, gameLocale)}
                      </p>
                    )}
                    <div className="flex flex-wrap gap-1.5">
                      {group.killerSlugs.length === 0 ? (
                        <span className="text-xs text-slate-500">{t('common.none')}</span>
                      ) : (
                        group.killerSlugs.map((slug) => (
                          <button
                            key={slug}
                            type="button"
                            onClick={() => {
                              setSelectedKillerSlug(slug);
                              setActiveTab('killers');
                            }}
                            className="rounded-lg border border-slate-700 bg-[#0b0f19] px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:border-rose-500/60"
                          >
                            {catalog.killers[slug]
                              ? resolveEntityName(catalog.killers[slug]!, gameLocale)
                              : slug}
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* CHANGELOG TAB */}
          {activeTab === 'changelog' && (
            <div className="space-y-3">
              {changelog.length === 0 ? (
                <div className="rounded-2xl border border-slate-800 bg-[#111623] p-6 text-center text-sm text-slate-400">
                  {t('common.none')}
                </div>
              ) : (
                changelog.map((entry, idx) => (
                  <ChangelogCard
                    key={`${sourceKey}-${entry.version}-${idx}`}
                    entry={entry}
                    gameLocale={gameLocale}
                    isCurrent={entry.version === publicDetail?.versionTag}
                  />
                ))
              )}
            </div>
          )}

          <SlotPickerModal
            config={killerPickerConfig}
            ruleset={activeRuleset}
            gameLocale={gameLocale}
            hideBanned={hideBannedKillers}
            onToggleHideBanned={setHideBannedKillers}
            onClose={closeKillerPicker}
          />
        </>
      )}

      {reportModalOpen && sourceKey.startsWith('event:') && eventDetail && (
        <ReportModal
          targetType="ephemeral_ruleset"
          targetId={eventDetail.event.id}
          targetLabel={`/e/${eventDetail.event.id}`}
          onClose={() => setReportModalOpen(false)}
          onSubmitted={() => showToast(t('report.submitted'), 'success')}
        />
      )}

      {reportModalOpen && sourceKey.startsWith('public:') && publicDetail && (
        <ReportModal
          targetType="ruleset"
          targetId={publicDetail.ruleset.id}
          targetLabel={`${publicDetail.org.slug}/${publicDetail.ruleset.slug}`}
          onClose={() => setReportModalOpen(false)}
          onSubmitted={() => showToast(t('report.submitted'), 'success')}
        />
      )}
    </div>
  );
}
