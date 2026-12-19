import React, { useMemo } from 'react';
import { resolveEntityName } from '@rbd/catalog';
import type { EffectiveScope, RuleCategory } from '@rbd/core';
import { Link2 } from 'lucide-react';
import { useI18n } from '../i18n';
import type { EntityView } from '../lib/entityView';
import {
  comboGroups,
  RULE_CATEGORY_INFO,
  resolveRuleEntity,
  searchRules,
  type ComboGroup,
} from '../lib/ruleCategories';
import { CategoryConstraints } from './CategoryConstraints';
import { DisplaySizeSlider } from './DisplaySizeSlider';
import { EntityIcon } from './EntityIcon';
import { EntityViewSwitch } from './EntityViewSwitch';
import { IconButton } from './IconButton';
import { SearchInput } from './SearchInput';

export type RuleListMode = 'banned' | 'allowed';

export interface RuleCategoryPanelProps {
  scope: EffectiveScope;
  categories: readonly RuleCategory[];
  /** Falls back to the first listed category when this one is not offered. */
  category: RuleCategory;
  onCategoryChange: (category: RuleCategory) => void;
  mode: RuleListMode;
  onModeChange: (mode: RuleListMode) => void;
  query: string;
  onQueryChange: (query: string) => void;
  /** Percentage, see DISPLAY_SCALE. */
  scale: number;
  onScaleChange: (scale: number) => void;
  view: EntityView;
  onViewChange: (view: EntityView) => void;
  gameLocale: string;
}

/** How many out-of-pool matches to name. */
const OUT_OF_POOL_NAMES = 5;

const COMBO_STYLES: Record<ComboGroup['kind'], { box: string; heading: string }> = {
  survivorCombos: { box: 'border-rose-900/50 bg-rose-950/15', heading: 'text-rose-300' },
  survivorTeamCombos: { box: 'border-amber-900/50 bg-amber-950/15', heading: 'text-amber-300' },
  killerCombos: { box: 'border-rose-900/50 bg-rose-950/15', heading: 'text-rose-300' },
};

export function RuleCategoryPanel({
  scope,
  categories,
  category,
  onCategoryChange,
  mode,
  onModeChange,
  query,
  onQueryChange,
  scale,
  onScaleChange,
  view: entityView,
  onViewChange,
  gameLocale,
}: RuleCategoryPanelProps): React.JSX.Element {
  const { t } = useI18n();

  const current = categories.includes(category) ? category : (categories[0] ?? category);
  const rules = scope.rules[current];
  const results = useMemo(
    () => searchRules(scope, current, query, gameLocale),
    [scope, current, query, gameLocale],
  );
  const iconsOnly = entityView === 'icons';
  const searching = query.trim() !== '';
  const otherMode: RuleListMode = mode === 'banned' ? 'allowed' : 'banned';
  const view = results[mode];
  const other = results[otherMode];
  const { slugs, combos: groups } = view;

  const entityName = (slug: string) => {
    const entity = resolveRuleEntity(current, slug);
    return entity ? resolveEntityName(entity, gameLocale) : slug;
  };
  const outOfPoolNames =
    results.outOfPool.slice(0, OUT_OF_POOL_NAMES).map(entityName).join(t('common.listSeparator')) +
    (results.outOfPool.length > OUT_OF_POOL_NAMES ? '…' : '');

  return (
    <div
      className="rounded-2xl border border-slate-800 bg-[#111623] p-4 sm:p-5"
      style={{ '--rule-scale': scale / 100 } as React.CSSProperties}
    >
      <div className="mb-4 flex flex-wrap gap-1.5">
        {categories.map((cat) => {
          const comboCount = comboGroups(scope, cat).reduce(
            (sum, group) => sum + group.combos.length,
            0,
          );
          return (
            <button
              key={cat}
              type="button"
              aria-pressed={current === cat}
              onClick={() => onCategoryChange(cat)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                current === cat
                  ? 'border-rose-500/80 bg-rose-600 text-white'
                  : 'border-slate-800 bg-[#0b0f19] text-slate-300 hover:border-slate-600'
              }`}
            >
              <span>
                {t(`explorer.category.${cat}`)}{' '}
                <span className="opacity-75">({scope.rules[cat].banned.length})</span>
              </span>
              {comboCount > 0 && (
                <span className="inline-flex items-center gap-1 rounded bg-amber-400/90 px-1.5 py-0.5 text-[10px] font-bold text-slate-950">
                  <Link2 className="h-3 w-3" aria-hidden="true" />
                  {t('explorer.rules.comboBadge', { count: comboCount })}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <CategoryConstraints
        constraints={scope.teamConstraints}
        category={current}
        gameLocale={gameLocale}
      />

      <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-3">
        <div className="inline-flex rounded-lg border border-slate-800 bg-[#0b0f19] p-0.5 text-xs">
          <button
            type="button"
            aria-pressed={mode === 'banned'}
            onClick={() => onModeChange('banned')}
            className={`rounded-md px-2.5 py-1 font-semibold ${
              mode === 'banned' ? 'bg-rose-600 text-white' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {t('explorer.killer.bannedCount', { count: rules.banned.length })}
          </button>
          <button
            type="button"
            aria-pressed={mode === 'allowed'}
            onClick={() => onModeChange('allowed')}
            className={`rounded-md px-2.5 py-1 font-semibold ${
              mode === 'allowed'
                ? 'bg-emerald-600 text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {t('explorer.killer.allowedCount', { count: rules.allowed.length })}
          </button>
        </div>
        <SearchInput
          value={query}
          onChange={onQueryChange}
          className="grow basis-60 sm:max-w-sm"
        />
        <EntityViewSwitch view={entityView} onChange={onViewChange} />
        <DisplaySizeSlider scale={scale} onChange={onScaleChange} />
      </div>

      {searching && (
        <div
          role="status"
          className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-slate-300"
        >
          <p className="min-w-0 break-words">
            {view.count > 0
              ? t('explorer.search.matches', { count: view.count })
              : other.count > 0
                ? t(`explorer.search.${mode}NoMatch`, { query: query.trim() })
                : results.outOfPool.length > 0
                  ? t('explorer.search.outOfPool', { names: outOfPoolNames })
                  : t('common.noMatches', { query: query.trim() })}
          </p>
          {other.count > 0 && (
            <button
              type="button"
              onClick={() => onModeChange(otherMode)}
              className={`rounded-lg border px-2.5 py-1 text-xs font-semibold ${
                otherMode === 'banned'
                  ? 'border-rose-500/50 bg-rose-950/40 text-rose-200 hover:border-rose-400'
                  : 'border-emerald-500/50 bg-emerald-950/40 text-emerald-200 hover:border-emerald-400'
              }`}
            >
              {t(`explorer.search.${otherMode}Show`, { count: other.count })}
            </button>
          )}
        </div>
      )}

      {groups.map(({ kind, combos }) => (
        <section key={kind} className="mb-5">
          <h3
            className={`flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider ${COMBO_STYLES[kind].heading}`}
          >
            <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
            {t(`explorer.rules.${kind}`)} ({combos.length})
          </h3>
          <p className="mb-2 mt-0.5 text-xs text-slate-400">{t(`explorer.rules.${kind}Hint`)}</p>
          <ul className={iconsOnly ? 'icon-row' : 'rule-grid rule-grid-combos'}>
            {combos.map(({ perks }) => (
              <li
                key={perks.join('+')}
                className={`flex flex-wrap items-center rounded-xl border ${
                  iconsOnly ? 'gap-1 p-1' : 'gap-x-2 gap-y-1.5 p-2'
                } ${COMBO_STYLES[kind].box}`}
              >
                {perks.map((slug, idx) => {
                  const name = entityName(slug);
                  const icon = (
                    <EntityIcon
                      category="perk"
                      slug={slug}
                      role={RULE_CATEGORY_INFO[current].role}
                      label={name}
                      alt=""
                      className="rule-icon"
                    />
                  );
                  return (
                    <React.Fragment key={`${slug}-${idx}`}>
                      {idx > 0 && (
                        <span className="rule-name font-bold text-slate-400">+</span>
                      )}
                      {iconsOnly ? (
                        <IconButton tooltip={name} className="rounded-lg">
                          {icon}
                        </IconButton>
                      ) : (
                        <span className="flex min-w-0 items-center gap-2">
                          {icon}
                          <span className="rule-name font-semibold text-slate-100">{name}</span>
                        </span>
                      )}
                    </React.Fragment>
                  );
                })}
              </li>
            ))}
          </ul>
        </section>
      ))}

      {groups.length > 0 && (slugs.length > 0 || !searching) && (
        <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-rose-300">
          {t('explorer.rules.individualBans')} ({slugs.length})
        </h3>
      )}

      {slugs.length === 0 ? (
        searching ? null : groups.length > 0 ? (
          <p className="text-xs text-slate-400">{t('explorer.rules.noIndividualBans')}</p>
        ) : (
          <p className="py-6 text-center text-sm text-slate-500">{t('common.none')}</p>
        )
      ) : (
        <ul className={iconsOnly ? 'icon-row' : 'rule-grid'}>
          {slugs.map((slug) => {
            const { entityCategory, role } = RULE_CATEGORY_INFO[current];
            const entity = resolveRuleEntity(current, slug);
            const name = entityName(slug);
            const box =
              mode === 'banned'
                ? 'border-rose-900/50 bg-rose-950/15'
                : 'border-slate-800/90 bg-[#0d1220]';
            const icon = (
              <EntityIcon
                category={entityCategory}
                slug={slug}
                rarity={entity && 'rarity' in entity ? entity.rarity : undefined}
                role={role}
                itemType={entity && 'itemType' in entity ? entity.itemType : undefined}
                label={name}
                alt=""
                className="rule-icon"
              />
            );
            if (iconsOnly) {
              return (
                <li key={slug} className="flex">
                  <IconButton
                    tooltip={name}
                    className={`rounded-lg border p-1 hover:border-slate-400 ${box}`}
                  >
                    {icon}
                  </IconButton>
                </li>
              );
            }
            return (
              <li key={slug} className={`flex items-center gap-2.5 rounded-xl border p-2 ${box}`}>
                {icon}
                <div className="min-w-0">
                  <div className="rule-name font-semibold text-slate-100">{name}</div>
                  <div className="rule-slug font-mono text-slate-500">{slug}</div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
