import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { getCatalog } from '@rbd/catalog';
import { type CompareTarget, lockCatalog } from '@rbd/core';
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Backpack,
  CheckCircle2,
  Eye,
  FilePenLine,
  GitCompare,
  GitCompareArrows,
  Layers,
  LayoutDashboard,
  Lock,
  OctagonAlert,
  RefreshCw,
  Skull,
} from 'lucide-react';
import { Diagnostics } from '../components/Diagnostics';
import { HotfixSummary } from '../components/Hotfix';
import { LoginPrompt } from '../components/LoginPrompt';
import { againstKiller, BuildTester, createTestBuild, type TestBuild } from '../components/preview/BuildTester';
import { ChangesTab } from '../components/preview/ChangesTab';
import { CompareTab } from '../components/preview/CompareTab';
import {
  PreviewContext,
  type PreviewContextValue,
  type PreviewEditing,
  type PreviewNavigation,
  usePreview,
  usePreviewModel,
} from '../components/preview/context';
import { DisplaySettings } from '../components/preview/DisplaySettings';
import { EditBar, EditBlocked } from '../components/preview/edit/EditBar';
import { useLeaveGuard, usePendingInputs } from '../components/preview/edit/pending';
import { EquipmentTab } from '../components/preview/EquipmentTab';
import { GroupsTab } from '../components/preview/GroupsTab';
import { HealthTab } from '../components/preview/HealthTab';
import { KillersTab } from '../components/preview/KillersTab';
import { OverviewTab } from '../components/preview/OverviewTab';
import { Segmented, selectClass } from '../components/preview/parts';
import { StatusBadge } from '../components/RuleChecks';
import { RulesetExplorerView, useExplorerState } from '../components/RulesetExplorerView';
import { Badge, Button, Loading, Notice, Panel, SELECTED_TAB } from '../components/ui';
import { useI18n } from '../i18n';
import { compareProject, getProject, getProjectPreview } from '../lib/api';
import { DEFAULT_KILLER_SLUG, defaultKillerSlug, replaceDefaultKiller } from '../lib/buildState';
import { mergeChangelog } from '../lib/changelog';
import { useApp } from '../lib/context';
import { useErrorMessage } from '../lib/eligibility';
import { usePreviewDisplay } from '../lib/previewDisplay';
import {
  COMPARE_BASES,
  type CompareSelection,
  entityPlace,
  GENERAL_ONLY,
  isSameVersion,
  liveHotfixes,
  loadSameVersion,
  parsePreviewSearch,
  pickCompareBase,
  PREVIEW_BASES,
  type PreviewBase,
  PREVIEW_TABS,
  type PreviewSearch,
  type PreviewTab,
  pruneCompareSelection,
  targetKey,
} from '../lib/projectPreview';
import { isExplanationOnly, summarizeImpact } from '../lib/changeImpact';
import { draftChanges, reasonsIn } from '../lib/draftChanges';
import { runOperations } from '../lib/draftOperations';
import { compileDraft, draftComparison, draftFiles, draftPreview, isServerBase } from '../lib/projectDraft';
import { editBlocker } from '../lib/projects';
import { type EditedEntry, editedEntry, followEdits, playerTarget, type RecentEdit, rulingByKiller, targetStatus } from '../lib/editingTarget';
import { authorPlace, useModeScroll } from '../lib/useModeScroll';
import { useProjectDraft } from '../lib/useProjectDraft';
import type { CompareBase, ProjectComparison, ProjectDetail, ProjectPreviewResponse } from '../lib/types';

/** The rules of a project before they are published: for its authors, and as players would see them. */
export function ProjectPreviewPage(): React.JSX.Element {
  const { t } = useI18n();
  const { projectId = '' } = useParams({ strict: false });
  const { auth } = useApp();
  if (auth.loading) return <Loading label={t('common.loading')} />;
  if (!auth.authenticated) {
    return (
      <Panel title={t('preview.badge')}>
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
  base: CompareBase;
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
    async (base: CompareBase): Promise<LoadedComparison> => {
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
  const base: CompareBase | null = preview && pickCompareBase(chosenBase, preview.availableCompareBases);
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

  const go: PreviewNavigation = useMemo(() => {
    const update = (next: Partial<PreviewSearch>, options: { replace: boolean; resetScroll: boolean }) =>
      void navigate({
        to: '/workspace/$projectId/preview',
        params: { projectId },
        search: (previous: Record<string, unknown>) => ({ ...parsePreviewSearch(previous), ...next }),
        ...options,
      });
    const open = (next: Partial<PreviewSearch>) => update(next, { replace: false, resetScroll: true });
    return {
      tab: (tab) => open({ tab: tab === 'overview' ? undefined : tab }),
      killer: (killer) => open({ tab: 'killers', killer }),
      group: (group) => open({ tab: 'groups', group }),
      entity: (category, entity) => open(entityPlace(category, entity)),
      compareFrom: (target: CompareTarget) => {
        setSelection(({ targets }) => ({ base: target, targets: targets.filter((other) => targetKey(other) !== targetKey(target)) }));
        open({ tab: 'compare' });
      },
      select: (next) => update(next, { replace: true, resetScroll: false }),
    };
  }, [navigate, projectId]);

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
        {project.source && <Diagnostics items={project.source.diagnostics} />}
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
          onErrors={() => go.select({ tab: 'health', mode: undefined })}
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
  loading: boolean;
  onRefresh: () => void;
  selection: CompareSelection;
  onSelection: (selection: CompareSelection) => void;
  build: TestBuild;
  onBuild: (build: TestBuild) => void;
}

/** The page once everything it shows has arrived. */
export function LoadedPreview({ input, compareBases, editBar, loading, onRefresh, selection, onSelection, build, onBuild }: LoadedPreviewProps): React.JSX.Element {
  const model = usePreviewModel(input);
  const { ruleset, search } = model;
  const kept = useMemo(() => pruneCompareSelection(ruleset, selection), [ruleset, selection]);
  const { scale } = usePreviewDisplay();
  const tab = search.tab ?? 'overview';
  const root = useRef<HTMLDivElement>(null);
  useModeScroll(root, search);
  // The player view opens on what was just edited, as long as the author has not moved on.
  const recent = useRef<RecentEdit | null>(null);
  recent.current = followEdits(recent.current, model.editing?.steps, authorPlace(search), search.mode === 'player');
  const edited = recent.current?.current ? editedEntry(recent.current.step?.operations) : null;
  return (
    <PreviewContext.Provider value={model}>
      <div ref={root} className="scroll-mt-24 space-y-4 md:scroll-mt-16" style={{ '--chip-scale': scale / 100 } as React.CSSProperties}>
        <PreviewHeader loading={loading} onRefresh={onRefresh} compareBases={compareBases ?? input.preview.availableCompareBases} />
        {search.edit === 1 && model.editBlocker && <EditBlocked blocker={model.editBlocker} />}
        <LiveHotfixes />
        {search.mode === 'player' ? (
          // Opens anew when the author turns to something else.
          <PlayerView
            key={`${search.tab}|${search.category}|${search.entity}`}
            edited={edited}
            build={build}
            onBuild={onBuild}
          />
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <TabBar tab={tab} />
              <DisplaySettings />
            </div>
            {tab === 'overview' && <OverviewTab />}
            {tab === 'health' && <HealthTab />}
            {tab === 'groups' && <GroupsTab />}
            {tab === 'compare' && <CompareTab selection={kept} onSelection={onSelection} />}
            {tab === 'killers' && <KillersTab build={build} onBuild={onBuild} />}
            {tab === 'equipment' && <EquipmentTab />}
            {tab === 'changes' && <ChangesTab />}
          </>
        )}
        {editBar}
      </div>
    </PreviewContext.Provider>
  );
}

function BackLink({ projectId }: { projectId: string }): React.JSX.Element {
  const { t } = useI18n();
  return (
    <Link to="/workspace/$projectId" params={{ projectId }} className="inline-flex items-center gap-1 text-xs font-semibold text-sky-300 hover:text-sky-200">
      <ArrowLeft className="h-3.5 w-3.5" />
      {t('preview.back')}
    </Link>
  );
}

function TrialBackLink(): React.JSX.Element {
  const { t } = useI18n();
  return (
    <Link to="/organizer" className="inline-flex items-center gap-1 text-xs font-semibold text-sky-300 hover:text-sky-200">
      <ArrowLeft className="h-3.5 w-3.5" />
      {t('try.back')}
    </Link>
  );
}

function PreviewHeader({
  loading,
  onRefresh,
  compareBases,
}: {
  loading: boolean;
  onRefresh: () => void;
  compareBases: readonly PreviewBase[];
}): React.JSX.Element {
  const { t } = useI18n();
  const { project, preview, search, base, go, editing, editBlocker: blocker, trial } = usePreview();
  const { snapshot, isLatest, sourceSnapshot } = preview;
  const author = search.mode !== 'player';
  // Below the site's own header, which is 3.5rem high.
  return (
    <header className="z-30 space-y-2.5 rounded-2xl border border-slate-800 bg-[#111623]/95 p-3 shadow-lg shadow-black/30 backdrop-blur-md md:sticky md:top-14 sm:px-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {trial ? <TrialBackLink /> : <BackLink projectId={project.id} />}
        <h1 className="min-w-0 break-words text-base font-bold text-slate-100">{project.name}</h1>
        {trial ? (
          <Badge tone="info">
            <FilePenLine className="h-3 w-3" />
            {t('try.badge')}
          </Badge>
        ) : editing ? (
          <Badge tone="info">
            <FilePenLine className="h-3 w-3" />
            {t('studio.edit.badge', { revision: snapshot.revision })}
          </Badge>
        ) : (
          <Badge tone="good">
            <CheckCircle2 className="h-3 w-3" />
            {t(`workspace.snapshot.${search.snapshot ?? 'good'}`)} #{snapshot.revision}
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
        <div className="ml-auto">
          <Segmented
            label={t('studio.mode.label')}
            value={author ? 'author' : 'player'}
            onChange={(mode) => go.select({ mode: mode === 'player' ? 'player' : undefined })}
            options={[
              { value: 'author', label: t('studio.mode.author') },
              { value: 'player', label: t('studio.mode.player') },
            ]}
          />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {!trial && (
          <>
            <Button icon={RefreshCw} busy={loading} onClick={onRefresh}>
              {t('common.refresh')}
            </Button>
            <Button
              tone={editing ? 'primary' : 'info'}
              icon={blocker ? Lock : FilePenLine}
              aria-pressed={editing !== null}
              disabled={blocker !== null}
              title={blocker ? t(`studio.edit.blocked.${blocker}`) : undefined}
              onClick={() => go.select(editing ? { edit: undefined } : { edit: 1, snapshot: undefined })}
            >
              {t(blocker ? 'studio.edit.readOnly' : editing ? 'studio.edit.stop' : 'studio.edit.start')}
            </Button>
          </>
        )}
        {author && (
          <>
            {!trial && (
              <label className="inline-flex items-center gap-2 text-xs text-slate-400">
                {t('studio.base')}
                <select
                  value={base ?? ''}
                  disabled={compareBases.length === 0}
                  onChange={(e) => go.select({ base: e.target.value as PreviewBase })}
                  className={`${selectClass} py-1.5 disabled:opacity-50`}
                >
                  {!base && <option value="">{t('common.none')}</option>}
                  {(compareBases.includes('saved') ? PREVIEW_BASES : COMPARE_BASES).map((option) => (
                    <option key={option} value={option} disabled={!compareBases.includes(option)}>
                      {t(`workspace.snapshot.${option}`)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <StatusBadges />
          </>
        )}
      </div>
    </header>
  );
}

/** The preview never includes a live hotfix. Whether players keep facing it is decided when publishing. */
function LiveHotfixes(): React.JSX.Element | null {
  const { t } = useI18n();
  const { project, search, base } = usePreview();
  const hotfixes = liveHotfixes(project);
  if (hotfixes.length === 0) return null;
  const compared = search.mode !== 'player' && base === 'published';
  return (
    <Notice tone="warning" title={t('studio.hotfix.title')}>
      <p>{t('studio.hotfix.note')}</p>
      {compared && <p>{t('studio.hotfix.compared')}</p>}
      {hotfixes.map((hotfix, index) => (
        <HotfixSummary key={index} hotfix={hotfix} />
      ))}
    </Notice>
  );
}

function StatusBadges(): React.JSX.Element {
  const { t } = useI18n();
  const { health, sourceHealth, ruleset, base, comparison, editing, go } = usePreview();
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
          title={t('studio.badge.since', { base: t(`workspace.snapshot.${base}`) })}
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

const TAB_ICONS: Record<PreviewTab, typeof Eye> = {
  overview: LayoutDashboard,
  health: Activity,
  groups: Layers,
  compare: GitCompareArrows,
  killers: Skull,
  equipment: Backpack,
  changes: GitCompare,
};

function TabBar({ tab }: { tab: PreviewTab }): React.JSX.Element {
  const { t } = useI18n();
  const { go } = usePreview();
  return (
    <nav aria-label={t('studio.tabs')} className="flex max-w-full gap-1.5 overflow-x-auto">
      {PREVIEW_TABS.map((id) => {
        const Icon = TAB_ICONS[id];
        return (
          <button
            key={id}
            type="button"
            aria-current={id === tab ? 'page' : undefined}
            onClick={() => go.select({ tab: id === 'overview' ? undefined : id })}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
              id === tab ? SELECTED_TAB : 'border-slate-800 bg-[#111623] text-slate-300 hover:border-slate-600'
            }`}
          >
            <Icon className="h-4 w-4" />
            {t(`studio.tab.${id}`)}
          </button>
        );
      })}
    </nav>
  );
}

/** Exactly what the published page would show, with a build check under the same rules. */
function PlayerView({ edited, build, onBuild }: { edited: EditedEntry | null; build: TestBuild; onBuild: (build: TestBuild) => void }): React.JSX.Element {
  const { t } = useI18n();
  const { project, preview, search, go, gameLocale, killerName }: PreviewContextValue = usePreview();
  const { projection } = preview;
  const [page, setPage] = useState<'rules' | 'build'>('rules');
  // What the view opened on; where the author looks from here does not change it.
  const [target] = useState(() => playerTarget(search, projection, gameLocale, edited));
  const opening = target && targetStatus(projection, target, target.killerSlug);
  const local = useExplorerState(
    target
      ? {
          activeTab: target.killerSlug === null ? 'general' : 'killers',
          selectedKillerSlug: target.killerSlug,
          selectedCategory: target.category,
          addonItemType: target.category === 'survivor_item_addons' ? 'all' : undefined,
          showListMode: opening === 'allowed' ? 'allowed' : 'banned',
          ruleQuery: target.name,
        }
      : {},
  );
  const killer = search.killer !== undefined && Object.hasOwn(projection.killers, search.killer) ? search.killer : undefined;
  // The author view and this one share the selected killer.
  const state = {
    ...local,
    selectedKillerSlug: killer ?? local.selectedKillerSlug,
    setSelectedKillerSlug: (next: React.SetStateAction<string | null>) =>
      go.select({
        killer: (typeof next === 'function' ? next(killer ?? local.selectedKillerSlug) : next) ?? undefined,
      }),
  };
  const changelog = useMemo(() => mergeChangelog(projection.changelog), [projection]);
  // It may be another killer than the one the author had open.
  const opened = target?.killerSlug;
  const { select } = go;
  useEffect(() => {
    if (opened) select({ killer: opened });
  }, []);
  const shownKiller = state.activeTab === 'killers' ? (state.selectedKillerSlug ?? defaultKillerSlug(projection)) : null;
  // Named only while the list below is about it.
  const onTarget =
    target !== null &&
    page === 'rules' &&
    state.selectedCategory === target.category &&
    state.ruleQuery === target.name &&
    (state.activeTab === 'general' ? target.owner === undefined : state.activeTab === 'killers' && (target.owner === undefined || shownKiller === target.owner));
  const status = onTarget ? targetStatus(projection, target, shownKiller) : null;
  // The list turns with the ruling, after Undo or on another killer, so that the entry stays in view.
  const { setShowListMode } = local;
  useEffect(() => {
    if (status !== null) setShowListMode(status === 'allowed' ? 'allowed' : 'banned');
  }, [status]);
  const byKiller = onTarget && target.owner === undefined ? rulingByKiller(projection, target) : null;
  const showKiller = (slug: string) => {
    local.setActiveTab('killers');
    state.setSelectedKillerSlug(slug);
  };
  return (
    <div className="space-y-4">
      <Notice>{t('studio.player.note')}</Notice>
      {onTarget && (
        <div role="status" className="space-y-2 rounded-xl border border-slate-700 bg-[#111623] p-3 text-xs">
          <p className="flex flex-wrap items-center gap-2">
            <span className="text-slate-400">{t('studio.player.target')}</span>
            <strong className="text-slate-100">{target.name}</strong>
            <span className="text-slate-400">{shownKiller === null ? t('explorer.tab.general') : killerName(shownKiller)}:</span>
            <StatusBadge status={status ?? 'out_of_pool'} />
          </p>
          {byKiller && (
            <div className="space-y-1.5">
              <p className="text-slate-300">{t('studio.player.byKiller', { banned: byKiller.banned.length, allowed: byKiller.allowed.length })}</p>
              {byKiller.banned.length > 0 && (
                // A long list is folded away, so that it does not push the rules off the screen.
                <details open={byKiller.banned.length <= 6}>
                  <summary className="cursor-pointer text-sky-300">{t('studio.player.bannedFor')}</summary>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {byKiller.banned.map((slug) => (
                      <Button key={slug} onClick={() => showKiller(slug)}>
                        {killerName(slug)}
                      </Button>
                    ))}
                  </div>
                </details>
              )}
            </div>
          )}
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
        <RulesetExplorerView state={state} ruleset={projection} changelog={changelog} />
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
