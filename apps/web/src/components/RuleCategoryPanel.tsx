import React, { useId } from 'react';
import { resolveEntityName } from '@rbd/catalog';
import type { EffectiveScope, RuleCategory } from '@rbd/core';
import { Link2, Plus } from 'lucide-react';
import { useI18n } from '../i18n';
import { DISPLAY_SCALE, parseDisplayScale } from '../lib/displayScale';
import {
  comboGroups,
  RULE_CATEGORY_INFO,
  resolveRuleEntity,
  type ComboGroup,
} from '../lib/ruleCategories';
import { CategoryConstraints } from './CategoryConstraints';
import { EntityIcon } from './EntityIcon';

export type RuleListMode = 'banned' | 'allowed';

export interface RuleCategoryPanelProps {
  scope: EffectiveScope;
  categories: readonly RuleCategory[];
  /** Falls back to the first listed category when this one is not offered. */
  category: RuleCategory;
  onCategoryChange: (category: RuleCategory) => void;
  mode: RuleListMode;
  onModeChange: (mode: RuleListMode) => void;
  /** Percentage, see DISPLAY_SCALE. */
  scale: number;
  onScaleChange: (scale: number) => void;
  gameLocale: string;
}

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
  scale,
  onScaleChange,
  gameLocale,
}: RuleCategoryPanelProps): React.JSX.Element {
  const { t } = useI18n();
  const sliderId = useId();

  const current = categories.includes(category) ? category : (categories[0] ?? category);
  const rules = scope.rules[current];
  const slugs = rules[mode];
  const groups = mode === 'banned' ? comboGroups(scope, current) : [];

  return (
    <div
      className="rounded-2xl border border-slate-800 bg-[#111623] p-4 sm:p-5"
      style={{ '--rule-scale': scale / 100 } as React.CSSProperties}
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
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
      </div>

      <CategoryConstraints
        constraints={scope.teamConstraints}
        category={current}
        gameLocale={gameLocale}
      />

      <div className="mb-4 flex items-center gap-2.5 text-xs text-slate-400">
        <label htmlFor={sliderId} className="shrink-0 font-semibold">
          {t('explorer.rules.displaySize')}
        </label>
        <input
          id={sliderId}
          type="range"
          min={DISPLAY_SCALE.min}
          max={DISPLAY_SCALE.max}
          step={DISPLAY_SCALE.step}
          value={scale}
          aria-valuetext={`${scale}%`}
          onChange={(e) => onScaleChange(parseDisplayScale(e.target.value))}
          className="w-full min-w-0 max-w-56 cursor-pointer accent-rose-500"
        />
        <output htmlFor={sliderId} className="w-10 shrink-0 font-mono text-slate-200">
          {scale}%
        </output>
      </div>

      {groups.map(({ kind, combos }) => (
        <section key={kind} className="mb-5">
          <h3
            className={`flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider ${COMBO_STYLES[kind].heading}`}
          >
            <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
            {t(`explorer.rules.${kind}`)} ({combos.length})
          </h3>
          <p className="mb-2 mt-0.5 text-xs text-slate-400">{t(`explorer.rules.${kind}Hint`)}</p>
          <ul className="rule-grid rule-grid-combos">
            {combos.map(({ perks }) => (
              <li
                key={perks.join('+')}
                className={`flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-xl border p-2 ${COMBO_STYLES[kind].box}`}
              >
                {perks.map((slug, idx) => {
                  const entity = resolveRuleEntity(current, slug);
                  const name = entity ? resolveEntityName(entity, gameLocale) : slug;
                  return (
                    <React.Fragment key={`${slug}-${idx}`}>
                      {idx > 0 && (
                        <span className="rule-name font-bold text-slate-400">+</span>
                      )}
                      <span className="flex min-w-0 items-center gap-2">
                        <EntityIcon
                          category="perk"
                          slug={slug}
                          role={RULE_CATEGORY_INFO[current].role}
                          label={name}
                          alt=""
                          className="rule-icon"
                        />
                        <span className="rule-name font-semibold text-slate-100">{name}</span>
                      </span>
                    </React.Fragment>
                  );
                })}
              </li>
            ))}
          </ul>
        </section>
      ))}

      {groups.length > 0 && (
        <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-rose-300">
          {t('explorer.rules.individualBans')} ({slugs.length})
        </h3>
      )}

      {slugs.length === 0 ? (
        groups.length > 0 ? (
          <p className="text-xs text-slate-400">{t('explorer.rules.noIndividualBans')}</p>
        ) : (
          <p className="py-6 text-center text-sm text-slate-500">{t('common.none')}</p>
        )
      ) : (
        <ul className="rule-grid">
          {slugs.map((slug) => {
            const { entityCategory, role } = RULE_CATEGORY_INFO[current];
            const entity = resolveRuleEntity(current, slug);
            const name = entity ? resolveEntityName(entity, gameLocale) : slug;
            return (
              <li
                key={slug}
                className={`flex items-center gap-2.5 rounded-xl border p-2 ${
                  mode === 'banned'
                    ? 'border-rose-900/50 bg-rose-950/15'
                    : 'border-slate-800/90 bg-[#0d1220]'
                }`}
              >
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
