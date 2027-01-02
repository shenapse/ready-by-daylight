import React from 'react';
import { Link } from '@tanstack/react-router';
import { Eye } from 'lucide-react';
import { useI18n } from '../../i18n';
import { useApp } from '../../lib/context';
import { type AutoPublishExpectation, pauseOf, pauseReason } from '../../lib/autoPublish';
import { relativeTime } from '../../lib/relativeTime';
import type { WatchBuild, WatchlistDetails } from '../../lib/types';
import { useReturnClick } from '../../lib/useReturn';
import { actorName, buildName, targetName, type WatchFixState } from '../../lib/watch';
import { Dialog } from '../Dialog';
import { Button, buttonClass, Loading, Notice } from '../ui';
import { AutoPublishOptOut } from './AutoPublish';
import { BuildComparison } from './WatchBuildDiff';
import { RelativeTime } from './WatchStatus';

const TONES: Record<WatchFixState, string> = {
  loading: 'border-slate-800 bg-[#111623]',
  synced: 'border-amber-500/40 bg-amber-950/25',
  ended: 'border-amber-500/40 bg-amber-950/25',
  outdated: 'border-amber-500/40 bg-amber-950/25',
  broken: 'border-rose-500/40 bg-rose-950/20',
  dirty_broken: 'border-rose-500/40 bg-rose-950/20',
  valid: 'border-emerald-500/40 bg-emerald-950/25',
  dirty_valid: 'border-emerald-500/40 bg-emerald-950/25',
  saved: 'border-emerald-500/40 bg-emerald-950/25',
  saved_broken: 'border-rose-500/40 bg-rose-950/20',
};

const BROKEN: ReadonlySet<WatchFixState> = new Set(['broken', 'dirty_broken', 'saved_broken']);

/** The work on the build is done, so Back must not open it again: the list takes its place. */
function BackToList({ listId }: { listId: string }): React.JSX.Element {
  const { t } = useI18n();
  const onReturn = useReturnClick();
  return (
    <Link to="/watch/$listId" params={{ listId }} search={{}} replace onClick={onReturn} className={`${buttonClass('primary')} justify-center max-sm:flex-1 max-sm:py-2`}>
      {t('watch.fix.back')}
    </Link>
  );
}

/** The main action on a watched build. The page repeats it below the cards, where the work ends. */
export function WatchUpdateButton({
  state,
  busy,
  onSave,
  publishes = false,
  listId,
}: {
  state: WatchFixState;
  busy: boolean;
  onSave: () => void;
  /** Saving also changes the public gallery. */
  publishes?: boolean;
  /** Given where nothing else leads back to the list once the build is saved. */
  listId?: string;
}): React.JSX.Element | null {
  const { t } = useI18n();
  if (state === 'saved' || state === 'saved_broken') return listId ? <BackToList listId={listId} /> : null;
  if (state === 'ended' || state === 'synced' || state === 'valid') return null;
  const isUnchanged = state === 'broken' || state === 'loading';
  return (
    // The wrapper passes its width on, so that the button fills a row on phones.
    <span className="contents max-sm:[&>button]:flex-1 max-sm:[&>button]:justify-center max-sm:[&>button]:py-2">
      <Button
        tone="primary"
        icon={Eye}
        busy={busy}
        disabled={isUnchanged}
        title={state === 'broken' ? t('watch.fix.noChanges') : undefined}
        onClick={onSave}
      >
        {t(publishes ? 'watch.auto.edit.confirm' : 'watch.fix.update')}
      </Button>
    </span>
  );
}

/** Where there is something to save. */
const SAVABLE: ReadonlySet<WatchFixState> = new Set(['broken', 'outdated', 'dirty_broken', 'dirty_valid']);

/** Says which watched build the Crafter is editing, and whether it is fixed. */
export function WatchFixBar({
  listId,
  details,
  base,
  newer,
  state,
  violationCount,
  autoPublish,
  hasPendingChange,
  optOut,
  onOptOut,
  busy,
  onSave,
  onExit,
}: {
  listId: string;
  details: WatchlistDetails | null;
  /** The revision the edits are based on. */
  base: WatchBuild | null;
  newer: WatchBuild | null;
  state: WatchFixState;
  violationCount: number;
  /** What saving does to the gallery. */
  autoPublish: AutoPublishExpectation;
  /** The gallery still shows an earlier version than the one being edited. */
  hasPendingChange: boolean;
  optOut: boolean;
  onOptOut: (optOut: boolean) => void;
  busy: boolean;
  onSave: () => void;
  onExit: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale } = useApp();
  const onReturn = useReturnClick();
  if (!details || !base) {
    return (
      <div className={`rounded-2xl border px-4 ${TONES.loading}`}>
        <Loading label={t('common.loading')} />
      </div>
    );
  }
  const target = `${targetName(t, details.target, gameLocale)} ${details.target.versionLabel ?? ''}`.trim();
  const actor = actorName(base.updatedBy) ?? t('watch.actor.deleted');
  const text: Record<WatchFixState, string> = {
    loading: t('common.loading'),
    synced: t('watch.fix.synced'),
    ended: t('watch.fix.ended', { target }),
    outdated: t('watch.fix.outdated', { revision: newer?.revision ?? '' }),
    broken: t('watch.fix.broken', { count: violationCount, target }),
    valid: t('watch.fix.alreadyValid', { target }),
    dirty_broken: t('watch.fix.stillBroken', { count: violationCount }),
    dirty_valid: t('watch.fix.nowValid', { target }),
    saved: t('watch.fix.saved', { revision: base.revision }),
    saved_broken: t('watch.fix.savedBroken', { revision: base.revision, count: violationCount }),
  };
  const canSave = SAVABLE.has(state);
  const pause = pauseOf(autoPublish);
  return (
    <section aria-label={t('watch.fix.label')} className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-3 ${TONES[state]}`}>
      <div className="min-w-0 space-y-1 text-xs text-slate-300">
        <p className="flex flex-wrap items-center gap-x-2 text-sm font-bold text-slate-100">
          <Eye className="h-4 w-4 shrink-0 text-sky-300" aria-hidden="true" />
          <span className="wrap-anywhere">{t(BROKEN.has(state) ? 'watch.fix.heading' : 'watch.fix.headingWatched', { name: buildName(base, t, gameLocale) })}</span>
          <Link to="/watch/$listId" params={{ listId }} search={{}} onClick={onReturn} className="wrap-anywhere text-xs font-semibold text-sky-300 underline">
            {details.watchlist.name}
          </Link>
        </p>
        <p role="status" className="font-semibold">
          {text[state]}
        </p>
        <p className="text-slate-400">
          {t('watch.build.updatedBy', { name: actor })} · <RelativeTime at={base.updatedAt} /> ·{' '}
          {t('watch.build.revision', { revision: base.revision })}
        </p>
        {canSave && autoPublish === 'will_update' && (
          <div className="space-y-1">
            {!optOut && (
              <p className="text-amber-200">
                {[
                  t('watch.auto.edit.willUpdate'),
                  ...(hasPendingChange ? [t('watch.auto.edit.pending')] : []),
                  ...(violationCount > 0 ? [t('watch.auto.edit.violations')] : []),
                ].join(' ')}
              </p>
            )}
            <AutoPublishOptOut label={t('watch.auto.edit.optOut')} checked={optOut} disabled={busy} onChange={onOptOut} />
          </div>
        )}
        {canSave && pause && <p className="text-slate-400">{t('watch.auto.edit.paused', { reason: pauseReason(t, pause) })}</p>}
        {/* In words as well: a disabled control has no tooltip on touch screens. */}
        <p className="text-slate-400">
          {t('watch.fix.lockedModeNote', { mode: t(`watch.build.mode.${base.build.mode}`) })}
        </p>
        <p>
          <Link to="/" search={{}} className="font-semibold text-sky-300 underline">
            {t('watch.fix.openCrafter')}
          </Link>
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2 max-sm:w-full">
        {state === 'synced' && base.externalUrl && (
          <a href={base.externalUrl} target="_blank" rel="noopener noreferrer" className={buttonClass('info')}>
            {t('watch.build.openSource')}
          </a>
        )}
        {(state === 'saved' || state === 'saved_broken' || state === 'valid') && <BackToList listId={listId} />}
        <Button onClick={onExit}>{t('watch.fix.exit')}</Button>
        <WatchUpdateButton state={state} busy={busy} onSave={onSave} publishes={autoPublish === 'will_update' && !optOut} />
      </div>
    </section>
  );
}

/** Replaces the bar when the build cannot be opened, or was deleted meanwhile. */
export function WatchFixGone(): React.JSX.Element {
  const { t } = useI18n();
  return (
    <Notice tone="error">
      <p>{t('watch.fix.gone')}</p>
      <Link to="/watch" className="font-semibold underline">
        {t('watch.back')}
      </Link>
      <Link to="/" search={{}} className="ml-3 font-semibold underline">
        {t('watch.fix.openCrafter')}
      </Link>
    </Notice>
  );
}

/** Somebody saved the build meanwhile. The person decides; nothing is merged or overwritten by itself. */
export function WatchConflictDialog({
  theirs,
  mine,
  busy,
  onKeepEditing,
  onLoadTheirs,
  onOverwrite,
}: {
  theirs: WatchBuild;
  mine: Pick<WatchBuild, 'title' | 'build'>;
  busy: boolean;
  onKeepEditing: () => void;
  onLoadTheirs: () => void;
  onOverwrite: () => void;
}): React.JSX.Element {
  const { t, locale } = useI18n();
  const { gameLocale } = useApp();
  return (
    <Dialog
      role="alertdialog"
      keepOpen
      wide
      title={t('watch.conflict.title', {
        name: actorName(theirs.updatedBy) ?? t('watch.actor.deleted'),
        time: relativeTime(theirs.updatedAt, locale),
      })}
      onClose={onKeepEditing}
      initialFocus="[data-cancel]"
      footer={
        <>
          <Button data-cancel="" disabled={busy} onClick={onKeepEditing}>
            {t('watch.conflict.keepEditing')}
          </Button>
          <Button disabled={busy} onClick={onLoadTheirs}>
            {t('watch.conflict.loadTheirs')}
          </Button>
          <Button tone="attention" busy={busy} onClick={onOverwrite}>
            {t('watch.conflict.overwrite')}
          </Button>
        </>
      }
    >
      <p>{t('watch.conflict.body')}</p>
      <BuildComparison
        theirs={theirs}
        mine={mine}
        theirsLabel={t('watch.conflict.theirs', { revision: theirs.revision })}
        mineLabel={t('watch.conflict.yours')}
      />
    </Dialog>
  );
}
