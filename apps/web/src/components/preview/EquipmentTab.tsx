import React, { useMemo, useState } from 'react';
import { compareNames, getCatalog } from '@rbd/catalog';
import { entitiesOf, lookupEntity, type RuledCategory, type RuleStatus } from '@rbd/core';
import { useI18n } from '../../i18n';
import { createSlugFilter } from '../../lib/entitySearch';
import { changedStatus, LOOKUP_CATEGORIES } from '../../lib/projectPreview';
import { RuleChecks, StatusBadge } from '../RuleChecks';
import { SearchInput } from '../SearchInput';
import { Badge, Notice, Panel } from '../ui';
import { usePreview } from './context';
import { PerkCombosEditor } from './edit/ComboEditor';
import { EntityRulesEditor } from './edit/RuleEditor';
import { categoryLabel, ComboChips, comboLabel, EntityChip, entityCategoryOf, FoldedKillers, GroupChips, KillerChip, selectClass } from './parts';
import { DEFAULT_RULE_CATEGORY } from '../../lib/ruleCategories';

/** More than this many are not worth scrolling through: searching is quicker. */
const LISTED = 200;

/** From one perk, item, add-on, offering or map to every killer's ruling on it. */
export function EquipmentTab(): React.JSX.Element {
  const { t } = useI18n();
  const { search, go, gameLocale, nameOf } = usePreview();
  const category = LOOKUP_CATEGORIES.find((option) => option === search.category) ?? DEFAULT_RULE_CATEGORY;
  const [query, setQuery] = useState('');
  const slugs = useMemo(
    () =>
      entitiesOf(getCatalog(), category === 'maps' ? 'map' : category)
        .map(({ slug }) => slug)
        .sort((a, b) => compareNames(nameOf(category, a), nameOf(category, b), gameLocale)),
    [category, nameOf, gameLocale],
  );
  const matches = createSlugFilter(query, entityCategoryOf(category), slugs, gameLocale);
  const found = matches ? slugs.filter(matches) : slugs;
  const selected = search.entity !== undefined && slugs.includes(search.entity) ? search.entity : undefined;
  return (
    <div className="space-y-4">
      <Panel title={t('studio.equipment.heading')} description={t('studio.equipment.note')}>
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label={t('manage.category')}
            value={category}
            onChange={(e) => {
              go.select({ category: e.target.value as RuledCategory, entity: undefined });
              setQuery('');
            }}
            className={selectClass}
          >
            {LOOKUP_CATEGORIES.map((option) => (
              <option key={option} value={option}>
                {categoryLabel(t, option)}
              </option>
            ))}
          </select>
          <SearchInput value={query} onChange={setQuery} className="min-w-48 flex-1 sm:max-w-sm" />
        </div>
        {found.length === 0 ? (
          <p role="status" className="text-xs text-slate-400">
            {t('common.noMatches', { query: query.trim() })}
          </p>
        ) : (
          <div className={`flex flex-wrap gap-1.5 overflow-y-auto p-1 ${selected ? 'max-h-32' : 'max-h-80'}`}>
            {found.slice(0, LISTED).map((slug) => (
              <EntityChip key={slug} category={category} slug={slug} pressed={slug === selected} onClick={() => go.select({ category, entity: slug })} />
            ))}
          </div>
        )}
        {found.length > LISTED && <p className="text-xs text-slate-400">{t('studio.equipment.more', { count: found.length - LISTED })}</p>}
      </Panel>
      {selected ? (
        <>
          <EntityRulesEditor category={category} slug={selected} />
          {(category === 'survivor_perks' || category === 'killer_perks') && <PerkCombosEditor key={selected} category={category} slug={selected} />}
          <EntityRulings key={`${category}-${selected}`} category={category} slug={selected} />
        </>
      ) : (
        <Notice>{t('studio.equipment.choose')}</Notice>
      )}
    </div>
  );
}

function EntityRulings({ category, slug }: { category: RuledCategory; slug: string }): React.JSX.Element {
  const { t } = useI18n();
  const { ruleset, editing, changes, comparison, nameOf, killerName, groupName, gameLocale } = usePreview();
  const [group, setGroup] = useState('');
  const [status, setStatus] = useState<RuleStatus | ''>('');
  const [changedOnly, setChangedOnly] = useState(false);
  const { verdicts, baseline, combos } = useMemo(() => lookupEntity(ruleset, category, slug), [ruleset, category, slug]);
  const changed = (killerSlug: string) => changedStatus(changes, killerSlug, category, slug) !== undefined;
  const rows = verdicts
    .filter(
      (row) =>
        (group === '' || (group === '-' ? row.groupSlugs.length === 0 : row.groupSlugs.includes(group))) &&
        (status === '' || row.status === status) &&
        (!changedOnly || !comparison || changed(row.killerSlug)),
    )
    .sort((a, b) => compareNames(killerName(a.killerSlug), killerName(b.killerSlug), gameLocale));
  const count = (wanted: RuleStatus) => verdicts.filter((row) => row.status === wanted).length;
  return (
    <>
      <Panel title={nameOf(category, slug)} description={categoryLabel(t, category)}>
        {/* While editing, the verdict beside the rules says this already. */}
        {!editing && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Badge tone="good">{t('explorer.killer.allowedCount', { count: count('allowed') })}</Badge>
            <Badge tone="bad">{t('explorer.killer.bannedCount', { count: count('banned') })}</Badge>
            {count('out_of_pool') > 0 && <Badge>{t('review.status.out_of_pool')}</Badge>}
          </div>
        )}
        {!editing && baseline && (
          <div className="flex flex-wrap items-start gap-2 text-xs">
            <span className="text-slate-400">{t('explorer.tab.general')}:</span>
            <StatusBadge status={baseline.status} />
            <RuleChecks status={baseline.status} provenance={baseline.provenance} killerName={killerName} groupName={groupName} />
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label={t('explorer.tab.groups')} value={group} onChange={(e) => setGroup(e.target.value)} className={selectClass}>
            <option value="">{t('studio.equipment.allGroups')}</option>
            {ruleset.groups.map((option) => (
              <option key={option.slug} value={option.slug}>
                {groupName(option.slug)}
              </option>
            ))}
            <option value="-">{t('studio.noGroup')}</option>
          </select>
          <select aria-label={t('manage.col.status')} value={status} onChange={(e) => setStatus(e.target.value as RuleStatus | '')} className={selectClass}>
            <option value="">{t('studio.equipment.allStatuses')}</option>
            {(['allowed', 'banned', 'out_of_pool'] as const).map((option) => (
              <option key={option} value={option}>
                {t(`review.status.${option}`)}
              </option>
            ))}
          </select>
          {comparison && (
            <label className="inline-flex items-center gap-1.5 text-xs text-slate-200">
              <input type="checkbox" checked={changedOnly} onChange={(e) => setChangedOnly(e.target.checked)} />
              {t('studio.changedOnly')}
            </label>
          )}
        </div>
        {rows.length === 0 ? (
          <p role="status" className="py-3 text-center text-sm text-slate-400">
            {t('common.none')}
          </p>
        ) : (
          <ul className="divide-y divide-slate-800/70 text-xs">
            {rows.map((row) => (
              <li key={row.killerSlug} className="grid gap-x-3 gap-y-1.5 py-2 md:grid-cols-[minmax(14rem,1fr)_auto_minmax(0,2fr)] md:items-start">
                <div className="flex flex-wrap items-center gap-1.5">
                  <KillerChip slug={row.killerSlug} muted={row.killerStatus !== 'allowed'} />
                  <GroupChips slugs={row.groupSlugs} />
                  {row.killerStatus === 'banned' && <Badge tone="bad">{t('studio.killerBanned')}</Badge>}
                  {changed(row.killerSlug) && <Badge tone="warning">{t(`studio.changed.${row.status}`)}</Badge>}
                </div>
                <div className="pt-0.5">
                  <StatusBadge status={row.status} />
                </div>
                <div className="min-w-0 pt-0.5">
                  <RuleChecks status={row.status} provenance={row.provenance} killerName={killerName} groupName={groupName} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      {(category === 'survivor_perks' || category === 'killer_perks') && (
        <Panel title={t('studio.equipment.combos')}>
          {combos.length === 0 ? (
            <p className="text-xs text-slate-400">{t('studio.equipment.noCombos')}</p>
          ) : (
            <ul className="divide-y divide-slate-800/70 text-xs">
              {combos.map(({ kind, perks, sources, killers, baseline: general, liftedFor }) => (
                <li key={`${kind}-${perks.join('+')}`} className="space-y-1.5 py-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <ComboChips kind={kind} perks={perks} tone="banned" />
                    <span className="text-xs text-slate-400">{comboLabel(t, kind)}</span>
                    {general && <Badge>{t('explorer.tab.general')}</Badge>}
                  </div>
                  {sources.map(({ provenance, killers: affected }) => (
                    <div key={provenance?.file} className="flex flex-wrap items-start gap-2">
                      <span className="pt-1 font-mono text-xs text-slate-400">{provenance?.file}</span>
                      <FoldedKillers slugs={affected} />
                    </div>
                  ))}
                  {killers.length === 0 && <p className="text-slate-400">{t('studio.equipment.comboUnused')}</p>}
                  {liftedFor.length > 0 && (
                    <div className="flex flex-wrap items-start gap-2">
                      <span className="pt-1 text-emerald-300">{t('manage.outcome.exempt')}</span>
                      <FoldedKillers slugs={liftedFor} />
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Panel>
      )}
    </>
  );
}
