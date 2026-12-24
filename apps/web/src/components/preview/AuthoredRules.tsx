import React from 'react';
import { COMBO_KINDS, type RuleBlock, RULE_CATEGORIES, type RuleCategory, type RuledCategory, type RuleException, type ScopeRules } from '@rbd/core';
import { Ban } from 'lucide-react';
import { useI18n } from '../../i18n';
import { StateText } from '../ui';
import { usePreview } from './context';
import { ComboChips, comboLabel, EntityChip, useLimitLabel, useTargetLabel } from './parts';
import { CategoryCard, RuleCard, useBlockSummary } from './RuleCard';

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
  return (
    <>
      {block.list === 'whitelist' && (
        <div className="space-y-1.5">
          <p className="text-slate-400">{t('studio.onlyThese', { count: block.whitelist.length })}</p>
          <div className="flex flex-wrap gap-1.5">
            {block.whitelist.map((slug) => (
              <EntityChip key={slug} category={category} slug={slug} tone="allowed" />
            ))}
          </div>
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
  const summary = useBlockSummary();
  const { teamConstraints: limits } = rules;
  const limitRows: [string, number][] = [
    ...(limits?.maxPerkRepetition !== undefined ? [[limitLabel('max_perk_repetition'), limits.maxPerkRepetition] as [string, number]] : []),
    ...Object.entries(limits?.perkRepetitionOverrides ?? {}).map(([perk, value]): [string, number] => [limitLabel('perk_repetition', perk), value]),
    ...Object.entries(limits?.itemTypeCaps ?? {}).map(([type, value]): [string, number] => [limitLabel('item_type_cap', type), value]),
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
