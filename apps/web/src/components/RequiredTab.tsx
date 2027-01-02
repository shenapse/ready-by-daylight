import React from 'react';
import { AlertTriangle, ChevronsUp, type LucideIcon, Minus, Split } from 'lucide-react';
import { useI18n } from '../i18n';
import { requiredDescription, requiredLabel, type RequiredMarker, type RequiredTier } from '../lib/requiredMarkers';

/** The color of each tier. `border` is for cards with names, apart from a capsule. */
export const TIER_STYLE: Record<RequiredTier, { fill: string; border?: string; glyph?: LucideIcon }> = {
  strict: { fill: 'bg-orange-400 text-slate-950', border: 'border-orange-400/60', glyph: ChevronsUp },
  // Its glyph is the number.
  counted: { fill: 'bg-yellow-300 text-slate-950', border: 'border-yellow-300/50' },
  any_of: { fill: 'bg-teal-300 text-slate-950', border: 'border-teal-300/50', glyph: Split },
  lifted: { fill: 'border border-dashed border-slate-400/80 bg-slate-900/85 text-slate-300', glyph: Minus },
};

/**
 * Marks what is required on an icon without its name, at the top left corner of the tile. The tile has to be
 * `relative`, and its tooltip says what the mark means.
 */
export function RequiredTab({ marker: { tier, count } }: { marker: RequiredMarker }): React.JSX.Element {
  const { fill, glyph: Glyph } = TIER_STYLE[tier];
  return (
    <span
      aria-hidden="true"
      data-required={tier}
      className={`pointer-events-none absolute -left-1 -top-1 z-10 inline-flex h-4 items-center rounded-br-md rounded-tl-lg px-0.5 text-xs font-bold leading-none ${fill}`}
    >
      {Glyph ? <Glyph className="h-3 w-3" strokeWidth={3} /> : `${count}+`}
    </span>
  );
}

/** The same in words, in line with the name. */
export function RequiredPill({ marker }: { marker: RequiredMarker }): React.JSX.Element {
  const { t } = useI18n();
  return (
    <span
      title={requiredDescription(t, marker)}
      data-required={marker.tier}
      className={`inline-flex items-center whitespace-nowrap rounded px-1.5 font-bold ${TIER_STYLE[marker.tier].fill}`}
    >
      <span aria-hidden="true">{requiredLabel(t, marker)}</span>
      <span className="sr-only">{requiredDescription(t, marker)}</span>
    </span>
  );
}

export interface RequiredCapsuleProps {
  marker: RequiredMarker;
  /** How many candidates the requirement has. */
  candidates: number;
  /** How many of them are inside. */
  shown: number;
  /** Whose display size the candidates follow. */
  scale: 'rule' | 'picker';
  iconsOnly: boolean;
  /** An `li` holds the candidates in a list of its own. */
  as?: 'li' | 'div';
  title?: string;
  /** Goes on after the wording in the header. */
  header?: React.ReactNode;
  /** Stands at a corner. */
  badge?: React.ReactNode;
  children: React.ReactNode;
}

/** The candidates of one requirement, held together and side by side as far as there is room. */
export function RequiredCapsule({
  marker,
  candidates,
  shown,
  scale,
  iconsOnly,
  as: Box = 'div',
  title,
  header,
  badge,
  children,
}: RequiredCapsuleProps): React.JSX.Element {
  const { t } = useI18n();
  const isLifted = marker.tier === 'lifted';
  const List = Box === 'li' ? 'ul' : 'div';
  return (
    <Box
      title={title}
      data-required-capsule={marker.tier}
      style={{ '--n': shown } as React.CSSProperties}
      className={`relative rounded-xl border-2 p-2 ${
        isLifted ? 'border-dashed border-slate-500 bg-transparent' : 'border-teal-300/70 bg-teal-400/[0.07]'
      } ${iconsOnly ? 'inline-flex max-w-full flex-col' : `choice-capsule choice-capsule-${scale} col-span-full`}`}
    >
      <div className="mb-1.5 flex flex-wrap items-center gap-1.5 text-xs">
        <RequiredPill marker={marker} />
        <span className={isLifted ? 'text-slate-400' : 'text-teal-200/80'}>{t('required.candidates', { count: candidates })}</span>
        {header}
      </div>
      <List className={iconsOnly ? 'icon-row' : 'choice-row'}>{children}</List>
      {badge}
    </Box>
  );
}

/** The amber warning that a required entity cannot be used. */
export function RequiredConflict({ className = '' }: { className?: string }): React.JSX.Element {
  const { t } = useI18n();
  return (
    <span className={`flex items-start gap-1 text-xs font-medium text-amber-300 ${className}`}>
      <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
      {t('required.conflict')}
    </span>
  );
}

/** What a marker means, as lines of a tooltip. */
export function RequiredNote({ marker }: { marker: RequiredMarker }): React.JSX.Element {
  const { t } = useI18n();
  return (
    <>
      <span className="block text-xs text-slate-300">{requiredDescription(t, marker)}</span>
      {marker.conflict && <RequiredConflict />}
    </>
  );
}
