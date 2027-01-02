import React from 'react';
import { AlertTriangle, Info, Loader2, type LucideIcon, OctagonAlert } from 'lucide-react';

/*
 * What each color means. A color never stands for two things, so a selected tab can't look like an error.
 *
 * - sky: interaction. Solid for the main action, tinted for what is selected; also focus, links and heading icons.
 * - rose: banned, invalid, failed or destructive. Never a selection or an ordinary button.
 * - emerald: allowed, valid, done, and approving a request.
 * - amber: needs attention, such as warnings, banned combinations and live hotfixes.
 * - violet: labels of temporary events and the demo. Never their controls.
 * - orange, yellow and teal: required for all, for some Survivors, and one of several. See `TIER_STYLE`.
 * - slate: everything else.
 *
 * Group colors and rarities are data, and the logo and Discord's login button are brands.
 * Checkboxes, radios and sliders take `accent-color` from styles.css.
 */

/** The selected one of bordered tabs, pills and chips. */
export const SELECTED_TAB = 'border-sky-500 bg-sky-600/30 text-sky-50';

/** The selected part of a segmented control, whose parts have no border of their own. */
export const SELECTED_SEGMENT = 'bg-sky-600/30 text-sky-100 ring-1 ring-sky-500/50';

/** A slot that holds something, and whatever else is chosen like one. */
export const SLOT_SURFACE = 'border-slate-700/80 bg-[#141a2b] hover:border-slate-500 hover:bg-[#192136]';

export const FOCUS_OUTLINE = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400';

/** Fills a bordered tile with a color that is data, faint enough for light text on it. */
export const tintedTile = (color: string): React.CSSProperties => ({
  backgroundColor: `color-mix(in srgb, ${color} 25%, transparent)`,
  borderColor: `color-mix(in srgb, ${color} 60%, transparent)`,
});

const TONES = {
  primary: 'border-sky-700 bg-sky-700 text-white hover:bg-sky-600',
  info: 'border-sky-500/50 bg-sky-950/40 text-sky-200 hover:bg-sky-900/50',
  plain: 'border-slate-700 bg-slate-800/70 text-slate-200 hover:border-slate-500',
  attention: 'border-amber-500/40 bg-amber-950/30 text-amber-200 hover:bg-amber-900/50',
  danger: 'border-rose-500/40 bg-rose-950/30 text-rose-200 hover:bg-rose-900/50',
} as const;

export type ButtonTone = keyof typeof TONES;

export const buttonClass = (tone: ButtonTone = 'plain'): string =>
  `inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 ${TONES[tone]}`;

export const inputClass =
  'w-full rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-xs text-slate-100 focus:border-sky-500 focus:outline-none disabled:opacity-50';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  tone?: ButtonTone;
  icon?: LucideIcon;
  busy?: boolean;
}

export function Button({ tone, icon: Icon, busy = false, disabled, children, ...rest }: ButtonProps): React.JSX.Element {
  return (
    <button type="button" {...rest} disabled={disabled || busy} className={buttonClass(tone)}>
      {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : Icon && <Icon className="h-3.5 w-3.5" />}
      <span>{children}</span>
    </button>
  );
}

export function Panel({
  title,
  icon: Icon,
  description,
  actions,
  children,
}: {
  title: React.ReactNode;
  icon?: LucideIcon;
  description?: string;
  actions?: React.ReactNode;
  children?: React.ReactNode;
}): React.JSX.Element {
  return (
    <section className="space-y-3 rounded-2xl border border-slate-800 bg-[#111623] p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-[1_1_14rem]">
          <h2 className="flex items-center gap-2 text-sm font-bold text-slate-100">
            {Icon && <Icon className="h-4 w-4 text-sky-300" />}
            {title}
          </h2>
          {description && <p className="mt-1 text-xs leading-relaxed text-slate-400">{description}</p>}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}

const NOTICE_TONES = {
  info: 'border-sky-500/40 bg-sky-950/25 text-sky-100',
  warning: 'border-amber-500/40 bg-amber-950/25 text-amber-100',
  error: 'border-rose-500/45 bg-rose-950/30 text-rose-100',
} as const;

export function Notice({
  tone = 'info',
  title,
  children,
}: {
  tone?: keyof typeof NOTICE_TONES;
  title?: string;
  children?: React.ReactNode;
}): React.JSX.Element {
  return (
    <div role={tone === 'info' ? 'note' : 'alert'} className={`space-y-1.5 rounded-xl border p-3 text-xs ${NOTICE_TONES[tone]}`}>
      {title && <p className="font-bold">{title}</p>}
      {children}
    </div>
  );
}

export const SEVERITY_STYLE: Record<'error' | 'warning' | 'notice', { icon: LucideIcon; text: string; border: string }> = {
  error: { icon: OctagonAlert, text: 'text-rose-300', border: 'border-rose-500/40' },
  warning: { icon: AlertTriangle, text: 'text-amber-300', border: 'border-amber-500/40' },
  notice: { icon: Info, text: 'text-sky-300', border: 'border-sky-500/35' },
};

const BADGE_TONES = {
  neutral: 'border-slate-700 bg-slate-900/60 text-slate-300',
  good: 'border-emerald-500/40 bg-emerald-950/40 text-emerald-200',
  warning: 'border-amber-500/40 bg-amber-950/40 text-amber-200',
  bad: 'border-rose-500/45 bg-rose-950/40 text-rose-200',
  info: 'border-sky-500/40 bg-sky-950/40 text-sky-200',
} as const;

export function Badge({
  tone = 'neutral',
  children,
}: {
  tone?: keyof typeof BADGE_TONES;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-semibold ${BADGE_TONES[tone]}`}>
      {children}
    </span>
  );
}

const STATE_TONES = {
  neutral: 'text-slate-300',
  good: 'text-emerald-300',
  warning: 'text-amber-300',
  bad: 'text-rose-300',
} as const;

/** How something is now. It has neither border nor background, so that it cannot be taken for a button. */
export function StateText({ tone = 'neutral', icon: Icon, children }: { tone?: keyof typeof STATE_TONES; icon: LucideIcon; children: React.ReactNode }): React.JSX.Element {
  return (
    <span className={`inline-flex items-center gap-1.5 py-1 text-xs font-semibold ${STATE_TONES[tone]}`}>
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      {children}
    </span>
  );
}

export function Loading({ label }: { label: string }): React.JSX.Element {
  return (
    <p className="flex items-center gap-2 py-6 text-xs text-slate-400">
      <Loader2 className="h-4 w-4 animate-spin" />
      {label}
    </p>
  );
}

/** A button that opens the file chooser for one `.zip` bundle. */
export function ZipButton({
  label,
  tone = 'info',
  icon: Icon,
  busy = false,
  disabled = false,
  onFile,
}: {
  label: string;
  tone?: ButtonTone;
  icon?: LucideIcon;
  busy?: boolean;
  disabled?: boolean;
  onFile: (file: File) => void;
}): React.JSX.Element {
  const { input, pick } = useZipPicker(label, onFile);
  return (
    <>
      <Button tone={tone} icon={Icon} busy={busy} disabled={disabled} onClick={pick}>
        {label}
      </Button>
      {input}
    </>
  );
}

/** Lets anything open the file dialog for a `.zip`. The `input` has to stay on the page until the file is chosen. */
export function useZipPicker(label: string, onFile: (file: File) => void): { input: React.JSX.Element; pick: () => void } {
  const inputRef = React.useRef<HTMLInputElement>(null);
  return {
    pick: () => inputRef.current?.click(),
    input: (
      <input
        ref={inputRef}
        type="file"
        accept=".zip,application/zip"
        className="hidden"
        aria-label={label}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) onFile(file);
        }}
      />
    ),
  };
}
