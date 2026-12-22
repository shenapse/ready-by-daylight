import { useCallback, useState } from 'react';
import { useApp } from './context';
import { useErrorMessage } from './eligibility';
import { useI18n } from '../i18n';

/**
 * Runs one server action at a time: tracks which one is busy, and shows its result or error.
 * `onError` may take over an error by returning `true`.
 */
export function useAction() {
  const { t } = useI18n();
  const { showToast } = useApp();
  const errorMessage = useErrorMessage();
  const [busy, setBusy] = useState<string | null>(null);

  const run = useCallback(
    async (
      key: string,
      action: () => Promise<unknown>,
      options: { success?: string; onError?: (error: unknown) => boolean | void } = {},
    ): Promise<boolean> => {
      setBusy(key);
      try {
        await action();
        if (options.success) showToast(options.success, 'success');
        return true;
      } catch (error) {
        if (!options.onError?.(error)) showToast(errorMessage(error, t('workspace.actionFailed')), 'error');
        return false;
      } finally {
        setBusy(null);
      }
    },
    [showToast, errorMessage, t],
  );

  return { busy, run };
}
