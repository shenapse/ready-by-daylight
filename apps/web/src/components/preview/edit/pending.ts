import { useEffect, useId, useMemo } from 'react';
import { useBlocker } from '@tanstack/react-router';
import { useI18n } from '../../../i18n';
import { useSignOutGuard } from '../../../lib/signOut';
import { type Confirm, useConfirm } from '../../ConfirmDialog';

// What has been typed or prepared in a form of the editor, but not applied to the draft yet.

export interface PendingInputs {
  /** Records the input of one form; the returned function withdraws it. */
  add: (id: string, label: string) => () => void;
  labels: () => string[];
  clear: () => void;
  /** Before something closes the forms, or only the one with this label. `true` when nothing is lost, or may be. */
  confirmLoss: (only?: string) => Promise<boolean>;
  /** Before the draft is saved, which does not include them. */
  confirmOmission: () => Promise<boolean>;
}

export function createPendingInputs(confirm: Confirm, t: (key: string) => string): PendingInputs {
  const inputs = new Map<string, string>();
  const labels = () => [...new Set(inputs.values())];
  const effects = (shown: readonly string[]) => shown.map((text) => ({ text }));
  return {
    add(id, label) {
      inputs.set(id, label);
      return () => void inputs.delete(id);
    },
    labels,
    clear: () => inputs.clear(),
    async confirmLoss(only) {
      const lost = labels().filter((label) => only === undefined || label === only);
      if (lost.length === 0) return true;
      const confirmed = await confirm({
        title: t('studio.edit.pending.title'),
        body: t('studio.edit.pending.lossNote'),
        effects: effects(lost),
        confirm: t('studio.edit.pending.discard'),
        danger: true,
      });
      if (confirmed) for (const [id, label] of inputs) if (lost.includes(label)) inputs.delete(id);
      return confirmed;
    },
    async confirmOmission() {
      const omitted = labels();
      if (omitted.length === 0) return true;
      return confirm({
        title: t('studio.edit.pending.title'),
        body: t('studio.edit.pending.omissionNote'),
        effects: effects(omitted),
        confirm: t('studio.edit.pending.saveAnyway'),
      });
    },
  };
}

/** The forms' input of one editor. */
export function usePendingInputs(): PendingInputs {
  const { t } = useI18n();
  const confirm = useConfirm();
  // After a change of the language, the forms record their input again: see `usePendingInput`.
  return useMemo(() => createPendingInputs(confirm, t), [confirm, t]);
}

/** Records the input of the form that calls this while there is a `label`. */
export function usePendingInput(pending: PendingInputs | undefined, label: string | null): void {
  const id = useId();
  useEffect(() => (pending && label !== null ? pending.add(id, label) : undefined), [pending, id, label]);
}

type Search = Record<string, unknown>;

/** Whether a move inside the editor closes the forms on display. */
export function closesForms(current: Search, next: Search): boolean {
  const changed = (...keys: string[]) => keys.some((key) => current[key] !== next[key]);
  return (
    changed('tab', 'mode', 'edit', 'killer', 'section', 'group') ||
    (current.tab === 'general' && changed('generalSection')) ||
    (current.tab === 'groups' && changed('groupSection')) ||
    (current.tab === 'pool' && changed('poolSection')) ||
    (current.tab === 'equipment' && changed('category', 'entity'))
  );
}

/** Asks before a logout, or before the page or a tab of it is left, with something that would be lost. */
export function useLeaveGuard({
  pending,
  unsaved,
  unsavedNote,
  done,
}: {
  pending: PendingInputs;
  /** Leaving the page would lose the draft. */
  unsaved: boolean;
  unsavedNote: string;
  /** The draft has been stored elsewhere, so that the page can be left without a question. */
  done?: () => boolean;
}): void {
  const { t } = useI18n();
  const confirm = useConfirm();
  const atRisk = () => !done?.() && (unsaved || pending.labels().length > 0);
  useSignOutGuard(() => (atRisk() ? pending.labels() : null));
  useBlocker({
    shouldBlockFn: async ({ current, next }) => {
      if (done?.()) return false;
      if (current.pathname === next.pathname) {
        return closesForms(current.search as Search, next.search as Search) && !(await pending.confirmLoss());
      }
      if (!unsaved) return !(await pending.confirmLoss());
      const confirmed = await confirm({
        title: t('studio.edit.leaveTitle'),
        body: unsavedNote,
        effects: pending.labels().map((text) => ({ text })),
        confirm: t('studio.edit.leave'),
        danger: true,
      });
      return !confirmed;
    },
    enableBeforeUnload: atRisk,
  });
}
