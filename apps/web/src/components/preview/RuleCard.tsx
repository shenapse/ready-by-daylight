import React from 'react';
import type { RuleBlock, RuledCategory } from '@rbd/core';
import { useI18n } from '../../i18n';
import { categoryLabel } from './parts';

/** One kind of rule with a border of its own, so that it is plain which entries and buttons belong together. */
export function RuleCard({
  title,
  summary,
  actions,
  children,
}: {
  title: string;
  /** How much there is, before anything is opened. */
  summary?: React.ReactNode;
  actions?: React.ReactNode;
  children?: React.ReactNode;
}): React.JSX.Element {
  return (
    <section aria-label={title} className="overflow-hidden rounded-2xl border border-slate-700/70 bg-[#111623]">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-slate-800 bg-slate-800/40 px-4 py-2.5">
        <h3 className="text-sm font-bold text-slate-100">{title}</h3>
        {summary && <span className="text-xs text-slate-400">{summary}</span>}
        {actions && <div className="ml-auto flex flex-wrap items-center gap-2">{actions}</div>}
      </header>
      <div className="space-y-3 px-4 py-3 text-xs empty:hidden">{children}</div>
    </section>
  );
}

/** What one file says about a category, in a few words. */
export function useBlockSummary(): (block: RuleBlock | undefined) => string {
  const { t } = useI18n();
  return (block) => {
    const said = [
      ...(block?.list === 'whitelist' ? [t('studio.card.only', { count: block.whitelist.length })] : []),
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
