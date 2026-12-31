import React from 'react';
import { Redo2, Undo2 } from 'lucide-react';
import { useI18n } from '../i18n';
import { IconButton } from './IconButton';

export interface UndoRedoButtonsProps {
  /** Null when there is nothing to undo. */
  onUndo: (() => void) | null;
  onRedo: (() => void) | null;
}

const isMac = (): boolean => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

export function UndoRedoButtons({ onUndo, onRedo }: UndoRedoButtonsProps): React.JSX.Element {
  const { t } = useI18n();
  const mac = isMac();
  const actions = [
    { name: t('crafter.history.undo'), keys: mac ? '⌘Z' : 'Ctrl+Z', Icon: Undo2, act: onUndo },
    { name: t('crafter.history.redo'), keys: mac ? '⇧⌘Z' : 'Ctrl+Shift+Z / Ctrl+Y', Icon: Redo2, act: onRedo },
  ];
  return (
    <div role="group" aria-label={t('crafter.history.label')} className="inline-flex shrink-0 gap-1">
      {actions.map(({ name, keys, Icon, act }) => (
        // Not `disabled`: it keeps the focus after the last step, and its tooltip.
        <IconButton
          key={name}
          label={name}
          tooltip={
            <>
              <span className="block">{name}</span>
              <span className="block text-xs text-slate-400">{keys}</span>
            </>
          }
          aria-disabled={act === null || undefined}
          onClick={act ?? undefined}
          className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-800 bg-[#0b0f19] text-slate-300 transition pointer-coarse:h-11 pointer-coarse:w-11 ${
            act ? 'hover:border-slate-600 hover:text-white' : 'cursor-not-allowed opacity-40'
          }`}
        >
          <Icon className="h-4 w-4" aria-hidden="true" />
        </IconButton>
      ))}
    </div>
  );
}
