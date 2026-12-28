import React, { useCallback, useEffect, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { BellRing, Building2, Plus, RefreshCw, UserRound, Wrench } from 'lucide-react';
import { LoginPrompt } from '../components/LoginPrompt';
import { Badge, Button, Loading, Notice, Panel } from '../components/ui';
import { WatchCreateDialog } from '../components/watch/WatchCreateDialog';
import { RelativeTime, TargetName, WatchEligibilityNotice, WatchStateBadge } from '../components/watch/WatchStatus';
import { useI18n } from '../i18n';
import { listWatchlists } from '../lib/api';
import { useApp } from '../lib/context';
import { useErrorMessage } from '../lib/eligibility';
import type { WatchlistListResponse, WatchlistSummary } from '../lib/types';
import { manageableOrgs, sortWatchlists, unmetForWatch, watchState } from '../lib/watch';

const STEPS = [
  { id: 'save', icon: Wrench },
  { id: 'check', icon: RefreshCw },
  { id: 'notify', icon: BellRing },
] as const;

/** Every watchlist the person can open: their own, those shared with them, and their organizations'. */
export function WatchPage(): React.JSX.Element {
  const { t } = useI18n();
  const { auth } = useApp();
  if (auth.loading) return <Loading label={t('common.loading')} />;
  if (auth.authenticated) return <Overview />;
  return (
    <Panel title={t('watch.heading')} icon={BellRing} description={t('watch.description')}>
      <ol className="grid gap-2 sm:grid-cols-3">
        {STEPS.map(({ id, icon: Icon }) => (
          <li key={id} className="space-y-1 rounded-xl border border-slate-800 bg-[#0b0f19] p-3 text-xs">
            <Icon className="h-4 w-4 text-sky-300" aria-hidden="true" />
            <p className="font-bold text-slate-100">{t(`watch.step.${id}`)}</p>
            <p className="leading-relaxed text-slate-400">{t(`watch.step.${id}Note`)}</p>
          </li>
        ))}
      </ol>
      <LoginPrompt message={t('watch.loginFirst')} />
      <p className="text-xs text-slate-400">
        {t('watch.noLoginNeeded')}{' '}
        <Link to="/" search={{}} className="font-semibold text-sky-300 underline">
          {t('watch.backToCrafter')}
        </Link>
      </p>
    </Panel>
  );
}

function Overview(): React.JSX.Element {
  const { t } = useI18n();
  const { auth, showToast } = useApp();
  const errorMessage = useErrorMessage();
  const [data, setData] = useState<WatchlistListResponse | null>(null);
  const [failed, setFailed] = useState(false);
  /** The owner to start a new watchlist with: '' is the person. */
  const [creatingFor, setCreatingFor] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      setData(await listWatchlists());
    } catch (err) {
      setFailed(true);
      showToast(errorMessage(err, t('watch.loadFailed')), 'error');
    }
  }, [showToast, errorMessage, t]);
  useEffect(() => {
    void load();
  }, [load]);

  // With the lists that others share, also those of organizations that the person does not belong to.
  const personal = data?.watchlists.filter(({ kind, isGuest }) => kind === 'personal' || isGuest) ?? [];
  const owned = personal.filter(({ role }) => role === 'owner').length;
  const unmet = unmetForWatch(auth, 'manage');
  const atLimit = data !== null && owned >= data.limits.personal.watchlists;
  // At the personal limit, a new list can still belong to an organization.
  const newOwner = atLimit ? manageableOrgs(auth.memberships)[0]?.orgSlug : '';
  const refresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };
  return (
    <div className="space-y-5">
      <Panel
        title={t('watch.heading')}
        icon={BellRing}
        description={t('watch.description')}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button icon={RefreshCw} busy={refreshing} onClick={() => void refresh()}>
              {t('common.refresh')}
            </Button>
            <Button
              tone="primary"
              icon={Plus}
              disabled={newOwner === undefined}
              title={newOwner === undefined ? t('watch.limitReachedPersonal') : undefined}
              onClick={() => setCreatingFor(newOwner!)}
            >
              {t('watch.create.action')}
            </Button>
          </div>
        }
      />
      {!data && (failed ? <Notice tone="error">{t('watch.loadFailed')}</Notice> : <Loading label={t('common.loading')} />)}
      {data && (
        <>
          <Panel
            title={t('watch.yours')}
            icon={UserRound}
            description={t('watch.personalNote', { count: owned, limit: data.limits.personal.watchlists })}
          >
            {unmet && <WatchEligibilityNotice eligibility={unmet} />}
            <Watchlists lists={personal} canCreate={!atLimit && unmet === null} />
          </Panel>
          {auth.memberships.map((org) => (
            <Panel
              key={org.orgSlug}
              title={org.orgName}
              icon={Building2}
              actions={
                org.role !== 'editor' &&
                !org.suspendedAt && (
                  <Button icon={Plus} onClick={() => setCreatingFor(org.orgSlug)}>
                    {t('watch.create.action')}
                  </Button>
                )
              }
            >
              {org.suspendedAt && <Notice tone="error">{t('organizer.moderation.suspendedBody')}</Notice>}
              <Watchlists
                lists={data.watchlists.filter((list) => list.org?.slug === org.orgSlug && !list.isGuest)}
                canCreate={org.role !== 'editor' && !org.suspendedAt}
              />
            </Panel>
          ))}
        </>
      )}
      {creatingFor !== null && <WatchCreateDialog orgSlug={creatingFor} onClose={() => setCreatingFor(null)} />}
    </div>
  );
}

function Watchlists({ lists, canCreate }: { lists: WatchlistSummary[]; canCreate: boolean }): React.JSX.Element {
  const { t } = useI18n();
  if (lists.length === 0) {
    if (!canCreate) return <p className="text-xs text-slate-400">{t('watch.emptyReadOnly')}</p>;
    return (
      <p className="text-xs text-slate-400">
        {t('watch.empty')}{' '}
        <Link to="/" search={{}} className="font-semibold text-sky-300 underline">
          {t('watch.emptyCrafter')}
        </Link>
      </p>
    );
  }
  return (
    <ul className="space-y-2">
      {sortWatchlists(lists).map((list) => (
        <li key={list.id}>
          <Link
            to="/watch/$listId"
            params={{ listId: list.id }}
            search={{}}
            className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-[#0b0f19] px-4 py-3 transition hover:border-sky-500/60 ${
              watchState(list) === 'broken' ? 'border-rose-500/40' : 'border-slate-800'
            }`}
          >
            <span className="min-w-0">
              <span className="block truncate text-sm font-bold text-slate-100">{list.name}</span>
              <span className="block text-xs text-slate-400">
                {list.isGuest && list.org && `${list.org.name} · `}
                <TargetName target={list.target} version={list.target.checkedVersionLabel} /> ·{' '}
                {t('watch.buildCount', { count: list.totalBuilds })}
                {list.lastEvaluatedAt !== null && (
                  <>
                    {' '}
                    · <RelativeTime at={list.lastEvaluatedAt} label="watch.checkedAt" />
                  </>
                )}
              </span>
            </span>
            <span className="flex flex-wrap items-center gap-1.5">
              <WatchStateBadge list={list} />
              {(list.isGuest || (list.kind === 'personal' && list.role !== 'owner')) && <Badge>{t('watch.shared')}</Badge>}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
