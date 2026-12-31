import React from 'react';
import { getCatalog, resolveEntityName } from '@rbd/catalog';
import type { ReviewCategory } from '@rbd/core';
import type { LucideIcon } from 'lucide-react';
import { useI18n } from '../i18n';
import { sortKillerSlugs } from '../lib/entityOrder';
import { usePreviewDisplay } from '../lib/previewDisplay';
import { RULE_CATEGORY_INFO, resolveRuleEntity } from '../lib/ruleCategories';
import { EntityIcon } from './EntityIcon';
import { IconButton } from './IconButton';
import { MoreList } from './MoreList';

const TONES = {
  plain: 'border-slate-700 bg-[#141a2b] text-slate-100',
  allowed: 'border-emerald-500/40 bg-emerald-950/40 text-emerald-200',
  banned: 'border-rose-500/40 bg-rose-950/40 text-rose-200',
  out_of_pool: 'border-slate-600/60 bg-slate-800/70 text-slate-300',
} as const;
export type EntityTagTone = keyof typeof TONES;

export function entityTagName(category: ReviewCategory, slug: string, locale: string): string {
  const entity = category === 'killers' ? getCatalog().killers[slug] : category === 'maps' ? getCatalog().maps[slug] : resolveRuleEntity(category, slug);
  return entity ? resolveEntityName(entity, locale) : slug;
}

/** The icon of an entity, which its name stands next to. Maps have none. */
function TagIcon({ category, slug, name, className }: { category: Exclude<ReviewCategory, 'maps'>; slug: string; name: string; className: string }): React.JSX.Element {
  if (category === 'killers') return <EntityIcon category="killer" slug={slug} label={name} alt="" className={className} />;
  const { entityCategory, role } = RULE_CATEGORY_INFO[category];
  const entity = resolveRuleEntity(category, slug);
  return (
    <EntityIcon
      category={entityCategory}
      slug={slug}
      role={role}
      rarity={entity && 'rarity' in entity ? entity.rarity : undefined}
      itemType={entity && 'itemType' in entity ? entity.itemType : undefined}
      label={name}
      alt=""
      className={className}
    />
  );
}

export interface EntityTagProps {
  category: ReviewCategory;
  slug: string;
  locale: string;
  tone?: EntityTagTone;
  /** Says without color what happens to it; `mark` says it to screen readers. */
  icon?: LucideIcon;
  mark?: string;
  /** Keeps the name also where icons alone were chosen: in headings, and for whatever a row is about. */
  named?: boolean;
}

/** Names a killer, perk or the like on any page, with icons or names as chosen for the editor. It leads nowhere. */
export function EntityTag({ category, slug, locale, tone = 'plain', icon: Icon, mark, named = false }: EntityTagProps): React.JSX.Element {
  const { style } = usePreviewDisplay();
  const name = entityTagName(category, slug, locale);
  const sign = Icon && <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />;
  if (style === 'icons' && !named && category !== 'maps') {
    return (
      <IconButton tooltip={mark ? `${mark}: ${name}` : name} className={`inline-flex items-center gap-1 rounded-lg border p-0.5 ${TONES[tone]}`}>
        {sign}
        <TagIcon category={category} slug={slug} name={name} className="chip-icon-only" />
      </IconButton>
    );
  }
  return (
    <span className={`inline-flex max-w-full items-center gap-1.5 rounded-lg border px-1.5 py-0.5 align-middle font-semibold ${TONES[tone]}`}>
      {sign}
      {mark && <span className="sr-only">{mark}: </span>}
      {category !== 'maps' && style !== 'names' && <TagIcon category={category} slug={slug} name={name} className="chip-icon" />}
      <span className="chip-name min-w-0 wrap-anywhere">{name}</span>
    </span>
  );
}

export function KillerTags({ slugs, locale, id, named, limit = 8 }: { slugs: readonly string[]; locale: string; id?: string; named?: boolean; limit?: number }): React.JSX.Element {
  const { t } = useI18n();
  return (
    <MoreList items={sortKillerSlugs(slugs, locale)} limit={limit} keyOf={(slug) => slug} id={id} label={t('review.category.killers')}>
      {(slug) => <EntityTag category="killers" slug={slug} locale={locale} named={named} />}
    </MoreList>
  );
}

/** Entities that belong together, such as a combination, with a sign between them. */
export function EntityTags({ category, slugs, joint, locale }: { category: ReviewCategory; slugs: readonly string[]; joint: string; locale: string }): React.JSX.Element {
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {slugs.map((slug, index) => (
        <React.Fragment key={slug}>
          {index > 0 && <span className="text-slate-400">{joint}</span>}
          <EntityTag category={category} slug={slug} locale={locale} named />
        </React.Fragment>
      ))}
    </span>
  );
}
