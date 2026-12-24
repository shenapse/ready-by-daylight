import React, { useMemo, useState } from 'react';
import { compareNames, getCatalog, resolveEntityName, resolveLocalizedText } from '@rbd/catalog';
import { type CompiledRuleset, RULE_CATEGORIES, type RuleCategory, type RuleStatus } from '@rbd/core';
import { useI18n } from '../i18n';
import { createSlugFilter } from '../lib/entitySearch';
import { DEFAULT_RULE_CATEGORY, resolveRuleEntity, sortRuleSlugs } from '../lib/ruleCategories';
import { RuleChecks, StatusBadge } from './RuleChecks';
import { ComboSection, PoolSection } from './RuleReviewSections';
import { SearchInput } from './SearchInput';
import { SELECTED_TAB } from './ui';

type StatusFilter = 'restricted' | 'all' | RuleStatus;
type Section = 'entities' | 'combos' | 'pool';
const SECTIONS: Section[] = ['entities', 'combos', 'pool'];

export interface RuleReviewProps {
  ruleset: CompiledRuleset;
  locale: string;
}

/**
 * Read-only view of every restriction that applies to each entity in one killer's matchup, with the
 * exceptions that lift them, plus the combination bans and the pool. Edits are made through MCP.
 */
export function RuleReview({ ruleset, locale }: RuleReviewProps): React.JSX.Element {
  const { t } = useI18n();
  const catalog = getCatalog();
  const killers = useMemo(
    () =>
      Object.values(ruleset.killers)
        .filter((killer) => killer.status !== 'out_of_pool')
        .map((killer) => {
          const entity = catalog.killers[killer.killerSlug];
          return { killer, name: entity ? resolveEntityName(entity, locale) : killer.killerSlug };
        })
        .sort((a, b) => compareNames(a.name, b.name, locale)),
    [ruleset, catalog, locale],
  );
  const [killerSlug, setKillerSlug] = useState(killers[0]?.killer.killerSlug ?? '');
  const [category, setCategory] = useState<RuleCategory>(DEFAULT_RULE_CATEGORY);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('restricted');
  const [section, setSection] = useState<Section>('entities');

  const killer = ruleset.killers[killerSlug] ?? killers[0]?.killer;
  const killerName = (slug: string) => {
    const entity = catalog.killers[slug];
    return entity ? resolveEntityName(entity, locale) : slug;
  };
  const groupName = (slug: string) => {
    const group = ruleset.groups.find((candidate) => candidate.slug === slug);
    return group?.name ? resolveLocalizedText(group.name, locale) || slug : slug;
  };
  const entityName = (slug: string) => {
    const entity = resolveRuleEntity(category, slug);
    return entity ? resolveEntityName(entity, locale) : slug;
  };
  const statusLabel = (status: RuleStatus) => t(`review.status.${status}`);

  const rows = useMemo(() => {
    if (!killer) return [];
    const rules = killer.rules[category];
    const all: { slug: string; status: RuleStatus }[] = [
      ...sortRuleSlugs(category, rules.banned, locale).map((slug) => ({ slug, status: 'banned' as const })),
      ...sortRuleSlugs(category, rules.outOfPool, locale).map((slug) => ({ slug, status: 'out_of_pool' as const })),
      ...sortRuleSlugs(category, rules.allowed, locale).map((slug) => ({ slug, status: 'allowed' as const })),
    ];
    const matches = createSlugFilter(
      query,
      ['perk', 'item', 'item_addon', 'power_addon', 'offering'],
      all.map(({ slug }) => slug),
      locale,
    );
    return all.filter(({ slug, status }) => {
      if (matches && !matches(slug)) return false;
      if (statusFilter === 'all') return true;
      if (statusFilter === 'restricted') {
        return status !== 'allowed' || (rules.provenance?.[slug]?.checks?.length ?? 0) > 0;
      }
      return status === statusFilter;
    });
  }, [killer, category, query, statusFilter, locale]);

  if (!killer) {
    return <p className="text-sm text-slate-400">{t('common.none')}</p>;
  }

  return (
    <div className="space-y-4">
      <p className="text-xs leading-relaxed text-slate-400">{t('manage.review.intro')}</p>
      <div role="tablist" aria-label={t('sandbox.tab.rules')} className="flex flex-wrap gap-1.5">
        {SECTIONS.map((option) => (
          <button
            key={option}
            type="button"
            role="tab"
            aria-selected={section === option}
            onClick={() => setSection(option)}
            className={`rounded-xl border px-3 py-1.5 text-xs font-semibold ${
              section === option
                ? SELECTED_TAB
                : 'border-slate-700 bg-slate-900/60 text-slate-300 hover:border-slate-500'
            }`}
          >
            {t(`manage.section.${option}`)}
          </button>
        ))}
      </div>
      {section !== 'pool' && (
        <div className={`grid gap-3 ${section === 'entities' ? 'md:grid-cols-4' : 'md:grid-cols-2'}`}>
          <label className="space-y-1 text-[11px] text-slate-400">
            <span>{t('manage.killer')}</span>
            <select
              value={killer.killerSlug}
              onChange={(e) => setKillerSlug(e.target.value)}
              className="w-full rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-xs text-slate-100"
            >
              {killers.map(({ killer: option, name }) => (
                <option key={option.killerSlug} value={option.killerSlug}>
                  {name}
                  {option.groupSlugs?.length ? ` (${option.groupSlugs.map(groupName).join(', ')})` : ''}
                  {option.status === 'banned' ? ` — ${statusLabel('banned')}` : ''}
                </option>
              ))}
            </select>
          </label>
          {section === 'entities' && (
            <>
              <label className="space-y-1 text-[11px] text-slate-400">
                <span>{t('manage.category')}</span>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value as RuleCategory)}
                  className="w-full rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-xs text-slate-100"
                >
                  {RULE_CATEGORIES.map((option) => (
                    <option key={option} value={option}>
                      {t(`explorer.category.${option}`)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 text-[11px] text-slate-400">
                <span>{t('manage.show')}</span>
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
                  className="w-full rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-xs text-slate-100"
                >
                  <option value="restricted">{t('manage.filter.restricted')}</option>
                  <option value="all">{t('common.all')}</option>
                  <option value="banned">{statusLabel('banned')}</option>
                  <option value="allowed">{statusLabel('allowed')}</option>
                  <option value="out_of_pool">{statusLabel('out_of_pool')}</option>
                </select>
              </label>
              <div className="self-end">
                <SearchInput value={query} onChange={setQuery} />
              </div>
            </>
          )}
        </div>
      )}

      {section === 'combos' && (
        <ComboSection ruleset={ruleset} killer={killer} locale={locale} killerName={killerName} groupName={groupName} />
      )}
      {section === 'pool' && <PoolSection ruleset={ruleset} locale={locale} />}

      {section === 'entities' && (
        <>
          <div className="overflow-x-auto rounded-xl border border-slate-800">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 bg-[#0b0f19] text-[11px] uppercase tracking-wider text-slate-400">
                <tr>
                  <th className="px-3 py-2.5">{t('manage.col.entity')}</th>
                  <th className="px-3 py-2.5">{t('manage.col.status')}</th>
                  <th className="px-3 py-2.5">{t('manage.col.restrictions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {rows.map(({ slug, status }) => {
                  const provenance = killer.rules[category].provenance?.[slug];
                  return (
                    <tr key={slug} className="align-top hover:bg-slate-900/50">
                      <td className="px-3 py-2">
                        <div className="font-semibold text-slate-100">{entityName(slug)}</div>
                        <div className="font-mono text-[10px] text-slate-500">{slug}</div>
                      </td>
                      <td className="px-3 py-2">
                        <StatusBadge status={status} />
                      </td>
                      <td className="px-3 py-2">
                        <RuleChecks status={status} provenance={provenance} killerName={killerName} groupName={groupName} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {rows.length === 0 && (
            <p role="status" className="py-4 text-center text-sm text-slate-400">
              {query.trim() ? t('common.noMatches', { query: query.trim() }) : t('common.none')}
            </p>
          )}
        </>
      )}
    </div>
  );
}
