import React from 'react';
import { ChevronDown, Shield, Skull } from 'lucide-react';
import { DEFAULT_GROUP_COLOR } from '../lib/killerGroups';
import { EntityIcon } from './EntityIcon';
import { FOCUS_OUTLINE, tintedTile } from './ui';

export type ContextChipSubject =
  | { kind: 'killer'; slug: string }
  | { kind: 'group'; color?: string }
  | { kind: 'general' }
  /** No killer in particular. */
  | { kind: 'none' };

export interface ContextChipProps {
  subject: ContextChipSubject;
  name: string;
  /** Read out instead of the content, because phones hide the name. */
  label: string;
  title: string;
  /** Stands before the name, such as "vs". */
  prefix?: string;
  tone?: 'plain' | 'violation';
  /** Shares the bar with a ruleset: it leaves the room to that, and phones show no name. */
  constrained?: boolean;
  onClick: () => void;
}

function ChipIcon({ subject, name }: Pick<ContextChipProps, 'subject' | 'name'>): React.JSX.Element {
  switch (subject.kind) {
    case 'killer':
      return <EntityIcon category="killer" slug={subject.slug} role="killer" label={name} alt="" className="h-7 w-7 shrink-0 rounded-md" />;
    case 'group':
      // Phones hide the name, and a color alone does not tell which group it is.
      return (
        <span
          aria-hidden="true"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border text-sm font-bold text-slate-100"
          style={tintedTile(subject.color ?? DEFAULT_GROUP_COLOR)}
        >
          {Array.from(name.trim())[0]?.toUpperCase()}
        </span>
      );
    case 'general':
      return <Shield className="h-7 w-7 shrink-0 p-1 text-sky-300" aria-hidden="true" />;
    case 'none':
      return <Skull className="h-7 w-7 shrink-0 p-1 text-slate-500" aria-hidden="true" />;
  }
}

/** Whom the page is about, in its `ContextBar`. It opens the picker. */
export function ContextChip({
  subject,
  name,
  label,
  title,
  prefix,
  tone = 'plain',
  constrained = false,
  onClick,
}: ContextChipProps): React.JSX.Element {
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      aria-label={label}
      title={title}
      onClick={onClick}
      className={`group inline-flex min-w-0 items-center gap-2 rounded-xl border p-1 pr-2 text-sm transition ${FOCUS_OUTLINE} ${
        tone === 'violation'
          ? 'border-rose-500/85 bg-rose-950/30 ring-2 ring-rose-500/50 hover:bg-rose-950/45'
          : 'border-slate-700/90 bg-[#0b0f19] hover:border-slate-500'
      } ${constrained ? 'shrink-0 sm:max-w-60' : 'flex-1'}`}
    >
      <ChipIcon subject={subject} name={name} />
      <span
        className={`truncate font-semibold ${subject.kind === 'none' ? 'text-slate-400' : 'text-slate-100'} ${
          constrained ? 'max-sm:hidden' : ''
        }`}
      >
        {prefix && <span className="font-medium text-slate-400">{prefix} </span>}
        {name}
      </span>
      <ChevronDown
        className="ml-auto h-4 w-4 shrink-0 text-slate-400 transition-colors group-hover:text-slate-200"
        aria-hidden="true"
      />
    </button>
  );
}
