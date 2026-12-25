import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getCatalog, resolveLocalizedText } from '@rbd/catalog';
import { type BalancingFileMap, type CompareTarget, lockCatalog, packBundleZip, unpackBundleZip, type ValidationDiagnostic } from '@rbd/core';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { FilePenLine, RefreshCw, RotateCcw } from 'lucide-react';
import { useConfirm } from '../components/ConfirmDialog';
import { Diagnostics } from '../components/Diagnostics';
import { createTestBuild, type TestBuild } from '../components/preview/BuildTester';
import type { PreviewEditing, PreviewNavigation } from '../components/preview/context';
import { useLeaveGuard, usePendingInputs } from '../components/preview/edit/pending';
import { SaveTrialDialog } from '../components/try/SaveTrialDialog';
import { TrialBar } from '../components/try/TrialBar';
import { TrialGuide } from '../components/try/TrialGuide';
import { Button, Loading, Notice, Panel } from '../components/ui';
import { useI18n } from '../i18n';
import { DEFAULT_KILLER_SLUG, replaceDefaultKiller } from '../lib/buildState';
import { DEMO_EXAMPLE } from '../lib/demoSandbox';
import { useApp } from '../lib/context';
import { downloadZip } from '../lib/download';
import { isGeneralBan } from '../lib/editingTarget';
import { draftChanges, reasonsIn } from '../lib/draftChanges';
import { runOperations } from '../lib/draftOperations';
import { compileDraft, createDraft, draftComparison, draftFiles, type ProjectDraft } from '../lib/projectDraft';
import { type CompareSelection, GENERAL_ONLY, entityPlace, parseTrySearch, type PreviewSearch, targetKey, type TrySearch } from '../lib/projectPreview';
import { slugFromName } from '../lib/projects';
import { useDraftEdits } from '../lib/useDraftEdits';
import {
  createTrial,
  hasTrialEdits,
  isWorthKeeping,
  loadTrial,
  sampleTrial,
  storeTrial,
  type Trial,
  TRIAL_PROJECT,
  TRIAL_STORAGE_KEY,
  trialPreview,
} from '../lib/trial';
import { LoadedPreview } from './ProjectPreviewPage';

/** The rules editor without an account: the sample league, or a person's own `.zip`, in the browser only. */
export function TryPage(): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale, showToast } = useApp();
  const navigate = useNavigate();
  const rawSearch = useSearch({ strict: false }) as Record<string, unknown>;
  const search = useMemo(() => parseTrySearch(rawSearch), [rawSearch]);

  const [trial, setTrial] = useState<Trial | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [restored, setRestored] = useState(false);
  const [stored, setStored] = useState(true);
  const [rejected, setRejected] = useState<{ name: string; diagnostics: ValidationDiagnostic[] } | null>(null);
  const [selection, setSelection] = useState<CompareSelection>({ base: GENERAL_ONLY, targets: [] });
  const [build, setBuild] = useState<TestBuild>(createTestBuild);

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

  const sampleName = t('try.sampleName');
  const startSample = useCallback(async () => {
    setLoadFailed(false);
    try {
      change(await sampleTrial(sampleName));
      setRound((current) => current + 1);
      setRejected(null);
      setRestored(false);
    } catch {
      setLoadFailed(true);
    }
  }, [change, sampleName]);

  // Once: switching the language later must not replace the files.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const kept = loadTrial();
    if (kept) {
      show(kept);
      setRestored(true);
    } else {
      void startSample();
    }
  }, [show, startSample]);

  // A second tab shows the same draft instead of overwriting it with an older one.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== TRIAL_STORAGE_KEY) return;
      const next = loadTrial();
      if (next) show(next);
      else void startSample();
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [show, startSample]);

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
  // Other files are another round of the guide.
  const [round, setRound] = useState(0);
  const sampleBanned = Boolean(
    preview &&
      startRuleset &&
      isGeneralBan(preview.ruleset, 'survivor_perks', DEMO_EXAMPLE.bannedPerk) &&
      !isGeneralBan(startRuleset, 'survivor_perks', DEMO_EXAMPLE.bannedPerk),
  );
  // Where the guide leads; scrolled to once the page shows it.
  const [goal, setGoal] = useState<Partial<PreviewSearch> | null>(null);
  const pending = usePendingInputs();
  const read = useCallback(() => latest.current?.draft ?? null, []);
  const write = useCallback((next: ProjectDraft) => latest.current && change({ ...latest.current, draft: next }), [change]);
  const { notice, dismissNotice, apply, undo, redo, takeBack } = useDraftEdits({ project: TRIAL_PROJECT, read, write });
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

  const go: PreviewNavigation = useMemo(() => {
    const update = (next: Partial<TrySearch>, options: { replace: boolean; resetScroll: boolean }) =>
      void navigate({ to: '/try', search: (previous: Record<string, unknown>) => parseTrySearch({ ...previous, ...next }), ...options });
    const open = (next: Partial<TrySearch>) => update(next, { replace: false, resetScroll: true });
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
  }, [navigate]);
  const setSaving = useCallback(
    (open: boolean) =>
      void navigate({
        to: '/try',
        search: (previous: Record<string, unknown>) => parseTrySearch({ ...previous, save: open ? 1 : undefined }),
        replace: true,
        resetScroll: false,
      }),
    [navigate],
  );
  const editor = useRef<HTMLDivElement>(null);
  const closeSaving = useCallback(() => setSaving(false), [setSaving]);
  useEffect(() => {
    if (!goal || Object.entries(goal).some(([key, value]) => search[key as keyof PreviewSearch] !== value)) return;
    const target = goal.entity !== undefined && goal.mode === undefined ? editor.current?.querySelector('[data-guide-target="general-rule"]') : null;
    if (target) target.scrollIntoView({ block: 'center' });
    // The guide fills most of the first screen: bring what the step is about into view.
    else editor.current?.scrollIntoView({ block: 'start' });
    setGoal(null);
  }, [goal, search]);

  // The browser keeps the draft, so leaving is safe unless it refused to.
  const atRisk = trial !== null && isWorthKeeping(trial) && !stored;
  const created = useRef(false);
  useLeaveGuard({ pending, unsaved: atRisk, unsavedNote: t('try.leaveNote'), done: () => created.current });

  const name = preview ? resolveLocalizedText(preview.ruleset.name, gameLocale) || preview.ruleset.slug : '';
  const download = () => {
    if (trial) downloadZip(packBundleZip(draftFiles(trial.draft)), `${slugFromName(name) || 'ruleset'}.zip`);
  };
  const replaceFiles = (title: string, confirmLabel: string) => confirm({ title, body: t('studio.edit.discardNote'), confirm: confirmLabel, danger: true });
  const restart = async () => {
    if (trial && isWorthKeeping(trial) && !(await replaceFiles(t('try.restartConfirm'), t('try.restart')))) return;
    dismissNotice();
    void startSample();
  };
  const open = async (file: File) => {
    if (dirty && !(await replaceFiles(t('try.openConfirm'), t('try.openAnyway')))) return;
    let files: BalancingFileMap;
    try {
      files = unpackBundleZip(new Uint8Array(await file.arrayBuffer()));
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error), 'error');
      return;
    }
    const { ruleset, diagnostics } = compileDraft(TRIAL_PROJECT, files);
    if (!ruleset) {
      setRejected({ name: file.name, diagnostics });
      window.scrollTo({ top: 0 });
      return;
    }
    setRejected(null);
    setRestored(false);
    dismissNotice();
    change(createTrial('zip', files));
    setRound((current) => current + 1);
    showToast(t('try.opened', { name: file.name }), 'success');
  };

  if (!trial || !draft) {
    return loadFailed ? (
      <Notice tone="error">
        <p>{t('sandbox.demo.loadFailed')}</p>
        <Button icon={RefreshCw} onClick={() => void startSample()}>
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
      onErrors={() => go.select({ tab: 'health', mode: undefined })}
      notice={notice}
      onDismissNotice={dismissNotice}
      onUndo={undo}
      onRedo={redo}
      changes={preview && startRuleset ? changes : undefined}
      pending={pending}
      onReset={async () => {
        const { origin, draft: current } = latest.current!;
        if (!(await replaceFiles(t('try.resetConfirm', { count: current.steps.length }), t('try.reset')))) return;
        dismissNotice();
        change({ origin, draft: createDraft(current.base, current.revision) });
      }}
      onDownload={async () => (await pending.confirmOmission()) && download()}
      onSave={async () => (await pending.confirmOmission()) && setSaving(true)}
    />
  );
  // Files kept from an earlier visit may not fit the game data of today. They can still be taken away.
  if (!preview || !startRuleset) {
    return (
      <div className="space-y-4">
        <Panel title={t('try.heading')} icon={FilePenLine}>
          <Notice tone="error" title={t('try.outdated')}>
            <p>{t('try.outdatedNote')}</p>
            <Button icon={RotateCcw} onClick={() => void restart()}>
              {t('try.restart')}
            </Button>
          </Notice>
          <Diagnostics items={compileDraft(TRIAL_PROJECT, draftFiles(draft)).diagnostics} />
        </Panel>
        {bar}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {rejected && (
        <Notice tone="error" title={t('try.rejected', { name: rejected.name })}>
          <p>{t('try.rejectedNote')}</p>
          <Diagnostics items={rejected.diagnostics} />
          <Button onClick={() => setRejected(null)}>{t('common.close')}</Button>
        </Notice>
      )}
      <TrialGuide
        key={round}
        origin={trial.origin}
        banned={sampleBanned}
        restored={restored}
        search={search}
        onGo={(next) => {
          go.select(next);
          setGoal(next);
        }}
        onOpen={(file) => void open(file)}
        onRestart={() => void restart()}
      />
      <div ref={editor} className="scroll-mt-24 md:scroll-mt-16">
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
          loading={false}
          onRefresh={() => undefined}
          selection={selection}
          onSelection={setSelection}
          build={build}
          onBuild={setBuild}
        />
      </div>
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
