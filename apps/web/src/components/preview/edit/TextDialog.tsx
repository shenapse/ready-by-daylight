import React, { useId } from 'react';
import { useI18n } from '../../../i18n';
import { Dialog } from '../../Dialog';
import { Button } from '../../ui';
import { usePreview } from '../context';
import { usePendingInput } from './pending';

/** A dialog for one text. It never closes with something typed in it unless the person agrees. */
export function TextDialog({
  title,
  wide,
  pendingLabel,
  changed,
  onApply,
  onRemove,
  removeLabel,
  onClose,
  children,
}: {
  title: string;
  wide?: boolean;
  /** Names the input when leaving would lose it. */
  pendingLabel: string;
  changed: boolean;
  onApply: () => void;
  /** Present when there is a text to remove. */
  onRemove?: () => void;
  removeLabel: string;
  onClose: () => void;
  children: React.ReactNode;
}): React.JSX.Element {
  const { t } = useI18n();
  const { editing } = usePreview();
  const form = useId();
  usePendingInput(editing?.pending, changed ? pendingLabel : null);
  const close = async () => {
    if (!changed || !editing || (await editing.pending.confirmLoss(pendingLabel))) onClose();
  };
  return (
    <Dialog
      wide={wide}
      title={title}
      onClose={() => void close()}
      initialFocus="input, textarea"
      keepOpen={changed}
      footer={
        <>
          {onRemove && (
            <span className="mr-auto">
              <Button
                tone="danger"
                onClick={() => {
                  onClose();
                  onRemove();
                }}
              >
                {removeLabel}
              </Button>
            </span>
          )}
          <Button onClick={() => void close()}>{t('common.cancel')}</Button>
          <Button type="submit" form={form} tone="primary" disabled={!changed}>
            {t('studio.edit.applyChanges')}
          </Button>
        </>
      }
    >
      <form
        id={form}
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!changed) return;
          onClose();
          onApply();
        }}
      >
        {children}
      </form>
    </Dialog>
  );
}
