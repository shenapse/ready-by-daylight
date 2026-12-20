import React from 'react';
import { getCatalog, resolveEntityName, type ItemType } from '@rbd/catalog';
import type { EffectiveTeamConstraints, RuleCategory } from '@rbd/core';
import { Ban } from 'lucide-react';
import { useI18n } from '../i18n';
import { ITEM_TYPE_ICON_SLUGS } from '../lib/entityOrder';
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

export interface CategoryConstraintsProps {
  constraints: EffectiveTeamConstraints;
  category: RuleCategory;
  gameLocale: string;
}

/** Limits on how often something may be brought, shown with the category that they restrict. */
export function CategoryConstraints({
  constraints,
  category,
  gameLocale,
}: CategoryConstraintsProps): React.JSX.Element | null {
  const { t } = useI18n();
  const caps = (limits: Partial<Record<string, number>>, label: (key: string) => string): Cap[] =>
    Object.entries(limits).flatMap(([key, limit]) =>
      limit === undefined ? [] : [{ key, label: label(key), limit }],
    );

  let content: React.ReactNode;
  if (category === 'survivor_perks') {
    const { maxPerkRepetition, perkRepetitionOverrides } = constraints;
    const { perks } = getCatalog();
    const tagName = (tag: string) => t(`explorer.perkTag.${tag}`);
    const perkName = (slug: string) =>
      perks[slug] ? resolveEntityName(perks[slug], gameLocale) : slug;
    content = (
      <>
        <div>
          <h3 className="mb-1.5 text-xs font-bold text-slate-400">
            {t('explorer.constraints.maxRepetition')}
          </h3>
          <p className="flex flex-wrap items-baseline gap-x-2 text-slate-100">
            <span className="font-mono text-lg font-bold">
              {maxPerkRepetition} / {TEAM_SIZE}
            </span>
            {maxPerkRepetition >= TEAM_SIZE && (
              <span className="text-xs text-slate-400">{t('explorer.constraints.noLimit')}</span>
            )}
          </p>
        </div>
        <CapList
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
        />
        <CapList
          title={t('explorer.constraints.teamTagCaps')}
          caps={caps(constraints.teamPerkTagCaps, tagName)}
        />
        <CapList
          title={t('explorer.constraints.individualTagCaps')}
          caps={caps(constraints.individualPerkTagCaps, tagName)}
        />
      </>
    );
  } else if (category === 'survivor_items' && Object.keys(constraints.itemTypeCaps).length > 0) {
    const { items } = getCatalog();
    content = (
      <CapList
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
      />
    );
  } else {
    return null;
  }

  return (
    <div className="mb-4 flex flex-wrap gap-x-8 gap-y-4 rounded-xl border border-slate-800 bg-[#0b0f19] p-3 sm:p-4">
      {content}
    </div>
  );
}
