import { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { useApp } from './context';
import { ApiClientError, buildToReconcile, getWatchlist, updateWatchBuild } from './api';
import { useErrorMessage } from './eligibility';
import { autoPublishFor, editedNote, mayPublish, withNote } from './autoPublish';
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
  /** Keeps the next save out of a gallery that would publish it. */
  const [optOut, setOptOut] = useState(false);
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

  const current = useRef(ref);
  current.current = ref;
  /** What is public after a save, for the next one. Without an answer, the page keeps what it knew. */
  const refresh = (saving: WatchedBuildRef) =>
    getWatchlist(saving.listId).then(
      (loaded) => current.current === saving && setDetails(loaded),
      () => undefined,
    );
  const expected = ref && details ? autoPublishFor(details, ref.buildId) : 'none';

  const send = async (input: WatchBuildInput, expectedRevision: number) => {
    if (!ref) return;
    await run(
      'save',
      async () => {
        const { build: updated, gallery } = await updateWatchBuild(ref.listId, ref.buildId, {
          ...input,
          expectedRevision,
          publish: mayPublish(expected, optOut),
        });
        setBase(updated);
        setNewer(null);
        setConflict(null);
        setSaved(true);
        setOptOut(false);
        showToast(withNote(t('watch.fix.saved', { revision: updated.revision }), editedNote(t, gallery)), 'success');
        void refresh(ref);
      },
      {
        onError: (reason) => {
          const theirs = buildToReconcile(reason);
          if (theirs) {
            setConflict(theirs);
            void refresh(ref);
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
    /** What saving does to the gallery. */
    autoPublish: expected,
    optOut,
    setOptOut,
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
