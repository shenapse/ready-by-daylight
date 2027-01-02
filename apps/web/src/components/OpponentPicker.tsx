import React from 'react';
import { getCatalog, resolveEntityName } from '@rbd/catalog';
import type { BuildLoadout, BuildSlotRef, BuildViolation } from '@rbd/core';
import { useI18n } from '../i18n';
import { getSlotViolations } from '../lib/buildState';
import type { EntityView } from '../lib/entityView';
import { getRuleKillerSlug, getSlotKey, KILLER_CHARACTER_SLOT } from '../lib/loadout';
import { KillerSlotFrame, SlotButton } from './LoadoutCard';

export interface OpponentPickerProps {
  build: BuildLoadout;
  violations: BuildViolation[];
  gameLocale: string;
  /** That of the Survivor cards. The opponent itself always keeps the name. */
  view: EntityView;
  onPickSlot: (slotRef: BuildSlotRef) => void;
}

/** The Killer that Survivors face, chosen in a slot like the one on the Killer's own card. */
export function OpponentPicker({ build, violations, gameLocale, view, onPickSlot }: OpponentPickerProps): React.JSX.Element {
  const { t } = useI18n();
  const slug = getRuleKillerSlug(build);
  const killer = slug ? getCatalog().killers[slug] : undefined;
  return (
    <KillerSlotFrame view={view}>
      <SlotButton
        kind="character"
        slotKey={getSlotKey(KILLER_CHARACTER_SLOT)}
        label={t('crafter.context.opponent')}
        showLabel
        emptyLabel={t('crafter.context.anyKiller')}
        content={
          slug
            ? { category: 'killer', slug, role: 'killer', name: killer ? resolveEntityName(killer, gameLocale) : slug }
            : null
        }
        violations={getSlotViolations(violations, KILLER_CHARACTER_SLOT)}
        onClick={() => onPickSlot(KILLER_CHARACTER_SLOT)}
      />
    </KillerSlotFrame>
  );
}
