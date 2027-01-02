import { useState } from 'react';
import { useI18n } from '../i18n';
import { ApiClientError, buildToReconcile, updateWatchBuild } from './api';
import { type AutoPublishExpectation, editedNote, mayPublish, withNote } from './autoPublish';
import { useApp } from './context';
import type { WatchBuild } from './types';
import { useAction } from './useAction';
import { useUnsavedInput } from './useUnsavedInput';
import { type NameChanges, renamedBuild } from './watch';

/** Which name was selected: the title, or the nickname of the Survivor at this position. */
export type NameField = 'title' | number;

interface Editing {
  /** The build that the names are typed over. Its revision is the one that saving replaces. */
  base: WatchBuild;
  changes: NameChanges;
  /** Takes the focus first. */
  focus: NameField;
  /** Somebody else saved `base` meanwhile, and the person has not seen it before. */
  isNewer: boolean;
}

/**
 * Edits the title and the Survivors' nicknames of a watched build, all in one revision. If somebody else saved
 * first, only what the person typed goes on top of the newer build, after they have seen it.
 */
export function useBuildNames(listId: string, autoPublish: AutoPublishExpectation, onReload: () => Promise<void>) {
  const { t } = useI18n();
  const { showToast } = useApp();
  const { busy, run } = useAction();
  const [editing, setEditing] = useState<Editing | null>(null);
  const change = (update: (changes: NameChanges) => NameChanges) =>
    setEditing((current) => current && { ...current, changes: update(current.changes) });

  const isChanged = editing !== null && renamedBuild(editing.base, editing.changes) !== null;
  // The card, and the input with it, is gone on another tab and perhaps with another filter.
  useUnsavedInput({ label: isChanged ? t('watch.names.edit') : null, parts: ['tab', 'filter'] });

  return {
    editing,
    busy: busy !== null,
    start: (base: WatchBuild, focus: NameField) => setEditing({ base, focus, changes: { labels: {} }, isNewer: false }),
    cancel: () => setEditing(null),
    setTitle: (title: string) => change((changes) => ({ ...changes, title })),
    setLabel: (index: number, label: string) => change((changes) => ({ ...changes, labels: { ...changes.labels, [index]: label } })),
    save: async () => {
      if (!editing || busy !== null) return;
      const { base, changes } = editing;
      const renamed = renamedBuild(base, changes);
      if (!renamed) {
        setEditing(null);
        return;
      }
      await run(
        'names',
        async () => {
          const { gallery } = await updateWatchBuild(listId, base.id, {
            ...renamed,
            expectedRevision: base.revision,
            publish: mayPublish(autoPublish, false),
          });
          await onReload();
          setEditing(null);
          showToast(withNote(t('watch.saved'), editedNote(t, gallery)), 'success');
        },
        {
          onError: (error) => {
            const theirs = buildToReconcile(error);
            if (theirs) setEditing((current) => current && { ...current, base: theirs, isNewer: true });
            // Changed or deleted: the page has to show it either way.
            if (theirs || (error instanceof ApiClientError && error.status === 404)) void onReload();
            return theirs !== null;
          },
        },
      );
    },
  };
}
