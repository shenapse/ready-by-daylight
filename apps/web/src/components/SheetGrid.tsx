import React from 'react';
import { ROLE_COLORS, SLOT_GAP_RATIOS, SLOT_SIZE_RATIOS } from '@rbd/sheet';
import type { SectionKind } from '../lib/gallery';

const gaps = SLOT_GAP_RATIOS;

/** The styles read the Build Sheet's own numbers, so that the pages and the PNG cannot drift apart. */
const SHEET_STYLE = {
  '--item-ratio': SLOT_SIZE_RATIOS.item,
  '--addon-ratio': SLOT_SIZE_RATIOS.addon,
  '--offering-ratio': SLOT_SIZE_RATIOS.offering,
  '--killer-gap-perk': gaps.killer.perk,
  '--killer-gap-before-divider': gaps.killer.beforeDivider,
  '--killer-gap-after-divider': gaps.killer.afterDivider,
  '--killer-gap-addon': gaps.killer.addon,
  '--killer-gap-offering': gaps.killer.offering,
  '--survivor-gap-perk': gaps.survivor.perk,
  '--survivor-gap-before-divider': gaps.survivor.beforeDivider,
  '--survivor-gap-after-divider': gaps.survivor.afterDivider,
  '--survivor-gap-item': gaps.survivor.item,
  '--survivor-gap-addon': gaps.survivor.addon,
  '--survivor-gap-offering': gaps.survivor.offering,
  '--killer-color': ROLE_COLORS.killer.solid,
  '--survivor-color': ROLE_COLORS.survivor.solid,
} as React.CSSProperties;

/** Cards with a `BuildOverview`, in one column or two. It gives the overviews in it their sizes and colors. */
export function SheetGrid({
  kind,
  className = '',
  children,
}: {
  /** `alone` for builds that are the only one for their Killer. */
  kind: SectionKind | 'alone';
  className?: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className={`gallery-sheets gallery-sheets-${kind} ${className}`} style={SHEET_STYLE}>
      {children}
    </div>
  );
}
