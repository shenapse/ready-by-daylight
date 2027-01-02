import React from 'react';
import { COMBO_KINDS, type RuleBlock, RULE_CATEGORIES, type RuleCategory, type RuledCategory, type RuleException, type ScopeRules } from '@rbd/core';
import { Ban } from 'lucide-react';
import { useI18n } from '../../i18n';
import { StateText } from '../ui';
import { usePreview } from './context';
import { ComboChips, comboLabel, EntityChip, useLimitLabel, useTargetLabel } from './parts';
import { CategoryCard, RuleCard, useBlockSummary } from './RuleCard';
import { AllowedRarities } from '../allowances';

function Exceptions({ category, list }: { category?: RuledCategory; list: readonly RuleException[] }): React.JSX.Element | null {
  const { t } = useI18n();
  const { nameOf } = usePreview();
  const targetLabel = useTargetLabel();
  if (list.length === 0) return null;
  return (
    <span className="text-xs text-emerald-300">
      {t('manage.combo.exceptions', {
        targets: list
          .map((exception) => (exception.slug && category ? `${nameOf(category, exception.slug)} (${targetLabel(exception)})` : targetLabel(exception)))
          .join(t('common.listSeparator')),
      })}
    </span>
  );
}

/** What one file sets for a category, as written, with its exceptions. */
export function AuthoredBlock({ category, block }: { category: RuleCategory; block: RuleBlock | undefined }): React.JSX.Element | null {
  const { t } = useI18n();
  if (!block) return null;
  const required = block.require ?? [];
  return (
    <>
      {required.length > 0 && (
        <div className="space-y-1.5">
          <p className="font-semibold text-slate-100">{t('explorer.constraints.required')}</p>
          <div className="flex flex-wrap items-center gap-2">
            {required.map((req) => (
              <span key={req.slugs.join('|')} className="inline-flex flex-wrap items-center gap-1.5">
                {req.slugs.length > 1 && (
                  <span className="rounded bg-teal-300/15 px-1.5 py-0.5 text-xs font-semibold text-teal-200">{t('review.anyOf')}</span>
                )}
                {req.slugs.map((slug, idx) => (
                  <React.Fragment key={slug}>
                    {idx > 0 && <span className="font-bold text-slate-400">/</span>}
                    <EntityChip category={category} slug={slug} tone="allowed" />
                  </React.Fragment>
                ))}
                {req.count > 1 && (
                  <span className="font-semibold text-sky-200">
                    {t(category.startsWith('survivor_') ? 'review.requirementSurvivors' : 'review.requirementSlots', { count: req.count })}
                  </span>
                )}
                <Exceptions list={req.except} />
              </span>
            ))}
          </div>
        </div>
      )}
      {block.list === 'whitelist' && (
        <div className="space-y-1.5">
          <p className="text-slate-400">{block.whitelistRarities ? t('studio.onlyListed') : t('studio.onlyThese', { count: block.whitelist.length })}</p>
          <div className="flex flex-wrap gap-1.5">
            {block.whitelist.map((slug) => (
              <EntityChip key={slug} category={category} slug={slug} tone="allowed" />
            ))}
          </div>
          <AllowedRarities list={block.whitelistRarities} />
          <Exceptions category={category} list={block.whitelistExceptions} />
        </div>
      )}
      {block.blacklist.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
          {block.blacklist.map((entry) => (
            <span key={entry.slug} className="inline-flex flex-wrap items-center gap-1">
              <EntityChip category={category} slug={entry.slug} tone="banned" />
              <Exceptions list={entry.except} />
            </span>
          ))}
        </div>
      )}
      {block.banRarities.map(({ rarity, except }) => (
        <div key={rarity} className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <StateText tone="bad" icon={Ban}>
            {t('studio.rarityBanned', { rarity: t(`studio.rarity.${rarity}`) })}
          </StateText>
          <Exceptions category={category} list={except} />
        </div>
      ))}
    </>
  );
}

/** The rules one file sets, as written: what it bans, permits and limits, with its exceptions. */
export function AuthoredRules({ rules }: { rules: ScopeRules }): React.JSX.Element {
  const { t } = useI18n();
  const limitLabel = useLimitLabel();
  const targetLabel = useTargetLabel();
  const summary = useBlockSummary();
  const { teamConstraints: limits, killerConstraints } = rules;
  const limitRows: [string, string][] = [
    ...(limits?.maxSurvivors !== undefined ? [[limitLabel('max_survivors'), String(limits.maxSurvivors)] as [string, string]] : []),
    ...(limits?.maxPerksPerSurvivor !== undefined ? [[limitLabel('max_perks_per_survivor'), String(limits.maxPerksPerSurvivor)] as [string, string]] : []),
    ...(limits?.maxTotalPerks !== undefined ? [[limitLabel('max_total_perks'), String(limits.maxTotalPerks)] as [string, string]] : []),
    ...(limits?.maxPerkRepetition !== undefined ? [[limitLabel('max_perk_repetition'), String(limits.maxPerkRepetition)] as [string, string]] : []),
    ...Object.entries(limits?.perkRepetitionOverrides ?? {}).map(([perk, value]): [string, string] => [limitLabel('perk_repetition', perk), String(value)]),
    ...([...new Set((limits?.perkRepetitionExceptions ?? []).map((ex) => ex.slug))]).map((perk): [string, string] => [
      `${limitLabel('perk_repetition', perk)} (${t('studio.section.exceptions')})`,
      (limits?.perkRepetitionExceptions ?? [])
        .filter((ex) => ex.slug === perk)
        .map((ex) => `${targetLabel(ex)}: ${ex.limit}`)
        .join(t('common.listSeparator')),
    ]),
    ...Object.entries(limits?.itemTypeCaps ?? {}).map(([type, value]): [string, string] => [limitLabel('item_type_cap', type), String(value)]),
    ...(killerConstraints?.maxPerks !== undefined ? [[limitLabel('killer_max_perks'), String(killerConstraints.maxPerks)] as [string, string]] : []),
    ...(killerConstraints?.maxPowerAddons !== undefined ? [[limitLabel('killer_max_power_addons'), String(killerConstraints.maxPowerAddons)] as [string, string]] : []),
  ];
  const blocks = RULE_CATEGORIES.flatMap((category) => {
    const block = rules.rules[category];
    return block ? [{ category, block }] : [];
  });
  const combos = COMBO_KINDS.flatMap((kind) => rules[kind].map((combo) => ({ kind, ...combo })));
  if (blocks.length + combos.length + limitRows.length === 0) {
    return <p className="text-xs text-slate-400">{t('studio.noOwnRules')}</p>;
  }
  return (
    <div className="space-y-3">
      {blocks.map(({ category, block }) => (
        <CategoryCard key={category} category={category} summary={summary(block)}>
          <AuthoredBlock category={category} block={block} />
        </CategoryCard>
      ))}
      {combos.length > 0 && (
        <RuleCard title={t('manage.section.combos')}>
          {combos.map(({ kind, perks, except }) => (
            <div key={`${kind}-${perks.join('+')}`} className="flex flex-wrap items-center gap-1.5">
              <ComboChips kind={kind} perks={perks} tone="banned" />
              <span className="text-slate-400">{comboLabel(t, kind)}</span>
              <Exceptions list={except} />
            </div>
          ))}
        </RuleCard>
      )}
      {limitRows.length > 0 && (
        <RuleCard title={t('studio.teamLimits')}>
          {limitRows.map(([label, value]) => (
            <p key={label} className="text-slate-300">
              {label}: <strong className="text-slate-100">{value}</strong>
            </p>
          ))}
        </RuleCard>
      )}
    </div>
  );
}
