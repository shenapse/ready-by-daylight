import React, { useState } from 'react';
import { type EntityCategory, resolveEntityName } from '@rbd/catalog';
import { entitiesOf, POOL_CATEGORIES, type PoolCategory, type RuledCategory } from '@rbd/core';
import { CircleMinus } from 'lucide-react';
import { useI18n } from '../../../i18n';
import { sortKillerSlugs } from '../../../lib/entityOrder';
import { RULED_CATEGORIES } from '../../../lib/projectPreview';
import type { DraftOperation } from '../../../lib/draftOperations';
import { isInPool, type PoolAction, poolEntry, poolListed, poolMapListState, poolPatch, poolPatches, poolState } from '../../../lib/ruleEditing';
import { Badge, Button, Notice } from '../../ui';
import { usePreview } from '../context';
import { categoryLabel, EntityChip, KillerChip, pooledRuleCategory, selectClass } from '../parts';
import { CatalogEditor } from './CatalogEditor';
import { AddPicker } from './AddPicker';
import { useConfirmedEdits, useNameList } from './confirmed';
import { Unsaved } from './DraftChanges';
import { RemoveButton } from './fields';
import { FilteredEntries } from './FilteredEntries';
import { usePendingInput } from './pending';
import { ReasonEditor } from './ReasonEditor';
import { POOL_CATEGORY_OF } from './RuleEditor';
import { MapListEditor } from './RuleListEditor';

const POOL = { kind: 'pool' } as const;

/** What a list of the pool can hold, for searching it: add-ons and the like mix both sides or kinds. */
const SEARCHED_IN: Record<PoolCategory, EntityCategory | EntityCategory[]> = {
  killers: 'killer',
  perks: 'perk',
  items: 'item',
  addons: ['power_addon', 'item_addon'],
  offerings: 'offering',
  maps: 'map',
};

/** What the event has adopted: the cutoffs, and single entries switched off or adopted despite them. */
export function PoolEditor(): React.JSX.Element | null {
  const { t } = useI18n();
  const { ruleset, editing, killerName, nameOf, gameLocale } = usePreview();
  const [category, setCategory] = useState<RuledCategory | 'killers'>('killers');
  const edits = useConfirmedEdits();
  const listed = useNameList();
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
  const categoryName = category === 'killers' ? t('studio.tab.killers') : categoryLabel(t, category);
  const slugs = entitiesOf(editing.catalog, category === 'killers' ? 'killer' : category === 'maps' ? 'map' : category).map(({ slug }) => slug);
  const stateOf = (slug: string) => poolState(ruleset, poolCategory, slug);
  const move = (chosen: readonly string[], action: (slug: string) => PoolAction, did: 'disable' | 'join') =>
    editing.apply(t(`studio.edit.did.pool.${did}`, { name: listed(chosen.map((slug) => nameIn(poolCategory, slug))) }), [
      { op: 'poolEntries', args: poolPatches(poolCategory, chosen.map((slug) => ({ slug, action: action(slug) }))) },
    ]);
  const lists = POOL_CATEGORIES.flatMap((id) =>
    (['disabled', 'included'] as const).flatMap((kind) => (pool[kind][id].length > 0 ? [{ id, kind, slugs: pool[kind][id] }] : [])),
  );
  return (
    <div className="space-y-4">
      <CatalogEditor />
      <Unsaved showScope match={({ scope }) => scope.kind === 'pool' || scope.kind === 'project'} />
      <div className="grid gap-3 md:grid-cols-3">
        <label className="min-w-0 space-y-1 text-xs font-semibold text-slate-400">
          <span className="block">{t('studio.edit.untilChapter')}</span>
          <select
            value={pool.untilChapter ?? ''}
            onChange={(e) => {
              const untilChapter = e.target.value || null;
              void edits.pool(t('studio.edit.did.untilChapter', { name: untilChapter ? chapterName(untilChapter) : t('common.none') }), [
                { op: 'poolCutoff', args: { untilChapter } },
              ]);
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
              void edits.pool(t('studio.edit.did.excludeChapter', { name: chapterName(slug) }), [
                { op: 'poolEntries', args: { add: { excludeChapters: [slug] } } },
              ]);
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
            <li key={slug} className="inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-lg border border-rose-500/40 bg-rose-950/30 pl-2 text-xs text-rose-100">
              {chapterName(slug)}
              <RemoveButton
                label={t('studio.edit.includeChapter', { name: chapterName(slug) })}
                onClick={() =>
                  edits.pool(t('studio.edit.did.includeChapter', { name: chapterName(slug) }), [
                    { op: 'poolEntries', args: { remove: { excludeChapters: [slug] } } },
                  ])
                }
              />
              <ReasonEditor scope={POOL} entry={{ kind: 'pool', list: 'excludeChapters', slug }} name={chapterName(slug)} compact />
            </li>
          ))}
        </ul>
      )}
      <div className="space-y-2 rounded-xl border border-slate-800 bg-[#0b0f19] p-3">
        <p className="text-xs font-semibold text-slate-300">{t('studio.edit.poolEntry')}</p>
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label={t('manage.category')}
            value={category}
            onChange={(e) => setCategory(e.target.value as RuledCategory | 'killers')}
            className={selectClass}
          >
            {(['killers', ...RULED_CATEGORIES] as const).map((option) => (
              <option key={option} value={option}>
                {option === 'killers' ? t('studio.tab.killers') : categoryLabel(t, option)}
              </option>
            ))}
          </select>
          <AddPicker
            label={t('studio.edit.add.poolOut', { category: categoryName })}
            category={category}
            slugs={slugs.filter((slug) => isInPool(stateOf(slug)))}
            icon={CircleMinus}
            tone="danger"
            note={t('studio.edit.confirm.pool.note')}
            confirm={(count) => t('studio.edit.add.takeOut', { count })}
            onAdd={(chosen) => move(chosen, () => 'disable', 'disable')}
          />
          <AddPicker
            label={t('studio.edit.add.poolIn', { category: categoryName })}
            category={category}
            slugs={slugs.filter((slug) => !isInPool(stateOf(slug)))}
            hint={(slug) => t(`studio.edit.poolState.${stateOf(slug)}`)}
            onAdd={(chosen) => move(chosen, (slug) => poolEntry(stateOf(slug)), 'join')}
          />
        </div>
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
            <ul className="flex flex-wrap gap-x-3 gap-y-1.5 pt-2">
              {mapList.slugs.map((slug) => {
                const name = nameOf('maps', slug);
                return (
                  <li key={slug} className="inline-flex max-w-full flex-wrap items-center">
                    <EntityChip category="maps" slug={slug} tone={pool.outOfPool.maps.includes(slug) ? undefined : 'allowed'} onClick={null} />
                    <RemoveButton
                      label={t('studio.edit.unlist', { name })}
                      onClick={() =>
                        edits.pool(t('studio.edit.did.pool.disable', { name }), [{ op: 'poolEntries', args: poolPatch('maps', slug, 'disable') }], { danger: true })
                      }
                    />
                    <ReasonEditor scope={POOL} entry={{ kind: 'entry', category: 'maps', slug }} name={name} compact />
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
          <FilteredEntries category={SEARCHED_IN[id]} slugs={slugs}>
            {(shown) => (
              <ul className="flex flex-wrap gap-x-3 gap-y-1.5 pt-2">
                {(id === 'killers' ? sortKillerSlugs(slugs, gameLocale) : slugs).filter(shown).map((slug) => {
                  const ruled = pooledRuleCategory(id, slug);
                  const action = kind === 'disabled' ? 'enable' : 'withdraw';
                  const name = nameIn(id, slug);
                  const label = t(`studio.edit.did.pool.${action}`, { name });
                  const operations: DraftOperation[] = [{ op: 'poolEntries', args: poolPatch(id, slug, action) }];
                  return (
                    <li key={slug} className="inline-flex max-w-full flex-wrap items-center gap-1">
                      {ruled ? <EntityChip category={ruled} slug={slug} onClick={null} /> : <KillerChip slug={slug} fixed />}
                      <RemoveButton
                        label={`${t(`studio.edit.poolAction.${action}`)}: ${name}`}
                        onClick={() =>
                          action === 'enable' ? editing.apply(label, operations) : edits.pool(label, operations, { confirm: t('studio.edit.poolAction.withdraw'), danger: true })
                        }
                      />
                      <ReasonEditor scope={POOL} entry={poolListed(id, kind, slug)} name={name} compact />
                    </li>
                  );
                })}
              </ul>
            )}
          </FilteredEntries>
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
        void edits.pool(t('studio.edit.did.untilDate', { date: date || t('common.none') }), [
          { op: 'poolCutoff', args: { untilDate: date || null } },
        ]);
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
