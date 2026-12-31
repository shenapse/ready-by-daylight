import React from 'react';
import { useI18n } from '../i18n';
import { type DeltaItem, type GroupComparison, summarizeDelta } from '../lib/groupDelta';

const ITEM_TONES: Record<DeltaItem['kind'], string> = {
  banned: 'text-rose-300',
  allowed: 'text-emerald-300',
  combos: 'text-amber-300',
  combosLifted: 'text-emerald-300',
  limits: 'text-slate-200',
  required: 'text-slate-200',
  requiredLifted: 'text-emerald-300',
};

/** What a group changes about the General rules, in counts that lead to the entries. */
export function GroupDeltaSummary({ comparison, onOpen }: { comparison: GroupComparison; onOpen: (item: DeltaItem) => void }): React.JSX.Element {
  const { t } = useI18n();
  const rows = summarizeDelta(comparison.delta);
  const group = comparison.name;
  return (
    <section aria-label={t('explorer.diff.title')} className="space-y-2 rounded-2xl border border-slate-800 bg-[#111623] p-4 text-xs sm:px-5">
      {rows.length === 0 ? (
        <p className="text-slate-300">{t('explorer.diff.same', { group })}</p>
      ) : (
        <>
          <h3 className="font-bold uppercase tracking-wider text-slate-300">{t('explorer.diff.title')}</h3>
          <dl className="space-y-1.5">
            {rows.map(({ key, items }) => (
              <div key={key} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <dt className="font-semibold text-slate-400">{t(key === 'other' ? 'explorer.diff.other' : `explorer.diff.side.${key}`)}</dt>
                {items.map((item) => {
                  const label = t(`explorer.diff.item.${item.kind}`, { count: item.count });
                  // Both sides can have combinations and limits of their own.
                  const ambiguous = items.some(({ kind, view }) => kind === item.kind && view !== item.view);
                  return (
                    <dd key={`${item.kind}-${item.view}`}>
                      <button
                        type="button"
                        title={t('explorer.diff.open')}
                        onClick={() => onOpen(item)}
                        className={`rounded-md border border-slate-700 bg-[#0b0f19] px-2 py-0.5 font-semibold transition hover:border-slate-500 ${ITEM_TONES[item.kind]}`}
                      >
                        {ambiguous ? `${label} (${t(`explorer.diff.side.${item.view}`)})` : label}
                      </button>
                    </dd>
                  );
                })}
              </div>
            ))}
          </dl>
        </>
      )}
      <p className="text-slate-400">{t('explorer.diff.disclaimer', { group })}</p>
    </section>
  );
}
