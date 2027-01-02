import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { getCatalog } from '@rbd/catalog';
import { lockCatalog, type RuleCategory } from '@rbd/core';
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { AlertTriangle, ArrowLeft, CheckCircle2, Eye, FilePenLine, GitCompare, Lock, OctagonAlert, RefreshCw } from 'lucide-react';
import { Diagnostics } from '../components/Diagnostics';
import { HotfixSummary } from '../components/HotfixRulings';
import { LoginPrompt } from '../components/LoginPrompt';
import { againstKiller, BuildTester, createTestBuild, type TestBuild } from '../components/preview/BuildTester';
import { BuildTab } from '../components/preview/BuildTab';
import { ChangesTab } from '../components/preview/ChangesTab';
import { CompareTab } from '../components/preview/CompareTab';
import {
  PreviewContext,
  type PreviewContextValue,
  type PreviewEditing,
  type PreviewNavigation,
  previewNavigation,
  usePreview,
  usePreviewModel,
} from '../components/preview/context';
import { EditorRail } from '../components/preview/EditorRail';
import { EditBar, EditBlocked } from '../components/preview/edit/EditBar';
import { useLeaveGuard, usePendingInputs } from '../components/preview/edit/pending';
import { EquipmentTab } from '../components/preview/EquipmentTab';
import { GeneralTab } from '../components/preview/GeneralTab';
import { GroupsTab } from '../components/preview/GroupsTab';
import { HealthTab } from '../components/preview/HealthTab';
import { KillersTab } from '../components/preview/KillersTab';
import { createViewMemory, ViewMemoryContext } from '../components/preview/memory';
import { OverviewTab } from '../components/preview/OverviewTab';
import { Segmented } from '../components/preview/parts';
import { PlaceSidebar } from '../components/preview/PlaceNav';
import { PoolTab } from '../components/preview/PoolTab';
import { StatusBadge } from '../components/RuleChecks';
import { RulesetExplorerView, useExplorerState } from '../components/RulesetExplorerView';
import { type ExplorerScope, ruleViewOf } from '../lib/ruleViews';
import { Badge, Button, Loading, Notice, Panel } from '../components/ui';
import { useI18n } from '../i18n';
import { compareProject, getProject, getProjectPreview, listProjectHistory } from '../lib/api';
import { DEFAULT_KILLER_SLUG, defaultKillerSlug, replaceDefaultKiller } from '../lib/buildState';
import { mergeChangelog } from '../lib/changelog';
import { useApp } from '../lib/context';
import { useErrorMessage } from '../lib/eligibility';
import { usePreviewDisplay } from '../lib/previewDisplay';
import {
  authorPlace,
  compareFromTarget,
  type CompareSelection,
  GENERAL_ONLY,
  isSameVersion,
  isSnapshotId,
  liveHotfixes,
  loadSameVersion,
  parsePreviewSearch,
  pickCompareBase,
  type PreviewBase,
  pruneCompareSelection,
} from '../lib/projectPreview';
import { isExplanationOnly, summarizeImpact } from '../lib/changeImpact';
import { draftChanges, reasonsIn } from '../lib/draftChanges';
import { runOperations } from '../lib/draftOperations';
import { compileDraft, draftComparison, draftFiles, draftPreview, isServerBase } from '../lib/projectDraft';
import { editBlocker } from '../lib/projects';
import { type EditedEntry, editedEntry, editedSide, followEdits, type PlayerTarget, playerTarget, type RecentEdit, rulingByKiller, targetStatus } from '../lib/editingTarget';
import { usePlaceScroll } from '../lib/usePlaceScroll';
import { useReturnClick } from '../lib/useReturn';
import { useProjectDraft } from '../lib/useProjectDraft';
import type { CompareRef, HistorySnapshot, ProjectComparison, ProjectDetail, ProjectPreviewResponse } from '../lib/types';

/** The rules of a project before they are published: for its authors, and as players would see them. */
export function ProjectPreviewPage(): React.JSX.Element {
  const { t } = useI18n();
  const { projectId = '' } = useParams({ strict: false });
  const { auth } = useApp();
  if (auth.loading) return <Loading label={t('common.loading')} />;
  if (!auth.authenticated) {
    return (
      <Panel title={t('workspace.heading')}>
        <LoginPrompt message={t('workspace.loginFirst')} />
      </Panel>
    );
  }
  return <ProjectPreview key={projectId} projectId={projectId} />;
}

interface Loaded {
  project: ProjectDetail;
  /** `null` when the version has errors or does not exist. */
  preview: ProjectPreviewResponse | null;
  previewError: string | null;
}

interface LoadedComparison {
  base: CompareRef;
  data: ProjectComparison | null;
  error: string | null;
}

function ProjectPreview({ projectId }: { projectId: string }): React.JSX.Element {
  const { t } = useI18n();
  const { auth, gameLocale, showToast } = useApp();
  const errorMessage = useErrorMessage();
  const navigate = useNavigate();
  const rawSearch = useSearch({ strict: false }) as Record<string, unknown>;
  const search = useMemo(() => parsePreviewSearch(rawSearch), [rawSearch]);
  const wantsEdit = search.edit === 1;
  // Edits start from the newest files; what the server shows of them is the newest version without errors.
  const snapshot = wantsEdit ? 'good' : (search.snapshot ?? 'good');

  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [comparison, setComparison] = useState<LoadedComparison | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [selection, setSelection] = useState<CompareSelection>({ base: GENERAL_ONLY, targets: [] });
  const [build, setBuild] = useState<TestBuild>(createTestBuild);

  // A refresh replaces everything at once and keeps the page as it is meanwhile.
  const sequence = useRef(0);
  const shown = useRef(false);
  const scrollTo = useRef<number | null>(null);
  const chosenBase = search.base;
  const fetchComparison = useCallback(
    async (base: CompareRef): Promise<LoadedComparison> => {
      try {
        return { base, data: await compareProject(projectId, base, snapshot), error: null };
      } catch (err) {
        return { base, data: null, error: errorMessage(err, t('workspace.loadFailed')) };
      }
    },
    [projectId, snapshot, errorMessage, t],
  );
  const latestBase = useRef(chosenBase);
  latestBase.current = chosenBase;

  const load = useCallback(async () => {
    const own = ++sequence.current;
    setLoading(true);
    try {
      const next = await loadSameVersion(
        async (): Promise<Loaded> => {
          let previewError: string | null = null;
          const [project, preview] = await Promise.all([
            getProject(projectId),
            getProjectPreview(projectId, snapshot).catch((err: unknown) => {
              previewError = errorMessage(err, t('workspace.loadFailed'));
              return null;
            }),
          ]);
          // A failed refresh keeps what is on display; without anything to keep, it says why.
          if (!preview && shown.current && previewError && project.good && snapshot === 'good') throw new Error(previewError);
          return { project, preview, previewError };
        },
        async ({ preview }) => {
          const base = preview && pickCompareBase(latestBase.current, preview.availableCompareBases);
          return base ? fetchComparison(base) : null;
        },
      );
      if (own !== sequence.current) return;
      if (!next) throw new Error(t('workspace.loadFailed'));
      if (shown.current) scrollTo.current = window.scrollY;
      shown.current = next.loaded.preview !== null;
      setLoaded(next.loaded);
      setComparison(next.comparison);
      setFailure(null);
    } catch (err) {
      if (own !== sequence.current) return;
      const message = err instanceof Error && !('status' in err) ? err.message : errorMessage(err, t('workspace.loadFailed'));
      if (shown.current) showToast(message, 'error');
      else setFailure(message);
    } finally {
      if (own === sequence.current) setLoading(false);
    }
  }, [projectId, snapshot, errorMessage, fetchComparison, showToast, t]);

  useEffect(() => {
    void load();
    return () => {
      sequence.current += 1;
    };
  }, [load]);

  // The new content may be a frame shorter or taller than the old one: stay where the person was.
  useLayoutEffect(() => {
    if (scrollTo.current === null) return;
    window.scrollTo({ top: scrollTo.current });
    scrollTo.current = null;
  }, [loaded]);

  const preview = loaded?.preview ?? null;
  const base: CompareRef | null = preview && pickCompareBase(chosenBase, preview.availableCompareBases);
  const loadedBase = comparison?.base ?? null;
  useEffect(() => {
    if (!base || loading || loadedBase === base) return;
    let current = true;
    void fetchComparison(base).then((next) => {
      if (!current) return;
      if (isSameVersion(preview, next.data)) return setComparison(next);
      // The files changed since the page was loaded: show the new version rather than mix the two.
      // Should that fail, this is what stays, until the next refresh.
      setComparison({ base, data: null, error: t('workspace.loadFailed') });
      void load();
    });
    return () => {
      current = false;
    };
  }, [base, loading, loadedBase, fetchComparison, preview, load, t]);

  // --- Editing ---------------------------------------------------------------------

  // The killer that the build check starts with has to be one the rules allow.
  const loadedRuleset = preview?.ruleset ?? null;
  useEffect(() => {
    if (!loadedRuleset) return;
    setBuild((current) => ({ ...current, build: replaceDefaultKiller(current.build, DEFAULT_KILLER_SLUG, loadedRuleset) }));
  }, [loadedRuleset]);

  const loadedProject = loaded?.project ?? null;
  // Only the choice of a reference needs it, so the page does without when it cannot be loaded.
  const [history, setHistory] = useState<HistorySnapshot[] | null>(null);
  useEffect(() => {
    if (!loaded) return;
    let current = true;
    listProjectHistory(projectId).then(
      ({ snapshots }) => current && setHistory(snapshots),
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [projectId, loaded]);
  const blocker = loadedProject && editBlocker(loadedProject, auth);
  const editable = loadedProject !== null && blocker === null;
  const controller = useProjectDraft(projectId, loadedProject, wantsEdit && editable && preview !== null, load);
  const { draft, dirty, kept, apply, takeBack } = controller;
  const pending = usePendingInputs();
  const editing = wantsEdit && editable && draft !== null;
  const draftBase = draft?.base;
  const shownDraft = useMemo(
    () => (editing && loadedProject && preview ? draftPreview(loadedProject, draft, preview) : null),
    [editing, loadedProject, preview, draft],
  );
  const savedRuleset = useMemo(
    () => (loadedProject && draftBase ? compileDraft(loadedProject, draftBase).ruleset : null),
    [loadedProject, draftBase],
  );
  // Also outside Edit Mode, where unsaved edits can still be looked through and saved.
  const changes = useMemo(() => {
    if (!savedRuleset || !loadedProject || !draft || !dirty) return [];
    const now = shownDraft?.ruleset ?? compileDraft(loadedProject, draftFiles(draft)).ruleset;
    return now ? draftChanges(savedRuleset, now, { before: reasonsIn(draft.base), after: reasonsIn(draftFiles(draft)) }) : [];
  }, [savedRuleset, loadedProject, draft, dirty, shownDraft]);
  // What was saved is one more reference while there is a draft, and the first choice.
  const draftBases = useMemo<PreviewBase[]>(
    () => (preview ? [...(savedRuleset ? (['saved'] as const) : []), ...preview.availableCompareBases] : []),
    [preview, savedRuleset],
  );
  const shownBase: PreviewBase | null = shownDraft ? pickCompareBase(chosenBase, draftBases) : base;
  const serverComparison = isServerBase(shownBase) && comparison?.base === shownBase ? comparison : null;
  const reference = shownBase === 'saved' ? savedRuleset : (serverComparison?.data?.before ?? null);
  const shownComparison = useMemo(
    () => (shownDraft ? reference && draftComparison(shownDraft, reference) : null),
    [shownDraft, reference],
  );
  const catalogVersion = shownDraft?.ruleset.catalogVersion;
  const previewEditing = useMemo<PreviewEditing | null>(() => {
    if (catalogVersion === undefined || !loadedProject || !draft) return null;
    return {
      catalog: lockCatalog(getCatalog(), catalogVersion) ?? getCatalog(),
      apply,
      steps: draft.steps,
      compile: (operations) => compileDraft(loadedProject, runOperations(draftFiles(draft), operations)).ruleset ?? null,
      reasons: reasonsIn(draftFiles(draft)),
      pending,
      changes,
      takeBack,
    };
  }, [catalogVersion, apply, loadedProject, draft, pending, changes, takeBack]);

  // The browser keeps the draft, so leaving is safe unless it refused to.
  useLeaveGuard({ pending, unsaved: dirty && !kept, unsavedNote: t('studio.edit.leaveNote') });

  const go: PreviewNavigation = useMemo(
    () =>
      previewNavigation(
        (next, options) =>
          void navigate({
            to: '/workspace/$projectId/preview',
            params: { projectId },
            search: (previous: Record<string, unknown>) => ({ ...parsePreviewSearch(previous), ...next }),
            ...options,
          }),
        (target) => setSelection((current) => compareFromTarget(current, target)),
      ),
    [navigate, projectId],
  );

  if (!loaded) {
    return failure ? (
      <div className="space-y-3">
        <BackLink projectId={projectId} />
        <Notice tone="error">
          <p>{failure}</p>
          <Button icon={RefreshCw} busy={loading} onClick={() => void load()}>
            {t('common.refresh')}
          </Button>
        </Notice>
      </div>
    ) : (
      <Loading label={t('common.loading')} />
    );
  }
  const { project } = loaded;
  if (!preview) {
    return (
      <Panel title={project.name} icon={Eye} actions={<BackLink projectId={projectId} />}>
        <Notice tone="error" title={t(project.good ? 'studio.unavailable' : 'studio.noGood')}>
          <p>{loaded.previewError}</p>
          <div className="flex flex-wrap gap-2">
            {project.good && snapshot !== 'good' && (
              <Button onClick={() => go.select({ snapshot: undefined })}>{t('workspace.snapshot.good')}</Button>
            )}
            <Button icon={RefreshCw} busy={loading} onClick={() => void load()}>
              {t('common.refresh')}
            </Button>
          </div>
        </Notice>
        {wantsEdit && <Notice tone="warning">{t('studio.edit.needsValid')}</Notice>}
        {project.source && <Diagnostics items={project.source.diagnostics} locale={gameLocale} />}
      </Panel>
    );
  }
  return (
    <LoadedPreview
      input={{
        project,
        preview: shownDraft ?? preview,
        search,
        base: shownBase,
        comparison: shownDraft ? shownComparison : (serverComparison?.data ?? null),
        comparisonError: serverComparison && !loading ? serverComparison.error : null,
        gameLocale,
        go,
        editing: previewEditing,
        editBlocker: blocker,
        history,
      }}
      compareBases={shownDraft ? draftBases : preview.availableCompareBases}
      editBar={
        <EditBar
          controller={controller}
          fileName={project.slug}
          editing={wantsEdit && editable}
          editable={editable}
          pending={pending}
          changes={changes}
          onEdit={() => go.select({ edit: 1, snapshot: undefined })}
          errors={shownDraft?.sourceSnapshot?.errorCount}
          onErrors={() => go.open({ tab: 'health', mode: undefined })}
        />
      }
      loading={loading}
      onRefresh={() => void load()}
      selection={selection}
      onSelection={setSelection}
      build={build}
      onBuild={setBuild}
    />
  );
}

export interface LoadedPreviewProps {
  input: Parameters<typeof usePreviewModel>[0];
  /** The references on offer; defaults to those of the server. */
  compareBases?: readonly PreviewBase[];
  editBar?: React.ReactNode;
  /**
   * In the Studio, whose page has the header: what stays in view in the rail, what stands in place of the choice
   * of a reference, and above the build check. The places are left and come back to, so the page keeps the memory.
   */
  studio?: { status: React.ReactNode; baseline: React.ReactNode; build: React.ReactNode; memory: Map<string, unknown> };
  /** In the Web Editor: what can be done with the files as a whole. */
  headerActions?: React.ReactNode;
  /** In the Web Editor: its guide, and the button for it in the rail. */
  guide?: { button: React.ReactNode; panel: React.ReactNode };
  /** In the Web Editor: the browser keeps the draft. */
  stored?: boolean;
  loading: boolean;
  onRefresh: () => void;
  selection: CompareSelection;
  onSelection: (selection: CompareSelection) => void;
  build: TestBuild;
  onBuild: (build: TestBuild) => void;
  /** Changes with the files as a whole: how the places of other ones were left means nothing then. */
  session?: number;
}

/**
 * `--editor-top` and `--editor-bottom` are what stays in view above and below the content: the site's header with
 * the rail of the editor, and the bar of the draft. The page itself allows for the site's navigation. Without the rail, the page
 * itself scrolls to right below the site's header.
 */
const EDITOR_CLASS =
  'scroll-mt-24 space-y-4 [--editor-bottom:4.75rem] [--editor-top:8.75rem] sm:scroll-mt-16 sm:[--editor-top:6.75rem] lg:[--editor-bottom:5.5rem]';

/** The page once everything it shows has arrived. */
export function LoadedPreview({ input, compareBases, studio, editBar, headerActions, guide, stored = true, loading, onRefresh, selection, onSelection, build, onBuild, session }: LoadedPreviewProps): React.JSX.Element {
  const model = usePreviewModel(input);
  const { ruleset, search } = model;
  const kept = useMemo(() => pruneCompareSelection(ruleset, selection), [ruleset, selection]);
  const { scale } = usePreviewDisplay();
  const tab = search.tab ?? 'overview';
  const root = useRef<HTMLDivElement>(null);
  const ownMemory = useMemo(createViewMemory, [session]);
  const memory = studio?.memory ?? ownMemory;
  usePlaceScroll(root, search, memory);
  // The player view opens on what was just edited, as long as the author has not moved on.
  const recent = useRef<RecentEdit | null>(null);
  recent.current = followEdits(recent.current, model.editing?.steps, authorPlace(search), search.mode === 'player');
  const edited = recent.current?.current ? editedEntry(recent.current.step?.operations) : null;
  const side = recent.current?.current && search.entity !== undefined ? editedSide(model.editing?.steps, search.entity) : undefined;
  const bases = compareBases ?? input.preview.availableCompareBases;
  return (
    <PreviewContext.Provider value={model}>
      <ViewMemoryContext.Provider value={memory}>
      <div ref={root} className={EDITOR_CLASS} style={{ '--chip-scale': scale / 100 } as React.CSSProperties}>
        {!studio && <PreviewHeader loading={loading} onRefresh={onRefresh} actions={headerActions} stored={stored} />}
        <EditorRail>{studio?.status ?? guide?.button}</EditorRail>
        {guide?.panel}
        {search.edit === 1 && model.editBlocker && <EditBlocked blocker={model.editBlocker} />}
        <LiveHotfixes />
        {search.mode === 'player' ? (
          // Opens anew when the author turns to something else.
          <PlayerView
            key={`${search.tab}|${search.category}|${search.entity}`}
            edited={edited}
            side={side}
            build={build}
            onBuild={onBuild}
          />
        ) : (
          <div className="grid items-start gap-4 lg:grid-cols-[13rem_minmax(0,1fr)]">
            <PlaceSidebar />
            <div className="editor-content min-w-0 space-y-4">
              {tab === 'overview' && <OverviewTab />}
              {tab === 'general' && <GeneralTab />}
              {tab === 'killers' && <KillersTab />}
              {tab === 'groups' && <GroupsTab />}
              {tab === 'equipment' && <EquipmentTab />}
              {tab === 'pool' && <PoolTab />}
              {tab === 'health' && <HealthTab />}
              {tab === 'changes' && <ChangesTab bases={bases} baseControl={studio?.baseline} />}
              {tab === 'build' && studio?.build}
              {tab === 'build' && <BuildTab build={build} onBuild={onBuild} />}
              {tab === 'compare' && <CompareTab selection={kept} onSelection={onSelection} />}
            </div>
          </div>
        )}
        {editBar}
      </div>
      </ViewMemoryContext.Provider>
    </PreviewContext.Provider>
  );
}

function BackLink({ projectId }: { projectId: string }): React.JSX.Element {
  const { t } = useI18n();
  const onReturn = useReturnClick();
  return (
    <Link to="/workspace/$projectId" params={{ projectId }} onClick={onReturn} className="inline-flex items-center gap-1 text-xs font-semibold text-sky-300 hover:text-sky-200">
      <ArrowLeft className="h-3.5 w-3.5" />
      {t('preview.back')}
    </Link>
  );
}

/** What is on display, and what can be done with it as a whole. It scrolls away; the rail below it stays. */
function PreviewHeader({
  loading,
  onRefresh,
  actions,
  stored,
}: {
  loading: boolean;
  onRefresh: () => void;
  actions: React.ReactNode;
  stored: boolean;
}): React.JSX.Element {
  const { t } = useI18n();
  const { project, preview, search, go, editing, editBlocker: blocker, trial } = usePreview();
  const { snapshot, isLatest, sourceSnapshot } = preview;
  const author = search.mode !== 'player';
  return (
    <header className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border border-slate-800 bg-[#111623] p-3 sm:px-4">
      {!trial && <BackLink projectId={project.id} />}
      <h1 className="min-w-0 break-words text-base font-bold text-slate-100">{project.name}</h1>
      {trial ? (
        <Badge tone={stored ? 'info' : 'warning'}>
          {stored ? <FilePenLine className="h-3 w-3" /> : <AlertTriangle className="h-3 w-3" />}
          {t(stored ? 'editor.badge.stored' : 'editor.badge.notStored')}
        </Badge>
      ) : editing ? (
        <Badge tone="info">
          <FilePenLine className="h-3 w-3" />
          {t('studio.edit.badge', { revision: snapshot.revision })}
        </Badge>
      ) : (
        <Badge tone="good">
          <CheckCircle2 className="h-3 w-3" />
          {isSnapshotId(search.snapshot) ? t('workspace.history.version') : t(`workspace.snapshot.${search.snapshot ?? 'good'}`)} #{snapshot.revision}
        </Badge>
      )}
      {!editing && !isLatest && sourceSnapshot && (
        <Badge tone={sourceSnapshot.valid ? 'warning' : 'bad'}>
          <OctagonAlert className="h-3 w-3" />
          {t(sourceSnapshot.valid ? 'studio.source.newer' : 'studio.source.badge', { revision: sourceSnapshot.revision })}
        </Badge>
      )}
      {project.sourceErrorCode && (
        <Badge tone="bad">
          <OctagonAlert className="h-3 w-3" />
          {t('workspace.state.unreadable')}
        </Badge>
      )}
      {/* Beside the content, the menu says the same. */}
      {author && (
        <span className="flex flex-wrap items-center gap-2 lg:hidden">
          <StatusBadges />
        </span>
      )}
      {trial ? (
        actions && <div className="ml-auto">{actions}</div>
      ) : (
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Button icon={RefreshCw} busy={loading} onClick={onRefresh}>
            {t('common.refresh')}
          </Button>
          <Button
            tone={editing ? 'primary' : 'info'}
            icon={blocker ? Lock : FilePenLine}
            aria-pressed={editing !== null}
            disabled={blocker !== null}
            title={blocker ? t(blocker === 'github' ? 'studio.edit.blockedTooltip.github' : `studio.edit.blocked.${blocker}`) : undefined}
            onClick={() => go.select(editing ? { edit: undefined } : { edit: 1, snapshot: undefined })}
          >
            {t(blocker ? 'studio.edit.readOnly' : editing ? 'studio.edit.stop' : 'studio.edit.start')}
          </Button>
        </div>
      )}
    </header>
  );
}

/** The preview shows what the files say. A live hotfix stays in force on top of it. */
function LiveHotfixes(): React.JSX.Element | null {
  const { t } = useI18n();
  const { project } = usePreview();
  const hotfixes = liveHotfixes(project);
  if (hotfixes.length === 0) return null;
  return (
    <Notice tone="warning" title={t('studio.hotfix.title')}>
      <p>{t('studio.hotfix.note')}</p>
      {hotfixes.map((hotfix, index) => (
        <HotfixSummary key={index} hotfix={hotfix} />
      ))}
    </Notice>
  );
}

function StatusBadges(): React.JSX.Element {
  const { t } = useI18n();
  const { health, sourceHealth, ruleset, base, baseName, comparison, editing, go } = usePreview();
  const errors = health.errors + (sourceHealth?.errors ?? 0);
  const healthy = errors + health.warnings === 0;
  const impact = useMemo(() => comparison && summarizeImpact(comparison.diff, comparison.before, ruleset), [comparison, ruleset]);
  // The draft's own changes are measured from what it started from, so they belong to no other base.
  const explanations = base === 'saved' || base === 'start' ? (editing?.changes.filter(isExplanationOnly).length ?? 0) : 0;
  return (
    <>
      <button type="button" onClick={() => go.tab('health')} aria-label={t('studio.badge.health', { errors, warnings: health.warnings })} className="rounded-full transition hover:brightness-125">
        <Badge tone={errors > 0 ? 'bad' : healthy ? 'good' : 'warning'}>
          {healthy ? <CheckCircle2 className="h-3 w-3" /> : <AlertTriangle className="h-3 w-3" />}
          {t('workspace.diagnostics', { errors, warnings: health.warnings })}
        </Badge>
      </button>
      {base && comparison && impact && (
        <button
          type="button"
          onClick={() => go.tab('changes')}
          title={t('studio.badge.since', { base: baseName(base) })}
          className="min-w-0 max-w-full rounded-full text-left transition hover:brightness-125"
        >
          <Badge tone={impact.matchups.length > 0 ? 'info' : 'neutral'}>
            <GitCompare className="h-3 w-3" />
            {impact.matchups.length > 0 ? t('studio.badge.changes', { count: impact.matchups.length }) : t('studio.badge.noImpact')}
            {impact.unavailable.length > 0 && ` ${t('studio.badge.unavailable', { count: impact.unavailable.length })}`}
            {explanations > 0 && ` ${t('studio.badge.explanations', { count: explanations })}`}
          </Badge>
        </button>
      )}
    </>
  );
}

/** Exactly what the published page would show, with a build check under the same rules. */
function PlayerView({
  edited,
  side,
  build,
  onBuild,
}: {
  edited: EditedEntry | null;
  side: RuleCategory | undefined;
  build: TestBuild;
  onBuild: (build: TestBuild) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const { project, preview, search, go, gameLocale, killerName }: PreviewContextValue = usePreview();
  const { projection } = preview;
  const [page, setPage] = useState<'rules' | 'build'>('rules');
  // What the view opened on; where the author looks from here does not change it.
  const [target, setTarget] = useState(() => playerTarget(search, projection, gameLocale, edited, side));
  const opening = target && targetStatus(projection, target, target.killerSlug);
  const local = useExplorerState(
    target
      ? {
          scope: target.killerSlug === null ? { kind: 'general' } : { kind: 'killer', slug: target.killerSlug },
          ruleView: ruleViewOf(target.category),
          showListMode: opening === 'allowed' ? 'allowed' : 'banned',
          ruleQuery: target.name,
        }
      : {},
  );
  const killer = search.killer !== undefined && Object.hasOwn(projection.killers, search.killer) ? search.killer : undefined;
  // The author view and this one share the selected killer.
  const scope: ExplorerScope = local.scope.kind === 'killer' ? { kind: 'killer', slug: killer ?? local.scope.slug } : local.scope;
  const state = {
    ...local,
    scope,
    setScope: (next: React.SetStateAction<ExplorerScope>) => {
      const value = typeof next === 'function' ? next(scope) : next;
      local.setScope(value);
      if (value.kind === 'killer') go.select({ killer: value.slug ?? undefined });
    },
  };
  const changelog = useMemo(() => mergeChangelog(projection.changelog), [projection]);
  // It may be another killer than the one the author had open.
  const opened = target?.killerSlug;
  const { select } = go;
  useEffect(() => {
    if (opened) select({ killer: opened });
  }, []);
  const shownKiller = scope.kind === 'killer' ? (scope.slug ?? defaultKillerSlug(projection)) : null;
  // Named only while the list below is about it.
  const onTarget =
    target !== null &&
    page === 'rules' &&
    state.activeTab === 'rules' &&
    state.ruleView === ruleViewOf(target.category) &&
    state.ruleQuery === target.name &&
    (scope.kind === 'general' ? target.owner === undefined : scope.kind === 'killer' && (target.owner === undefined || shownKiller === target.owner));
  const status = onTarget ? targetStatus(projection, target, shownKiller) : null;
  // The list turns with the ruling, after Undo or on another killer, so that the entry stays in view.
  const { setShowListMode } = local;
  useEffect(() => {
    if (status !== null) setShowListMode(status === 'allowed' ? 'allowed' : 'banned');
  }, [status, target?.category]);
  // An offering that both sides can use has a ruling for each, which can differ.
  const rulings = onTarget
    ? (target.sides ?? [target.category]).map((category) => {
        const about = { ...target, category };
        return { about, status: targetStatus(projection, about, shownKiller), byKiller: target.owner === undefined ? rulingByKiller(projection, about) : null };
      })
    : [];
  const showKiller = (about: PlayerTarget, slug: string) => {
    // The list below follows the side that was asked about.
    setTarget(about);
    local.setActiveTab('rules');
    state.setScope({ kind: 'killer', slug });
  };
  return (
    <div className="editor-content space-y-4">
      <Notice>{t('studio.player.note')}</Notice>
      {onTarget && (
        <div role="status" className="space-y-2 rounded-xl border border-slate-700 bg-[#111623] p-3 text-xs">
          <p className="flex flex-wrap items-center gap-2">
            <span className="text-slate-400">{t('studio.player.target')}</span>
            <strong className="text-slate-100">{target.name}</strong>
            <span className="text-slate-400">{shownKiller === null ? t('explorer.tab.general') : killerName(shownKiller)}:</span>
            {!target.sides && <StatusBadge status={status ?? 'out_of_pool'} />}
          </p>
          {rulings.map(({ about, status: ruling, byKiller }) => {
            const user = target.sides && (about.category === 'killer_offerings' ? 'killer' : 'survivor');
            const wording = user ? `.${user}` : '';
            return (
              <div key={about.category} className={`space-y-1.5 ${user ? 'border-t border-slate-800 pt-2' : ''}`}>
                {user && (
                  <p className="flex flex-wrap items-center gap-2">
                    <strong className="text-slate-100">{t(`studio.offerings.side.${user}`)}</strong>
                    <StatusBadge status={ruling ?? 'out_of_pool'} />
                  </p>
                )}
                {byKiller && (
                  <p className="text-slate-300">
                    {t(`studio.player.byKiller${wording}`, { banned: byKiller.banned.length, allowed: byKiller.allowed.length })}
                  </p>
                )}
                {byKiller && byKiller.banned.length > 0 && (
                  // A long list is folded away, so that it does not push the rules off the screen.
                  <details open={byKiller.banned.length <= 6}>
                    <summary className="cursor-pointer text-sky-300">{t(`studio.player.bannedFor${wording}`)}</summary>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {byKiller.banned.map((slug) => (
                        <Button key={slug} onClick={() => showKiller(about, slug)}>
                          {killerName(slug)}
                        </Button>
                      ))}
                    </div>
                  </details>
                )}
              </div>
            );
          })}
        </div>
      )}
      <Segmented
        label={t('studio.mode.player')}
        value={page}
        onChange={setPage}
        options={[
          { value: 'rules', label: t('studio.player.rules') },
          { value: 'build', label: t('studio.player.build') },
        ]}
      />
      {page === 'rules' ? (
        <RulesetExplorerView state={state} ruleset={projection} changelog={changelog} sticky={false} />
      ) : (
        <BuildTester
          ruleset={projection}
          value={killer ? againstKiller(build, killer) : build}
          onChange={onBuild}
          onKiller={(next) => go.select({ killer: next ?? undefined })}
          sheetOwner={project.owner.kind === 'org' ? project.owner.orgName : project.name}
        />
      )}
    </div>
  );
}
