import React, { useState } from 'react';
import { type EntityCategory, resolveEntityName } from '@rbd/catalog';
import { entitiesOf, type PoolCategory, type RuleCategory, type RuledCategory } from '@rbd/core';
import { CircleMinus } from 'lucide-react';
import { useI18n } from '../../../i18n';
import { sortKillerSlugs } from '../../../lib/entityOrder';
import type { DraftChange } from '../../../lib/draftChanges';
import { POOL_CONDITIONS_CARD, POOL_SECTIONS, sectionOfChange } from '../../../lib/projectPreview';
import type { DraftOperation } from '../../../lib/draftOperations';
import { isInPool, type PoolAction, poolEntry, poolListed, poolMapListState, poolPatch, poolPatches, poolState } from '../../../lib/ruleEditing';
import { Badge, Button, Notice } from '../../ui';
import { usePreview } from '../context';
import { KeptDetails, useFold } from '../memory';
import { categoryLabel, EntityChip, KillerChip, selectClass, useLookupLabel, useOfferingSide } from '../parts';
import { pooledRuleCategory } from '../../../lib/ruleCategories';
import { SectionNav } from '../SectionNav';
import { CatalogEditor } from './CatalogEditor';
import { AddPicker } from './AddPicker';
import { useConfirmedEdits, useNameList } from './confirmed';
import { Unsaved } from './DraftChanges';
import { RemoveButton } from './fields';
import { FilteredEntries } from './FilteredEntries';
import { usePendingInput } from './pending';
import { ReasonEditor } from './ReasonEditor';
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

/** What each part of the page puts in and takes out at once. Offerings are one kind, whichever side burns them. */
const PICKED_IN: Record<PoolCategory, readonly (RuledCategory | 'killers' | 'offerings')[]> = {
  killers: ['killers'],
  perks: ['killer_perks', 'survivor_perks'],
  items: ['survivor_items'],
  addons: ['killer_power_addons', 'survivor_item_addons'],
  offerings: ['offerings'],
  maps: ['maps'],
};

/** What the event has adopted: the conditions for everything, then single entries and lists, one kind at a time. */
export function PoolEditor(): React.JSX.Element | null {
  const { search, go, editing } = usePreview();
  const { t } = useI18n();
  if (!editing) return null;
  const section = search.poolSection ?? 'killers';
  return (
    <div className="space-y-4">
      {/* Every part is under these conditions. Nothing typed in one part belongs to the next. */}
      <PoolConditions key={`conditions-${section}`} />
      <SectionNav
        place={{ kind: 'pool' }}
        sections={POOL_SECTIONS}
        value={section}
        labelOf={(id) => t(`manage.poolCategory.${id}`)}
        onChange={(next) => go.select({ poolSection: next === 'killers' ? undefined : next })}
      />
      <PoolCategoryEditor key={section} id={section} />
    </div>
  );
}

const isCondition = ({ scope, subject }: DraftChange) => scope.kind === 'project' || (scope.kind === 'pool' && ['untilChapter', 'untilDate', 'chapter'].includes(subject.kind));

function useChapterName(): (slug: string) => string {
  const { editing, gameLocale } = usePreview();
  const chapters = editing?.catalog.chapters ?? {};
  return (slug) => (Object.hasOwn(chapters, slug) ? resolveEntityName(chapters[slug]!, gameLocale) : slug);
}

/** The game data, the cutoffs and the chapters left out. Folded to one line, which says what they are now. */
function PoolConditions(): React.JSX.Element | null {
  const { t } = useI18n();
  const { ruleset, editing } = usePreview();
  const edits = useConfirmedEdits();
  const chapterName = useChapterName();
  // Links lead here, so it opens like a card.
  const [open, setOpen] = useFold(POOL_CONDITIONS_CARD, editing?.changes.some(isCondition) ?? false);
  if (!editing) return null;
  const { pool, catalogVersion } = ruleset;
  const chapters = Object.values(editing.catalog.chapters).sort((a, b) => b.order - a.order);
  const now = [
    catalogVersion,
    ...(pool.untilChapter ? [`${t('studio.edit.untilChapter')}: ${chapterName(pool.untilChapter)}`] : []),
    ...(pool.untilDate ? [`${t('studio.edit.untilDate')}: ${pool.untilDate}`] : []),
    ...(pool.excludeChapters.length > 0 ? [`${t('studio.edit.excludedChapters')}: ${pool.excludeChapters.length}`] : []),
  ];
  return (
    <details
      data-fold={POOL_CONDITIONS_CARD}
      open={open}
      onToggle={(e) => {
        if (e.currentTarget.open !== open) setOpen(e.currentTarget.open);
      }}
      className="scroll-mt-[calc(var(--editor-top)+0.5rem)] rounded-xl border border-slate-700/70 bg-[#0b0f19] p-3"
    >
      <summary className="cursor-pointer text-xs font-semibold text-slate-100">
        {t('studio.pool.conditions')} <span className="font-normal text-slate-400">{now.join(' · ')}</span>
      </summary>
      <div className="space-y-4 pt-3">
        <CatalogEditor />
        <Unsaved showScope match={isCondition} />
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
      </div>
    </details>
  );
}

const inPoolSection = (id: PoolCategory) => (change: DraftChange) => sectionOfChange(change, POOL) === id;

/** One kind of the pool: what is taken out and put in one by one, and for maps the list as well. */
function PoolCategoryEditor({ id }: { id: PoolCategory }): React.JSX.Element | null {
  const { t } = useI18n();
  const { ruleset, editing, killerName, nameOf, gameLocale } = usePreview();
  const edits = useConfirmedEdits();
  const listed = useNameList();
  const lookupLabel = useLookupLabel();
  const offeringSide = useOfferingSide();
  if (!editing) return null;
  const { pool } = ruleset;
  const nameIn = (slug: string) => {
    const ruled = pooledRuleCategory(id, slug);
    return ruled ? nameOf(ruled, slug) : killerName(slug);
  };
  const stateOf = (slug: string) => poolState(ruleset, id, slug);
  const move = (chosen: readonly string[], action: (slug: string) => PoolAction, did: 'disable' | 'join') =>
    editing.apply(t(`studio.edit.did.pool.${did}`, { name: listed(chosen.map(nameIn)) }), [
      { op: 'poolEntries', args: poolPatches(id, chosen.map((slug) => ({ slug, action: action(slug) }))) },
    ]);
  const pickers = PICKED_IN[id].map((kind) => {
    const of = (category: RuleCategory | 'killer' | 'map') => entitiesOf(editing.catalog, category).map(({ slug }) => slug);
    if (kind !== 'offerings') return { kind, label: kind === 'killers' ? t('studio.tab.killers') : categoryLabel(t, kind), slugs: of(kind === 'killers' ? 'killer' : kind === 'maps' ? 'map' : kind) };
    // An offering that both sides can use is one entry of the pool.
    return { kind, label: lookupLabel(kind), slugs: [...new Set([...of('killer_offerings'), ...of('survivor_offerings')])] };
  });
  const lists = (['disabled', 'included'] as const).filter((kind) => pool[kind][id].length > 0);
  return (
    <div className="space-y-4">
      <Unsaved match={inPoolSection(id)} />
      {id === 'offerings' && <p className="text-xs text-slate-400">{t('studio.offerings.poolNote')}</p>}
      <div className="space-y-3 rounded-xl border border-slate-800 bg-[#0b0f19] p-3">
        <p className="text-xs font-semibold text-slate-300">{t('studio.edit.poolEntry')}</p>
        {pickers.map(({ kind, label, slugs }) => {
          const offerings = kind === 'offerings';
          const shared = { category: offerings ? 'killer_offerings' : kind, categoryOf: offerings ? (slug: string) => pooledRuleCategory(id, slug)! : undefined } as const;
          return (
            <div key={kind} className="flex flex-wrap items-center gap-2">
              <AddPicker
                {...shared}
                label={t('studio.edit.add.poolOut', { category: label })}
                slugs={slugs.filter((slug) => isInPool(stateOf(slug)))}
                hint={offerings ? offeringSide : undefined}
                icon={CircleMinus}
                tone="danger"
                note={t('studio.edit.confirm.pool.note')}
                confirm={(count) => t('studio.edit.add.takeOut', { count })}
                onAdd={(chosen) => move(chosen, () => 'disable', 'disable')}
              />
              <AddPicker
                {...shared}
                label={t('studio.edit.add.poolIn', { category: label })}
                slugs={slugs.filter((slug) => !isInPool(stateOf(slug)))}
                hint={(slug) => [...(offerings ? [offeringSide(slug)] : []), t(`studio.edit.poolState.${stateOf(slug)}`)].join(' · ')}
                onAdd={(chosen) => move(chosen, (slug) => poolEntry(stateOf(slug)), 'join')}
              />
            </div>
          );
        })}
      </div>
      {id === 'maps' && <PoolMapList />}
      {lists.map((kind) => {
        const slugs = pool[kind][id];
        return (
          <KeptDetails key={kind} id={`pool:${id}:${kind}`} open={slugs.length <= 12}>
            <summary className="cursor-pointer text-xs font-semibold text-slate-300">
              {t(`studio.edit.poolList.${kind}`, { category: t(`manage.poolCategory.${id}`) })} <Badge tone={kind === 'disabled' ? 'bad' : 'good'}>{slugs.length}</Badge>
            </summary>
            <FilteredEntries id={`pool:${id}:${kind}`} category={SEARCHED_IN[id]} slugs={slugs}>
              {(shown) => (
                <ul className="flex flex-wrap gap-x-3 gap-y-1.5 pt-2">
                  {(id === 'killers' ? sortKillerSlugs(slugs, gameLocale) : slugs).filter(shown).map((slug) => {
                    const ruled = pooledRuleCategory(id, slug);
                    const action = kind === 'disabled' ? 'enable' : 'withdraw';
                    const name = nameIn(slug);
                    const label = t(`studio.edit.did.pool.${action}`, { name });
                    const operations: DraftOperation[] = [{ op: 'poolEntries', args: poolPatch(id, slug, action) }];
                    return (
                      <li key={slug} className="inline-flex max-w-full flex-wrap items-center gap-1">
                        {ruled ? <EntityChip category={ruled} slug={slug} onClick={null} /> : <KillerChip slug={slug} fixed />}
                        {id === 'offerings' && <span className="text-slate-400">{offeringSide(slug)}</span>}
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
          </KeptDetails>
        );
      })}
    </div>
  );
}

/** The list of maps, which decides on every map that is not taken out or put in by itself. */
function PoolMapList(): React.JSX.Element {
  const { t } = useI18n();
  const { ruleset, nameOf } = usePreview();
  const edits = useConfirmedEdits();
  const { pool } = ruleset;
  const mapList = poolMapListState(ruleset);
  return (
    <div className="space-y-2 rounded-xl border border-slate-800 bg-[#0b0f19] p-3">
      <p className="text-xs font-semibold text-slate-300">{t('studio.edit.mapList.pool.heading')}</p>
      <p className="text-xs text-slate-400">{t(`studio.edit.mapList.pool.${mapList.list ?? 'none'}`)}</p>
      {mapList.list === 'whitelist' && mapList.slugs.length === 0 && <Notice tone="warning">{t('studio.edit.mapList.pool.empty')}</Notice>}
      {mapList.list === 'whitelist' && mapList.slugs.length > 0 && (
        <KeptDetails id="pool:map-list" open={mapList.slugs.length <= 12}>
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
        </KeptDetails>
      )}
      <MapListEditor />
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
