import React, { useCallback, useId, useRef } from 'react';
import { useDialog } from '../lib/useDialog';
import { useKeepFocus } from '../lib/useKeepFocus';

/** A modal dialog whose buttons stay in view while its content scrolls. */
export function Dialog({
  title,
  onClose,
  footer,
  role = 'dialog',
  wide = false,
  initialFocus,
  keepOpen = false,
  children,
}: {
  title: string;
  onClose: () => void;
  footer: React.ReactNode;
  role?: 'dialog' | 'alertdialog';
  wide?: boolean;
  /** Selects what to focus first instead of the dialog itself. */
  initialFocus?: string;
  /** A stray click beside the dialog does not close it, because something would be lost. */
  keepOpen?: boolean;
  children: React.ReactNode;
}): React.JSX.Element {
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const latest = useRef(onClose);
  latest.current = onClose;
  const close = useCallback(() => latest.current(), []);
  useDialog(panel, true, close, initialFocus);
  useKeepFocus(panel);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 backdrop-blur-xs sm:p-4" onClick={keepOpen ? undefined : close}>
      <div
        ref={panel}
        tabIndex={-1}
        role={role}
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        aria-describedby={role === 'alertdialog' ? `${id}-text` : undefined}
        className={`flex max-h-full w-full flex-col rounded-2xl border border-slate-700 bg-[#111623] shadow-2xl focus:outline-none ${wide ? 'max-w-3xl' : 'max-w-lg'}`}
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id={`${id}-title`} className="wrap-anywhere shrink-0 px-5 pt-5 text-base font-bold text-slate-100">
          {title}
        </h2>
        <div id={`${id}-text`} className="min-h-0 space-y-3 overflow-y-auto px-5 py-4 text-sm leading-relaxed text-slate-300">
          {children}
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 rounded-b-2xl border-t border-slate-800 px-5 py-3">{footer}</div>
      </div>
    </div>
  );
}
