import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getCatalog, resolveLocalizedText } from '@rbd/catalog';
import { type BalancingFileMap, lockCatalog, packBundleZip, unpackBundleZip, type ValidationDiagnostic } from '@rbd/core';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { BookOpen, FilePenLine, FilePlus2, RefreshCw } from 'lucide-react';
import { useConfirm } from '../components/ConfirmDialog';
import { Diagnostics } from '../components/Diagnostics';
import { createTestBuild, type TestBuild } from '../components/preview/BuildTester';
import { type PreviewEditing, type PreviewNavigation, previewNavigation } from '../components/preview/context';
import { useEmptiedRemark } from '../components/preview/edit/DraftNotice';
import { useLeaveGuard, usePendingInputs } from '../components/preview/edit/pending';
import { EditorGuide, GuideButton } from '../components/try/EditorGuide';
import { FileActions } from '../components/try/FileActions';
import { SaveTrialDialog } from '../components/try/SaveTrialDialog';
import { TrialBar } from '../components/try/TrialBar';
import { Button, Loading, Notice, Panel } from '../components/ui';
import { useI18n } from '../i18n';
import { DEFAULT_KILLER_SLUG, replaceDefaultKiller } from '../lib/buildState';
import { useApp } from '../lib/context';
import { isExplanationOnly } from '../lib/changeImpact';
import { downloadZip } from '../lib/download';
import { draftChanges, reasonsIn } from '../lib/draftChanges';
import { runOperations } from '../lib/draftOperations';
import { type GuideStep, useGuideProgress, useReview } from '../lib/editorGuide';
import { compileDraft, createDraft, draftComparison, draftFiles, type ProjectDraft } from '../lib/projectDraft';
import { compareFromTarget, type CompareSelection, GENERAL_ONLY, parseEditorSearch, type PreviewTab } from '../lib/projectPreview';
import { slugFromName } from '../lib/projects';
import { useDraftEdits } from '../lib/useDraftEdits';
import {
  blankTrial,
  createTrial,
  type EarlierEdits,
  earlierEdits,
  earlierEditsAfterSync,
  hasTrialEdits,
  holdsEarlierWork,
  isWorthKeeping,
  loadTrial,
  sampleTrial,
  startsFromSameFiles,
  storeTrial,
  type Trial,
  TRIAL_PROJECT,
  TRIAL_STORAGE_KEY,
  trialPreview,
} from '../lib/trial';
import { HAS_SAMPLE } from '../lib/starters';
import { LoadedPreview } from './ProjectPreviewPage';

/** The keyboard goes on from the heading of the place that a step of the guide leads to. */
function focusPlace(): void {
  const heading = document.querySelector<HTMLElement>('.editor-content h2');
  if (!heading) return;
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
  // On a phone the guide itself may fill the screen.
  if (heading.getBoundingClientRect().top > window.innerHeight / 2) heading.scrollIntoView({ block: 'start' });
}

/** The Web Editor: the sample league, a new ruleset or a person's own `.zip`, without an account and in the browser only. */
export function EditorPage(): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale, showToast } = useApp();
  const navigate = useNavigate();
  const rawSearch = useSearch({ strict: false }) as Record<string, unknown>;
  const search = useMemo(() => parseEditorSearch(rawSearch), [rawSearch]);

  const [trial, setTrial] = useState<Trial | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [stored, setStored] = useState(true);
  /** Counts the files that were opened. */
  const [round, setRound] = useState(0);
  const [rejected, setRejected] = useState<{ name: string; diagnostics: ValidationDiagnostic[] } | null>(null);
  const [selection, setSelection] = useState<CompareSelection>({ base: GENERAL_ONLY, targets: [] });
  const [build, setBuild] = useState<TestBuild>(createTestBuild);
  const [earlier, setEarlier] = useState<EarlierEdits>(null);

  // Two clicks may come before the next render, so the newest draft is kept here too.
  const latest = useRef<Trial | null>(null);
  const show = useCallback((next: Trial) => {
    latest.current = next;
    setTrial(next);
  }, []);
  const change = useCallback(
    (next: Trial) => {
      show(next);
      setStored(storeTrial(next));
    },
    [show],
  );

  const defaultName = t('editor.defaultName');
  /** The sample, or else an empty ruleset, while there is nothing else to show. */
  const startFresh = useCallback(async () => {
    setLoadFailed(false);
    try {
      change(HAS_SAMPLE ? await sampleTrial(defaultName) : blankTrial(defaultName));
      setEarlier(null);
      setRound((current) => current + 1);
      setRejected(null);
    } catch {
      setLoadFailed(true);
    }
  }, [change, defaultName]);

  // Once: switching the language later must not replace the files.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const kept = loadTrial();
    if (kept) {
      show(kept);
      setEarlier(earlierEdits(kept));
      // Files that no longer compile get a page of their own, which says so.
      if (compileDraft(TRIAL_PROJECT, kept.draft.base).ruleset) showToast(t('editor.restored'));
    } else {
      void startFresh();
    }
  }, [show, startFresh, showToast, t]);

  // A second tab shows the same draft instead of overwriting it with an older one.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== TRIAL_STORAGE_KEY) return;
      const next = loadTrial();
      if (!next) return void startFresh();
      const current = latest.current;
      setEarlier((last) => earlierEditsAfterSync(current, last, next));
      if (!startsFromSameFiles(current, next)) setRound((last) => last + 1);
      show(next);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [show, startFresh]);

  const draft = trial?.draft ?? null;
  const base = draft?.base;
  const preview = useMemo(() => draft && trialPreview(draft), [draft]);
  const startRuleset = useMemo(() => (base ? compileDraft(TRIAL_PROJECT, base).ruleset : null), [base]);
  const comparison = useMemo(() => (preview && startRuleset ? draftComparison(preview, startRuleset) : null), [preview, startRuleset]);
  const dirty = hasTrialEdits(trial);

  useEffect(() => {
    if (!startRuleset) return;
    setBuild((current) => ({ ...current, build: replaceDefaultKiller(current.build, DEFAULT_KILLER_SLUG, startRuleset) }));
  }, [startRuleset]);

  const confirm = useConfirm();
  const pending = usePendingInputs();
  const read = useCallback(() => latest.current?.draft ?? null, []);
  const write = useCallback((next: ProjectDraft) => latest.current && change({ ...latest.current, draft: next }), [change]);
  const { notice, remark, dismissNotice, apply, undo, redo, takeBack } = useDraftEdits({ project: TRIAL_PROJECT, read, write });
  const changes = useMemo(
    () =>
      preview && startRuleset && draft
        ? draftChanges(startRuleset, preview.ruleset, { before: reasonsIn(draft.base), after: reasonsIn(draftFiles(draft)) })
        : [],
    [preview, startRuleset, draft],
  );
  const reasons = useMemo(() => reasonsIn(draft ? draftFiles(draft) : {}), [draft]);
  const catalogVersion = preview?.ruleset.catalogVersion;
  const editing = useMemo<PreviewEditing>(
    () => ({
      catalog: (catalogVersion !== undefined && lockCatalog(getCatalog(), catalogVersion)) || getCatalog(),
      apply,
      steps: draft?.steps,
      compile: (operations) => (latest.current && compileDraft(TRIAL_PROJECT, runOperations(draftFiles(latest.current.draft), operations)).ruleset) ?? null,
      reasons,
      pending,
      changes,
      takeBack,
    }),
    [catalogVersion, apply, draft, reasons, pending, changes, takeBack],
  );

  const go: PreviewNavigation = useMemo(
    () =>
      previewNavigation(
        (next, options) => void navigate({ to: '/editor', search: (previous: Record<string, unknown>) => parseEditorSearch({ ...previous, ...next }), ...options }),
        (target) => setSelection((current) => compareFromTarget(current, target)),
      ),
    [navigate],
  );
  const setSaving = useCallback(
    (open: boolean) =>
      void navigate({
        to: '/editor',
        search: (previous: Record<string, unknown>) => parseEditorSearch({ ...previous, save: open ? 1 : undefined }),
        replace: true,
        resetScroll: false,
      }),
    [navigate],
  );
  const closeSaving = useCallback(() => setSaving(false), [setSaving]);
  // --- The guide -----------------------------------------------------------------------

  const guideOpen = search.guide === 1;
  const review = useReview(dirty && preview !== null && startRuleset !== null);
  const progress = useGuideProgress(
    {
      edited: dirty && changes.some((item) => !isExplanationOnly(item)),
      impactShown: search.tab === 'changes' && search.mode !== 'player',
      diffShown: review.shown,
    },
    round,
  );
  useEmptiedRemark(review.emptied, remark);
  const guidePanel = useRef<HTMLElement>(null);
  const guideButton = useRef<HTMLButtonElement>(null);
  /** The person asked for the guide here, unlike somebody who followed a link to it. */
  const guideWanted = useRef(false);
  const showGuide = useCallback(() => {
    guidePanel.current?.focus({ preventScroll: true });
    guidePanel.current?.scrollIntoView({ block: 'start' });
  }, []);
  useEffect(() => {
    if (guideOpen && guideWanted.current) showGuide();
    guideWanted.current = false;
  }, [guideOpen, showGuide]);
  const setGuide = (open: boolean) =>
    void navigate({
      to: '/editor',
      search: (previous: Record<string, unknown>) => parseEditorSearch({ ...previous, guide: open ? 1 : undefined }),
      replace: true,
      resetScroll: false,
    });
  const closeGuide = () => {
    guideButton.current?.focus({ preventScroll: true });
    setGuide(false);
  };
  /** The place that a step leads to, until it is on display. */
  const placeWanted = useRef<PreviewTab | null>(null);
  useEffect(() => {
    const wanted = placeWanted.current;
    placeWanted.current = null;
    if (wanted !== null && wanted === search.tab && search.mode !== 'player') focusPlace();
  }, [search]);
  const goToPlace = (place: PreviewTab) => {
    if (search.tab === place && search.mode !== 'player') return focusPlace();
    placeWanted.current = place;
    go.tab(place);
  };
  const goToStep = (step: GuideStep) => {
    if (step === 'edit') goToPlace('equipment');
    else if (step === 'impact') goToPlace('changes');
    else {
      // The step is done with this, and its button gone. The dialog gives the focus back to the guide.
      guidePanel.current?.focus({ preventScroll: true });
      review.setShown(true);
    }
  };

  // The browser keeps the draft, so leaving is safe unless it refused to.
  const atRisk = trial !== null && isWorthKeeping(trial) && !stored;
  const created = useRef(false);
  useLeaveGuard({ pending, unsaved: atRisk, unsavedNote: t('editor.leaveNote'), done: () => created.current });

  const name = preview ? resolveLocalizedText(preview.ruleset.name, gameLocale) || preview.ruleset.slug : '';
  const download = () => {
    if (trial) downloadZip(packBundleZip(draftFiles(trial.draft)), `${slugFromName(name) || 'ruleset'}.zip`);
  };
  // --- Other files -------------------------------------------------------------------

  /** Asks before edits are lost. Files without any can be opened again. */
  const mayDiscard = async () => {
    const current = latest.current;
    return (
      !hasTrialEdits(current) ||
      confirm({
        title: t('editor.discardConfirm', { count: current!.draft.steps.length }),
        body: t('editor.discardNote'),
        confirm: t('editor.discard'),
        danger: true,
      })
    );
  };
  const replaceWith = (next: Trial, message: string) => {
    // Agreed to already; otherwise leaving the place on display would ask again.
    pending.clear();
    dismissNotice();
    setRejected(null);
    change(next);
    setEarlier(null);
    review.setShown(false);
    setRound((current) => current + 1);
    window.scrollTo({ top: 0 });
    // The place on display may not exist in the new files.
    void navigate({ to: '/editor', search: { guide: search.guide }, replace: true, resetScroll: false });
    showToast(message, 'success');
  };
  const openNew = async () => {
    if ((await pending.confirmOmission()) && (await mayDiscard())) replaceWith(blankTrial(defaultName), t('editor.newOpened'));
  };
  const openSample = async () => {
    if (!(await pending.confirmOmission()) || !(await mayDiscard())) return;
    let next: Trial;
    try {
      next = await sampleTrial(defaultName);
    } catch {
      showToast(t('editor.sampleFailed'), 'error');
      return;
    }
    replaceWith(next, t('editor.sampleOpened'));
  };
  const openZip = async (file: File) => {
    if (!(await pending.confirmOmission())) return;
    let files: BalancingFileMap;
    try {
      files = unpackBundleZip(new Uint8Array(await file.arrayBuffer()));
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error), 'error');
      return;
    }
    // Checked first: nobody should give up their edits for files that cannot be opened.
    const { ruleset, diagnostics } = compileDraft(TRIAL_PROJECT, files);
    if (!ruleset) {
      setRejected({ name: file.name, diagnostics });
      window.scrollTo({ top: 0 });
      return;
    }
    if (await mayDiscard()) replaceWith(createTrial('zip', files), t('editor.opened', { name: file.name }));
  };

  if (!trial || !draft) {
    return loadFailed ? (
      <Notice tone="error">
        <p>{t('editor.sampleFailed')}</p>
        <Button icon={RefreshCw} onClick={() => void startFresh()}>
          {t('common.refresh')}
        </Button>
      </Notice>
    ) : (
      <Loading label={t('studio.edit.loading')} />
    );
  }

  const bar = (
    <TrialBar
      draft={draft}
      dirty={dirty}
      stored={stored}
      errors={preview?.sourceSnapshot?.errorCount}
      onErrors={() => go.open({ tab: 'health', mode: undefined })}
      notice={notice}
      onDismissNotice={dismissNotice}
      onUndo={undo}
      onRedo={redo}
      changes={preview && startRuleset ? changes : undefined}
      pending={pending}
      reviewing={review.shown}
      onReviewing={review.setShown}
      onReset={async () => {
        const { origin, draft: current } = latest.current!;
        const confirmed = await confirm({
          title: t('editor.resetConfirm', { count: current.steps.length }),
          body: t('studio.edit.discardNote'),
          confirm: t('editor.reset'),
          danger: true,
        });
        if (!confirmed) return;
        dismissNotice();
        change({ origin, draft: createDraft(current.base, current.revision) });
      }}
      onDownload={async () => (await pending.confirmOmission()) && download()}
      onSave={async () => {
        if (!(await pending.confirmOmission())) return;
        // The login leaves the page, and must not come back to the sample instead of a new ruleset.
        if (latest.current?.origin === 'blank') setStored(storeTrial(latest.current, { untouched: true }));
        setSaving(true);
      }}
    />
  );
  // Files kept from an earlier visit may not fit the game data of today. They can still be taken away.
  if (!preview || !startRuleset) {
    return (
      <div className="space-y-4">
        <Panel title={t('nav.editor')} icon={FilePenLine}>
          <Notice tone="error" title={t('editor.outdated')}>
            <p>{t('editor.outdatedNote')}</p>
            <div className="flex flex-wrap gap-2">
              <Button icon={FilePlus2} title={t('editor.newNote')} onClick={() => void openNew()}>
                {t('editor.new')}
              </Button>
              {HAS_SAMPLE && (
                <Button icon={BookOpen} title={t('editor.sampleNote')} onClick={() => void openSample()}>
                  {t('editor.sample')}
                </Button>
              )}
            </div>
          </Notice>
          <Diagnostics items={compileDraft(TRIAL_PROJECT, draftFiles(draft)).diagnostics} locale={gameLocale} />
        </Panel>
        {bar}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {rejected && (
        <Notice tone="error" title={t('editor.rejected', { name: rejected.name })}>
          <p>{t('editor.rejectedNote')}</p>
          <Diagnostics items={rejected.diagnostics} locale={gameLocale} />
          <Button onClick={() => setRejected(null)}>{t('common.close')}</Button>
        </Notice>
      )}
      <LoadedPreview
        input={{
          project: { ...TRIAL_PROJECT, name },
          preview,
          search: { ...search, edit: 1 },
          base: 'start',
          comparison,
          comparisonError: null,
          gameLocale,
          go,
          editing,
          trial: true,
        }}
        compareBases={['start']}
        editBar={bar}
        headerActions={<FileActions onNew={() => void openNew()} onSample={HAS_SAMPLE ? () => void openSample() : undefined} onOpen={(file) => void openZip(file)} />}
        guide={{
          button: (
            <GuideButton
              ref={guideButton}
              open={guideOpen}
              progress={progress}
              onClick={() => {
                if (guideOpen) return closeGuide();
                guideWanted.current = true;
                setGuide(true);
              }}
            />
          ),
          panel: guideOpen && (
            <EditorGuide
              ref={guidePanel}
              progress={progress}
              resumed={holdsEarlierWork(trial, earlier)}
              onStep={goToStep}
              onClose={closeGuide}
            />
          ),
        }}
        stored={stored}
        loading={false}
        onRefresh={() => undefined}
        selection={selection}
        onSelection={setSelection}
        build={build}
        onBuild={setBuild}
        session={round}
      />
      {search.save === 1 && (
        <SaveTrialDialog
          trial={trial}
          name={name}
          onClose={closeSaving}
          onDownload={download}
          onCreated={() => {
            created.current = true;
            storeTrial(null);
          }}
        />
      )}
    </div>
  );
}
