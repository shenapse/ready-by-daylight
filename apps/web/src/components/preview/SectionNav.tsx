import React from 'react';
import { useI18n } from '../../i18n';
import { type EditorSection, sectionOfChange, type SectionPlace } from '../../lib/projectPreview';
import { SELECTED_SEGMENT } from '../ui';
import { usePreview } from './context';

/** Leaves room for what stays in view above: the site's header and the rail of the editor. */
export const BELOW_HEADERS = 'scroll-mt-[var(--editor-top)]';

/** The parts of a page, of which one is on display. Each counts what is not saved in it. */
export function SectionNav<S extends EditorSection>({
  place,
  sections,
  value,
  labelOf,
  onChange,
}: {
  /** The file the page is about, for its unsaved changes. */
  place: SectionPlace;
  sections: readonly S[];
  value: S;
  labelOf?: (section: S) => string;
  onChange: (section: S) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const { editing } = usePreview();
  const label = labelOf ?? ((section: S) => t(`studio.section.${section}`));
  const counts = new Map<EditorSection, number>();
  for (const change of editing?.changes ?? []) {
    const section = sectionOfChange(change, place);
    if (section) counts.set(section, (counts.get(section) ?? 0) + 1);
  }
  return (
    <>
      <div data-part-top className={`!m-0 h-0 ${BELOW_HEADERS}`} />
      <nav
        aria-label={t('studio.section.label')}
        data-section-nav
        // Every part is in sight on a phone too: a row that scrolls sideways would hide some of them.
        // On its side a phone has no height to spare, so there it scrolls away with the page.
        className="sticky top-[var(--editor-top)] z-20 grid grid-cols-3 gap-0.5 rounded-xl border border-slate-700 bg-[#0b0f19]/95 p-0.5 text-xs shadow-lg shadow-black/30 backdrop-blur-md sm:flex sm:flex-wrap short:static"
      >
        {sections.map((section) => {
          const count = counts.get(section) ?? 0;
          return (
            <button
              key={section}
              type="button"
              aria-pressed={section === value}
              onClick={() => onChange(section)}
              className={`flex min-h-9 min-w-0 items-center justify-center gap-1 rounded-lg px-1.5 py-1 font-semibold leading-tight transition sm:px-3 ${
                section === value ? SELECTED_SEGMENT : 'text-slate-300 hover:text-slate-100'
              }`}
            >
              <span className="min-w-0 break-words">{label(section)}</span>
              <UnsavedCount count={count} />
            </button>
          );
        })}
      </nav>
    </>
  );
}

/** How many changes are not saved in what a button opens. */
export function UnsavedCount({ count }: { count: number }): React.JSX.Element | null {
  const { t } = useI18n();
  const { trial } = usePreview();
  if (count === 0) return null;
  const said = t(trial ? 'studio.edit.changedHere' : 'studio.edit.unsavedHere', { count });
  return (
    <span title={said} className="shrink-0 rounded-full bg-amber-400 px-1.5 text-xs font-bold leading-4 text-slate-950">
      <span aria-hidden="true">{count}</span>
      <span className="sr-only">{said}</span>
    </span>
  );
}
