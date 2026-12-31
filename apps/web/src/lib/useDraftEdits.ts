import { useCallback, useRef } from 'react';
import { useConfirm } from '../components/ConfirmDialog';
import { type DraftNoticeState, useDraftNotice } from '../components/preview/edit/DraftNotice';
import { useI18n } from '../i18n';
import { useApp } from './context';
import { editImpact } from './changeImpact';
import { takeBackChange } from './draftChanges';
import { type DraftOperation, editOf } from './draftOperations';
import { applyEdit, type DraftProject, draftFiles, type ProjectDraft, redoEdit, undoEdit } from './projectDraft';

export interface DraftEdits {
  /** What the last action did to the draft, for a moment. */
  notice: DraftNoticeState | null;
  /** Adds a sentence to the notice. */
  remark: (text: string) => void;
  dismissNotice: () => void;
  /** Runs one edit; an edit that is not possible is reported and changes nothing. */
  apply: (label: string, operations: readonly DraftOperation[]) => boolean;
  undo: () => void;
  redo: () => void;
  /** Takes one change back, whenever it was made. Asks when others would go with it. */
  takeBack: (id: string) => Promise<void>;
}

export interface DraftStore {
  project: DraftProject | null;
  /** The newest draft: two clicks may come before the next render. */
  read: () => ProjectDraft | null;
  write: (draft: ProjectDraft) => void;
  /** The draft is being saved or updated. */
  isBusy?: () => boolean;
}

const idle = () => false;

/** The edits of a draft, each announced by name, wherever the draft is kept. */
export function useDraftEdits({ project, read, write, isBusy = idle }: DraftStore): DraftEdits {
  const { t } = useI18n();
  const { showToast } = useApp();
  const confirm = useConfirm();
  const { notice, announce, remark, dismiss: dismissNotice } = useDraftNotice();
  // The page loads the project anew after each save; the functions stay the same.
  const latestProject = useRef(project);
  latestProject.current = project;

  /** `null`: the edit was refused, which has been reported. */
  const attempt = useCallback(
    (change: (draft: ProjectDraft) => ProjectDraft): { before: ProjectDraft; after: ProjectDraft } | null => {
      const before = read();
      if (!before) return null;
      if (isBusy()) {
        showToast(t('studio.edit.busy'));
        return null;
      }
      try {
        return { before, after: change(before) };
      } catch (error) {
        showToast(error instanceof Error ? error.message : String(error), 'error');
        return null;
      }
    },
    [read, isBusy, showToast, t],
  );

  /** Announces one step along with what it, and nothing before it, amounts to. */
  const report = useCallback(
    (label: string, before: ProjectDraft, after: ProjectDraft, undone = false) => {
      const owner = latestProject.current;
      announce(label, undone, owner ? editImpact(owner, draftFiles(before), draftFiles(after)) : undefined);
    },
    [announce],
  );

  const apply = useCallback<DraftEdits['apply']>(
    (label, operations) => {
      const result = attempt((draft) => applyEdit(draft, editOf(label, operations)));
      if (!result) return false;
      if (result.after === result.before) showToast(t('studio.edit.noChange'));
      else {
        write(result.after);
        report(label, result.before, result.after);
      }
      return true;
    },
    [attempt, report, write, showToast, t],
  );

  const undo = useCallback(() => {
    const last = read()?.steps.at(-1);
    const result = last && attempt(undoEdit);
    if (!result) return;
    write(result.after);
    report(last.label, result.before, result.after, true);
  }, [attempt, report, read, write]);

  const redo = useCallback(() => {
    const last = read()?.undone.at(-1);
    const result = last && attempt(redoEdit);
    if (!result) return;
    write(result.after);
    report(last.label, result.before, result.after);
  }, [attempt, report, read, write]);

  const takeBack = useCallback(
    async (id: string) => {
      const owner = latestProject.current;
      const before = read();
      if (!owner || !before || isBusy()) return;
      const taken = takeBackChange(owner, before, id);
      if (!taken) return showToast(t('studio.edit.takeBack.blocked'), 'error');
      const { draft, labels, others } = taken;
      if (others > 0) {
        const confirmed = await confirm({
          title: t('studio.edit.takeBack.title', { count: others }),
          body: t('studio.edit.takeBack.note'),
          effects: labels.map((text) => ({ text })),
          confirm: t('studio.edit.takeBack.confirm'),
          danger: true,
        });
        if (!confirmed || read() !== before || isBusy()) return;
      }
      write(draft);
      report(labels.join(t('common.listSeparator')), before, draft, true);
    },
    [report, confirm, isBusy, read, write, showToast, t],
  );

  return { notice, remark, dismissNotice, apply, undo, redo, takeBack };
}
