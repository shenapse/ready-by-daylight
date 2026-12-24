import React from 'react';
import { getFormerPerkNames } from '@rbd/catalog';
import { useI18n } from '../i18n';

export interface FormerNamesProps {
  /** Perks only: nothing else is known to have been renamed. */
  slug: string;
  gameLocale: string;
  className?: string;
}

/** What a perk was called before, for players who know it by that name. Nothing if it never changed. */
export function FormerNames({ slug, gameLocale, className }: FormerNamesProps): React.JSX.Element | null {
  const { t } = useI18n();
  const names = getFormerPerkNames(slug, gameLocale);
  if (names.length === 0) return null;
  return <div className={className}>{t('common.formerName', { names: names.join(t('common.listSeparator')) })}</div>;
}
