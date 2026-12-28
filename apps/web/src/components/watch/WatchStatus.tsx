import React, { useId } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, CircleDashed } from 'lucide-react';
import { useI18n } from '../../i18n';
import { useApp } from '../../lib/context';
import { relativeTime } from '../../lib/relativeTime';
import type { Eligibility, WatchBuildStatus, WatchlistSummary, WatchNotifyMode, WatchPerson } from '../../lib/types';
import { targetName, watchState } from '../../lib/watch';
import { EligibilityReasons } from '../DiscordEligibilityPanel';
import { Badge, Notice, StateText } from '../ui';

/** "2 hours ago", with the exact time on hover. `label` is a message with a `{{time}}` around it. */
export function RelativeTime({ at, label }: { at: number; label?: string }): React.JSX.Element {
  const { t, locale } = useI18n();
  const date = new Date(at);
  const time = relativeTime(at, locale);
  return (
    <time dateTime={date.toISOString()} title={date.toLocaleString(locale)}>
      {label ? t(label, { time }) : time}
    </time>
  );
}

/** The one badge that says how a watchlist is. */
export function WatchStateBadge({ list }: { list: Parameters<typeof watchState>[0] }): React.JSX.Element {
  const { t } = useI18n();
  switch (watchState(list)) {
    case 'broken':
      return (
        <Badge tone="bad">
          <AlertTriangle className="h-3 w-3" aria-hidden="true" />
          {t('watch.status.broken', { count: list.invalidBuilds })}
        </Badge>
      );
    case 'valid':
      return (
        <Badge tone="good">
          <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
          {t('watch.status.allValid')}
        </Badge>
      );
    case 'ended':
      return <Badge tone="warning">{t('watch.status.ended')}</Badge>;
    case 'unchecked':
      return <Badge>{t('watch.status.unchecked')}</Badge>;
    case 'pings_only':
      return <Badge>{t('watch.status.pingsOnly')}</Badge>;
    case 'empty':
      return <Badge>{t('watch.status.noBuilds')}</Badge>;
  }
}

export function BuildStateText({
  status,
  count,
  reasons,
}: {
  status: WatchBuildStatus;
  count: number;
  /** With them, the number of violations is a button that shows or hides the list with this `id`. */
  reasons?: { id: string; isOpen: boolean; onToggle: () => void };
}): React.JSX.Element {
  const { t } = useI18n();
  if (status === 'invalid' && reasons) {
    return (
      <button
        type="button"
        aria-expanded={reasons.isOpen}
        aria-controls={reasons.id}
        onClick={reasons.onToggle}
        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/70 px-2 py-1 text-xs font-semibold text-rose-300 transition hover:border-slate-500"
      >
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        {t('watch.build.violations', { count })}
        <ChevronDown className={`h-3.5 w-3.5 shrink-0 transition ${reasons.isOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>
    );
  }
  if (status === 'invalid') {
    return (
      <StateText tone="bad" icon={AlertTriangle}>
        {t('watch.build.violations', { count })}
      </StateText>
    );
  }
  return status === 'valid' ? (
    <StateText tone="good" icon={CheckCircle2}>
      {t('watch.build.valid')}
    </StateText>
  ) : (
    <StateText icon={CircleDashed}>{t('watch.build.unchecked')}</StateText>
  );
}

/** The name of the tracked rules, and the version the builds were checked against. */
export function TargetName({
  target,
  version,
}: {
  target: Pick<WatchlistSummary['target'], 'type' | 'name'>;
  version?: string | null;
}): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale } = useApp();
  return (
    <span className="wrap-anywhere">
      {target.type === 'ephemeral_ruleset' && <span className="text-violet-300">{t('events.temporaryPrefix')} </span>}
      {targetName(t, target, gameLocale)}
      {version && <span className="font-mono"> {version}</span>}
    </span>
  );
}

export function Avatar({ person }: { person: WatchPerson }): React.JSX.Element {
  const name = person.displayName ?? person.username;
  return person.avatarUrl ? (
    <img src={person.avatarUrl} alt="" loading="lazy" className="h-6 w-6 shrink-0 rounded-full" />
  ) : (
    <span aria-hidden="true" className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-slate-700 text-xs font-bold text-slate-200">
      {[...name][0]?.toUpperCase()}
    </span>
  );
}

export function WatchEligibilityNotice({ eligibility }: { eligibility: Eligibility }): React.JSX.Element {
  const { t } = useI18n();
  return (
    <Notice tone="warning" title={t('watch.notEligible')}>
      <EligibilityReasons eligibility={eligibility} />
    </Notice>
  );
}

const NOTIFY_MODES: readonly WatchNotifyMode[] = ['regression', 'all_changes', 'ruleset_updates'];

/** When the watchlist's webhooks hear from us. */
export function NotifyModeCards({
  value,
  disabled = false,
  onChange,
}: {
  value: WatchNotifyMode;
  disabled?: boolean;
  onChange: (mode: WatchNotifyMode) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const name = useId();
  return (
    <fieldset disabled={disabled} className="space-y-2 disabled:opacity-60">
      <legend className="text-xs font-semibold text-slate-400">{t('watch.mode.label')}</legend>
      <div className="grid gap-2 sm:grid-cols-3">
        {NOTIFY_MODES.map((mode) => (
          <label
            key={mode}
            className={`flex cursor-pointer items-start gap-2 rounded-xl border p-3 text-xs transition focus-within:ring-2 focus-within:ring-sky-500/60 ${
              mode === value ? 'border-sky-500 bg-sky-950/40' : 'border-slate-800 hover:border-slate-600'
            }`}
          >
            <input type="radio" name={name} checked={mode === value} onChange={() => onChange(mode)} className="mt-0.5" />
            <span className="min-w-0 space-y-1">
              <span className="block font-bold text-slate-100">{t(`watch.mode.${mode}`)}</span>
              {mode === 'regression' && <Badge tone="info">{t('watch.mode.recommended')}</Badge>}
              <span className="block leading-relaxed text-slate-400">{t(`watch.mode.${mode}Note`)}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
