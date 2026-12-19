import React, { useId, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { useI18n } from '../i18n';

/** Organizer notes, collapsed until opened. Give it a `key` to collapse again on a new subject. */
export function CollapsibleNotes({ text }: { text: string }): React.JSX.Element | null {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const panelId = useId();

  if (!text.trim()) return null;

  return (
    <div className="rounded-xl border border-slate-800 bg-[#0b0f19] text-sm text-slate-200">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center justify-between gap-2 rounded-xl p-3 text-left text-[11px] font-bold uppercase tracking-wider text-slate-400 transition hover:bg-slate-800/40 hover:text-slate-200"
      >
        {t('explorer.killer.notes')}
        <ChevronDown
          className={`h-4 w-4 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`}
          aria-hidden="true"
        />
      </button>
      <p id={panelId} hidden={!open} className="whitespace-pre-wrap break-words px-3 pb-3">
        {text}
      </p>
    </div>
  );
}
