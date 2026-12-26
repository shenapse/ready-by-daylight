import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { getCatalog, resolveEntityName, resolveLocalizedText } from '@rbd/catalog';
import { type AnyRuleset, type BuildLoadout, type BuildMode, validateBuild } from '@rbd/core';
import {
  readBuildSheetFromBlob,
  type BuildSheetComplianceSummary,
} from '@rbd/sheet';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import {
  AlertTriangle,
  ArrowLeftRight,
  Building2,
  CheckCircle2,
  Download,
  FileImage,
  Loader2,
  RotateCcw,
  Shield,
  Skull,
  Upload,
  User,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { DisplaySizeSlider } from '../components/DisplaySizeSlider';
import { EntityViewSwitch } from '../components/EntityViewSwitch';
import { ExportSheetDialog, type ExportSheetDialogProps } from '../components/ExportSheetDialog';
import { EntityIcon } from '../components/EntityIcon';
import { LoadoutCard } from '../components/LoadoutCard';
import { OrganizerNotes } from '../components/OrganizerNotes';
import { OrganizerPromo } from '../components/OrganizerPromo';
import { SlotPickerModal } from '../components/SlotPickerModal';
import { KILLER_CHARACTER_SLOT, useSlotPicker } from '../components/useSlotPicker';
import { useSlotSwap } from '../components/useSlotSwap';
import { useI18n } from '../i18n';
import { ApiClientError, getPublicEphemeralEvent, getPublicRuleset } from '../lib/api';
import {
  buildBalancingContext,
  createInitialBuild,
  DEFAULT_KILLER_SLUG,
  defaultKillerSlug,
  describeViolationSource,
  getDemoRuleset,
  getSlotViolations,
  loadDraftFromStorage,
  localizeViolation,
  normalizeBuild,
  normalizeRoster,
  openBuild,
  replaceDefaultKiller,
  saveDraftToStorage,
  switchBuildMode,
  updateRoster,
} from '../lib/buildState';
import { useApp } from '../lib/context';
import {
  loadHideBanned,
  loadSelection,
  type SavedSelection,
  saveHideBanned,
  saveSelection,
  toSavedSelection,
} from '../lib/crafterStorage';
import { useErrorMessage } from '../lib/eligibility';
import { loadDisplayScale, saveDisplayScale } from '../lib/displayScale';
import { useEntityView } from '../lib/entityView';
import {
  clearPlayer,
  getRuleKillerSlug,
  setPlayerLabel,
  type PlayerRef,
  type SlotContent,
} from '../lib/loadout';
import { getOrganizerNotes, hasOrganizerNotes } from '../lib/organizerNotes';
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
import {
  countRulesetsByStatus,
  filterPublicRulesets,
  parseRulesetParam,
} from '../lib/rulesetFilter';
import type {
  BalancingSelection,
  PublicEphemeralEventDetailResponse,
  PublicRulesetDetailResponse,
  RulesetEffectiveStatus,
} from '../lib/types';
import { SELECTED_SEGMENT, SELECTED_TAB } from '../components/ui';

const MODE_TABS: { mode: BuildMode; icon: LucideIcon }[] = [
  { mode: 'solo_killer', icon: Skull },
  { mode: 'solo_survivor', icon: User },
  { mode: 'survivor_squad', icon: Users },
];

export function BuildCrafterPage(): React.JSX.Element {
  const { t, locale } = useI18n();
  const errorMessage = useErrorMessage();
  const navigate = useNavigate();
  const {
    gameLocale,
    sandbox,
    publicRulesets,
    publicOrgs,
    craftTarget,
    clearCraftTarget,
    showToast,
  } = useApp();

  const catalog = getCatalog();

  const urlTarget = useRouterState({
    select: (s) => {
      const eventPathMatch = /^\/e\/([^/]+)\/craft$/.exec(s.location.pathname);
      if (eventPathMatch) {
        return { kind: 'event' as const, eventId: decodeURIComponent(eventPathMatch[1]!) };
      }
      if (s.location.pathname !== '/') return null;
      const params = new URLSearchParams(s.location.searchStr);
      const eventQuery = params.get('event')?.trim();
      if (eventQuery) {
        return { kind: 'event' as const, eventId: eventQuery };
      }
      const parsed = parseRulesetParam(params.get('ruleset') ?? undefined);
      if (!parsed) return null;
      return {
        kind: 'public' as const,
        ...parsed,
        versionTag: params.get('v')?.trim() || undefined,
      };
    },
  });

  const initialDraft = useMemo(() => loadDraftFromStorage(), []);
  const [build, setBuild] = useState<BuildLoadout>(initialDraft.build);
  const [title, setTitle] = useState<string>(initialDraft.title);
  // Players hidden by the current mode, so that switching back restores them.
  const [roster, setRoster] = useState(initialDraft.roster);

  // Balancing selection
  const [selection, setSelectionState] = useState<BalancingSelection>({ kind: 'unrestricted' });
  // The ruleset of the last visit, until it is loaded or another one is chosen.
  const [pending, setPending] = useState<SavedSelection | null>(() =>
    urlTarget || craftTarget ? null : loadSelection(),
  );
  // Counts choices, so that a slow answer never replaces a later one.
  const choiceRef = useRef(0);
  const setSelection = useCallback((next: BalancingSelection) => {
    choiceRef.current += 1;
    setSelectionState(next);
    setPending(null);
    saveSelection(toSavedSelection(next));
  }, []);
  const [publicDetail, setPublicDetail] = useState<PublicRulesetDetailResponse | null>(null);
  const [eventDetail, setEventDetail] = useState<PublicEphemeralEventDetailResponse | null>(null);
  const [loadingRuleset, setLoadingRuleset] = useState(false);
  const [statusFilter, setStatusFilter] = useState<RulesetEffectiveStatus>('active');
  const [orgFilter, setOrgFilter] = useState<string>('');
  const [recentRulesets, setRecentRulesets] = useState<RecentRulesetEntry[]>(() =>
    loadRecentRulesets(),
  );
  const [recentEvents, setRecentEvents] = useState<RecentEventEntry[]>(() => loadRecentEvents());

  const [loadoutScale, setLoadoutScale] = useState(() => loadDisplayScale('loadout'));
  const [entityView, setEntityView] = useEntityView('crafter');

  const [hideBanned, setHideBanned] = useState(loadHideBanned);

  // PNG export / drag-drop import state
  const [isExportOpen, setIsExportOpen] = useState(false);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [importBanner, setImportBanner] = useState<{ tone: 'success' | 'error'; text: string } | null>(
    null,
  );
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const violationsRef = useRef<HTMLElement | null>(null);
  const rulesetFieldId = useId();

  // Persist draft in localStorage
  useEffect(() => {
    saveDraftToStorage({ title, build, roster });
  }, [title, build, roster]);

  /** The ruleset of the last visit is gone for good, so don't ask for it again. */
  const forgetPending = useCallback(() => {
    setPending((current) => {
      if (current) saveSelection(null);
      return null;
    });
  }, []);

  // Helper to load a published org ruleset + optional pinned version
  const loadPublicRuleset = useCallback(
    async (
      orgSlug: string,
      rulesetSlug: string,
      versionTag?: string,
      options?: { silentErrorToast?: boolean },
    ): Promise<boolean> => {
      const choice = ++choiceRef.current;
      setLoadingRuleset(true);
      try {
        const detail = await getPublicRuleset(orgSlug, rulesetSlug, versionTag);
        if (choice !== choiceRef.current) return true;
        setPublicDetail(detail);
        setEventDetail(null);
        setSelection({
          kind: 'public',
          orgSlug: detail.org.slug,
          orgName: detail.org.name,
          rulesetSlug: detail.ruleset.slug,
          rulesetName: detail.ruleset.name,
          versionTag: detail.versionTag,
          latestVersionTag: detail.latestVersionTag,
          isOutdated: detail.isOutdated,
        });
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
        return true;
      } catch (err) {
        if (choice !== choiceRef.current) return true;
        if (err instanceof ApiClientError && (err.status === 404 || err.status === 410)) {
          setRecentRulesets(removeRecentRuleset(orgSlug, rulesetSlug));
          forgetPending();
        }
        if (!options?.silentErrorToast) {
          showToast(
            errorMessage(err, t('crafter.balancing.loadFailed')),
            'error',
          );
        }
        return false;
      } finally {
        setLoadingRuleset(false);
      }
    },
    [showToast, errorMessage, t],
  );

  const loadEventRuleset = useCallback(
    async (eventId: string, options?: { silentErrorToast?: boolean }): Promise<boolean> => {
      const choice = ++choiceRef.current;
      setLoadingRuleset(true);
      try {
        const detail = await getPublicEphemeralEvent(eventId);
        if (choice !== choiceRef.current) return true;
        setEventDetail(detail);
        setPublicDetail(null);
        setSelection({
          kind: 'event',
          eventId: detail.event.id,
          eventName: detail.event.name,
          revision: detail.event.revision,
          endsAt: detail.event.endsAt,
          purgeAt: detail.event.purgeAt,
          effectiveStatus: detail.event.effectiveStatus,
        });
        setRecentEvents(
          recordRecentEvent({
            eventId: detail.event.id,
            name: detail.event.name,
            revision: detail.event.revision,
            endsAt: detail.event.endsAt,
            purgeAt: detail.event.purgeAt,
          }),
        );
        return true;
      } catch (err) {
        if (choice !== choiceRef.current) return true;
        if (err instanceof ApiClientError && (err.status === 404 || err.status === 410)) {
          setRecentEvents(removeRecentEvent(eventId));
          forgetPending();
        }
        if (!options?.silentErrorToast) {
          showToast(
            errorMessage(err, t('crafter.balancing.loadFailed')),
            'error',
          );
        }
        return false;
      } finally {
        setLoadingRuleset(false);
      }
    },
    [showToast, errorMessage, t],
  );

  // Load ruleset or event specified via URL
  const urlKind = urlTarget?.kind;
  const urlOrgSlug = urlTarget?.kind === 'public' ? urlTarget.orgSlug : undefined;
  const urlRulesetSlug = urlTarget?.kind === 'public' ? urlTarget.rulesetSlug : undefined;
  const urlVersionTag = urlTarget?.kind === 'public' ? urlTarget.versionTag : undefined;
  const urlEventId = urlTarget?.kind === 'event' ? urlTarget.eventId : undefined;
  useEffect(() => {
    if (urlKind === 'event' && urlEventId) {
      void loadEventRuleset(urlEventId);
      return;
    }
    if (urlKind === 'public' && urlOrgSlug && urlRulesetSlug) {
      void loadPublicRuleset(urlOrgSlug, urlRulesetSlug, urlVersionTag);
    }
  }, [
    urlKind,
    urlEventId,
    urlOrgSlug,
    urlRulesetSlug,
    urlVersionTag,
    loadEventRuleset,
    loadPublicRuleset,
  ]);

  // Return to the ruleset of the last visit
  useEffect(() => {
    if (!pending) return;
    if (pending.kind === 'demo') {
      setSelection({ kind: 'demo' });
    } else if (pending.kind === 'sandbox') {
      if (sandbox.state?.ruleset) setSelection({ kind: 'sandbox' });
    } else if (pending.kind === 'event') {
      void loadEventRuleset(pending.eventId);
    } else {
      void loadPublicRuleset(pending.orgSlug, pending.rulesetSlug, pending.versionTag);
    }
  }, [pending, sandbox.state?.ruleset, setSelection, loadEventRuleset, loadPublicRuleset]);

  const statusCounts = useMemo(
    () => countRulesetsByStatus(publicRulesets, orgFilter),
    [publicRulesets, orgFilter],
  );

  const filteredPublicRulesets = useMemo(
    () =>
      filterPublicRulesets(publicRulesets, {
        status: statusFilter,
        orgSlug: orgFilter,
        query: '',
        locale: gameLocale,
      }),
    [publicRulesets, statusFilter, orgFilter, gameLocale],
  );

  const listedKeys = useMemo(
    () => new Set(filteredPublicRulesets.map((rs) => `${rs.org.slug}/${rs.slug}`)),
    [filteredPublicRulesets],
  );
  const recentExtraRulesets = useMemo(
    () => recentRulesets.filter((entry) => !listedKeys.has(`${entry.orgSlug}/${entry.rulesetSlug}`)),
    [recentRulesets, listedKeys],
  );

  // Consume craftTarget from Explorer / Sandbox navigation
  useEffect(() => {
    if (!craftTarget) return;
    if (craftTarget.kind === 'sandbox') {
      setSelection({ kind: 'sandbox' });
      setPublicDetail(null);
      setEventDetail(null);
    } else if (craftTarget.kind === 'demo') {
      setSelection({ kind: 'demo' });
      setPublicDetail(null);
      setEventDetail(null);
    } else if (craftTarget.kind === 'event' && craftTarget.eventId) {
      void loadEventRuleset(craftTarget.eventId);
    } else if (craftTarget.kind === 'public' && craftTarget.orgSlug && craftTarget.rulesetSlug) {
      void loadPublicRuleset(
        craftTarget.orgSlug,
        craftTarget.rulesetSlug,
        craftTarget.versionTag,
      );
    }
    clearCraftTarget();
  }, [craftTarget, clearCraftTarget, loadEventRuleset, loadPublicRuleset]);

  // Active compiled/projected ruleset
  const activeRuleset: AnyRuleset | null = useMemo(() => {
    if (selection.kind === 'unrestricted') return null;
    if (selection.kind === 'sandbox') return sandbox.state?.ruleset ?? null;
    if (selection.kind === 'demo') return getDemoRuleset();
    if (selection.kind === 'public') return publicDetail?.projection ?? null;
    if (selection.kind === 'event') return eventDetail?.projection ?? null;
    return null;
  }, [selection, sandbox.state?.ruleset, publicDetail, eventDetail]);

  // Another ruleset may not allow the killer that the page itself started with.
  const defaultKillerRef = useRef<string | null>(DEFAULT_KILLER_SLUG);
  useEffect(() => {
    if (!activeRuleset) return;
    const chosen = defaultKillerRef.current;
    defaultKillerRef.current = defaultKillerSlug(activeRuleset);
    if (chosen) setBuild((current) => replaceDefaultKiller(current, chosen, activeRuleset));
  }, [activeRuleset]);

  // Real-time <1ms validation
  const validation = useMemo(
    () => validateBuild(build, activeRuleset, catalog, { locale: gameLocale }),
    [build, activeRuleset, catalog, gameLocale],
  );

  // Select value string for the ruleset dropdown
  const selectValue = useMemo(() => {
    if (pending) return 'pending';
    if (selection.kind === 'unrestricted') return 'unrestricted';
    if (selection.kind === 'sandbox') return 'sandbox';
    if (selection.kind === 'demo') return 'demo';
    if (selection.kind === 'event') return `event:${selection.eventId}`;
    return `public:${selection.orgSlug}/${selection.rulesetSlug}`;
  }, [selection, pending]);

  const handleRulesetChange = (value: string) => {
    if (value === 'unrestricted') {
      setSelection({ kind: 'unrestricted' });
      setPublicDetail(null);
      setEventDetail(null);
      if (urlOrgSlug || urlRulesetSlug || urlEventId) void navigate({ to: '/', search: {} });
    } else if (value === 'sandbox') {
      setSelection({ kind: 'sandbox' });
      setPublicDetail(null);
      setEventDetail(null);
      if (urlOrgSlug || urlRulesetSlug || urlEventId) void navigate({ to: '/', search: {} });
    } else if (value === 'demo') {
      setSelection({ kind: 'demo' });
      setPublicDetail(null);
      setEventDetail(null);
      if (urlOrgSlug || urlRulesetSlug || urlEventId) void navigate({ to: '/', search: {} });
    } else if (value.startsWith('event:')) {
      const eventId = value.slice('event:'.length);
      if (eventId) {
        void navigate({ to: '/e/$eventId/craft', params: { eventId } });
        void loadEventRuleset(eventId);
      }
    } else if (value.startsWith('public:')) {
      const [orgSlug, rulesetSlug] = value.slice('public:'.length).split('/');
      if (orgSlug && rulesetSlug) {
        void navigate({
          to: '/',
          search: { ruleset: `${orgSlug}/${rulesetSlug}` },
        });
        void loadPublicRuleset(orgSlug, rulesetSlug);
      }
    }
  };

  // What the picker offers for the active slot
  const { config: pickerConfig, setActiveSlot, close: closePicker } = useSlotPicker({
    build,
    onBuild: setBuild,
    violations: validation.violations,
    gameLocale,
  });

  const { swap, step, toggle: toggleSwap, dragging, areaProps, ghost } = useSlotSwap({
    build,
    onBuild: setBuild,
    gameLocale,
  });

  const closeExport = useCallback(() => setIsExportOpen(false), []);

  // What the export dialog draws, while it is open
  const exportSheet: ExportSheetDialogProps['sheet'] | null = useMemo(() => {
    if (!isExportOpen) return null;
    const compliance: BuildSheetComplianceSummary =
      validation.violations.length > 0
        ? {
            status: 'violations',
            violationCount: validation.violations.length,
            summaryMessages: validation.violations.slice(0, 4).map((v) => localizeViolation(t, v)),
          }
        : { status: activeRuleset ? 'compliant' : 'unrestricted', violationCount: 0 };
    return {
      build,
      title: title.trim() || undefined,
      locale: gameLocale,
      balancing: buildBalancingContext(selection, activeRuleset, gameLocale, t),
      validation,
      compliance,
      catalog,
    };
  }, [isExportOpen, build, title, gameLocale, selection, activeRuleset, validation, catalog, t]);

  // PNG Import
  const handleImportPngFile = useCallback(
    async (file: File) => {
      try {
        const metadata = await readBuildSheetFromBlob(file);
        if (!metadata) {
          setImportBanner({ tone: 'error', text: t('crafter.import.noMetadata') });
          return;
        }
        // Don't mix the previous team into the imported one.
        const opened = openBuild(normalizeBuild(metadata.build), normalizeRoster(null));
        // The killer of a shared sheet is part of it, whatever its ruleset says.
        defaultKillerRef.current = null;
        setBuild(opened.build);
        setRoster(opened.roster);
        setActiveSlot(null);
        setIsExportOpen(false);
        setTitle(metadata.title ?? '');
        setImportBanner({ tone: 'success', text: t('crafter.import.success') });

        if (!metadata.balancing) {
          setSelection({ kind: 'unrestricted' });
          setPublicDetail(null);
          setEventDetail(null);
        } else if (metadata.balancing.eventId) {
          const loaded = await loadEventRuleset(metadata.balancing.eventId, {
            silentErrorToast: true,
          });
          if (!loaded) {
            setSelection({ kind: 'unrestricted' });
            setPublicDetail(null);
            setEventDetail(null);
            setImportBanner({
              tone: 'error',
              text: t('crafter.import.rulesetUnavailable', {
                ruleset: metadata.balancing.rulesetName || metadata.balancing.eventId,
              }),
            });
          }
        } else if (metadata.balancing.orgSlug === 'local-sandbox' && sandbox.state?.ruleset) {
          setSelection({ kind: 'sandbox' });
          setPublicDetail(null);
          setEventDetail(null);
        } else if (metadata.balancing.orgSlug === 'demo') {
          setSelection({ kind: 'demo' });
          setPublicDetail(null);
          setEventDetail(null);
        } else if (metadata.balancing.orgSlug && metadata.balancing.rulesetSlug) {
          const loaded = await loadPublicRuleset(
            metadata.balancing.orgSlug,
            metadata.balancing.rulesetSlug,
            metadata.balancing.versionTag,
            { silentErrorToast: true },
          );
          if (!loaded) {
            setSelection({ kind: 'unrestricted' });
            setPublicDetail(null);
            setEventDetail(null);
            setImportBanner({
              tone: 'error',
              text: t('crafter.import.rulesetUnavailable', {
                ruleset: metadata.balancing.rulesetName || metadata.balancing.rulesetSlug,
              }),
            });
          }
        }
      } catch (err) {
        setImportBanner({
          tone: 'error',
          text: errorMessage(err, t('crafter.import.noMetadata')),
        });
      }
    },
    [t, sandbox.state?.ruleset, loadPublicRuleset],
  );

  // Global drag-and-drop listener for PNG Build Sheets
  useEffect(() => {
    let dragCounter = 0;

    const onDragEnter = (e: DragEvent) => {
      if (e.dataTransfer?.types?.includes('Files')) {
        dragCounter += 1;
        setIsDraggingFile(true);
      }
    };
    const onDragOver = (e: DragEvent) => {
      if (e.dataTransfer?.types?.includes('Files')) {
        e.preventDefault();
      }
    };
    const onDragLeave = () => {
      dragCounter = Math.max(0, dragCounter - 1);
      if (dragCounter === 0) setIsDraggingFile(false);
    };
    const onDrop = (e: DragEvent) => {
      e.preventDefault();
      dragCounter = 0;
      setIsDraggingFile(false);
      const file = e.dataTransfer?.files?.[0];
      if (file) {
        void handleImportPngFile(file);
      }
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [handleImportPngFile]);

  const complianceBadge = useMemo(() => {
    if (validation.violations.length > 0) {
      return {
        cls: 'border-rose-500/45 bg-rose-950/50 text-rose-200',
        icon: <AlertTriangle className="h-4 w-4 text-rose-400" />,
        label: t('crafter.status.violations', { count: validation.violations.length }),
      };
    }
    if (activeRuleset) {
      return {
        cls: 'border-emerald-500/45 bg-emerald-950/45 text-emerald-200',
        icon: <CheckCircle2 className="h-4 w-4 text-emerald-400" />,
        label: t('crafter.status.compliant'),
      };
    }
    if (pending) {
      return {
        cls: 'border-amber-500/45 bg-amber-950/40 text-amber-200',
        icon: <AlertTriangle className="h-4 w-4 text-amber-400" />,
        label: t('crafter.status.pending'),
      };
    }
    return {
      cls: 'border-slate-700 bg-slate-800/70 text-slate-200',
      icon: <Shield className="h-4 w-4 text-slate-400" />,
      label: t('crafter.status.unrestricted'),
    };
  }, [validation.violations.length, activeRuleset, pending, t]);

  const renderCard = (player: PlayerRef): React.JSX.Element => (
    <LoadoutCard
      build={build}
      player={player}
      violations={validation.violations}
      gameLocale={gameLocale}
      view={entityView}
      onChangePlayerLabel={(label) => setBuild((prev) => setPlayerLabel(prev, player, label))}
      onClear={() => setBuild((prev) => clearPlayer(prev, player))}
      onPickSlot={setActiveSlot}
      swap={swap}
      killerReadOnly
    />
  );

  const opponentSlug = getRuleKillerSlug(build);
  // Null when the ruleset has no notes at all, or its organizer keeps them on the rules page.
  const notes = useMemo(
    () =>
      activeRuleset?.visibility.showNotesInCrafter && hasOrganizerNotes(activeRuleset, gameLocale)
        ? getOrganizerNotes(activeRuleset, opponentSlug, gameLocale)
        : null,
    [activeRuleset, opponentSlug, gameLocale],
  );
  const opponent: SlotContent | null = opponentSlug
    ? {
        category: 'killer',
        slug: opponentSlug,
        name: catalog.killers[opponentSlug]
          ? resolveEntityName(catalog.killers[opponentSlug], gameLocale)
          : opponentSlug,
        role: 'killer',
      }
    : null;

  const facesKiller = build.mode === 'solo_survivor' || build.mode === 'survivor_squad';
  const killerLabel = t(facesKiller ? 'crafter.context.opponent' : 'crafter.killer.heading');
  const killerName = opponent?.name ?? t('crafter.context.anyKiller');
  const killerViolations = getSlotViolations(validation.violations, KILLER_CHARACTER_SLOT);
  const hasViolations = validation.violations.length > 0;

  return (
    <div className="space-y-5">
      <OrganizerPromo />

      {/* Drag-and-drop full-screen overlay */}
      {isDraggingFile && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-slate-950/85 backdrop-blur-xs">
          <div className="flex flex-col items-center gap-3 rounded-3xl border-2 border-dashed border-sky-500/80 bg-[#111623] px-10 py-8 text-center shadow-2xl">
            <FileImage className="h-12 w-12 text-sky-300" />
            <p className="text-lg font-bold text-white">{t('crafter.actions.importPng')}</p>
            <p className="text-sm text-slate-400">{t('crafter.actions.dropHint')}</p>
          </div>
        </div>
      )}

      {/* What the builds of this visit are made for. The ruleset comes first: it outlives every build. */}
      <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <label
          htmlFor={rulesetFieldId}
          className="text-xs font-semibold uppercase tracking-wider text-slate-400"
        >
          {t('crafter.balancing.label')}
        </label>
        {publicRulesets.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <div
              className="inline-flex rounded-lg border border-slate-800 bg-[#0b0f19] p-0.5 text-xs"
              role="group"
              aria-label={t('explorer.filter.statusLabel')}
            >
              <button
                type="button"
                onClick={() => setStatusFilter('active')}
                className={`rounded-md px-1.5 py-0.5 font-semibold transition ${
                  statusFilter === 'active'
                    ? SELECTED_SEGMENT
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {t('explorer.filter.active', { count: statusCounts.active })}
              </button>
              <button
                type="button"
                onClick={() => setStatusFilter('archived')}
                className={`rounded-md px-1.5 py-0.5 font-semibold transition ${
                  statusFilter === 'archived'
                    ? SELECTED_SEGMENT
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {t('explorer.filter.archived', { count: statusCounts.archived })}
              </button>
            </div>

            {publicOrgs.length > 1 && (
              <label className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-[#0b0f19] px-1.5 py-0.5 text-xs text-slate-300">
                <Building2 className="h-3 w-3 text-slate-400" />
                <select
                  aria-label={t('explorer.filter.orgLabel')}
                  value={orgFilter}
                  onChange={(e) => setOrgFilter(e.target.value)}
                  className="max-w-[120px] bg-transparent text-xs font-medium text-slate-200 focus:outline-none"
                >
                  <option value="" className="bg-[#0b0f19]">
                    {t('explorer.filter.allOrgs')}
                  </option>
                  {publicOrgs.map((org) => (
                    <option key={org.slug} value={org.slug} className="bg-[#0b0f19]">
                      {org.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        )}
        {/* Opening a sheet replaces the ruleset and the killer as well, so it belongs up here. */}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/png"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void handleImportPngFile(file);
            e.target.value = '';
          }}
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          title={t('crafter.actions.dropHint')}
          className="ml-auto inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-[#0b0f19] px-2.5 py-1 text-xs font-semibold text-slate-300 transition hover:border-slate-600 hover:text-white"
        >
          <Upload className="h-3.5 w-3.5" />
          <span>{t('crafter.actions.importPng')}</span>
        </button>
      </div>

      {/* Stays in view below the site header, which has a second row on phones: the ruleset, the killer, and whether the build passes. */}
      <section
        aria-label={t('crafter.context.label')}
        className="sticky top-[5.75rem] z-30 flex items-center gap-2 rounded-2xl border border-slate-800/90 bg-[#111623]/95 p-2 shadow-lg shadow-black/40 backdrop-blur-md sm:top-[3.75rem] sm:p-2.5"
      >
        <select
          id={rulesetFieldId}
          value={selectValue}
          onChange={(e) => handleRulesetChange(e.target.value)}
          className="min-w-0 flex-1 truncate rounded-xl border border-slate-700/90 bg-[#0b0f19] px-3 py-2 text-sm font-semibold text-slate-100 focus:border-sky-500 focus:outline-none"
        >
          {pending && <option value="pending">{t('crafter.balancing.pending')}</option>}
          <option value="unrestricted">{t('crafter.balancing.unrestricted')}</option>
          {sandbox.state?.ruleset && (
            <option value="sandbox">
              ⚡{' '}
              {sandbox.mode === 'demo'
                ? t('crafter.balancing.demoSandbox')
                : t('crafter.balancing.sandbox')}{' '}
              — {resolveLocalizedText(sandbox.state.ruleset.name, gameLocale) || sandbox.state.ruleset.slug}
            </option>
          )}
          <option value="demo">✨ {t('crafter.balancing.demo')}</option>
          {selection.kind === 'public' &&
            !listedKeys.has(`${selection.orgSlug}/${selection.rulesetSlug}`) &&
            !recentExtraRulesets.some(
              (r) =>
                r.orgSlug === selection.orgSlug &&
                r.rulesetSlug === selection.rulesetSlug,
            ) && (
              <option value={`public:${selection.orgSlug}/${selection.rulesetSlug}`}>
                {selection.orgName} —{' '}
                {resolveLocalizedText(selection.rulesetName, gameLocale) ||
                  selection.rulesetSlug}{' '}
                ({selection.versionTag})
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
          {selection.kind === 'event' &&
            !recentEvents.some((e) => e.eventId === selection.eventId) && (
              <option value={`event:${selection.eventId}`}>
                {t('events.temporaryPrefix')}{' '}
                {resolveLocalizedText(selection.eventName, gameLocale) || selection.eventId}
              </option>
            )}
          {recentEvents.length > 0 && (
            <optgroup label={t('events.recentGroup')}>
              {recentEvents.map((entry) => (
                <option key={entry.eventId} value={`event:${entry.eventId}`}>
                  {t('events.temporaryPrefix')}{' '}
                  {resolveLocalizedText(entry.name, gameLocale) || entry.eventId}
                </option>
              ))}
            </optgroup>
          )}
        </select>

        {selection.kind === 'public' && publicDetail && publicDetail.versions.length > 1 && (
          <select
            aria-label={t('explorer.version')}
            value={selection.versionTag}
            onChange={(e) =>
              void loadPublicRuleset(
                selection.orgSlug,
                selection.rulesetSlug,
                e.target.value,
              )
            }
            className="w-20 shrink-0 rounded-xl border border-slate-700/90 bg-[#0b0f19] px-2 py-2 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none sm:w-28 sm:px-2.5"
          >
            {publicDetail.versions.map((v) => (
              <option key={v.versionTag} value={v.versionTag}>
                {v.versionTag}
              </option>
            ))}
          </select>
        )}

        <button
          type="button"
          aria-haspopup="dialog"
          onClick={() => setActiveSlot(KILLER_CHARACTER_SLOT)}
          aria-label={`${killerLabel}: ${killerName}`}
          title={`${killerLabel}: ${killerName}`}
          className={`inline-flex shrink-0 items-center gap-2 rounded-xl border p-1 text-sm transition sm:max-w-60 sm:pr-3 ${
            killerViolations.length > 0
              ? 'border-rose-500/85 bg-rose-950/30 ring-2 ring-rose-500/50'
              : 'border-slate-700/90 bg-[#0b0f19] hover:border-slate-500'
          }`}
        >
          {opponent ? (
            <EntityIcon
              category="killer"
              slug={opponent.slug}
              role="killer"
              label={opponent.name}
              alt=""
              className="h-7 w-7 rounded-md"
            />
          ) : (
            <Skull className="h-7 w-7 p-1 text-slate-500" aria-hidden="true" />
          )}
          <span
            className={`hidden truncate font-semibold sm:block ${opponent ? 'text-slate-100' : 'text-slate-400'}`}
          >
            {facesKiller && opponent && <span className="font-medium text-slate-400">vs </span>}
            {killerName}
          </span>
        </button>

        {React.createElement(
          hasViolations ? 'button' : 'div',
          {
            ...(hasViolations && {
              type: 'button',
              onClick: () =>
                violationsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }),
            }),
            'aria-label': complianceBadge.label,
            title: complianceBadge.label,
            className: `flex shrink-0 items-center justify-center gap-1.5 rounded-xl border px-2.5 py-2 text-sm font-bold ${complianceBadge.cls} ${
              hasViolations ? 'transition hover:brightness-125' : ''
            }`,
          },
          loadingRuleset ? <Loader2 className="h-4 w-4 animate-spin" /> : complianceBadge.icon,
          hasViolations && <span className="sm:hidden">{validation.violations.length}</span>,
          <span className="max-sm:hidden">{complianceBadge.label}</span>,
        )}
      </section>

      {/* Temporary Event Notice Banner */}
      {selection.kind === 'event' && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-violet-500/40 bg-violet-950/30 px-4 py-2.5 text-xs text-violet-100">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full border border-violet-400/50 bg-violet-900/60 px-2 py-0.5 text-xs font-bold uppercase tracking-wider text-violet-200">
              {t('events.unverifiedBadge')}
            </span>
            <span>
              {selection.effectiveStatus === 'archived'
                ? t('events.gracePeriodNotice', {
                    purgeDate: new Date(selection.purgeAt).toLocaleDateString(locale),
                  })
                : t('events.activePeriodNotice', {
                    endDate: new Date(selection.endsAt).toLocaleDateString(locale),
                  })}
            </span>
          </div>
          <span className="text-xs text-violet-300">
            {t('events.revision', { revision: selection.revision })}
          </span>
        </div>
      )}

      {/* Outdated Version Warning Banner */}
      {selection.kind === 'public' && selection.isOutdated && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/45 bg-amber-950/35 px-4 py-3 text-sm text-amber-200">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
            <span>
              {t('crafter.balancing.outdatedWarning', {
                current: selection.versionTag,
                latest: selection.latestVersionTag,
              })}
            </span>
          </div>
          <button
            type="button"
            onClick={() =>
              void loadPublicRuleset(
                selection.orgSlug,
                selection.rulesetSlug,
                selection.latestVersionTag,
              )
            }
            className="rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-bold text-slate-950 transition hover:bg-amber-400"
          >
            {t('crafter.balancing.switchLatest', { latest: selection.latestVersionTag })}
          </button>
        </div>
      )}

      {/* Import PNG feedback banner */}
      {importBanner && (
        <div
          className={`flex items-center justify-between gap-2 rounded-xl border px-4 py-2.5 text-sm ${
            importBanner.tone === 'success'
              ? 'border-emerald-500/40 bg-emerald-950/35 text-emerald-200'
              : 'border-rose-500/40 bg-rose-950/35 text-rose-200'
          }`}
        >
          <span>{importBanner.text}</span>
          <button
            type="button"
            onClick={() => setImportBanner(null)}
            className="text-xs underline opacity-80 hover:opacity-100"
          >
            {t('common.close')}
          </button>
        </div>
      )}

      {/* Main Loadout Area */}
      <div className={notes ? 'grid gap-4 lg:grid-cols-[minmax(0,1fr)_19rem]' : undefined}>
        {notes && (
          <div className="lg:col-start-2 lg:row-start-1">
            <OrganizerNotes key={`${selectValue}:${opponentSlug ?? ''}`} notes={notes} />
          </div>
        )}
        <div
          {...areaProps}
          className={`min-w-0 space-y-4 lg:col-start-1 lg:row-start-1 ${dragging ? 'cursor-grabbing select-none' : ''}`}
          style={{ '--loadout-scale': loadoutScale / 100 } as React.CSSProperties}
        >
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            {/* Which side the build is for: it shapes the cards, not the rules */}
            <div className="grid grid-cols-3 rounded-xl border border-slate-800 bg-[#090d16] p-1 max-sm:w-full sm:mr-auto sm:inline-flex">
              {MODE_TABS.map(({ mode, icon: Icon }) => {
                const active = build.mode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setBuild(switchBuildMode(build, mode, roster, defaultKillerSlug(activeRuleset)));
                      setRoster(updateRoster(roster, build));
                    }}
                    className={`flex items-center justify-center gap-1.5 rounded-lg px-1 py-1.5 text-center text-xs font-semibold transition max-sm:flex-col max-sm:gap-1 sm:px-3 ${
                      active
                        ? SELECTED_SEGMENT
                        : 'text-slate-400 hover:text-slate-100'
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    <span>{t(`crafter.mode.${mode}`)}</span>
                  </button>
                );
              })}
            </div>
            {swap.active && (
              <p role="status" className="text-xs text-sky-200 max-sm:order-last max-sm:w-full">
                {t(step === 'source' ? 'crafter.swap.pickSource' : 'crafter.swap.pickTarget')}
              </p>
            )}
            <button
              type="button"
              aria-pressed={swap.active}
              title={t('crafter.swap.dragHint')}
              onClick={toggleSwap}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
                swap.active
                  ? SELECTED_TAB
                  : 'border-slate-800 bg-[#0b0f19] text-slate-300 hover:text-white'
              }`}
            >
              <ArrowLeftRight className="h-4 w-4" aria-hidden="true" />
              {t('crafter.swap.toggle')}
            </button>
            <EntityViewSwitch view={entityView} onChange={setEntityView} />
            <DisplaySizeSlider
              label={t('crafter.slot.displaySize')}
              scale={loadoutScale}
              onChange={(next) => {
                setLoadoutScale(next);
                saveDisplayScale('loadout', next);
              }}
            />
          </div>

          {build.mode === 'solo_killer' && (
            <div
              className={entityView === 'icons' ? 'loadout-solo-icons' : 'loadout-solo'}
              style={
                entityView === 'icons'
                  ? ({ '--icons-weight': 7, '--icons-overhead': '4.3125rem' } as React.CSSProperties)
                  : undefined
              }
            >
              {renderCard({ role: 'killer' })}
            </div>
          )}
          {build.mode === 'solo_survivor' && (
            <div className={entityView === 'icons' ? 'loadout-solo-icons' : 'loadout-solo'}>
              {renderCard({ role: 'survivor', survivorIndex: 0 })}
            </div>
          )}

          {build.mode === 'survivor_squad' && (
            <div
              className={
                entityView === 'icons'
                  ? 'loadout-solo-icons space-y-3 sm:space-y-4'
                  : 'loadout-solo space-y-3 sm:space-y-4'
              }
            >
              {build.survivors.map((_, survivorIndex) => (
                <React.Fragment key={survivorIndex}>
                  {renderCard({ role: 'survivor', survivorIndex })}
                </React.Fragment>
              ))}
            </div>
          )}

          {/* Below the cards, so that a new violation never pushes them down. The bar above counts them. */}
          {validation.violations.length > 0 && (
            <section
              ref={violationsRef}
              className="scroll-mt-32 rounded-2xl border border-rose-500/40 bg-rose-950/20 p-4"
            >
              <h3 className="mb-2.5 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-rose-300">
                <AlertTriangle className="h-4 w-4 text-rose-400" />
                {t('crafter.violations.heading')} ({validation.violations.length})
              </h3>
              <ul className="space-y-1.5">
                {validation.violations.map((v, idx) => {
                  const source = describeViolationSource(
                    t,
                    v,
                    activeRuleset,
                    getRuleKillerSlug(build),
                    gameLocale,
                  );
                  return (
                    <li
                      key={`${v.code}-${idx}`}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-500/20 bg-[#140d14] px-3 py-2 text-xs text-rose-100"
                    >
                      <span>{localizeViolation(t, v)}</span>
                      {source && (
                        <span className="wrap-anywhere min-w-0 rounded border border-slate-700/80 bg-slate-900/90 px-2 py-0.5 text-xs text-slate-300">
                          {t('crafter.violationSource.label', { source })}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {/* Clearing and exporting act on the build, so they sit at its end, far from each other. */}
          <div className="flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => {
                // The killer is part of what the build is made for, so it stays.
                const empty = createInitialBuild(
                  build.mode,
                  opponentSlug ?? defaultKillerSlug(activeRuleset),
                );
                setBuild(
                  'againstKillerSlug' in empty ? { ...empty, againstKillerSlug: opponentSlug } : empty,
                );
                setTitle('');
              }}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-800 bg-[#0b0f19] px-3 py-2 text-xs font-medium text-slate-400 transition hover:border-rose-500/50 hover:text-rose-200 sm:text-sm"
            >
              <RotateCcw className="h-4 w-4" />
              <span>{t('crafter.actions.reset')}</span>
            </button>
            <button
              type="button"
              onClick={() => setIsExportOpen(true)}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-sky-700 px-4 py-2 text-xs font-semibold text-white transition hover:bg-sky-600 max-sm:flex-1 sm:text-sm"
            >
              <Download className="h-4 w-4" />
              <span>{t('crafter.actions.exportPng')}</span>
            </button>
          </div>
        </div>
      </div>
      {ghost}

      {/* Responsive Slot Picker Modal / Mobile Bottom Sheet */}
      <SlotPickerModal
        config={pickerConfig}
        ruleset={activeRuleset}
        gameLocale={gameLocale}
        hideBanned={hideBanned}
        onToggleHideBanned={(hide) => {
          setHideBanned(hide);
          saveHideBanned(hide);
        }}
        onClose={closePicker}
      />

      {exportSheet && (
        <ExportSheetDialog
          sheet={exportSheet}
          title={{ value: title, onChange: setTitle }}
          onClose={closeExport}
        />
      )}
    </div>
  );
}
