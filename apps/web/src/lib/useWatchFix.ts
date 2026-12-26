import { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { useApp } from './context';
import { ApiClientError, buildToReconcile, getWatchlist, updateWatchBuild } from './api';
import { useErrorMessage } from './eligibility';
import type { WatchBuild, WatchBuildInput, WatchlistDetails } from './types';
import { useAction } from './useAction';

export interface WatchedBuildRef {
  listId: string;
  buildId: string;
}

const isGoneError = (error: unknown) => error instanceof ApiClientError && error.status === 404;

/**
 * A watched build that is being edited: loads it, saves it against the revision it was loaded with, and
 * holds what somebody else saved meanwhile until the person decides about it. `onOpen` puts a build
 * into the editor.
 */
export function useWatchFix(ref: WatchedBuildRef | null, onOpen: (build: WatchBuild, details: WatchlistDetails) => void) {
  const { t } = useI18n();
  const { showToast } = useApp();
  const errorMessage = useErrorMessage();
  const { busy, run } = useAction();
  const [details, setDetails] = useState<WatchlistDetails | null>(null);
  /** The revision that the edits are based on. */
  const [base, setBase] = useState<WatchBuild | null>(null);
  const [conflict, setConflict] = useState<WatchBuild | null>(null);
  /** The other version, after the person chose to go on editing. */
  const [newer, setNewer] = useState<WatchBuild | null>(null);
  const [saved, setSaved] = useState(false);
  const [isGone, setIsGone] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(onOpen);
  latest.current = onOpen;

  useEffect(() => {
    if (!ref) return;
    let cancelled = false;
    setError(null);
    getWatchlist(ref.listId).then(
      (loaded) => {
        if (cancelled) return;
        const build = loaded.builds.find(({ id }) => id === ref.buildId);
        if (!build) {
          setIsGone(true);
          return;
        }
        setDetails(loaded);
        setBase(build);
        latest.current(build, loaded);
      },
      (reason: unknown) => {
        if (cancelled) return;
        if (isGoneError(reason)) setIsGone(true);
        else setError(reason);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [ref, attempt]);

  const send = async (input: WatchBuildInput, expectedRevision: number) => {
    if (!ref) return;
    await run(
      'save',
      async () => {
        const updated = await updateWatchBuild(ref.listId, ref.buildId, { ...input, expectedRevision });
        setBase(updated);
        setNewer(null);
        setConflict(null);
        setSaved(true);
        showToast(t('watch.fix.saved', { revision: updated.revision }), 'success');
      },
      {
        onError: (reason) => {
          const theirs = buildToReconcile(reason);
          if (theirs) {
            setConflict(theirs);
            return true;
          }
          setConflict(null);
          if (isGoneError(reason)) setIsGone(true);
          return false;
        },
      },
    );
  };

  return {
    details,
    base,
    conflict,
    newer,
    saved,
    isGone,
    failure: error === null ? null : errorMessage(error, t('watch.loadFailed')),
    busy: busy !== null,
    retry: useCallback(() => setAttempt((n) => n + 1), []),
    save: (input: WatchBuildInput) => send(input, base!.revision),
    /** Replaces the other version, but only the one the person has seen. */
    overwrite: (input: WatchBuildInput) => send(input, conflict!.revision),
    keepEditing: () => {
      setNewer(conflict);
      setConflict(null);
    },
    loadTheirs: () => {
      if (!conflict || !details) return;
      setBase(conflict);
      setConflict(null);
      setNewer(null);
      setSaved(false);
      latest.current(conflict, details);
    },
  };
}
