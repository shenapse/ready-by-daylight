import { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { ApiClientError, getProjectFiles, saveProjectFiles } from './api';
import { useApp } from './context';
import { useErrorMessage } from './eligibility';
import { createDraft, draftFiles, type DraftProject, isDirty, type ProjectDraft, rebaseDraft, type RebasedDraft } from './projectDraft';
import type { ProjectDetail } from './types';
import { type DraftEdits, useDraftEdits } from './useDraftEdits';

export interface DraftController extends DraftEdits {
  draft: ProjectDraft | null;
  dirty: boolean;
  /** Why the files could not be loaded. */
  loadError: string | null;
  busy: 'save' | 'rebase' | null;
  /** Somebody else saved a newer version than the one the unsaved edits start from. */
  conflict: boolean;
  /** Edits that could not be applied again to the newer version. */
  failed: RebasedDraft['failed'];
  dismissFailed: () => void;
  discard: () => void;
  save: () => Promise<void>;
  rebase: () => Promise<void>;
  retry: () => void;
}

/** Loads the files once `active`, and keeps the edits until they are saved or discarded. */
export function useProjectDraft(
  projectId: string,
  project: (DraftProject & Pick<ProjectDetail, 'revision'>) | null,
  active: boolean,
  onReload: () => Promise<void>,
): DraftController {
  const { t } = useI18n();
  const { showToast } = useApp();
  const errorMessage = useErrorMessage();
  const [draft, setDraft] = useState<ProjectDraft | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<DraftController['busy']>(null);
  const [refused, setRefused] = useState(false);
  const [failed, setFailed] = useState<RebasedDraft['failed']>([]);
  const [attempt, setAttempt] = useState(0);

  // Two clicks may come before the next render, so the newest draft is kept here too.
  const latest = useRef(draft);
  const working = useRef(false);
  const replace = useCallback((next: ProjectDraft | null) => {
    latest.current = next;
    setDraft(next);
  }, []);
  const read = useCallback(() => latest.current, []);
  const isBusy = useCallback(() => working.current, []);
  const edits = useDraftEdits({ project, read, write: replace, isBusy });
  const { dismissNotice } = edits;

  const dirty = isDirty(draft);
  const saved = project?.revision;
  const outdated = draft !== null && saved !== undefined && saved > draft.revision;
  const needsFiles = active && saved !== undefined && !dirty && busy === null && (draft === null || outdated);

  useEffect(() => {
    if (!needsFiles) return;
    let current = true;
    setLoadError(null);
    getProjectFiles(projectId).then(
      ({ files, revision }) => {
        if (!current) return;
        setRefused(false);
        replace(createDraft(files, revision));
        // Newer than the rest of the page.
        if (revision > saved!) void onReload();
      },
      (error: unknown) => {
        if (current) setLoadError(errorMessage(error, t('workspace.loadFailed')));
      },
    );
    return () => {
      current = false;
    };
  }, [needsFiles, attempt, projectId, saved, replace, onReload, errorMessage, t]);

  const discard = useCallback(() => {
    if (!latest.current || working.current) return;
    setFailed([]);
    dismissNotice();
    // Without edits, a newer version is loaded by itself.
    replace(refused ? null : createDraft(latest.current.base, latest.current.revision));
    setRefused(false);
  }, [refused, replace, dismissNotice]);

  const during = useCallback(async (kind: 'save' | 'rebase', work: (draft: ProjectDraft) => Promise<void>) => {
    if (!latest.current || working.current) return;
    working.current = true;
    setBusy(kind);
    dismissNotice();
    try {
      await work(latest.current);
    } catch (error) {
      const conflict = error instanceof ApiClientError && error.status === 409;
      // The edits stay, and the draft bar says what can be done about a newer version.
      if (conflict && error.code === 'project_changed') setRefused(true);
      else showToast(errorMessage(error, t('workspace.actionFailed')), 'error');
      if (conflict) await onReload();
    } finally {
      working.current = false;
      setBusy(null);
    }
  }, [dismissNotice, errorMessage, onReload, showToast, t]);

  const save = useCallback(
    () =>
      during('save', async (current) => {
        const files = draftFiles(current);
        const { revision } = await saveProjectFiles(projectId, { files, expectedRevision: current.revision });
        replace(createDraft(files, revision));
        setFailed([]);
        showToast(t('studio.edit.saved', { revision }), 'success');
        await onReload();
      }),
    [during, projectId, replace, onReload, showToast, t],
  );

  const rebase = useCallback(
    () =>
      during('rebase', async (current) => {
        const { files, revision } = await getProjectFiles(projectId);
        const result = rebaseDraft(current, files, revision);
        replace(result.draft);
        setFailed(result.failed);
        setRefused(false);
        await onReload();
      }),
    [during, projectId, replace, onReload],
  );

  const dismissFailed = useCallback(() => setFailed([]), []);
  const retry = useCallback(() => setAttempt((count) => count + 1), []);

  return { draft, dirty, loadError, busy, conflict: dirty && (outdated || refused), failed, dismissFailed, ...edits, discard, save, rebase, retry };
}
