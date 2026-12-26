import React from 'react';

export interface ContextBarProps {
  label: string;
  /** Off where another header already stays in view. */
  sticky?: boolean;
  children: React.ReactNode;
}

/**
 * What everything below it is about: the ruleset and the killer. It stays in view below the site
 * header, which has a second row on phones. One row, so that what follows can stick right under it.
 */
export function ContextBar({ label, sticky = true, children }: ContextBarProps): React.JSX.Element {
  return (
    <section
      aria-label={label}
      className={`${
        sticky ? 'sticky top-[5.75rem] z-30 sm:top-[3.75rem]' : 'relative'
      } flex items-center gap-2 rounded-2xl border border-slate-800/90 bg-[#111623]/95 p-2 shadow-lg shadow-black/40 backdrop-blur-md sm:p-2.5`}
    >
      {children}
    </section>
  );
}
