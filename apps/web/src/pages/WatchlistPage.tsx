import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { ArrowLeft, BellRing, KeyRound, LayoutGrid, LayoutList, LogOut, MoreHorizontal, Pencil, Plus, RefreshCw, Trash2, Users } from 'lucide-react';
import { ActionMenu, type ActionMenuItem } from '../components/ActionMenu';
import { useConfirm } from '../components/ConfirmDialog';
import { Dialog } from '../components/Dialog';
import { useDiscordRedirectNotice } from '../components/DiscordEligibilityPanel';
import { LoginPrompt } from '../components/LoginPrompt';
import { Badge, Button, buttonClass, inputClass, Loading, Notice, Panel, SELECTED_TAB } from '../components/ui';
import { WatchApiTab } from '../components/watch/WatchApiTab';
import { WatchBuildsTab } from '../components/watch/WatchBuildsTab';
import { WatchGalleryTab } from '../components/watch/WatchGalleryTab';
import { WatchNotificationsTab } from '../components/watch/WatchNotificationsTab';
import { RelativeTime, TargetName, WatchEligibilityNotice, WatchStateBadge } from '../components/watch/WatchStatus';
import { WatchTeamTab } from '../components/watch/WatchTeamTab';
import { useI18n } from '../i18n';
import {
  ApiClientError,
  deleteWatchlist,
  evaluateWatchlist,
  getWatchlist,
  removeWatchMember,
  resumeWatchWebhook,
  updateWatchlist,
} from '../lib/api';
import { useApp } from '../lib/context';
import { useErrorMessage } from '../lib/eligibility';
import { pendingChanges } from '../lib/gallery';
import type { WatchlistDetails } from '../lib/types';
import { useAction } from '../lib/useAction';
import { useReturnClick, useReturnTo } from '../lib/useReturn';
import { isWebhookPaused, parseTargetPath, saveLastWatchlist, unmetForWatch, WATCH_NAME_MAX, watchState } from '../lib/watch';

const TABS = [
  { id: 'builds', icon: LayoutList },
  { id: 'gallery', icon: LayoutGrid },
  { id: 'team', icon: Users },
  { id: 'notifications', icon: BellRing },
  { id: 'api', icon: KeyRound },
] as const;
type WatchTab = (typeof TABS)[number]['id'];
/** How an organization is notified and which services sync its list is not shown to its guests. */
const GUEST_TABS: readonly WatchTab[] = ['builds', 'gallery', 'team'];

export interface WatchlistSearch {
  tab?: WatchTab;
  filter?: 'violations';
}

/** The tab is in the address, because notifications and other pages link to one. */
export const parseWatchlistSearch = (search: Record<string, unknown>): WatchlistSearch => ({
  tab: TABS.find(({ id }) => id === search.tab)?.id,
  filter: search.filter === 'violations' ? 'violations' : undefined,
});

export function WatchlistPage(): React.JSX.Element {
  const { t } = useI18n();
  useDiscordRedirectNotice();
  const { listId } = useParams({ strict: false });
  const { auth } = useApp();
  if (auth.loading) return <Loading label={t('common.loading')} />;
  if (!auth.authenticated) {
    return (
      <Panel title={t('watch.heading')} icon={BellRing}>
        <LoginPrompt message={t('watch.loginFirst')} />
      </Panel>
    );
  }
  return <WatchlistView key={listId} listId={listId ?? ''} />;
}

function WatchlistView({ listId }: { listId: string }): React.JSX.Element {
  const { t } = useI18n();
  const { auth, setCraftTarget, showToast } = useApp();
  const { tab: wantedTab = 'builds', filter }: WatchlistSearch = useSearch({ strict: false });
  const errorMessage = useErrorMessage();
  const navigate = useNavigate();
  const returnTo = useReturnTo();
  const onReturn = useReturnClick();
  const confirm = useConfirm();
  const { busy, run } = useAction();
  const [details, setDetails] = useState<WatchlistDetails | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);

  // Only the newest answer counts, so that a slow reload never hides a later change.
  const sequence = useRef(0);
  const update = useCallback((next: WatchlistDetails) => {
    sequence.current += 1;
    setDetails(next);
  }, []);
  const load = useCallback(async () => {
    const own = ++sequence.current;
    try {
      const next = await getWatchlist(listId);
      if (own !== sequence.current) return;
      setDetails(next);
      setFailure(null);
    } catch (err) {
      if (own !== sequence.current) return;
      if (err instanceof ApiClientError && err.status === 404) {
        setDetails(null);
        setFailure(t('watch.notFound'));
      } else {
        const message = errorMessage(err, t('watch.loadFailed'));
        setFailure(message);
        showToast(message, 'error');
      }
    }
  }, [listId, showToast, errorMessage, t]);
  useEffect(() => {
    void load();
    // Teammates and services change the builds elsewhere: look again when the person comes back.
    const onFocus = () => void load();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [load]);

  if (!details) {
    return failure ? (
      <Notice tone="error">
        <p>{failure}</p>
        <Link to="/watch" className="font-semibold underline">
          {t('watch.back')}
        </Link>
      </Notice>
    ) : (
      <Loading label={t('common.loading')} />
    );
  }

  const { watchlist, target, webhooks, builds, members } = details;
  const { org, isGuest } = watchlist;
  const tab = isGuest && !GUEST_TABS.includes(wantedTab) ? 'builds' : wantedTab;
  const isOwner = watchlist.role === 'owner';
  const suspended = org?.isSuspended ?? false;
  const unmet = unmetForWatch(auth, watchlist.canManage ? 'manage' : 'edit', org?.slug);
  // An owner whose requirements lapse may still meet the lower ones for editing builds.
  const canEdit = !suspended && unmetForWatch(auth, 'edit', org?.slug) === null;
  const canManage = watchlist.canManage && !suspended && unmet === null;
  const paused = webhooks.filter(isWebhookPaused);
  const unpublished = pendingChanges(details);
  const ended = details.gallery?.isPublished ? details.gallery.endedSheets : 0;
  const galleryNews = [
    ...(unpublished > 0 ? [t('watch.gallery.pending', { count: unpublished })] : []),
    ...(ended > 0 ? [t('watch.gallery.ended', { count: ended })] : []),
  ].join(' / ');

  /** The Crafter opens with the rules that this watchlist checks against. */
  const openCrafter = () => {
    // "Watch" in the Crafter then preselects the list that the person came from.
    saveLastWatchlist(watchlist.id);
    const wanted = parseTargetPath(target.path);
    if (wanted?.type === 'ruleset') setCraftTarget({ kind: 'public', orgSlug: wanted.orgSlug, rulesetSlug: wanted.rulesetSlug });
    else if (wanted) setCraftTarget({ kind: 'event', eventId: wanted.id });
  };
  const leave = async () => {
    const confirmed = await confirm({
      title: t('watch.team.leaveConfirm', { name: watchlist.name }),
      body: t('watch.team.leaveNote'),
      confirm: t('watch.team.leave'),
      danger: true,
    });
    if (!confirmed) return;
    await run('leave', async () => {
      await removeWatchMember(listId, auth.user!.id);
      returnTo({ to: '/watch' });
    });
  };
  const remove = async () => {
    const confirmed = await confirm({
      title: t('watch.deleteConfirm', { name: watchlist.name }),
      body: [t('watch.deleteNote'), ...(details.gallery ? [t('watch.deleteGalleryNote')] : [])].join(' '),
      confirm: t('watch.delete'),
      danger: true,
    });
    if (!confirmed) return;
    await run('delete', async () => {
      await deleteWatchlist(listId);
      returnTo({ to: '/watch' });
    });
  };
  const menu: ActionMenuItem[] = [
    {
      key: 'check',
      label: t('watch.checkNow'),
      icon: RefreshCw,
      disabled: busy !== null,
      onSelect: () => void run('check', async () => update(await evaluateWatchlist(listId)), { success: t('watch.checkedNow') }),
    },
    ...(watchlist.canManage
      ? [
          { key: 'rename', label: t('watch.rename'), icon: Pencil, disabled: !canManage, onSelect: () => setRenaming(true) },
          { key: 'delete', label: t('watch.delete'), icon: Trash2, danger: true, onSelect: () => void remove() },
        ]
      : org && !isGuest
        ? []
        : [{ key: 'leave', label: t('watch.team.leave'), icon: LogOut, danger: true, onSelect: () => void leave() }]),
  ];
  const tabLabel = (id: WatchTab) =>
    id === 'builds'
      ? `${t('watch.tab.builds')} (${builds.length})`
      : id === 'team'
        ? `${t('watch.tab.team')} (${members.length})`
        : t(`watch.tab.${id}`);

  return (
    <div className="space-y-4">
      <section className="space-y-3 rounded-2xl border border-slate-800 bg-[#111623] p-4 sm:p-5">
        <Link to="/watch" onClick={onReturn} className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-slate-200">
          <ArrowLeft className="h-3.5 w-3.5" />
          {t('watch.back')}
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1.5">
            <h1 className="break-words text-lg font-bold text-slate-100">{watchlist.name}</h1>
            <p className="text-xs text-slate-400">
              {org ? org.name : t('watch.personal')} ·{' '}
              <TargetName target={target} version={target.versionLabel ?? target.checkedVersionLabel} />
              {watchlist.lastEvaluatedAt !== null && (
                <>
                  {' '}
                  · <RelativeTime at={watchlist.lastEvaluatedAt} label="watch.checkedAt" />
                </>
              )}
            </p>
            <div className="flex flex-wrap gap-1.5">
              <WatchStateBadge list={watchlist} />
              {(isGuest || (!org && !isOwner)) && <Badge>{t('watch.shared')}</Badge>}
              {watchState(watchlist) !== 'pings_only' && (
                <Badge>
                  <BellRing className="h-3 w-3" aria-hidden="true" />
                  <span className="sr-only">{t('watch.mode.label')}: </span>
                  {t(`watch.mode.${watchlist.notifyMode}`)}
                </Badge>
              )}
            </div>
          </div>
          <div className="relative flex min-w-56 flex-wrap items-center gap-2 sm:justify-end">
            {canEdit && target.available && (
              <Link to="/" search={{}} onClick={openCrafter} className={`${buttonClass('primary')} max-sm:py-2`}>
                <Plus className="h-3.5 w-3.5" />
                {t('watch.addBuild')}
              </Link>
            )}
            <ActionMenu label={t('watch.more')} icon={MoreHorizontal} items={menu} />
          </div>
        </div>
      </section>

      {suspended && <Notice tone="error">{t('organizer.moderation.suspendedBody')}</Notice>}
      {unmet && <WatchEligibilityNotice eligibility={unmet} />}

      {/* One nudge at a time: the first that keeps notifications from arriving. */}
      {paused.length > 0 ? (
        tab !== 'notifications' && (
          <Notice tone="warning" title={t('watch.nudge.paused')}>
            <div className="flex flex-wrap items-center gap-3">
              {watchlist.canManage && (
                <Button
                  tone="attention"
                  busy={busy === 'resume'}
                  disabled={busy !== null || !canManage}
                  onClick={() =>
                    void run(
                      'resume',
                      async () => {
                        await Promise.all(paused.map(({ id }) => resumeWatchWebhook(listId, id)));
                        await load();
                      },
                      { success: t('watch.hooks.resumed') },
                    )
                  }
                >
                  {t('watch.hooks.resume')}
                </Button>
              )}
              <Link to="/watch/$listId" params={{ listId }} search={{ tab: 'notifications' }} className="font-semibold underline">
                {t('watch.nudge.details')}
              </Link>
            </div>
          </Notice>
        )
      ) : webhooks.length === 0 && target.available && !isGuest ? (
        tab !== 'notifications' && (
          <Notice>
            <p>{t('watch.nudge.noWebhook')}</p>
            <Link to="/watch/$listId" params={{ listId }} search={{ tab: 'notifications' }} className="font-semibold underline">
              {t('watch.nudge.addWebhook')}
            </Link>
          </Notice>
        )
      ) : (
        !target.available && (
          <Notice tone="warning" title={t(`watch.target.reason.${target.reason ?? 'target_ended'}`)}>
            <p>{t('watch.nudge.ended')}</p>
            <Link to="/watch" className="font-semibold underline">
              {t('watch.nudge.newList')}
            </Link>
          </Notice>
        )
      )}

      <div role="tablist" aria-label={watchlist.name} className="flex gap-1 overflow-x-auto pb-1 sm:gap-1.5">
        {TABS.filter(({ id }) => !isGuest || GUEST_TABS.includes(id)).map(({ id, icon: Icon }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() =>
              void navigate({
                to: '/watch/$listId',
                params: { listId },
                search: id === 'builds' ? {} : { tab: id },
                replace: true,
              })
            }
            className={`inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border px-2 py-2 text-xs font-semibold max-sm:flex-auto sm:px-3.5 ${
              tab === id ? SELECTED_TAB : 'border-slate-800 bg-[#111623] text-slate-300 hover:border-slate-600'
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            {tabLabel(id)}
            {id === 'gallery' && galleryNews && (
              <span role="img" aria-label={galleryNews} className="h-1.5 w-1.5 rounded-full bg-amber-400" />
            )}
            {id === 'notifications' && paused.length > 0 && (
              <span role="img" aria-label={t('watch.hooks.paused')} className="h-1.5 w-1.5 rounded-full bg-amber-400" />
            )}
          </button>
        ))}
      </div>

      {tab === 'builds' && (
        <WatchBuildsTab
          details={details}
          canEdit={canEdit}
          violationsOnly={filter === 'violations'}
          onOpenCrafter={openCrafter}
          onReload={load}
        />
      )}
      {tab === 'gallery' && <WatchGalleryTab details={details} canManage={canManage} onDetails={update} onReload={load} />}
      {tab === 'team' && <WatchTeamTab details={details} canManage={canManage} onLeave={() => void leave()} onReload={load} />}
      {tab === 'notifications' && <WatchNotificationsTab details={details} canManage={canManage} onDetails={update} onReload={load} />}
      {tab === 'api' && <WatchApiTab details={details} canManage={canManage} onReload={load} />}

      {renaming && (
        <RenameDialog
          name={watchlist.name}
          busy={busy !== null}
          onClose={() => setRenaming(false)}
          onSave={(name) =>
            void run('rename', async () => {
              update(await updateWatchlist(listId, { name }));
              setRenaming(false);
            })
          }
        />
      )}
    </div>
  );
}

function RenameDialog({
  name: current,
  busy,
  onClose,
  onSave,
}: {
  name: string;
  busy: boolean;
  onClose: () => void;
  onSave: (name: string) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const [name, setName] = useState(current);
  const formId = useId();
  return (
    <Dialog
      title={t('watch.rename')}
      onClose={onClose}
      keepOpen
      initialFocus="input"
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button type="submit" form={formId} tone="primary" busy={busy} disabled={!name.trim() || name.trim() === current}>
            {t('common.save')}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        onSubmit={(e) => {
          e.preventDefault();
          onSave(name.trim());
        }}
      >
        <label className="block text-xs font-semibold text-slate-400">
          {t('watch.create.name')}
          <input maxLength={WATCH_NAME_MAX} value={name} onChange={(e) => setName(e.target.value)} className={`mt-1 ${inputClass}`} />
        </label>
      </form>
    </Dialog>
  );
}
