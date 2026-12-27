import React from 'react';
import { getCatalog, resolveEntityName, type ItemType } from '@rbd/catalog';
import type {
  EffectiveKillerConstraints,
  EffectiveRequirement,
  EffectiveTeamConstraints,
  RuleCategory,
} from '@rbd/core';
import { Ban, CheckCircle2 } from 'lucide-react';
import { useI18n } from '../i18n';
import { ITEM_TYPE_ICON_SLUGS } from '../lib/entityOrder';
import { RULE_CATEGORY_INFO, resolveRuleEntity } from '../lib/ruleCategories';
import { EntityIcon } from './EntityIcon';

const TEAM_SIZE = 4;

interface Cap {
  key: string;
  label: string;
  limit: number;
  icon?: React.ReactNode;
  /** The icon alone says what the cap is about, so the name is only for screen readers. */
  iconOnly?: boolean;
}

function CapList({ title, caps }: { title: string; caps: Cap[] }): React.JSX.Element | null {
  const { t } = useI18n();
  if (caps.length === 0) return null;
  return (
    <div className="min-w-0">
      <h3 className="mb-1.5 text-xs font-bold text-slate-400">{title}</h3>
      <ul className="flex flex-wrap gap-1.5">
        {caps.map(({ key, label, limit, icon, iconOnly }) => (
          <li
            key={key}
            title={iconOnly ? label : undefined}
            className={`inline-flex max-w-full items-center gap-2 rounded-lg border px-2.5 py-1 text-sm ${
              limit === 0 ? 'border-rose-900/60 bg-rose-950/30' : 'border-slate-700 bg-slate-800/60'
            }`}
          >
            {icon}
            <span className={iconOnly ? 'sr-only' : 'min-w-0 break-words text-slate-200'}>{label}</span>
            {limit === 0 ? (
              <strong className="inline-flex items-center gap-1 text-rose-300">
                <Ban className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                {t('explorer.constraints.notAllowed')}
              </strong>
            ) : (
              <strong className="whitespace-nowrap text-white">
                {t('explorer.constraints.max', { count: limit })}
              </strong>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function StatMetric({
  title,
  value,
  max,
  noLimit = false,
}: {
  title: string;
  value: number;
  max: number;
  noLimit?: boolean;
}): React.JSX.Element {
  const { t } = useI18n();
  return (
    <div>
      <h3 className="mb-1.5 text-xs font-bold text-slate-400">{title}</h3>
      <p className="flex flex-wrap items-baseline gap-x-2 text-slate-100">
        <span className="font-mono text-lg font-bold">
          {value} / {max}
        </span>
        {value === 0 ? (
          <span className="text-xs font-semibold text-rose-300">{t('explorer.constraints.notAllowed')}</span>
        ) : (
          noLimit && <span className="text-xs text-slate-400">{t('explorer.constraints.noLimit')}</span>
        )}
      </p>
    </div>
  );
}

function RequiredList({
  category,
  requirements,
  gameLocale,
}: {
  category: RuleCategory;
  requirements: readonly EffectiveRequirement[];
  gameLocale: string;
}): React.JSX.Element | null {
  const { t } = useI18n();
  if (requirements.length === 0) return null;
  const { entityCategory, role } = RULE_CATEGORY_INFO[category];
  const isSurvivor = category.startsWith('survivor_');

  return (
    <div className="min-w-0 basis-full">
      <h3 className="mb-1.5 flex items-center gap-1.5 text-xs font-bold text-sky-300">
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        {t('explorer.constraints.required')}
      </h3>
      <ul className="flex flex-wrap gap-2">
        {requirements.map(({ slugs, count }) => (
          <li
            key={slugs.join('|')}
            className="inline-flex max-w-full flex-wrap items-center gap-2 rounded-lg border border-sky-500/40 bg-sky-950/25 px-2.5 py-1 text-sm"
          >
            {slugs.map((slug, index) => {
              const entity = resolveRuleEntity(category, slug);
              const name = entity ? resolveEntityName(entity, gameLocale) : slug;
              return (
                <React.Fragment key={slug}>
                  {index > 0 && <span className="font-bold text-slate-400">/</span>}
                  <span className="inline-flex min-w-0 items-center gap-1.5">
                    <EntityIcon
                      category={entityCategory}
                      slug={slug}
                      rarity={entity && 'rarity' in entity ? entity.rarity : undefined}
                      role={role}
                      itemType={entity && 'itemType' in entity ? entity.itemType : undefined}
                      label={name}
                      alt=""
                      className="h-10 w-10 shrink-0"
                    />
                    <span className="min-w-0 break-words font-medium text-slate-100">{name}</span>
                  </span>
                </React.Fragment>
              );
            })}
            <strong className="whitespace-nowrap rounded bg-sky-500/20 px-1.5 py-0.5 text-xs font-bold text-sky-200">
              {isSurvivor
                ? t('explorer.constraints.requiredSurvivors', { count })
                : count > 1
                  ? t('explorer.constraints.requiredSlots', { count })
                  : t('explorer.constraints.requiredBadge')}
            </strong>
          </li>
        ))}
      </ul>
    </div>
  );
}

export interface CategoryConstraintsProps {
  constraints: EffectiveTeamConstraints;
  killerConstraints?: EffectiveKillerConstraints;
  requirements?: readonly EffectiveRequirement[];
  category: RuleCategory;
  gameLocale: string;
}

/** Limits on how often something may be brought and required equipment, shown with the category that they govern. */
export function CategoryConstraints({
  constraints,
  killerConstraints,
  requirements = [],
  category,
  gameLocale,
}: CategoryConstraintsProps): React.JSX.Element | null {
  const { t } = useI18n();
  const caps = (limits: Partial<Record<string, number>>, label: (key: string) => string): Cap[] =>
    Object.entries(limits).flatMap(([key, limit]) =>
      limit === undefined ? [] : [{ key, label: label(key), limit }],
    );

  const parts: React.ReactNode[] = [];
  if (requirements.length > 0) {
    parts.push(
      <RequiredList
        key="required"
        category={category}
        requirements={requirements}
        gameLocale={gameLocale}
      />,
    );
  }

  if (category === 'survivor_perks') {
    const {
      maxSurvivors = TEAM_SIZE,
      maxPerksPerSurvivor = 4,
      maxTotalPerks = 16,
      maxPerkRepetition,
      perkRepetitionOverrides,
    } = constraints;
    const { perks } = getCatalog();
    const perkName = (slug: string) =>
      perks[slug] ? resolveEntityName(perks[slug], gameLocale) : slug;
    if (maxSurvivors < TEAM_SIZE) {
      parts.push(
        <StatMetric
          key="maxSurvivors"
          title={t('explorer.constraints.maxSurvivors')}
          value={maxSurvivors}
          max={TEAM_SIZE}
        />,
      );
    }
    if (maxPerksPerSurvivor < 4) {
      parts.push(
        <StatMetric
          key="maxPerksPerSurvivor"
          title={t('explorer.constraints.maxPerksPerSurvivor')}
          value={maxPerksPerSurvivor}
          max={4}
        />,
      );
    }
    if (maxTotalPerks < 16) {
      parts.push(
        <StatMetric
          key="maxTotalPerks"
          title={t('explorer.constraints.maxTotalPerks')}
          value={maxTotalPerks}
          max={16}
        />,
      );
    }
    parts.push(
      <StatMetric
        key="maxRepetition"
        title={t('explorer.constraints.maxRepetition')}
        value={maxPerkRepetition}
        max={TEAM_SIZE}
        noLimit={maxPerkRepetition >= TEAM_SIZE}
      />,
      <CapList
        key="overrides"
        title={t('explorer.constraints.repetitionOverrides')}
        caps={caps(perkRepetitionOverrides, perkName).map((cap) => ({
          ...cap,
          icon: (
            <EntityIcon
              category="perk"
              slug={cap.key}
              role="survivor"
              label={cap.label}
              alt=""
              className="h-14 w-14 shrink-0"
            />
          ),
        }))}
      />,
    );
  } else if (category === 'killer_perks' && killerConstraints && killerConstraints.maxPerks < 4) {
    parts.push(
      <StatMetric
        key="killerMaxPerks"
        title={t('explorer.constraints.killerMaxPerks')}
        value={killerConstraints.maxPerks}
        max={4}
      />,
    );
  } else if (category === 'killer_power_addons' && killerConstraints && killerConstraints.maxPowerAddons < 2) {
    parts.push(
      <StatMetric
        key="killerMaxAddons"
        title={t('explorer.constraints.killerMaxAddons')}
        value={killerConstraints.maxPowerAddons}
        max={2}
      />,
    );
  } else if (category === 'survivor_items' && Object.keys(constraints.itemTypeCaps).length > 0) {
    const { items } = getCatalog();
    parts.push(
      <CapList
        key="itemCaps"
        title={t('explorer.constraints.itemCaps')}
        caps={caps(constraints.itemTypeCaps, (type) => t(`explorer.itemType.${type}`)).map(
          (cap) => {
            const itemType = cap.key as ItemType;
            const slug = ITEM_TYPE_ICON_SLUGS[itemType] ?? cap.key;
            return {
              ...cap,
              iconOnly: true,
              icon: (
                <EntityIcon
                  category="item"
                  slug={slug}
                  rarity={items[slug]?.rarity}
                  itemType={itemType}
                  label={cap.label}
                  alt=""
                  className="h-14 w-14 shrink-0"
                />
              ),
            };
          },
        )}
      />,
    );
  }

  if (parts.length === 0) return null;

  return (
    <div className="mb-4 flex flex-wrap gap-x-8 gap-y-4 rounded-xl border border-slate-800 bg-[#0b0f19] p-3 sm:p-4">
      {parts}
    </div>
  );
}
