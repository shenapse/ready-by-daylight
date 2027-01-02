import React from 'react';
import { getCatalog, resolveEntityName, resolveLocalizedText } from '@rbd/catalog';
import {
  type AnyRuleset,
  COMBO_CATEGORIES,
  COMBO_KINDS,
  type ExceptionTarget,
  RULE_CATEGORIES,
  type RuleBlock,
  type RuleCategory,
  type RuleException,
  type ScopeRules,
} from '@rbd/core';
import { Ban } from 'lucide-react';
import { useI18n } from '../i18n';
import { RULE_CATEGORY_INFO, resolveRuleEntity, sortRuleSlugs } from '../lib/ruleCategories';
import { EntityIcon } from './EntityIcon';
import { AllowedRarities } from './allowances';

export interface GroupRulesProps {
  /** What the group itself sets. */
  rules: ScopeRules;
  /** Names the killers and groups of exceptions. */
  ruleset: AnyRuleset;
  gameLocale: string;
}

/**
 * What a group adds to the general rules, as its organizer wrote it. Not a verdict: a killer of
 * the group may belong to other groups, or have rules of its own.
 */
export function GroupRules({ rules, ruleset, gameLocale }: GroupRulesProps): React.JSX.Element {
  const { t } = useI18n();
  const catalog = getCatalog();

  const nameOf = (category: RuleCategory, slug: string) => {
    const entity = resolveRuleEntity(category, slug);
    return entity ? resolveEntityName(entity, gameLocale) : slug;
  };
  const targetLabel = ({ killer, group }: ExceptionTarget) => {
    if (killer) return catalog.killers[killer] ? resolveEntityName(catalog.killers[killer], gameLocale) : killer;
    if (group) {
      const found = ruleset.groups?.find((entry) => entry.slug === group);
      return t('review.target.group', {
        group: (found && resolveLocalizedText(found.name, gameLocale)) || group,
      });
    }
    return t('review.target.everyone');
  };
  const exceptions = (list: readonly RuleException[], category?: RuleCategory) =>
    list.length > 0 && (
      <span className="text-xs text-emerald-300">
        {t('manage.combo.exceptions', {
          targets: list
            .map((exception) =>
              exception.slug && category
                ? `${nameOf(category, exception.slug)} (${targetLabel(exception)})`
                : targetLabel(exception),
            )
            .join(t('common.listSeparator')),
        })}
      </span>
    );
  const chip = (category: RuleCategory, slug: string, tone: 'banned' | 'allowed') => {
    const { entityCategory, role } = RULE_CATEGORY_INFO[category];
    const entity = resolveRuleEntity(category, slug);
    const name = nameOf(category, slug);
    return (
      <span
        className={`inline-flex items-center gap-1.5 rounded-lg border py-0.5 pl-0.5 pr-2 text-xs font-medium text-slate-100 ${
          tone === 'banned' ? 'border-rose-900/60 bg-rose-950/25' : 'border-emerald-900/60 bg-emerald-950/25'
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
          className="h-8 w-8 shrink-0"
        />
        {name}
      </span>
    );
  };

  const block = (category: RuleCategory, { list, whitelist, whitelistRarities, whitelistExceptions, blacklist, banRarities, require: required = [] }: RuleBlock) => (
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
                    {chip(category, slug, 'allowed')}
                  </React.Fragment>
                ))}
                {req.count > 1 && (
                  <span className="font-semibold text-sky-200">
                    {t(category.startsWith('survivor_') ? 'review.requirementSurvivors' : 'review.requirementSlots', { count: req.count })}
                  </span>
                )}
                {exceptions(req.except)}
              </span>
            ))}
          </div>
        </div>
      )}
      {list === 'whitelist' && (
        <div className="space-y-1.5">
          <p className="text-slate-400">{whitelistRarities ? t('studio.onlyListed') : t('studio.onlyThese', { count: whitelist.length })}</p>
          <div className="flex flex-wrap gap-1.5">
            {sortRuleSlugs(category, whitelist, gameLocale).map((slug) => (
              <React.Fragment key={slug}>{chip(category, slug, 'allowed')}</React.Fragment>
            ))}
          </div>
          <AllowedRarities list={whitelistRarities} />
          {exceptions(whitelistExceptions, category)}
        </div>
      )}
      {blacklist.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
          {blacklist.map((entry) => (
            <span key={entry.slug} className="inline-flex flex-wrap items-center gap-1.5">
              {chip(category, entry.slug, 'banned')}
              {exceptions(entry.except)}
            </span>
          ))}
        </div>
      )}
      {banRarities.map(({ rarity, except }) => (
        <p key={rarity} className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <span className="inline-flex items-center gap-1.5 font-semibold text-rose-300">
            <Ban className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {t('studio.rarityBanned', { rarity: t(`studio.rarity.${rarity}`) })}
          </span>
          {exceptions(except, category)}
        </p>
      ))}
    </>
  );

  const blocks = RULE_CATEGORIES.flatMap((category) => {
    const found = rules.rules[category];
    return found ? [{ category, found }] : [];
  });
  const combos = COMBO_KINDS.flatMap((kind) => rules[kind].map((combo) => ({ kind, ...combo })));
  const limits = rules.teamConstraints;
  const killerLimits = rules.killerConstraints;
  const limitRows: [string, string][] = [
    ...(limits?.maxSurvivors !== undefined
      ? [[t('review.limit.max_survivors'), String(limits.maxSurvivors)] as [string, string]]
      : []),
    ...(limits?.maxPerksPerSurvivor !== undefined
      ? [[t('review.limit.max_perks_per_survivor'), String(limits.maxPerksPerSurvivor)] as [string, string]]
      : []),
    ...(limits?.maxTotalPerks !== undefined
      ? [[t('review.limit.max_total_perks'), String(limits.maxTotalPerks)] as [string, string]]
      : []),
    ...(limits?.maxPerkRepetition !== undefined
      ? [[t('review.limit.max_perk_repetition', { name: '' }), String(limits.maxPerkRepetition)] as [string, string]]
      : []),
    ...Object.entries(limits?.perkRepetitionOverrides ?? {}).map(([perk, value]): [string, string] => [
      t('review.limit.perk_repetition', { name: nameOf('survivor_perks', perk) }),
      String(value),
    ]),
    ...([...new Set((limits?.perkRepetitionExceptions ?? []).map((ex) => ex.slug))]).map((perk): [string, string] => [
      t('review.limit.perk_repetition', { name: nameOf('survivor_perks', perk) }),
      (limits?.perkRepetitionExceptions ?? [])
        .filter((ex) => ex.slug === perk)
        .map((ex) => `${targetLabel(ex)}: ${ex.limit}`)
        .join(t('common.listSeparator')),
    ]),
    ...Object.entries(limits?.itemTypeCaps ?? {}).map(([type, value]): [string, string] => [
      t('review.limit.item_type_cap', { name: t(`explorer.itemType.${type}`) }),
      String(value),
    ]),
    ...(killerLimits?.maxPerks !== undefined
      ? [[t('review.limit.killer_max_perks'), String(killerLimits.maxPerks)] as [string, string]]
      : []),
    ...(killerLimits?.maxPowerAddons !== undefined
      ? [[t('review.limit.killer_max_power_addons'), String(killerLimits.maxPowerAddons)] as [string, string]]
      : []),
  ];

  if (blocks.length + combos.length + limitRows.length === 0) {
    return <p className="text-sm text-slate-400">{t('explorer.group.noRules')}</p>;
  }
  const card = 'space-y-2 rounded-xl border border-slate-800 bg-[#0b0f19] p-3 text-xs';
  const heading = 'text-xs font-bold uppercase tracking-wider text-slate-300';
  return (
    <div className="space-y-3">
      {blocks.map(({ category, found }) => (
        <section key={category} className={card}>
          <h4 className={heading}>{t(`explorer.category.${category}`)}</h4>
          {block(category, found)}
        </section>
      ))}
      {combos.length > 0 && (
        <section className={card}>
          <h4 className={heading}>{t('manage.section.combos')}</h4>
          {combos.map(({ kind, perks, except }) => (
            <div key={`${kind}-${perks.join('+')}`} className="flex flex-wrap items-center gap-1.5">
              {perks.map((perk, index) => (
                <React.Fragment key={perk}>
                  {index > 0 && <span className="font-bold text-slate-400">+</span>}
                  {chip(COMBO_CATEGORIES[kind], perk, 'banned')}
                </React.Fragment>
              ))}
              <span className="text-slate-400">{t(`explorer.rules.${kind}`)}</span>
              {exceptions(except)}
            </div>
          ))}
        </section>
      )}
      {limitRows.length > 0 && (
        <section className={card}>
          <h4 className={heading}>{t('studio.teamLimits')}</h4>
          {limitRows.map(([label, value]) => (
            <p key={label} className="text-slate-300">
              {label}: <strong className="text-slate-100">{value}</strong>
            </p>
          ))}
        </section>
      )}
    </div>
  );
}
