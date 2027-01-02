import React from 'react';
import type { RuledCategory } from '@rbd/core';
import { entityCategoryOf, resolveRuleEntity, RULE_CATEGORY_INFO } from '../lib/ruleCategories';
import { EntityIcon } from './EntityIcon';

/** The icon of anything that rules are about, next to its name. Maps have none. */
export function RuledIcon({
  category,
  slug,
  label,
  className,
}: {
  category: Exclude<RuledCategory, 'maps'>;
  slug: string;
  /** Its name, for the emblem that stands in for a missing image. */
  label: string;
  className: string;
}): React.JSX.Element {
  const entity = resolveRuleEntity(category, slug);
  return (
    <EntityIcon
      category={entityCategoryOf(category)}
      slug={slug}
      role={RULE_CATEGORY_INFO[category].role}
      rarity={entity && 'rarity' in entity ? entity.rarity : undefined}
      itemType={entity && 'itemType' in entity ? entity.itemType : undefined}
      label={label}
      alt=""
      className={className}
    />
  );
}

/** The icon of an entry of a picker or of a temporary ruling, which may also be a killer. Maps have none. */
export function SubjectIcon({
  category,
  slug,
  label,
  className,
}: {
  category: RuledCategory | 'killers';
  slug: string;
  label: string;
  className: string;
}): React.JSX.Element | null {
  if (category === 'maps') return null;
  if (category === 'killers') return <EntityIcon category="killer" slug={slug} label={label} alt="" className={className} />;
  return <RuledIcon category={category} slug={slug} label={label} className={className} />;
}
