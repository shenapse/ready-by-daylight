import React, { useId, useState } from 'react';
import { ChevronDown, ScrollText } from 'lucide-react';
import { useI18n } from '../i18n';
import type { OrganizerNote } from '../lib/organizerNotes';

/**
 * The organizer's notes for the current matchup. Wide screens have room for them next to the build,
 * so they are always open there. Smaller ones show the first lines, and the rest on tap.
 * Give it a `key` per matchup to collapse it again.
 */
export function OrganizerNotes({ notes }: { notes: OrganizerNote[] }): React.JSX.Element {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const heading = (
    <>
      <ScrollText className="h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
      {t('crafter.notes.heading')}
    </>
  );

  return (
    <section
      aria-label={t('crafter.notes.heading')}
      className={`rounded-2xl border border-amber-500/35 bg-[#111623] text-sm text-slate-200 lg:sticky lg:top-[8.25rem] lg:max-h-[calc(100dvh-9.25rem)] lg:overflow-y-auto ${
        notes.length === 0 ? 'max-lg:hidden' : ''
      }`}
    >
      <h3 className="hidden items-center gap-2 px-4 pt-4 text-xs font-bold text-amber-100 lg:flex">
        {heading}
      </h3>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen(!open)}
        className="block w-full rounded-2xl px-4 py-3 text-left lg:hidden"
      >
        <span className="flex items-center gap-2 text-xs font-bold text-amber-100">
          {heading}
          <ChevronDown
            className={`ml-auto h-4 w-4 shrink-0 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`}
            aria-hidden="true"
          />
        </span>
        {!open && (
          <span className="wrap-anywhere mt-1.5 line-clamp-2 text-slate-300">
            {notes.map((note) => note.text).join(' ')}
          </span>
        )}
      </button>
      <div id={bodyId} className={`space-y-4 px-4 pb-4 lg:block lg:pt-3 ${open ? '' : 'hidden'}`}>
        {notes.length === 0 && <p className="text-slate-400">{t('crafter.notes.none')}</p>}
        {notes.map((note) => (
          <div key={note.key}>
            <h4 className="mb-1 text-xs font-semibold text-slate-400">
              {note.name ?? t('crafter.violationSource.general')}
            </h4>
            <p className="wrap-anywhere whitespace-pre-wrap leading-relaxed">{note.text}</p>
          </div>
        ))}
      </div>
    </section>
  );
}
