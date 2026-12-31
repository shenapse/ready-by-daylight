import React from 'react';
import { describeCheck, type RestrictionCheck, type RuleProvenance, type RuleStatus } from '@rbd/core';
import { useI18n } from '../i18n';

const OUTCOME_BADGE: Record<RestrictionCheck['outcome'], string> = {
  banned: 'border-rose-500/40 bg-rose-950/50 text-rose-300',
  exempt: 'border-emerald-500/40 bg-emerald-950/50 text-emerald-300',
  listed: 'border-sky-500/40 bg-sky-950/50 text-sky-300',
};

const STATUS_BADGE: Record<RuleStatus, string> = {
  banned: 'bg-rose-950/70 text-rose-300',
  out_of_pool: 'bg-slate-800 text-slate-300',
  allowed: 'bg-emerald-950/60 text-emerald-300',
};

export function StatusBadge({ status }: { status: RuleStatus }): React.JSX.Element {
  const { t } = useI18n();
  return (
    <span className={`whitespace-nowrap rounded px-2 py-0.5 font-mono text-xs font-bold uppercase ${STATUS_BADGE[status]}`}>
      {t(`review.status.${status}`)}
    </span>
  );
}

/** Why an entity is allowed or not in one matchup: every rule that covers it, with the exceptions that lift them. */
export function RuleChecks({
  status,
  provenance,
  killerName,
  groupName,
}: {
  status: RuleStatus;
  provenance: RuleProvenance | undefined;
  killerName: (slug: string) => string;
  groupName: (slug: string) => string;
}): React.JSX.Element {
  const { t } = useI18n();
  const checks = provenance?.checks ?? [];
  const checkText = (check: RestrictionCheck) => {
    const where = check.layer === 'hotfix' ? t('manage.hotfix') : describeCheck(check);
    const rarity = check.rarity ? ` [${check.rarity}]` : '';
    if (check.outcome !== 'exempt' || !check.exception) return `${where}${rarity}`;
    const { killer, group } = check.exception;
    const target = killer
      ? killerName(killer)
      : group
        ? t('review.target.group', { group: groupName(group) })
        : t('review.target.everyone');
    return `${where}${rarity} — ${t('manage.exceptionFor', { target })}`;
  };

  if (status === 'out_of_pool') {
    return <span className="text-slate-400">{provenance?.reason ?? t('review.cause.out_of_pool')}</span>;
  }
  if (checks.length === 0) return <span className="text-slate-400">{t('manage.noRestrictions')}</span>;
  return (
    <ul className="space-y-1">
      {checks.map((check, index) => (
        <li key={index} className="flex flex-wrap items-center gap-1.5">
          <span className={`rounded border px-1.5 py-0.5 font-mono text-xs ${OUTCOME_BADGE[check.outcome]}`}>
            {t(`manage.outcome.${check.outcome}`)}
          </span>
          <span className="wrap-anywhere font-mono text-xs text-slate-300">{checkText(check)}</span>
          {check.reason && check.kind !== 'pool' && <span className="text-xs text-slate-400">— {check.reason}</span>}
          {check.kind === 'hotfix' && check.outcome === 'banned' && <span className="text-xs text-fuchsia-300">{t('manage.hotfixFixed')}</span>}
        </li>
      ))}
      {provenance?.normalStatus && (
        <li className="flex flex-wrap items-center gap-1.5 border-l-2 border-slate-700 pl-2 text-xs text-slate-400">
          {t('hotfix.normally')} <StatusBadge status={provenance.normalStatus} />
        </li>
      )}
      {provenance?.normal && (
        <li className="space-y-1 border-l-2 border-slate-700 pl-2">
          <p className="flex flex-wrap items-center gap-1.5 text-xs text-slate-400">
            {t('hotfix.normally')} <StatusBadge status={provenance.normal.status} />
          </p>
          <RuleChecks status={provenance.normal.status} provenance={provenance.normal} killerName={killerName} groupName={groupName} />
        </li>
      )}
    </ul>
  );
}
