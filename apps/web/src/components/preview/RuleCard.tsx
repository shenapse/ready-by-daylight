import React, { useId, useRef } from 'react';
import { flushSync } from 'react-dom';
import type { RuleBlock, RuledCategory } from '@rbd/core';
import { ChevronRight, ChevronUp } from 'lucide-react';
import { useI18n } from '../../i18n';
import { useFold } from './memory';
import { categoryLabel } from './parts';
import { UnsavedCount } from './SectionNav';

/** A longer list starts folded, so that what follows it is within reach. */
export const OPEN_ENTRIES = 12;

export interface CardFold {
  /** Names the card within the editor, which keeps whether it is open. */
  id: string;
  /** How many entries the card lists. */
  count: number;
  /** The longest list that starts open. */
  max?: number;
  /** There is nothing to fold for now, so the heading is no button. What `lead` holds outlasts the change. */
  empty?: boolean;
}

interface RuleCardProps {
  title: string;
  /** Whom or what the rules are for, where the title alone could be misread. */
  note?: string;
  /** How much there is, before anything is opened. */
  summary?: React.ReactNode;
  actions?: React.ReactNode;
  /** What stands above the content, and stays when that is folded. */
  lead?: React.ReactNode;
  /** Lets the author fold the content away. */
  fold?: CardFold;
  /** With `fold`: how many changes in the card are not saved. */
  unsaved?: number;
  children?: React.ReactNode;
}

const CARD_CLASS = 'overflow-hidden rounded-2xl border border-slate-700/70 bg-[#111623]';
const LEAD_CLASS = 'px-4 pt-3 text-xs';
const BODY_CLASS = 'space-y-3 px-4 py-3 text-xs empty:hidden';

/** One kind of rule with a border of its own, so that it is plain which entries and buttons belong together. */
export function RuleCard({ fold, unsaved = 0, ...card }: RuleCardProps): React.JSX.Element {
  if (fold) return <FoldingCard key={fold.id} fold={fold} unsaved={unsaved} {...card} />;
  const { title, summary, note, actions, lead, children } = card;
  return (
    <section aria-label={title} className={CARD_CLASS}>
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-slate-800 bg-slate-800/40 px-4 py-2.5">
        <h3 className="text-sm font-bold text-slate-100">{title}</h3>
        {summary && <span className="text-xs text-slate-400">{summary}</span>}
        {note && <p className="order-last w-full text-xs text-slate-300">{note}</p>}
        {actions && <div className="ml-auto flex flex-wrap items-center gap-2">{actions}</div>}
      </header>
      {lead && <div className={LEAD_CLASS}>{lead}</div>}
      <div className={BODY_CLASS}>{children}</div>
    </section>
  );
}

/** Folded, the content is only hidden: searches and input that is not applied yet are still there. */
function FoldingCard({
  title,
  summary,
  note,
  actions,
  lead,
  fold: { id, count, max = OPEN_ENTRIES, empty = false },
  unsaved,
  children,
}: RuleCardProps & { fold: CardFold; unsaved: number }): React.JSX.Element {
  const { t } = useI18n();
  const long = count > max;
  const [open, setOpen] = useFold(id, !long);
  const toggle = useRef<HTMLButtonElement>(null);
  const body = useId();
  const heading = (
    <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5">
      <span className="text-sm font-bold text-slate-100">{title}</span>{' '}
      {summary && <span className="text-xs font-normal text-slate-400">{summary}</span>}{' '}
      <UnsavedCount count={unsaved} />
    </span>
  );
  const closeFromBelow = () => {
    // The page is shorter at once, so that the header can be found where it ends up.
    flushSync(() => setOpen(false));
    toggle.current?.focus({ preventScroll: true });
    toggle.current?.scrollIntoView({ block: 'nearest' });
  };
  return (
    <section aria-label={title} data-fold={id} className={`${CARD_CLASS} scroll-mt-[calc(var(--editor-top)+var(--editor-nav)+0.5rem)]`}>
      <header className={`flex flex-wrap items-center gap-x-3 gap-y-2 bg-slate-800/40 px-4 py-1.5 ${open || lead ? 'border-b border-slate-800' : ''}`}>
        <h3 className="min-w-0 max-w-full grow">
          {empty ? (
            <span className="flex min-h-9 items-center pointer-coarse:min-h-11">{heading}</span>
          ) : (
            <button
              ref={toggle}
              type="button"
              aria-expanded={open}
              aria-controls={body}
              onClick={() => setOpen(!open)}
              className="-mx-2 flex min-h-9 w-[calc(100%+1rem)] items-center gap-2 rounded-lg px-2 text-left transition hover:bg-slate-700/40 pointer-coarse:min-h-11"
            >
              <ChevronRight className={`h-4 w-4 shrink-0 text-slate-400 transition-transform motion-reduce:transition-none ${open ? 'rotate-90' : ''}`} aria-hidden="true" />
              {heading}
            </button>
          )}
        </h3>
        {note && <p className="order-last w-full text-xs text-slate-300">{note}</p>}
        {actions && <div className="ml-auto flex flex-wrap items-center gap-2">{actions}</div>}
      </header>
      {lead && <div className={`${LEAD_CLASS} ${open && !empty ? '' : 'pb-3'}`}>{lead}</div>}
      {!empty && (
        <div id={body} hidden={!open} className={BODY_CLASS}>
          {children}
          {long && (
            <button
              type="button"
              aria-label={`${t('studio.card.close')}: ${title}`}
              onClick={closeFromBelow}
              className="flex min-h-9 w-full items-center justify-center gap-1.5 rounded-lg border border-slate-800 font-semibold text-sky-300 transition hover:border-slate-600 hover:text-sky-200 pointer-coarse:min-h-11"
            >
              <ChevronUp className="h-4 w-4" aria-hidden="true" />
              {t('studio.card.close')}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

/** What one file says about a category, in a few words. */
export function useBlockSummary(): (block: RuleBlock | undefined) => string {
  const { t } = useI18n();
  return (block) => {
    const said = [
      ...(block && (block.require?.length ?? 0) > 0 ? [t('studio.card.required', { count: block.require.length })] : []),
      ...(block?.list !== 'whitelist'
        ? []
        : block.whitelistRarities
          ? [t('studio.card.onlyListed', { count: block.whitelist.length, rarities: block.whitelistRarities.length })]
          : [t('studio.card.only', { count: block.whitelist.length })]),
      ...(block && block.blacklist.length > 0 ? [t('studio.card.banned', { count: block.blacklist.length })] : []),
      ...(block && block.banRarities.length > 0 ? [t('studio.card.rarities', { count: block.banRarities.length })] : []),
    ];
    return said.join(' · ') || t('studio.card.nothing');
  };
}

export function CategoryCard({ category, ...card }: { category: RuledCategory } & Omit<React.ComponentProps<typeof RuleCard>, 'title'>): React.JSX.Element {
  const { t } = useI18n();
  return <RuleCard title={categoryLabel(t, category)} {...card} />;
}

/** The cards of one side of the match under a heading, which is left to screen readers where a tab says the same. */
export function SideSection({ title, quiet = false, children }: { title: string; quiet?: boolean; children: React.ReactNode }): React.JSX.Element {
  return (
    <section aria-label={title} className="space-y-3">
      <h2 className={quiet ? 'sr-only' : 'border-l-4 border-sky-500/60 pl-2 text-xs font-bold uppercase tracking-wider text-slate-300'}>{title}</h2>
      {children}
    </section>
  );
}
