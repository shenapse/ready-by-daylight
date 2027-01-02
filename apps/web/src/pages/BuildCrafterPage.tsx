import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { getCatalog, resolveEntityName, resolveLocalizedText } from '@rbd/catalog';
import { type AnyRuleset, type BuildLoadout, runtimeEnvironment, validateBuild } from '@rbd/core';
import {
  readBuildSheetFromBlob,
  type BuildSheetComplianceSummary,
} from '@rbd/sheet';
import { Link, useBlocker, useNavigate, useRouterState } from '@tanstack/react-router';
import {
  AlertTriangle,
  ArrowLeftRight,
  BookOpen,
  CheckCircle2,
  Download,
  Eye,
  Loader2,
  RotateCcw,
  Shield,
  Skull,
  Upload,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { ContextBar } from '../components/ContextBar';
import { ContextChip } from '../components/ContextChip';
import { useConfirm } from '../components/ConfirmDialog';
import { DisplaySizeSlider } from '../components/DisplaySizeSlider';
import { DropOverlay } from '../components/DropOverlay';
import { EntityViewSwitch } from '../components/EntityViewSwitch';
import { ExportSheetDialog, type ExportSheetDialogProps } from '../components/ExportSheetDialog';
import { LoginPrompt } from '../components/LoginPrompt';
import { LoadoutCard } from '../components/LoadoutCard';
import { OpponentPicker } from '../components/OpponentPicker';
import { OrganizerNotes } from '../components/OrganizerNotes';
import { OrganizerPromo } from '../components/OrganizerPromo';
import { RulesetPicker } from '../components/RulesetPicker';
import { ShareLinkButton } from '../components/ShareLinkButton';
import { SlotPickerModal } from '../components/SlotPickerModal';
import { SurvivorSizeControl, TeamOfOneNotice } from '../components/SurvivorTeamControls';
import { UndoRedoButtons } from '../components/UndoRedoButtons';
import { useSlotPicker } from '../components/useSlotPicker';
import { useSlotSwap } from '../components/useSlotSwap';
import {
  WatchConflictDialog,
  WatchFixBar,
  WatchFixGone,
  WatchUpdateButton,
} from '../components/watch/WatchFixBar';
import { type SavedToWatchlist, WatchLoginDialog, WatchSaveDialog } from '../components/watch/WatchSaveDialog';
import { useI18n } from '../i18n';
import { ApiClientError, getPublicEphemeralEvent, getPublicGallery, getPublicRuleset } from '../lib/api';
import { type EditedBuild, slotAfterStep, useBuildHistory } from '../lib/buildHistory';
import {
  type BuildSide,
  buildBalancingContext,
  createInitialBuild,
  DEFAULT_KILLER_SLUG,
  defaultKillerSlug,
  describeViolationSource,
  getBuildSide,
  getDemoRuleset,
  getSlotViolations,
  getSoleCheck,
  loadDraftFromStorage,
  localizeViolation,
  MAX_SURVIVORS,
  normalizeBuild,
  normalizeRoster,
  replaceDefaultKiller,
  type Roster,
  saveDraftToStorage,
  switchBuildMode,
  switchBuildSide,
} from '../lib/buildState';
import { useApp } from '../lib/context';
import {
  chooseSelection,
  forgetSelection,
  loadHideBanned,
  loadSelection,
  sameSelection,
  type SavedSelection,
  saveHideBanned,
  toSavedSelection,
  visitSelection,
} from '../lib/crafterStorage';
import { useErrorMessage } from '../lib/eligibility';
import { loadDisplayScale, saveDisplayScale } from '../lib/displayScale';
import { useEditKeys } from '../lib/editKeys';
import { useEntityView } from '../lib/entityView';
import {
  clearPlayer,
  emptySlot,
  getRuleKillerSlug,
  getSlotKey,
  getSurvivors,
  isPlayerEmpty,
  KILLER_CHARACTER_SLOT,
  parseSlotKey,
  setPlayerLabel,
  setRuleKillerSlug,
  unequipSlot,
  type PlayerRef,
  type SlotContent,
} from '../lib/loadout';
import { getOrganizerNotes, hasOrganizerNotes } from '../lib/organizerNotes';
import { getBuildRequirements } from '../lib/requiredMarkers';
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
import { parseRulesetParam } from '../lib/rulesetFilter';
import type {
  BalancingSelection,
  PublicEphemeralEventDetailResponse,
  PublicRulesetDetailResponse,
} from '../lib/types';
import { parseVersionParam, shareTargetOf } from '../lib/shareLinks';
import { useFileDrop } from '../lib/useFileDrop';
import { useReturnTo } from '../lib/useReturn';
import { hasPendingChange, withNote } from '../lib/autoPublish';
import { useWatchFix, type WatchedBuildRef } from '../lib/useWatchFix';
import { useSignOutGuard } from '../lib/signOut';
import { buildName, canonicalBuild, cleanTitle, describeModeChange, listPlayers, parseTargetPath, sameBuild, sheetMismatch, watchFixState } from '../lib/watch';
import { Button, buttonClass, Notice, SELECTED_SEGMENT, SELECTED_TAB } from '../components/ui';

const SIDE_TABS: { side: BuildSide; icon: LucideIcon }[] = [
  { side: 'killer', icon: Skull },
  { side: 'survivor', icon: Users },
];

interface LoadOptions {
  silentErrorToast?: boolean;
  /** Picked on this page: it is remembered, and the address follows. */
  choose?: boolean;
  /** Named by the address or the last visit: a failure must not pass for "no rules". */
  reopen?: boolean;
}

/** What to return to. Without rules, there is nothing to load. */
function loadPending(): SavedSelection | null {
  const saved = loadSelection();
  return saved?.kind === 'unrestricted' ? null : saved;
}

/** A parameter of the Crafter's address. */
const useCrafterParam = (name: string): string | null =>
  useRouterState({
    select: (s) =>
      s.location.pathname === '/' || s.location.pathname.startsWith('/e/')
        ? new URLSearchParams(s.location.searchStr).get(name)
        : null,
  });

/**
 * The Build Crafter, or with `/?watch=<list>&build=<build>` the same page on a watched build. That one
 * is a separate page with its own state, so the person's own draft is there again afterwards.
 */
export function BuildCrafterPage(): React.JSX.Element {
  const { auth } = useApp();
  const navigate = useNavigate();
  const listId = useCrafterParam('watch');
  const buildId = useCrafterParam('build');

  // Notifications about a whole watchlist name no build.
  useEffect(() => {
    if (listId && !buildId) {
      void navigate({ to: '/watch/$listId', params: { listId }, search: { filter: 'violations' }, replace: true });
    }
  }, [listId, buildId, navigate]);

  const watched = useMemo(() => (listId && buildId ? { listId, buildId } : null), [listId, buildId]);
  const needsLogin = watched !== null && !auth.loading && !auth.authenticated;
  const fixing = needsLogin ? null : watched;
  return <Crafter key={fixing ? `${fixing.listId}/${fixing.buildId}` : 'own'} fixing={fixing} needsLogin={needsLogin} />;
}

function Crafter({ fixing, needsLogin }: { fixing: WatchedBuildRef | null; needsLogin: boolean }): React.JSX.Element {
  const { t, locale } = useI18n();
  const confirm = useConfirm();
  const errorMessage = useErrorMessage();
  const navigate = useNavigate();
  const {
    auth,
    gameLocale,
    sandbox,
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
        versionTag: parseVersionParam(params.get('v')),
      };
    },
  });

  // The roster has the players hidden by the current mode, so that switching back restores them.
  const history = useBuildHistory(loadDraftFromStorage);
  const { build, title, roster, edit: editBuild, adjust: adjustBuild, restart: restartHistory } = history;
  const setBuild = useCallback((next: BuildLoadout) => editBuild(() => ({ build: next })), [editBuild]);

  // Balancing selection
  const [selection, setSelectionState] = useState<BalancingSelection>({ kind: 'unrestricted' });
  // The ruleset of the last visit, until it is loaded or another one is chosen.
  const [pending, setPending] = useState<SavedSelection | null>(() =>
    urlTarget || craftTarget || fixing ? null : loadPending(),
  );
  /** The one that could not be loaded. It stays pending, but is not asked for again and again. */
  const failedRef = useRef<SavedSelection | null>(null);
  const [rulesetGone, setRulesetGone] = useState(false);
  /** What is selected on this page, or `null` until something is. */
  const shownRef = useRef<SavedSelection | null>(null);
  // Counts choices, so that a slow answer never replaces a later one.
  const choiceRef = useRef(0);
  // An answer that arrives after the person left must not change what the next page has selected.
  useEffect(() => () => void (choiceRef.current += 1), []);
  /** `choose` is the person's own choice, `visit` came with a link or a sheet, `show` is not remembered at all. */
  const setSelection = useCallback((next: BalancingSelection, how: 'choose' | 'visit' | 'show' = 'visit') => {
    choiceRef.current += 1;
    setSelectionState(next);
    setPending(null);
    const saved = toSavedSelection(next);
    shownRef.current = saved;
    if (how === 'choose') setRulesetGone(false);
    // The rules of a watched build are not the person's own choice.
    if (fixing || how === 'show') return;
    if (how === 'choose') chooseSelection(saved);
    else visitSelection(saved);
  }, [fixing]);
  const [publicDetail, setPublicDetail] = useState<PublicRulesetDetailResponse | null>(null);
  const [eventDetail, setEventDetail] = useState<PublicEphemeralEventDetailResponse | null>(null);
  const [loadingRuleset, setLoadingRuleset] = useState(false);
  const [recentRulesets, setRecentRulesets] = useState<RecentRulesetEntry[]>(() =>
    loadRecentRulesets(),
  );
  const [recentEvents, setRecentEvents] = useState<RecentEventEntry[]>(() => loadRecentEvents());

  const [loadoutScale, setLoadoutScale] = useState(() => loadDisplayScale('loadout'));
  const [entityView, setEntityView] = useEntityView('crafter');

  const [hideBanned, setHideBanned] = useState(loadHideBanned);

  // PNG export / drag-drop import state
  const [isExportOpen, setIsExportOpen] = useState(false);
  const [importBanner, setImportBanner] = useState<{ tone: 'success' | 'error'; text: string } | null>(
    null,
  );
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const violationsRef = useRef<HTMLElement | null>(null);
  const sizeRef = useRef<HTMLDivElement | null>(null);
  const rulesetFieldId = useId();

  // Persist draft in localStorage
  useEffect(() => {
    if (!fixing) saveDraftToStorage({ title, build, roster });
  }, [fixing, title, build, roster]);

  /** After a failure, what the player view has selected stays, unless it is gone for good. */
  const afterFailure = useCallback(
    (target: SavedSelection, isGone: boolean, isReopened: boolean) => {
      if (fixing) return;
      if (isGone) forgetSelection(target);
      if (!isReopened) return;
      if (isGone) setRulesetGone(true);
      if (shownRef.current) return;
      if (!isGone) failedRef.current = target;
      setPending(isGone ? loadPending() : target);
    },
    [fixing],
  );

  // Helper to load a published org ruleset + optional pinned version
  const loadPublicRuleset = useCallback(
    async (
      orgSlug: string,
      rulesetSlug: string,
      versionTag?: string,
      options?: LoadOptions,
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
        }, options?.choose ? 'choose' : 'visit');
        // A reload opens what the address names, so that has to be the choice as well.
        if (options?.choose) {
          void navigate({
            to: '/',
            search: { ruleset: `${detail.org.slug}/${detail.ruleset.slug}`, ...(detail.isOutdated && { v: detail.versionTag }) },
            replace: true,
          });
        }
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
        const isGone = err instanceof ApiClientError && (err.status === 404 || err.status === 410);
        if (isGone) setRecentRulesets(removeRecentRuleset(orgSlug, rulesetSlug));
        afterFailure({ kind: 'public', orgSlug, rulesetSlug, ...(versionTag && { versionTag }) }, isGone, Boolean(options?.reopen));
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
    [showToast, errorMessage, t, setSelection, afterFailure, navigate],
  );

  const loadEventRuleset = useCallback(
    async (eventId: string, options?: LoadOptions): Promise<boolean> => {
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
        }, options?.choose ? 'choose' : 'visit');
        if (options?.choose) void navigate({ to: '/e/$eventId/craft', params: { eventId: detail.event.id }, replace: true });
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
        const isGone = err instanceof ApiClientError && (err.status === 404 || err.status === 410);
        if (isGone) setRecentEvents(removeRecentEvent(eventId));
        afterFailure({ kind: 'event', eventId }, isGone, Boolean(options?.reopen));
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
    [showToast, errorMessage, t, setSelection, afterFailure, navigate],
  );

  // Load ruleset or event specified via URL
  const urlKind = urlTarget?.kind;
  const urlOrgSlug = urlTarget?.kind === 'public' ? urlTarget.orgSlug : undefined;
  const urlRulesetSlug = urlTarget?.kind === 'public' ? urlTarget.rulesetSlug : undefined;
  const urlVersionTag = urlTarget?.kind === 'public' ? urlTarget.versionTag : undefined;
  const urlEventId = urlTarget?.kind === 'event' ? urlTarget.eventId : undefined;
  useEffect(() => {
    if (urlKind === 'event' && urlEventId) {
      // The address may only be following what was chosen on this page.
      if (sameSelection(shownRef.current, { kind: 'event', eventId: urlEventId })) return;
      void loadEventRuleset(urlEventId, { reopen: true });
      return;
    }
    if (urlKind === 'public' && urlOrgSlug && urlRulesetSlug) {
      const named: SavedSelection = { kind: 'public', orgSlug: urlOrgSlug, rulesetSlug: urlRulesetSlug, versionTag: urlVersionTag };
      if (sameSelection(shownRef.current, named)) return;
      void loadPublicRuleset(urlOrgSlug, urlRulesetSlug, urlVersionTag, { reopen: true });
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
    if (!pending || sameSelection(pending, failedRef.current)) return;
    if (pending.kind === 'demo' || pending.kind === 'unrestricted') {
      setSelection({ kind: pending.kind });
    } else if (pending.kind === 'sandbox') {
      if (sandbox.state?.ruleset) setSelection({ kind: 'sandbox' });
    } else if (pending.kind === 'event') {
      void loadEventRuleset(pending.eventId, { reopen: true });
    } else {
      void loadPublicRuleset(pending.orgSlug, pending.rulesetSlug, pending.versionTag, { reopen: true });
    }
  }, [pending, sandbox.state?.ruleset, setSelection, loadEventRuleset, loadPublicRuleset]);

  // Consume craftTarget from Explorer / Sandbox navigation
  useEffect(() => {
    if (!craftTarget || fixing) return;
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
    const { killerSlug } = craftTarget;
    if (killerSlug) {
      // Chosen on the rules page, so the ruleset's own opening killer does not replace it.
      defaultKillerRef.current = null;
      editBuild((current) => ({ build: setRuleKillerSlug(current.build, killerSlug) }));
    }
    clearCraftTarget();
  }, [craftTarget, fixing, clearCraftTarget, loadEventRuleset, loadPublicRuleset, editBuild]);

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
    if (chosen) adjustBuild((current) => replaceDefaultKiller(current, chosen, activeRuleset));
  }, [activeRuleset, adjustBuild]);

  // Real-time <1ms validation
  const validation = useMemo(
    () => validateBuild(build, activeRuleset, catalog, { locale: gameLocale }),
    [build, activeRuleset, catalog, gameLocale],
  );

  const requirements = useMemo(() => getBuildRequirements(build, activeRuleset), [build, activeRuleset]);

  // Select value string for the ruleset dropdown
  const selectValue = useMemo(() => {
    if (pending) return 'pending';
    if (selection.kind === 'unrestricted') return 'unrestricted';
    if (selection.kind === 'sandbox') return 'sandbox';
    if (selection.kind === 'demo') return 'demo';
    if (selection.kind === 'event') return `event:${selection.eventId}`;
    return `public:${selection.orgSlug}/${selection.rulesetSlug}`;
  }, [selection, pending]);

  // A setting of this page, like the killer: Back leads to the page before, not to the same one.
  const handleRulesetChange = (value: string) => {
    if (value === 'unrestricted') {
      setSelection({ kind: 'unrestricted' }, 'choose');
      setPublicDetail(null);
      setEventDetail(null);
      if (urlOrgSlug || urlRulesetSlug || urlEventId) void navigate({ to: '/', search: {}, replace: true });
    } else if (value === 'sandbox') {
      setSelection({ kind: 'sandbox' }, 'choose');
      setPublicDetail(null);
      setEventDetail(null);
      if (urlOrgSlug || urlRulesetSlug || urlEventId) void navigate({ to: '/', search: {}, replace: true });
    } else if (value === 'demo') {
      setSelection({ kind: 'demo' }, 'choose');
      setPublicDetail(null);
      setEventDetail(null);
      if (urlOrgSlug || urlRulesetSlug || urlEventId) void navigate({ to: '/', search: {}, replace: true });
    } else if (value.startsWith('event:')) {
      const eventId = value.slice('event:'.length);
      if (eventId) void loadEventRuleset(eventId, { choose: true });
    } else if (value.startsWith('public:')) {
      const [orgSlug, rulesetSlug] = value.slice('public:'.length).split('/');
      if (orgSlug && rulesetSlug) void loadPublicRuleset(orgSlug, rulesetSlug, undefined, { choose: true });
    }
  };

  // What the picker offers for the active slot
  const { config: pickerConfig, activeSlot, setActiveSlot, close: closePicker } = useSlotPicker({
    build,
    onBuild: setBuild,
    onUndo: history.undo,
    violations: validation.violations,
    gameLocale,
    ruleset: activeRuleset,
    requirements,
  });

  const { swap, step: swapStep, toggle: toggleSwap, dragging, areaProps, ghost } = useSlotSwap({
    build,
    onBuild: setBuild,
    gameLocale,
  });

  // An open picker goes to the slot that changes, or closes when it is gone.
  const step = (target: EditedBuild | null, go: () => void) =>
    target &&
    (() => {
      if (activeSlot) setActiveSlot(slotAfterStep(build, target.build, activeSlot));
      go();
    });
  const undo = step(history.previous, history.undo);
  const redo = step(history.next, history.redo);
  useEditKeys({
    isPaused: dragging,
    onUndo: () => undo?.(),
    onRedo: () => redo?.(),
    onDelete: (slotKey) => {
      const slot =
        slotKey === null
          ? activeSlot
          : slotKey === getSlotKey(KILLER_CHARACTER_SLOT)
            ? KILLER_CHARACTER_SLOT
            : parseSlotKey(build, slotKey);
      const emptied = slot && emptySlot(build, slot);
      if (!emptied) return false;
      if (activeSlot) setActiveSlot(unequipSlot(build, activeSlot, slot).activeSlot);
      setBuild(emptied);
      return true;
    },
  });

  // A watched build, or one from elsewhere that takes the place of the draft in one step
  const openLoadout = useCallback(
    (next: { build: BuildLoadout; title?: string }, how: 'edit' | 'restart') => {
      // Its killer is part of it, whatever the ruleset says.
      defaultKillerRef.current = null;
      // Don't mix the previous team into the opened one.
      const opened = { build: normalizeBuild(next.build), roster: normalizeRoster(null) };
      if (how === 'restart') restartHistory({ ...opened, title: next.title ?? '' });
      else editBuild((current) => ({ ...opened, title: next.title ?? current.title }));
      setActiveSlot(null);
      setIsExportOpen(false);
    },
    [setActiveSlot, editBuild, restartHistory],
  );
  // Without its rules, nobody could tell whether a watched build is fixed.
  const [rulesFailed, setRulesFailed] = useState(false);
  const fix = useWatchFix(auth.authenticated ? fixing : null, (watched, details) => {
    openLoadout(watched, 'restart');
    const target = parseTargetPath(details.target.path);
    if (!target) return;
    setRulesFailed(false);
    const loading =
      target.type === 'ruleset'
        ? loadPublicRuleset(target.orgSlug, target.rulesetSlug)
        : loadEventRuleset(target.id);
    void loading.then((loaded) => setRulesFailed(!loaded));
  });
  const mine = fix.base && {
    title: cleanTitle(title) || fix.base.title,
    build: canonicalBuild(build),
  };
  const isDirty =
    fix.base !== null && mine !== null && (mine.title !== fix.base.title || !sameBuild(mine.build, fix.base.build));
  const fixState = watchFixState({
    loading: fix.base === null || (fix.details!.target.available && activeRuleset === null),
    synced: fix.base !== null && fix.base.externalId !== null,
    targetAvailable: fix.details?.target.available ?? true,
    outdated: fix.newer !== null,
    dirty: isDirty,
    saved: fix.saved,
    violationCount: validation.violations.length,
  });
  const saveWatched = () => {
    if (mine) void fix.save(mine);
  };
  // Every way out asks first: Exit, links, the header and the browser's Back button.
  const unsaved = isDirty && !fix.isGone;
  useSignOutGuard(() => (unsaved ? [buildName(mine!, t, gameLocale)] : null));
  useBlocker({
    shouldBlockFn: async ({ current, next }) => {
      const [from, to] = [current.search as Record<string, unknown>, next.search as Record<string, unknown>];
      if (!unsaved || (current.pathname === next.pathname && from.watch === to.watch && from.build === to.build)) return false;
      return !(await confirm({
        title: t('watch.fix.exitConfirm'),
        body: t('watch.fix.exitNote'),
        confirm: t('watch.fix.discard'),
        danger: true,
      }));
    },
    enableBeforeUnload: () => unsaved,
  });
  const returnTo = useReturnTo();
  // To the watchlist, which most people come from. The person's own build has a link in the bar.
  const exitFix = () => fixing && returnTo({ to: '/watch/$listId', params: { listId: fixing.listId }, search: {} });

  // Saving the build to a watchlist. Visitors log in first and return to the same address.
  const wantsWatch = useCrafterParam('watchSave') === '1' && !fixing;
  const [isWatchOpen, setIsWatchOpen] = useState(false);
  const [watchSaved, setWatchSaved] = useState<SavedToWatchlist | null>(null);
  const setWantsWatch = useCallback(
    (wanted: boolean) =>
      void navigate({ to: '.', search: (previous) => ({ ...previous, watchSave: wanted ? 1 : undefined }), replace: true }),
    [navigate],
  );
  useEffect(() => {
    if (!wantsWatch || !auth.authenticated) return;
    setIsWatchOpen(true);
    setWantsWatch(false);
  }, [wantsWatch, auth.authenticated, setWantsWatch]);

  const revealBanner = useCallback((element: HTMLDivElement | null) => element?.scrollIntoView({ block: 'nearest' }), []);

  const closeExport = useCallback(() => setIsExportOpen(false), []);

  // What the export dialog draws, while it is open
  const exportSheet: ExportSheetDialogProps['sheet'] | null = useMemo(() => {
    if (!isExportOpen) return null;
    const compliance: BuildSheetComplianceSummary =
      validation.violations.length > 0
        ? {
            status: 'violations',
            violationCount: validation.violations.length,
            summaryMessages: validation.violations.map((v) => localizeViolation(t, v)),
          }
        : { status: activeRuleset ? 'compliant' : 'unrestricted', violationCount: 0 };
    return {
      build,
      title: title.trim() || undefined,
      locale: gameLocale,
      balancing: buildBalancingContext(selection, activeRuleset, gameLocale, t),
      validation,
      environment: runtimeEnvironment(),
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
        // A watched build keeps its mode.
        const watchedMode = fix.base?.build.mode;
        const mismatch = fixing && watchedMode ? sheetMismatch(metadata.build, watchedMode) : null;
        if (mismatch && watchedMode) {
          const change = describeModeChange(t, metadata.build.mode, watchedMode);
          const text = t(change.checkChanged ? 'watch.fix.wrongCheck' : 'watch.fix.wrongMode', {
            actual: change.before,
            expected: change.after,
          });
          setImportBanner({
            tone: 'error',
            text: mismatch === 'team_of_one' ? `${text} ${t('watch.fix.teamOfOneHint', { action: t('crafter.survivor.teamOfOneToPersonal') })}` : text,
          });
          showToast(text, 'error');
          return;
        }
        // For a watched build only the loadout: the watchlist decides the rules, and the build keeps its name.
        openLoadout({ build: metadata.build, ...(!fixing && { title: metadata.title ?? '' }) }, 'edit');
        // The sheet brings its own rules, so a reload must not return to those of the address.
        if (!fixing && urlOrgSlug) void navigate({ to: '/', search: {}, replace: true });
        if (fixing) {
          setImportBanner({ tone: 'success', text: t('crafter.import.success') });
          return;
        }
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
            setSelection({ kind: 'unrestricted' }, 'show');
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
            setSelection({ kind: 'unrestricted' }, 'show');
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
    [t, fixing, fix.base, showToast, openLoadout, sandbox.state?.ruleset, loadPublicRuleset, loadEventRuleset, setSelection, urlOrgSlug, navigate],
  );

  // A copy of a published sheet
  const galleryId = useCrafterParam('gallery');
  const sheetId = useCrafterParam('sheet');
  // The effect may run twice, but the person is asked once.
  const openedSheet = useRef<string | null>(null);
  useEffect(() => {
    const wanted = galleryId && sheetId && !fixing ? `${galleryId}/${sheetId}` : null;
    if (!wanted || openedSheet.current === wanted) return;
    openedSheet.current = wanted;
    // Both sides, because opening a build also replaces the one that is not in view.
    const hasDraft = (['solo_killer', 'survivor_squad'] as const).some((mode) => {
      const side = switchBuildMode(build, mode, roster);
      return listPlayers(side).some((player) => !isPlayerEmpty(side, player));
    });
    const open = async () => {
      const { sheets, ruleset } = await getPublicGallery(galleryId!);
      const sheet = sheets.find(({ id }) => id === sheetId);
      if (!sheet) {
        setImportBanner({ tone: 'error', text: t('crafter.gallery.gone') });
        return;
      }
      if (
        hasDraft &&
        !(await confirm({
          title: t('crafter.gallery.replaceConfirm', { name: buildName(sheet, t, gameLocale) }),
          body: t('crafter.gallery.replaceNote'),
          confirm: t('crafter.gallery.replace'),
          danger: true,
        }))
      ) {
        return;
      }
      openLoadout(sheet, 'edit');
      setImportBanner({ tone: 'success', text: t('crafter.gallery.opened') });
      const target = parseTargetPath(ruleset.path);
      if (target?.type === 'ruleset') await loadPublicRuleset(target.orgSlug, target.rulesetSlug);
    };
    void open()
      .catch((err: unknown) =>
        setImportBanner({
          tone: 'error',
          text: err instanceof ApiClientError && err.status === 404 ? t('crafter.gallery.gone') : errorMessage(err, t('crafter.gallery.failed')),
        }),
      )
      // Reloading the page must not replace what the person has changed since.
      .finally(() => void navigate({ to: '/', search: {}, replace: true }));
  }, [galleryId, sheetId, fixing, build, roster, confirm, openLoadout, loadPublicRuleset, errorMessage, navigate, t]);

  // A Build Sheet dropped anywhere
  const isDraggingFile = useFileDrop(([file]) => void handleImportPngFile(file!), !fixing || fix.base !== null);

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
      onChangePlayerLabel={(label) =>
        editBuild(
          (current) => ({ build: setPlayerLabel(current.build, player, label) }),
          `label:${player.role}:${player.survivorIndex ?? 0}`,
        )
      }
      onClear={() => setBuild(clearPlayer(build, player))}
      onPickSlot={setActiveSlot}
      swap={swap}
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

  const sandboxLabel =
    sandbox.state?.ruleset &&
    `⚡ ${t('crafter.balancing.sandbox')} — ${
      resolveLocalizedText(sandbox.state.ruleset.name, gameLocale) || sandbox.state.ruleset.slug
    }`;
  const demoLabel = `✨ ${t('crafter.balancing.demo')}`;
  const selectionLabel = pending
    ? t('crafter.balancing.pending')
    : selection.kind === 'unrestricted'
      ? t('crafter.balancing.unrestricted')
      : selection.kind === 'sandbox'
        ? (sandboxLabel ?? '')
        : selection.kind === 'demo'
          ? demoLabel
          : selection.kind === 'event'
            ? `${t('events.temporaryPrefix')} ${
                resolveLocalizedText(selection.eventName, gameLocale) || selection.eventId
              }`
            : `${selection.orgName} — ${
                resolveLocalizedText(selection.rulesetName, gameLocale) || selection.rulesetSlug
              }`;

  // The same ruleset and killer on the rules page. Only published rules have an address there.
  const scope = opponentSlug ?? 'general';
  const rulesLink =
    selection.kind === 'public'
      ? () =>
          void navigate({
            to: '/rules/$orgSlug/$rulesetSlug',
            params: { orgSlug: selection.orgSlug, rulesetSlug: selection.rulesetSlug },
            search: { ...(selection.isOutdated ? { v: selection.versionTag } : {}), scope },
          })
      : selection.kind === 'event'
        ? () =>
            void navigate({
              to: '/e/$eventId',
              params: { eventId: selection.eventId },
              search: { scope },
            })
        : null;

  const shareTarget = shareTargetOf(selection);

  const facesKiller = build.mode === 'solo_survivor' || build.mode === 'survivor_squad';
  // A watched build keeps its mode, and with it how it is checked.
  const lockedMode = fixing ? (fix.base?.build.mode ?? build.mode) : null;
  const changeTeam = (next: { build: BuildLoadout; roster: Roster }) => editBuild(() => next);
  const killerLabel = t(facesKiller ? 'crafter.context.opponent' : 'crafter.killer.heading');
  const killerName = opponent?.name ?? t('crafter.context.anyKiller');
  const killerViolations = getSlotViolations(validation.violations, KILLER_CHARACTER_SLOT);
  const hasViolations = validation.violations.length > 0;

  return (
    <div className="space-y-5">
      {!fixing && <OrganizerPromo />}

      {/* Drag-and-drop full-screen overlay */}
      {isDraggingFile && <DropOverlay title={t('crafter.actions.importPng')} hint={t('crafter.actions.dropHint')} />}

      {/* What the builds of this visit are made for. The ruleset comes first: it outlives every build. */}
      <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-400 max-sm:flex-1">
          {t('crafter.balancing.label')}
        </span>
        {/* On phones, a row of their own below the label and the import. */}
        {(rulesLink || shareTarget) && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 max-sm:order-last max-sm:w-full sm:contents">
            {rulesLink && (
              <button
                type="button"
                onClick={rulesLink}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-[#0b0f19] px-2.5 py-1 text-xs font-semibold text-slate-300 transition hover:border-slate-600 hover:text-white"
              >
                <BookOpen className="h-3.5 w-3.5" />
                <span>{t('crafter.balancing.viewRules')}</span>
              </button>
            )}
            {shareTarget && (
              <ShareLinkButton
                target={shareTarget}
                destination="craft"
                disabled={loadingRuleset}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-[#0b0f19] px-2.5 py-1 text-xs font-semibold text-slate-300 transition hover:border-slate-600 hover:text-white disabled:opacity-50"
              />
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

      <ContextBar label={t('crafter.context.label')}>
        <RulesetPicker
          id={rulesetFieldId}
          value={selectValue}
          label={selectionLabel}
          others={[
            ...(pending ? [{ value: 'pending', label: t('crafter.balancing.pending') }] : []),
            { value: 'unrestricted', label: t('crafter.balancing.unrestricted') },
            ...(sandboxLabel ? [{ value: 'sandbox', label: sandboxLabel }] : []),
            { value: 'demo', label: demoLabel },
          ]}
          recentRulesets={recentRulesets}
          recentEvents={recentEvents}
          onChange={handleRulesetChange}
          disabled={fixing !== null}
          hint={t('watch.fix.lockedTarget')}
        />

        {selection.kind === 'public' && publicDetail && publicDetail.versions.length > 1 && (
          <select
            aria-label={t('explorer.version')}
            value={selection.versionTag}
            disabled={fixing !== null}
            title={fixing ? t('watch.fix.lockedTarget') : undefined}
            onChange={(e) =>
              void loadPublicRuleset(
                selection.orgSlug,
                selection.rulesetSlug,
                e.target.value,
                { choose: true },
              )
            }
            className="w-20 shrink-0 rounded-xl border border-slate-700/90 bg-[#0b0f19] px-2 py-2 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none disabled:opacity-60 sm:w-28 sm:px-2.5"
          >
            {publicDetail.versions.map((v) => (
              <option key={v.versionTag} value={v.versionTag}>
                {v.versionTag}
              </option>
            ))}
          </select>
        )}

        <ContextChip
          subject={opponent ? { kind: 'killer', slug: opponent.slug } : { kind: 'none' }}
          name={killerName}
          label={`${killerLabel}: ${killerName}`}
          title={`${killerLabel}: ${killerName}`}
          prefix={facesKiller && opponent ? 'vs' : undefined}
          tone={killerViolations.length > 0 ? 'violation' : 'plain'}
          constrained
          onClick={() => setActiveSlot(KILLER_CHARACTER_SLOT)}
        />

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
      </ContextBar>

      {needsLogin && (
        <Notice title={t('watch.fix.loginTitle')}>
          <LoginPrompt message={t('watch.fix.loginFirst')} />
        </Notice>
      )}
      {fixing &&
        (fix.isGone ? (
          <WatchFixGone />
        ) : fix.failure || rulesFailed ? (
          <Notice tone="error">
            <p>{fix.failure ?? t('crafter.balancing.loadFailed')}</p>
            <Button onClick={fix.retry}>{t('common.refresh')}</Button>
          </Notice>
        ) : (
          <WatchFixBar
            listId={fixing.listId}
            details={fix.details}
            base={fix.base}
            newer={fix.newer}
            state={fixState}
            violationCount={validation.violations.length}
            autoPublish={fix.autoPublish}
            hasPendingChange={fix.details !== null && hasPendingChange(fix.details, fixing.buildId)}
            optOut={fix.optOut}
            onOptOut={fix.setOptOut}
            busy={fix.busy}
            onSave={saveWatched}
            onExit={exitFix}
          />
        ))}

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
                { choose: true },
              )
            }
            className="rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-bold text-slate-950 transition hover:bg-amber-400"
          >
            {t('crafter.balancing.switchLatest', { latest: selection.latestVersionTag })}
          </button>
        </div>
      )}

      {rulesetGone && (
        <Notice tone="error" title={t('crafter.balancing.goneTitle')}>
          <p>{t('crafter.balancing.goneNote')}</p>
          <Button onClick={() => setRulesetGone(false)}>{t('common.close')}</Button>
        </Notice>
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

      {/* Main Loadout Area. Until a watched build is there, somebody else's draft would be shown. */}
      <div
        hidden={fixing !== null && fix.base === null}
        className={notes ? 'grid gap-4 lg:grid-cols-[minmax(0,1fr)_19rem]' : undefined}
      >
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
            <div className="grid grid-cols-2 rounded-xl border border-slate-800 bg-[#090d16] p-1 max-sm:w-full sm:mr-auto sm:inline-flex">
              {SIDE_TABS.map(({ side, icon: Icon }) => {
                const active = getBuildSide(build) === side;
                return (
                  <button
                    key={side}
                    type="button"
                    aria-pressed={active}
                    // A watched build stays what it is.
                    disabled={fixing !== null && !active}
                    title={fixing && !active ? t('watch.fix.lockedMode') : undefined}
                    onClick={() => changeTeam(switchBuildSide(build, roster, side, defaultKillerSlug(activeRuleset)))}
                    className={`flex items-center justify-center gap-1.5 rounded-lg px-1 py-1.5 text-center text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 sm:px-3 ${
                      active
                        ? SELECTED_SEGMENT
                        : 'text-slate-400 hover:text-slate-100'
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    <span>{t(`crafter.role.${side}`)}</span>
                  </button>
                );
              })}
            </div>
            <SurvivorSizeControl
              ref={sizeRef}
              build={build}
              roster={roster}
              onChange={changeTeam}
              lockedMode={lockedMode}
              ruleset={activeRuleset}
            />
            {swap.active && (
              <p role="status" className="text-xs text-sky-200 max-sm:order-last max-sm:w-full">
                {t(swapStep === 'source' ? 'crafter.swap.pickSource' : 'crafter.swap.pickTarget')}
              </p>
            )}
            <UndoRedoButtons onUndo={undo} onRedo={redo} />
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

          {!fixing && (
            <TeamOfOneNotice
              build={build}
              onChange={(next) => {
                setBuild(next);
                showToast(t('crafter.survivor.teamOfOneDone'), 'success');
                // The button is about to go: keep the keyboard next to it.
                sizeRef.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus();
              }}
            />
          )}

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
          {build.mode !== 'solo_killer' && (
            <div
              className={
                entityView === 'icons'
                  ? 'loadout-solo-icons space-y-3 sm:space-y-4'
                  : 'loadout-solo space-y-3 sm:space-y-4'
              }
            >
              <OpponentPicker
                build={build}
                violations={validation.violations}
                gameLocale={gameLocale}
                view={entityView}
                onPickSlot={setActiveSlot}
              />
              {getSurvivors(build).map((_, survivorIndex) => (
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
          <div className="flex items-center justify-between gap-2 max-sm:flex-wrap sm:gap-3">
            {!fixing && (
              <button
                type="button"
                aria-label={t('crafter.actions.reset')}
                onClick={() => {
                  // The killer and team size are part of what the build is made for, so they stay.
                  const count = 'survivors' in build ? build.survivors.length : MAX_SURVIVORS;
                  const empty = createInitialBuild(
                    // A new build of one Survivor is a personal one, also after an opened team of one.
                    getSoleCheck(build) ? 'solo_survivor' : build.mode,
                    opponentSlug ?? defaultKillerSlug(activeRuleset),
                    count,
                  );
                  editBuild(() => ({
                    build: 'againstKillerSlug' in empty ? { ...empty, againstKillerSlug: opponentSlug } : empty,
                    title: '',
                  }));
                }}
                className="mr-auto inline-flex items-center gap-1.5 rounded-xl border border-slate-800 bg-[#0b0f19] px-3 py-2 text-xs font-medium text-slate-400 transition hover:border-rose-500/50 hover:text-rose-200 sm:text-sm"
              >
                <RotateCcw className="h-4 w-4" />
                <span className="max-sm:hidden">{t('crafter.actions.reset')}</span>
              </button>
            )}
            {!fixing && (
              <button
                type="button"
                aria-haspopup="dialog"
                onClick={() => {
                  setWatchSaved(null);
                  if (auth.authenticated) setIsWatchOpen(true);
                  else setWantsWatch(true);
                }}
                className={`${buttonClass('info')} shrink-0 py-2 sm:text-sm`}
              >
                <Eye className="h-4 w-4" />
                <span>{t('watch.save.action')}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setIsExportOpen(true)}
              className={
                fixing
                  ? `${buttonClass('plain')} ml-auto justify-center max-sm:py-2`
                  : 'inline-flex items-center justify-center gap-2 rounded-xl bg-sky-700 px-4 py-2 text-xs font-semibold text-white transition hover:bg-sky-600 max-sm:flex-1 sm:text-sm'
              }
            >
              <Download className="h-4 w-4" />
              <span>{t('crafter.actions.exportPng')}</span>
            </button>
            {fixing && !fix.isGone && (
              <WatchUpdateButton
                state={fixState}
                busy={fix.busy}
                onSave={saveWatched}
                publishes={fix.autoPublish === 'will_update' && !fix.optOut}
                listId={fixing.listId}
              />
            )}
          </div>

          {watchSaved && (
            <div
              // It appears below the button that was just pressed: bring it into view.
              ref={revealBanner}
              role="status"
              className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-2.5 text-sm ${
                watchSaved.isSilent
                  ? 'border-amber-500/40 bg-amber-950/35 text-amber-200'
                  : 'border-emerald-500/40 bg-emerald-950/35 text-emerald-200'
              }`}
            >
              <span>
                {t(watchSaved.isSilent ? 'watch.save.savedSilent' : 'watch.save.saved', { name: watchSaved.name })}{' '}
                <Link
                  to="/watch/$listId"
                  params={{ listId: watchSaved.listId }}
                  search={watchSaved.isSilent ? { tab: 'notifications' } : {}}
                  className="font-semibold underline"
                >
                  {t(watchSaved.isSilent ? 'watch.nudge.addWebhook' : 'watch.open')}
                </Link>
                {watchSaved.galleryNote && (
                  <>
                    {' '}
                    {watchSaved.galleryNote}{' '}
                    <Link to="/watch/$listId" params={{ listId: watchSaved.listId }} search={{ tab: 'gallery' }} className="font-semibold underline">
                      {t('watch.auto.openGallery')}
                    </Link>
                  </>
                )}
              </span>
              <button
                type="button"
                onClick={() => setWatchSaved(null)}
                className="text-xs underline opacity-80 hover:opacity-100"
              >
                {t('common.close')}
              </button>
            </div>
          )}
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
        hasHistory
        // A Killer build always has its Killer.
        canClearSlot={!(build.mode === 'solo_killer' && activeSlot?.slotType === 'character')}
      />

      {exportSheet && (
        <ExportSheetDialog
          sheet={exportSheet}
          title={{ value: title, onChange: (next) => editBuild(() => ({ title: next }), 'title') }}
          onClose={closeExport}
        />
      )}

      {wantsWatch && !auth.loading && !auth.authenticated && <WatchLoginDialog onClose={() => setWantsWatch(false)} />}
      {isWatchOpen && (
        <WatchSaveDialog
          build={build}
          title={title}
          selection={pending ? { kind: 'unrestricted' } : selection}
          onClose={() => setIsWatchOpen(false)}
          onSaved={(saved) => {
            setIsWatchOpen(false);
            setWatchSaved(saved);
            showToast(withNote(t('watch.save.saved', { name: saved.name }), saved.galleryNote), 'success');
          }}
        />
      )}
      {fix.conflict && mine && (
        <WatchConflictDialog
          theirs={fix.conflict}
          mine={mine}
          busy={fix.busy}
          onKeepEditing={fix.keepEditing}
          onLoadTheirs={() => fix.loadTheirs()}
          onOverwrite={() => void fix.overwrite(mine)}
        />
      )}
    </div>
  );
}
