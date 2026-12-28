import React from 'react';
import { ROLE_COLORS, SLOT_GAP_RATIOS, SLOT_SIZE_RATIOS } from '@rbd/sheet';
import type { SectionKind } from '../lib/gallery';

const kebab = (name: string): string => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

/** The styles read the Build Sheet's own numbers, so that the pages and the PNG cannot drift apart. */
const SHEET_STYLE = {
  ...Object.fromEntries(Object.entries(SLOT_SIZE_RATIOS).map(([name, ratio]) => [`--${kebab(name)}-ratio`, ratio])),
  ...Object.fromEntries(Object.entries(SLOT_GAP_RATIOS).map(([name, ratio]) => [`--gap-${kebab(name)}`, ratio])),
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
