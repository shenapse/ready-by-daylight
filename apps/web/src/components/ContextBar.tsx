import React from 'react';

/** Right below the site header, which has a second row on phones. The preview's dialog has a padding to make up for. */
export const STICKY_TOP = { page: 'top-[5.5rem] sm:top-14', embed: 'top-0', preview: '-top-4' } as const;
export type Surface = keyof typeof STICKY_TOP;

export interface ContextBarProps {
  label: string;
  /** Off where another header already stays in view. */
  sticky?: boolean;
  /** Sticks somewhere else than below the site header. It scrolls with the page on landscape phones. */
  place?: string;
  className?: string;
  ref?: React.Ref<HTMLElement>;
  children: React.ReactNode;
}

/**
 * What everything below it is about: the ruleset and the killer. It stays in view below the site
 * header, which has a second row on phones. One row, so that what follows can stick right under it.
 */
export function ContextBar({ label, sticky = true, place, className = '', ref, children }: ContextBarProps): React.JSX.Element {
  return (
    <section
      ref={ref}
      aria-label={label}
      className={`${
        place ? `sticky z-30 short:static ${place}` : sticky ? 'sticky top-[5.75rem] z-30 sm:top-[3.75rem]' : 'relative'
      } flex items-center gap-2 rounded-2xl border border-slate-800/90 bg-[#111623]/95 p-2 shadow-lg shadow-black/40 backdrop-blur-md sm:p-2.5 ${className}`}
    >
      {children}
    </section>
  );
}
