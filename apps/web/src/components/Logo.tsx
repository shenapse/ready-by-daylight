import React from 'react';
import { BRAND_COLORS, BRAND_WORDMARK } from '@rbd/sheet/brand';

/*
 * The brand: a skill-check gauge with a check mark, beside the name. The mark comes in two cuts:
 * public/favicon.svg is simplified for small sizes, such as the header, the browser tab and the
 * Build Sheet's footer; public/logo.svg is the detailed one, for the Build Sheet's header. The PNG
 * icons in public/ are made from favicon.svg. The wordmark's outlines are shared with the Build Sheet.
 */

export interface LogoProps {
  className?: string;
}

/**
 * The symbol. Decorative: what holds it carries the name. An image rather than inline SVG, so that
 * the ids of its gradients cannot collide with others on the page.
 */
export function LogoMark({ className }: LogoProps): React.JSX.Element {
  return <img src="/favicon.svg" alt="" aria-hidden="true" className={className} />;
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
