import React, { useId, useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Download, ExternalLink, History, Link2, MoreHorizontal, Trash2, Wrench } from 'lucide-react';
import { useI18n } from '../../i18n';
import { useApp } from '../../lib/context';
import { playerCount } from '../../lib/gallery';
import type { WatchBuild, WatchlistDetails } from '../../lib/types';
import { explainViolations, rulesOfCheck, type WatchRules } from '../../lib/useWatchRules';
import { actorName } from '../../lib/watch';
import { ActionMenu } from '../ActionMenu';
import { BuildOverview } from '../BuildOverview';
import { Badge, buttonClass } from '../ui';
import { ViolationList } from '../ViolationList';
import { BuildStateText, RelativeTime } from './WatchStatus';

export function WatchBuildCard({
  listId,
  build: watched,
  target,
  rules: loadedRules,
  canEdit,
  busy = false,
  underKiller = false,
  reasonsOpen = false,
  heading: Heading = 'h2',
  onHistory,
  onDownload,
  onDelete,
}: {
  listId: string;
  build: WatchBuild;
  target: WatchlistDetails['target'];
  rules: WatchRules | null;
  canEdit: boolean;
  /** Another action is running. */
  busy?: boolean;
  /** Headings above name the Killer and the side. Otherwise the card does. */
  underKiller?: boolean;
  /** Whether the reasons for violations are in view at first. */
  reasonsOpen?: boolean;
  heading?: React.ElementType;
  onHistory: () => void;
  onDownload: () => void;
  onDelete: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale } = useApp();
  const [isOpen, setIsOpen] = useState(reasonsOpen);
  const reasonsId = useId();
  const { build } = watched;
  const broken = watched.status === 'invalid';
  const synced = watched.externalId !== null;
  const rules = rulesOfCheck(loadedRules, target, watched.checkedVersionKey);
  const violations = useMemo(() => explainViolations(watched, rules, gameLocale), [watched, rules, gameLocale]);

  const isFix = broken && canEdit;

  return (
    // "Show more" moves the focus here.
    <article
      tabIndex={-1}
      data-players={playerCount(build)}
      className={`flex min-w-0 flex-col gap-2 rounded-xl border bg-[#0b0f19] p-2.5 ${broken ? 'border-rose-500/40' : 'border-slate-800'}`}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Heading className="wrap-anywhere min-w-0 text-sm font-bold text-slate-100">{watched.title}</Heading>
        <BuildStateText
          status={watched.status}
          count={watched.violationCount}
          reasons={violations.length > 0 ? { id: reasonsId, isOpen, onToggle: () => setIsOpen(!isOpen) } : undefined}
        />
        {synced && (
          <Badge>
            <Link2 className="h-3 w-3" aria-hidden="true" />
            {t('watch.build.synced')}
          </Badge>
        )}
      </div>

      {isOpen && violations.length > 0 && (
        <ViolationList id={reasonsId} build={build} violations={violations} rules={rules} gameLocale={gameLocale} />
      )}

      <BuildOverview title={watched.title} build={build} violations={violations} view="icons" gameLocale={gameLocale} underKiller={underKiller} />

      <div className="mt-auto flex flex-wrap items-center justify-between gap-2">
        <details className="text-xs text-slate-400 open:basis-full">
          <summary className="w-fit cursor-pointer py-1 hover:text-slate-200">{t('watch.build.details')}</summary>
          <p className="wrap-anywhere pt-1">
            {t('watch.build.updatedBy', { name: actorName(watched.updatedBy) ?? t('watch.actor.deleted') })} ·{' '}
            <RelativeTime at={watched.updatedAt} /> · {t('watch.build.revision', { revision: watched.revision })}
            {synced && (
              <>
                {' · '}
                {t('watch.build.externalId')} <span className="font-mono">{watched.externalId}</span>
              </>
            )}
          </p>
        </details>
        {/* As wide as the list of further actions needs. */}
        <div className="relative ml-auto flex min-w-56 items-center justify-end gap-2">
          {!synced ? (
            <Link to="/" search={{ watch: listId, build: watched.id }} className={buttonClass(isFix ? 'primary' : 'plain')}>
              <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
              {t(isFix ? 'watch.fix.action' : 'watch.build.open')}
            </Link>
          ) : watched.externalUrl ? (
            <a href={watched.externalUrl} target="_blank" rel="noopener noreferrer" className={buttonClass('plain')}>
              {t('watch.build.openSource')}
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          ) : (
            <span className="text-xs text-slate-400">{t('watch.build.managedByApi')}</span>
          )}
          <ActionMenu
            label={t('watch.more')}
            icon={MoreHorizontal}
            items={[
              { key: 'history', label: t('watch.history.action'), icon: History, onSelect: onHistory },
              { key: 'png', label: t('watch.build.downloadPng'), icon: Download, onSelect: onDownload },
              {
                key: 'delete',
                label: t('watch.build.delete'),
                icon: Trash2,
                danger: true,
                disabled: synced || !canEdit || busy,
                hint: synced ? t('watch.build.managedByApi') : undefined,
                onSelect: onDelete,
              },
            ]}
          />
        </div>
      </div>
    </article>
  );
}
