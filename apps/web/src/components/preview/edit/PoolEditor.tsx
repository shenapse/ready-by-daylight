import React, { useState } from 'react';
import { resolveEntityName } from '@rbd/catalog';
import { mutatePoolCutoff, mutatePoolEntries, POOL_CATEGORIES, type PoolCategory, type RuledCategory } from '@rbd/core';
import { useI18n } from '../../../i18n';
import { sortKillerSlugs } from '../../../lib/entityOrder';
import { RULED_CATEGORIES } from '../../../lib/projectPreview';
import type { FileMutation } from '../../../lib/projectDraft';
import { poolMapListState, poolPatch } from '../../../lib/ruleEditing';
import { Badge, Button, Notice } from '../../ui';
import { usePreview } from '../context';
import { categoryLabel, EntityChip, KillerChip, pooledRuleCategory, selectClass } from '../parts';
import { CatalogEditor } from './CatalogEditor';
import { useConfirmedEdits } from './confirmed';
import { EntityPicker, RemoveButton } from './fields';
import { usePendingInput } from './pending';
import { POOL_CATEGORY_OF, PoolRow } from './RuleEditor';
import { MapListEditor } from './RuleListEditor';

/** What the event has adopted: the cutoffs, and single entries switched off or adopted despite them. */
export function PoolEditor(): React.JSX.Element | null {
  const { t } = useI18n();
  const { ruleset, editing, killerName, nameOf, gameLocale } = usePreview();
  const [category, setCategory] = useState<RuledCategory | 'killers'>('killers');
  const [picked, setPicked] = useState<string | null>(null);
  const edits = useConfirmedEdits();
  if (!editing) return null;
  const { pool } = ruleset;
  const mapList = poolMapListState(ruleset);
  const chapters = Object.values(editing.catalog.chapters).sort((a, b) => b.order - a.order);
  const chapterName = (slug: string) => {
    const chapter = Object.hasOwn(editing.catalog.chapters, slug) ? editing.catalog.chapters[slug] : undefined;
    return chapter ? resolveEntityName(chapter, gameLocale) : slug;
  };
  const poolCategory: PoolCategory = category === 'killers' ? 'killers' : POOL_CATEGORY_OF[category];
  const nameIn = (id: PoolCategory, slug: string) => {
    const ruled = pooledRuleCategory(id, slug);
    return ruled ? nameOf(ruled, slug) : killerName(slug);
  };
  const lists = POOL_CATEGORIES.flatMap((id) =>
    (['disabled', 'included'] as const).flatMap((kind) => (pool[kind][id].length > 0 ? [{ id, kind, slugs: pool[kind][id] }] : [])),
  );
  return (
    <div className="space-y-4">
      <CatalogEditor />
      <div className="grid gap-3 md:grid-cols-3">
        <label className="min-w-0 space-y-1 text-xs font-semibold text-slate-400">
          <span className="block">{t('studio.edit.untilChapter')}</span>
          <select
            value={pool.untilChapter ?? ''}
            onChange={(e) => {
              const untilChapter = e.target.value || null;
              void edits.pool(t('studio.edit.did.untilChapter', { name: untilChapter ? chapterName(untilChapter) : t('common.none') }), (files) =>
                mutatePoolCutoff(files, { untilChapter }, editing.catalog),
              );
            }}
            className={`${selectClass} w-full`}
          >
            <option value="">{t('common.none')}</option>
            {chapters.map(({ slug, releaseDate }) => (
              <option key={slug} value={slug}>
                {chapterName(slug)} ({releaseDate})
              </option>
            ))}
          </select>
        </label>
        <DateField key={pool.untilDate} current={pool.untilDate ?? ''} />
        <label className="min-w-0 space-y-1 text-xs font-semibold text-slate-400">
          <span className="block">{t('studio.edit.excludeChapter')}</span>
          <select
            value=""
            onChange={(e) => {
              const slug = e.target.value;
              if (!slug) return;
              void edits.pool(t('studio.edit.did.excludeChapter', { name: chapterName(slug) }), (files) =>
                mutatePoolEntries(files, { add: { excludeChapters: [slug] } }, editing.catalog),
              );
            }}
            className={`${selectClass} w-full`}
          >
            <option value="">{t('studio.edit.choose')}</option>
            {chapters
              .filter(({ slug }) => !pool.excludeChapters.includes(slug))
              .map(({ slug }) => (
                <option key={slug} value={slug}>
                  {chapterName(slug)}
                </option>
              ))}
          </select>
        </label>
      </div>
      {pool.excludeChapters.length > 0 && (
        <ul aria-label={t('studio.edit.excludedChapters')} className="flex flex-wrap gap-1.5">
          {pool.excludeChapters.map((slug) => (
            <li key={slug} className="inline-flex items-center gap-0.5 rounded-lg border border-rose-500/40 bg-rose-950/30 pl-2 text-xs text-rose-100">
              {chapterName(slug)}
              <RemoveButton
                label={t('studio.edit.includeChapter', { name: chapterName(slug) })}
                onClick={() =>
                  edits.pool(t('studio.edit.did.includeChapter', { name: chapterName(slug) }), (files) =>
                    mutatePoolEntries(files, { remove: { excludeChapters: [slug] } }, editing.catalog),
                  )
                }
              />
            </li>
          ))}
        </ul>
      )}
      <div className="space-y-2 rounded-xl border border-slate-800 bg-[#0b0f19] p-3">
        <p className="text-xs font-semibold text-slate-300">{t('studio.edit.poolEntry')}</p>
        <div className="flex flex-wrap items-start gap-2">
          <select
            aria-label={t('manage.category')}
            value={category}
            onChange={(e) => {
              setCategory(e.target.value as RuledCategory | 'killers');
              setPicked(null);
            }}
            className={selectClass}
          >
            {(['killers', ...RULED_CATEGORIES] as const).map((option) => (
              <option key={option} value={option}>
                {option === 'killers' ? t('studio.tab.killers') : categoryLabel(t, option)}
              </option>
            ))}
          </select>
          <EntityPicker key={category} category={category} onPick={setPicked} />
        </div>
        {picked && (
          <div className="flex flex-wrap items-center gap-2">
            {category === 'killers' ? <KillerChip slug={picked} /> : <EntityChip category={category} slug={picked} />}
            <PoolRow category={poolCategory} slug={picked} name={nameIn(poolCategory, picked)} />
          </div>
        )}
      </div>
      <div className="space-y-2 rounded-xl border border-slate-800 bg-[#0b0f19] p-3">
        <p className="text-xs font-semibold text-slate-300">{t('studio.edit.mapList.pool.heading')}</p>
        <p className="text-xs text-slate-400">{t(`studio.edit.mapList.pool.${mapList.list ?? 'none'}`)}</p>
        {mapList.list === 'whitelist' && mapList.slugs.length === 0 && <Notice tone="warning">{t('studio.edit.mapList.pool.empty')}</Notice>}
        {mapList.list === 'whitelist' && mapList.slugs.length > 0 && (
          <details open={mapList.slugs.length <= 12}>
            <summary className="cursor-pointer text-xs font-semibold text-slate-300">
              {t('studio.edit.mapList.pool.listed')} <Badge tone="good">{mapList.slugs.length}</Badge>
            </summary>
            <ul className="flex flex-wrap gap-1.5 pt-2">
              {mapList.slugs.map((slug) => {
                const name = nameOf('maps', slug);
                return (
                  <li key={slug} className="inline-flex items-center">
                    <EntityChip category="maps" slug={slug} tone={pool.outOfPool.maps.includes(slug) ? undefined : 'allowed'} />
                    <RemoveButton
                      label={t('studio.edit.unlist', { name })}
                      onClick={() =>
                        edits.pool(t('studio.edit.did.pool.disable', { name }), (files) => mutatePoolEntries(files, poolPatch('maps', slug, 'disable'), editing.catalog), { danger: true })
                      }
                    />
                  </li>
                );
              })}
            </ul>
          </details>
        )}
        <MapListEditor />
      </div>
      {lists.map(({ id, kind, slugs }) => (
        <details key={`${kind}-${id}`} open={slugs.length <= 12}>
          <summary className="cursor-pointer text-xs font-semibold text-slate-300">
            {t(`studio.edit.poolList.${kind}`, { category: t(`manage.poolCategory.${id}`) })} <Badge tone={kind === 'disabled' ? 'bad' : 'good'}>{slugs.length}</Badge>
          </summary>
          <ul className="flex flex-wrap gap-1.5 pt-2">
            {(id === 'killers' ? sortKillerSlugs(slugs, gameLocale) : slugs).map((slug) => {
              const ruled = pooledRuleCategory(id, slug);
              const action = kind === 'disabled' ? 'enable' : 'withdraw';
              const name = nameIn(id, slug);
              const label = t(`studio.edit.did.pool.${action}`, { name });
              const mutate: FileMutation = (files) => mutatePoolEntries(files, poolPatch(id, slug, action), editing.catalog);
              return (
                <li key={slug} className="inline-flex items-center">
                  {ruled ? <EntityChip category={ruled} slug={slug} /> : <KillerChip slug={slug} />}
                  <RemoveButton
                    label={`${t(`studio.edit.poolAction.${action}`)}: ${name}`}
                    onClick={() =>
                      action === 'enable' ? editing.apply(label, mutate) : edits.pool(label, mutate, { confirm: t('studio.edit.poolAction.withdraw'), danger: true })
                    }
                  />
                </li>
              );
            })}
          </ul>
        </details>
      ))}
    </div>
  );
}

/** Typing a date passes through other dates, so it counts only once it is confirmed. */
function DateField({ current }: { current: string }): React.JSX.Element {
  const { t } = useI18n();
  const { editing } = usePreview();
  const edits = useConfirmedEdits();
  const [date, setDate] = useState(current);
  usePendingInput(editing?.pending, date === current ? null : t('studio.edit.untilDate'));
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!editing) return;
        void edits.pool(t('studio.edit.did.untilDate', { date: date || t('common.none') }), (files) =>
          mutatePoolCutoff(files, { untilDate: date || null }, editing.catalog),
        );
      }}
      className="min-w-0 space-y-1 text-xs font-semibold text-slate-400"
    >
      <label className="block" htmlFor="pool-until-date">
        {t('studio.edit.untilDate')}
      </label>
      <span className="flex gap-2">
        <input id="pool-until-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} className={`${selectClass} min-w-0 flex-1`} />
        <Button type="submit" disabled={date === current}>
          {t('studio.edit.apply')}
        </Button>
      </span>
    </form>
  );
}
