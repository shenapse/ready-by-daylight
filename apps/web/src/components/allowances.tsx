import React from 'react';
import type { RarityAllowance } from '@rbd/core';
import { CircleCheck } from 'lucide-react';
import { useI18n } from '../i18n';
import { StateText } from './ui';

export const allowanceKey = ({ rarity, itemType }: RarityAllowance): string => `${rarity}|${itemType ?? ''}`;

/** Names what a rarity on a whitelist lets through. */
export function useAllowanceLabel(): (allowance: RarityAllowance) => string {
  const { t } = useI18n();
  return ({ rarity, itemType }) =>
    itemType
      ? t('studio.rarityAllowedFor', { rarity: t(`studio.rarity.${rarity}`), itemType: t(`explorer.itemType.${itemType}`) })
      : t('studio.rarityAllowed', { rarity: t(`studio.rarity.${rarity}`) });
}

/** The rarities a whitelist lets through as a whole. */
export function AllowedRarities({ list }: { list: readonly RarityAllowance[] | undefined }): React.JSX.Element | null {
  const label = useAllowanceLabel();
  if (!list?.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      {list.map((allowance) => (
        <StateText key={allowanceKey(allowance)} tone="good" icon={CircleCheck}>
          {label(allowance)}
        </StateText>
      ))}
    </div>
  );
}
