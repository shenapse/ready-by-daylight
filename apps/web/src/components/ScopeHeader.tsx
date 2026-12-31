import React from 'react';
import { ChevronDown, Shield, Users } from 'lucide-react';
import { useI18n } from '../i18n';
import { DEFAULT_GROUP_COLOR } from '../lib/killerGroups';
import { EntityIcon } from './EntityIcon';
import { FOCUS_OUTLINE, SLOT_SURFACE, tintedTile } from './ui';

export type ScopeHeaderSubject =
  | { kind: 'killer'; slug: string; name: string }
  | { kind: 'group'; name: string; color?: string; killerCount: number }
  | { kind: 'general' };

export interface ScopeHeaderProps {
  subject: ScopeHeaderSubject;
  onChoose: () => void;
  /** Status and groups. They stand outside the button, because some are buttons themselves. */
  badges?: React.ReactNode;
  /** Notes, maps or members. */
  children?: React.ReactNode;
}

/** The same for every scope, so that nothing moves when another one is chosen. */
const VISUAL = 'h-16 w-16 shrink-0 rounded-lg sm:h-[4.5rem] sm:w-[4.5rem]';
const TILE = `flex items-center justify-center border ${VISUAL}`;

function ScopeVisual({ subject }: { subject: ScopeHeaderSubject }): React.JSX.Element {
  switch (subject.kind) {
    case 'killer':
      return <EntityIcon category="killer" slug={subject.slug} role="killer" label={subject.name} alt="" className={VISUAL} />;
    case 'group':
      return (
        <span aria-hidden="true" className={`${TILE} text-slate-100`} style={tintedTile(subject.color ?? DEFAULT_GROUP_COLOR)}>
          <Users className="h-8 w-8" />
        </span>
      );
    case 'general':
      return (
        <span aria-hidden="true" className={`${TILE} border-sky-500/40 bg-sky-950/40 text-sky-300`}>
          <Shield className="h-8 w-8" />
        </span>
      );
  }
}

/** Whose rules follow, large enough to recognize at a glance. It opens the picker, like a slot of a build. */
export function ScopeHeader({ subject, onChoose, badges, children }: ScopeHeaderProps): React.JSX.Element {
  const { t } = useI18n();
  const eyebrow =
    subject.kind === 'killer'
      ? t('crafter.role.killer')
      : subject.kind === 'group'
        ? t('explorer.scope.group', { count: subject.killerCount })
        : t('explorer.scope.allKillers');
  const name = subject.kind === 'general' ? t('explorer.tab.general') : subject.name;
  return (
    <div className="space-y-4 rounded-2xl border border-slate-800 bg-[#111623] p-4 sm:p-5">
      <div className="space-y-3">
        <h2>
          <button
            type="button"
            aria-haspopup="dialog"
            title={t('explorer.scope.choose')}
            onClick={onChoose}
            className={`group flex w-full min-w-0 items-center gap-3 rounded-xl border p-2 pr-3 text-left transition sm:gap-4 sm:pr-4 ${SLOT_SURFACE} ${FOCUS_OUTLINE}`}
          >
            <ScopeVisual subject={subject} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-xs font-semibold uppercase tracking-wider text-slate-400">{eyebrow}</span>{' '}
              <span className="block truncate text-xl font-semibold text-slate-100 sm:text-2xl">{name}</span>
            </span>
            <ChevronDown
              className="h-5 w-5 shrink-0 text-slate-400 transition-colors group-hover:text-slate-200"
              aria-hidden="true"
            />
          </button>
        </h2>
        {badges && <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs">{badges}</div>}
      </div>
      {children}
    </div>
  );
}
