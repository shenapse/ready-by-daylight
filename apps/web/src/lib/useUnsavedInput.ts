import { useCallback, useRef } from 'react';
import { useBlocker } from '@tanstack/react-router';
import { type ConfirmRequest, useConfirm } from '../components/ConfirmDialog';
import { useI18n } from '../i18n';
import { useSignOutGuard } from './signOut';

const question = (t: (key: string) => string): ConfirmRequest => ({
  title: t('common.unsaved.title'),
  body: t('common.unsaved.note'),
  confirm: t('common.unsaved.discard'),
  danger: true,
});

/** Asks whether input may be lost. */
export function useConfirmLoss(): () => Promise<boolean> {
  const { t } = useI18n();
  const confirm = useConfirm();
  return () => confirm(question(t));
}

/** Closes a dialog, whichever way it is asked to, but only after a question while there is something to lose. */
export function useConfirmedClose(isAtRisk: boolean, onClose: () => void): () => void {
  const { t } = useI18n();
  const confirm = useConfirm();
  const latest = useRef({ t, isAtRisk, onClose });
  latest.current = { t, isAtRisk, onClose };
  return useCallback(() => {
    const { t, isAtRisk, onClose } = latest.current;
    if (!isAtRisk) onClose();
    else void confirm(question(t)).then((confirmed) => confirmed && latest.current.onClose());
  }, [confirm]);
}

type Search = Record<string, unknown>;

/** Asks before a page, or the part of it that holds the input, is left with something that would be lost. */
export function useUnsavedInput({
  label,
  parts = [],
  isLeaving,
}: {
  /** Names the input, or `null` while there is none. */
  label: string | null;
  /** The parameters of the address that decide whether the input is on display. */
  parts?: readonly string[];
  /** The input has been kept, so that the browser may leave the site without a question. */
  isLeaving?: () => boolean;
}): void {
  const { t } = useI18n();
  const confirm = useConfirm();
  useSignOutGuard(() => (label === null ? null : [label]));
  useBlocker({
    disabled: label === null,
    shouldBlockFn: async ({ current, next }) => {
      const [from, to] = [current.search as Search, next.search as Search];
      if (current.pathname === next.pathname && parts.every((part) => from[part] === to[part])) return false;
      return !(await confirm(question(t)));
    },
    enableBeforeUnload: () => label !== null && !isLeaving?.(),
  });
}
