import React from 'react';
import { BRAND_COLORS, BRAND_MARK, BRAND_WORDMARK } from '@rbd/sheet/brand';

/*
 * The brand: a skill-check gauge whose needle is a check mark resting in the zone, beside the name.
 * Its colors are its own and stand outside the color policy in ui.tsx: the ring is the site's sky,
 * dimmed, and the zone is sunlight. Its geometry is shared with the Build Sheet, which draws it on
 * a canvas. public/favicon.svg holds a heavier cut of the mark for 16px.
 */

export interface LogoProps {
  className?: string;
}

/** The symbol. Decorative: what holds it carries the name. */
export function LogoMark({ className }: LogoProps): React.JSX.Element {
  const { size, ring, zone, check } = BRAND_MARK;
  return (
    <svg viewBox={`0 0 ${size} ${size}`} fill="none" aria-hidden="true" className={className}>
      <circle cx={ring.cx} cy={ring.cy} r={ring.r} stroke={BRAND_COLORS.ring} strokeWidth={ring.width} />
      <path
        d={`M${zone.from.join(' ')}A${ring.r} ${ring.r} 0 0 1 ${zone.to.join(' ')}`}
        stroke={BRAND_COLORS.zone}
        strokeWidth={zone.width}
      />
      <path
        d={`M${check.points.map((point) => point.join(' ')).join('L')}`}
        stroke={BRAND_COLORS.check}
        strokeWidth={check.width}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * "Ready by Daylight" on one line, with "by" held back in gray. The words take the text color.
 * The box is centered on the capitals, so centering it beside the mark aligns them.
 */
export function LogoWordmark({ className }: LogoProps): React.JSX.Element {
  const { box, ready, by, daylight } = BRAND_WORDMARK;
  return (
    <svg
      viewBox={`${box.x} ${box.y} ${box.width} ${box.height}`}
      fill="currentColor"
      aria-hidden="true"
      className={className}
    >
      <path d={ready} />
      <path d={by} fill={BRAND_COLORS.quiet} />
      <path d={daylight} />
    </svg>
  );
}
