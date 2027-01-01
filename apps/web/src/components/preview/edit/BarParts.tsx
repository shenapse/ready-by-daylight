import React from 'react';
import type { LucideIcon } from 'lucide-react';
import { Loader2 } from 'lucide-react';
import { buttonClass, type ButtonTone } from '../../ui';

/*
 * The bar of the draft, in a project and in the trial. It stays in view above the site's navigation, so it
 * takes one row on phones, upright (`max-sm`) or on their side (`short`); `--editor-bottom` allows for it.
 */

/** The bar where it rests in the page. */
export const BAR_BOX_CLASS = 'space-y-2.5 rounded-2xl border p-2 max-sm:space-y-1 max-sm:p-1 sm:px-4 short:space-y-1 short:p-1';

export const BAR_CLASS = `sticky bottom-[calc(4.25rem+env(safe-area-inset-bottom))] z-30 shadow-xl shadow-black/50 backdrop-blur-md lg:bottom-3 ${BAR_BOX_CLASS}`;

export const BAR_ROW_CLASS = 'flex flex-wrap items-center gap-2 max-sm:gap-1';

/** What the draft holds, beside the buttons. */
export const BAR_STATE_CLASS = 'min-w-0 flex-1 basis-10 pl-1.5 text-xs sm:basis-48 sm:pl-0 short:pl-1.5';

/** Good to know, but not worth a second row on a phone. */
export const BAR_HINT_CLASS = 'truncate text-slate-400 max-sm:hidden short:hidden';

/** Warnings and questions above the row. Many of them scroll, so that they never fill a low screen. */
export function BarNotices({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <div className="max-h-[40dvh] space-y-2.5 overflow-y-auto overscroll-contain px-1 empty:hidden sm:px-0 short:max-h-20 short:px-1">{children}</div>;
}

/** On a phone only the icon shows, unless there is a short label for it. */
export function BarButton({
  tone,
  icon: Icon,
  label,
  shortLabel,
  busy = false,
  disabled,
  ...rest
}: Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'className'> & {
  tone?: ButtonTone;
  icon: LucideIcon;
  label: string;
  shortLabel?: string;
  busy?: boolean;
}): React.JSX.Element {
  return (
    <button
      type="button"
      title={shortLabel ? undefined : label}
      {...rest}
      disabled={disabled || busy}
      className={`${buttonClass(tone)} shrink-0 justify-center whitespace-nowrap max-lg:min-h-9 short:min-h-9 ${
        shortLabel ? 'max-sm:px-2.5' : 'max-sm:w-9 max-sm:px-0 short:w-9 short:px-0'
      }`}
    >
      {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Icon className="h-3.5 w-3.5" aria-hidden="true" />}
      {shortLabel && <span className="sm:hidden">{shortLabel}</span>}
      <span className={shortLabel ? 'max-sm:hidden' : 'max-sm:sr-only short:sr-only'}>{label}</span>
    </button>
  );
}
