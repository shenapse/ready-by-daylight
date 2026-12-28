import React, { useEffect, useMemo, useState } from 'react';
import { useI18n } from '../../i18n';
import { getWatchBuildHistory } from '../../lib/api';
import { useApp } from '../../lib/context';
import { useErrorMessage } from '../../lib/eligibility';
import type { WatchBuild, WatchHistoryEntry } from '../../lib/types';
import { actorName, buildName, describeHistory } from '../../lib/watch';
import { Dialog } from '../Dialog';
import { Badge, Button, Loading, Notice } from '../ui';
import { BuildDiffList } from './WatchBuildDiff';
import { Avatar, RelativeTime } from './WatchStatus';

/** Who changed a build, when, and which slots. */
export function WatchHistoryDialog({
  listId,
  build,
  onClose,
}: {
  listId: string;
  build: WatchBuild;
  onClose: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale } = useApp();
  const errorMessage = useErrorMessage();
  const [history, setHistory] = useState<WatchHistoryEntry[] | null>(null);
  const [failure, setFailure] = useState<unknown>(null);

  useEffect(() => {
    let cancelled = false;
    getWatchBuildHistory(listId, build.id).then(
      (loaded) => !cancelled && setHistory(loaded),
      (error: unknown) => !cancelled && setFailure(error),
    );
    return () => {
      cancelled = true;
    };
  }, [listId, build.id]);
  const items = useMemo(() => history && describeHistory(history, gameLocale), [history, gameLocale]);

  return (
    <Dialog wide title={t('watch.history.heading', { name: buildName(build, t, gameLocale) })} onClose={onClose} footer={<Button onClick={onClose}>{t('common.close')}</Button>}>
      {failure !== null && <Notice tone="error">{errorMessage(failure, t('common.loadFailed'))}</Notice>}
      {!items && failure === null && <Loading label={t('common.loading')} />}
      {items && (
        <ol className="space-y-2">
          {items.map(({ entry, changes }) => (
            <li key={entry.id} className="space-y-2 rounded-xl border border-slate-800 bg-[#0b0f19] p-3 text-xs">
              <div className="flex flex-wrap items-center gap-2 text-slate-400">
                {entry.actor?.kind === 'user' && <Avatar person={entry.actor.user} />}
                <span className="font-semibold text-slate-200">{actorName(entry.actor) ?? t('watch.actor.deleted')}</span>
                <RelativeTime at={entry.createdAt} />
                <span>{t('watch.build.revision', { revision: entry.revision })}</span>
                {entry.actor?.kind === 'token' && <Badge>{t('watch.history.api')}</Badge>}
                <Badge>{t(`watch.history.${entry.action}`)}</Badge>
              </div>
              {changes ? (
                <BuildDiffList diff={changes.build} title={changes.title} />
              ) : (
                entry.action !== 'created' && <p className="text-slate-400">{t('watch.history.trimmed')}</p>
              )}
            </li>
          ))}
        </ol>
      )}
    </Dialog>
  );
}
