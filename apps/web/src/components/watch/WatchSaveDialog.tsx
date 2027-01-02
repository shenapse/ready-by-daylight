import React, { useEffect, useMemo, useRef, useState } from 'react';
import { resolveLocalizedText } from '@rbd/catalog';
import type { BuildLoadout } from '@rbd/core';
import { Users } from 'lucide-react';
import { useI18n } from '../../i18n';
import { addWatchBuilds, createWatchlist, listWatchlists } from '../../lib/api';
import { addedNote, autoPublishInto, mayPublish, pauseOf, pauseReason } from '../../lib/autoPublish';
import { useApp } from '../../lib/context';
import { useErrorMessage } from '../../lib/eligibility';
import type { BalancingSelection, WatchlistListResponse, WatchlistSummary } from '../../lib/types';
import { useAction } from '../../lib/useAction';
import {
  canonicalBuild,
  cleanTitle,
  groupByTarget,
  loadLastWatchlist,
  preferredWatchlist,
  saveLastWatchlist,
  suggestBuildTitle,
  targetName,
  targetOfSelection,
  unmetForWatch,
  WATCH_NAME_MAX,
  WATCH_TITLE_MAX,
} from '../../lib/watch';
import { Dialog } from '../Dialog';
import { LoginPrompt } from '../LoginPrompt';
import { Badge, Button, inputClass, Loading, Notice } from '../ui';
import { AutoPublishOptOut } from './AutoPublish';
import { WatchOwnerSelect } from './WatchCreateDialog';
import { TargetName, WatchEligibilityNotice } from './WatchStatus';

/** For visitors: watching is the only thing here that needs a login. */
export function WatchLoginDialog({ onClose }: { onClose: () => void }): React.JSX.Element {
  const { t } = useI18n();
  return (
    <Dialog title={t('watch.save.title')} onClose={onClose} footer={<Button onClick={onClose}>{t('common.close')}</Button>}>
      <p>{t('watch.description')}</p>
      <LoginPrompt message={t('watch.loginFirst')} />
    </Dialog>
  );
}

export interface SavedToWatchlist {
  listId: string;
  name: string;
  /** Nothing is told yet: a new watchlist has no webhook. */
  isSilent: boolean;
  /** What became of the build in the list's gallery. Null where that is no question. */
  galleryNote: string | null;
}

const NEW_LIST = 'new';

export function WatchSaveDialog({
  build,
  title: initialTitle,
  selection,
  onClose,
  onSaved,
}: {
  build: BuildLoadout;
  title: string;
  selection: BalancingSelection;
  onClose: () => void;
  onSaved: (saved: SavedToWatchlist) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const { auth, gameLocale } = useApp();
  const errorMessage = useErrorMessage();
  const { busy, run } = useAction();
  const [data, setData] = useState<WatchlistListResponse | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  const [title, setTitle] = useState(initialTitle);
  const [chosen, setChosen] = useState<string | null>(null);
  const [newName, setNewName] = useState<string | null>(null);
  const [owner, setOwner] = useState('');
  const [optOut, setOptOut] = useState(false);
  /** Created by an attempt whose build could not be added: the next attempt must not create another. */
  const created = useRef<{ id: string; name: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    listWatchlists().then(
      (loaded) => !cancelled && setData(loaded),
      (error: unknown) => !cancelled && setFailure(error),
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const suggestedTitle = suggestBuildTitle(build, t, gameLocale);
  const target = targetOfSelection(selection);
  const isEnded = selection.kind === 'event' && selection.effectiveStatus === 'archived';
  const currentName =
    selection.kind === 'public'
      ? resolveLocalizedText(selection.rulesetName, gameLocale) || selection.rulesetSlug
      : selection.kind === 'event'
        ? resolveLocalizedText(selection.eventName, gameLocale) || selection.eventId
        : '';
  const isFull = (list: WatchlistSummary) => data !== null && list.totalBuilds >= data.limits[list.kind].builds;
  const { matching, others } = useMemo(() => groupByTarget(data?.watchlists ?? [], target), [data, selection]);
  const canCreate = target !== null && !isEnded;
  const choice = chosen ?? preferredWatchlist(matching, loadLastWatchlist(), isFull) ?? (canCreate ? NEW_LIST : null);
  const list = data?.watchlists.find(({ id }) => id === choice) ?? null;
  const listName = (newName ?? currentName).slice(0, WATCH_NAME_MAX);
  const unmet =
    choice === NEW_LIST
      ? unmetForWatch(auth, 'manage', owner || null)
      : list && unmetForWatch(auth, 'edit', list.org?.slug);
  const isReady = unmet === null && (choice === NEW_LIST ? canCreate && listName.trim() !== '' : list !== null && !isFull(list));

  const autoPublish = autoPublishInto(list);
  const pause = pauseOf(autoPublish);
  const willPublish = autoPublish === 'will_update';

  const save = () =>
    void run('save', async () => {
      let destination = list && { id: list.id, name: list.name };
      if (!destination) {
        created.current ??= (
          await createWatchlist({ name: listName.trim(), ...(owner && { orgSlug: owner }), target: target! })
        ).watchlist;
        destination = created.current;
      }
      const { gallery } = await addWatchBuilds(
        destination.id,
        [{ title: cleanTitle(title) || cleanTitle(suggestedTitle), build: canonicalBuild(build) }],
        mayPublish(autoPublish, optOut),
      );
      saveLastWatchlist(destination.id);
      onSaved({ listId: destination.id, name: destination.name, isSilent: list === null, galleryNote: addedNote(t, gallery) });
    });

  const row = (id: string, disabled: boolean, content: React.ReactNode, below?: React.ReactNode) => (
    <div
      key={id}
      className={`rounded-xl border text-xs transition focus-within:ring-2 focus-within:ring-sky-500/60 ${
        choice === id ? 'border-sky-500 bg-sky-950/40' : 'border-slate-800'
      } ${disabled ? 'opacity-60' : 'hover:border-slate-600'}`}
    >
      <label className={`flex items-start gap-2 p-3 ${disabled ? 'cursor-not-allowed' : 'cursor-pointer'}`}>
        <input type="radio" name="watchlist" checked={choice === id} disabled={disabled || busy !== null} onChange={() => setChosen(id)} className="mt-0.5" />
        <span className="min-w-0 flex-1 space-y-0.5">{content}</span>
      </label>
      {below}
    </div>
  );
  const listRow = (item: WatchlistSummary) =>
    row(
      item.id,
      isFull(item),
      <>
        <span className="flex flex-wrap items-center justify-between gap-2">
          <span className="wrap-anywhere font-bold text-slate-100">{item.name}</span>
          {autoPublishInto(item) === 'will_update' && <Badge tone="warning">{t('watch.auto.badge')}</Badge>}
          {item.org ? (
            <Badge>{item.org.name}</Badge>
          ) : (
            item.role !== 'owner' && (
              <Badge>
                <Users className="h-3 w-3" aria-hidden="true" />
                {t('watch.shared')}
              </Badge>
            )
          )}
        </span>
        <span className="block text-slate-400">
          <TargetName target={item.target} /> · {item.totalBuilds}/{data!.limits[item.kind].builds}
        </span>
        {isFull(item) && <span className="block text-amber-200">{t('watch.limitReached')}</span>}
      </>,
    );
  const heading = (text: string) => <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">{text}</h3>;

  return (
    <Dialog
      title={t('watch.save.title')}
      onClose={onClose}
      keepOpen
      initialFocus="input"
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button tone="primary" busy={busy !== null} disabled={!data || !isReady} onClick={save}>
            {t(willPublish && !optOut ? 'watch.auto.save.confirm' : 'watch.save.confirm')}
          </Button>
        </>
      }
    >
      <label className="block text-xs font-semibold text-slate-400">
        {t('watch.build.title')}
        <input value={title} maxLength={WATCH_TITLE_MAX} placeholder={suggestedTitle} onChange={(e) => setTitle(e.target.value)} className={`mt-1 ${inputClass}`} />
      </label>
      {failure !== null && <Notice tone="error">{errorMessage(failure, t('watch.loadFailed'))}</Notice>}
      {!data && failure === null && <Loading label={t('common.loading')} />}
      {data && (
        <div role="radiogroup" aria-label={t('watch.save.list')} className="space-y-2">
          {data.watchlists.length > 0 && (
            <div className="max-h-56 space-y-2 overflow-y-auto p-0.5">
              {matching.length > 0 && heading(t('watch.save.matching'))}
              {matching.map(listRow)}
              {others.length > 0 && heading(t(matching.length > 0 ? 'watch.save.other' : 'watch.save.list'))}
              {others.map(listRow)}
            </div>
          )}
          {row(
            NEW_LIST,
            !canCreate,
            <span className="block font-bold text-slate-100">＋ {t('watch.create.action')}</span>,
            choice === NEW_LIST && canCreate && (
              <div className="space-y-3 px-3 pb-3">
                <label className="block text-xs font-semibold text-slate-400">
                  {t('watch.create.name')}
                  <input
                    value={listName}
                    maxLength={WATCH_NAME_MAX}
                    disabled={created.current !== null}
                    onChange={(e) => setNewName(e.target.value)}
                    className={`mt-1 ${inputClass}`}
                  />
                </label>
                {created.current === null && <WatchOwnerSelect value={owner} onChange={setOwner} />}
                <p className="text-xs text-slate-400">{t('watch.save.newTarget', { target: currentName })}</p>
              </div>
            ),
          )}
        </div>
      )}
      {!canCreate && <Notice>{t(isEnded ? 'watch.save.endedTarget' : 'watch.save.needsTarget')}</Notice>}
      {list && others.includes(list) && currentName && (
        <Notice tone="warning">{t('watch.save.mismatch', { target: targetName(t, list.target, gameLocale), current: currentName })}</Notice>
      )}
      {willPublish && (
        <>
          {!optOut && (
            <Notice tone="warning">
              {t('watch.auto.save.willPublish')}
              {list!.gallery!.showPlayerNames && t('watch.auto.withNames')}
            </Notice>
          )}
          <AutoPublishOptOut label={t('watch.auto.optOut')} checked={optOut} disabled={busy !== null} onChange={setOptOut} />
        </>
      )}
      {pause && <p className="text-xs text-slate-400">{t('watch.auto.add.paused', { reason: pauseReason(t, pause) })}</p>}
      {unmet && <WatchEligibilityNotice eligibility={unmet} />}
    </Dialog>
  );
}
