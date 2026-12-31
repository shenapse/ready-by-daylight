import React, { useCallback, useEffect, useState } from 'react';
import { resolveLocalizedText } from '@rbd/catalog';
import { Link } from '@tanstack/react-router';
import { ExternalLink, Eye, EyeOff, Loader2, Search, Trash2 } from 'lucide-react';
import { useI18n } from '../i18n';
import { deleteAdminEvent, getAdminEvents, moderateAdminEvent } from '../lib/api';
import { useApp } from '../lib/context';
import { useErrorMessage } from '../lib/eligibility';
import type { AdminEphemeralEventItem } from '../lib/types';

export function AdminEventsPanel(): React.JSX.Element {
  const { t, locale } = useI18n();
  const { gameLocale, showToast } = useApp();
  const errorMessage = useErrorMessage();

  const [query, setQuery] = useState('');
  const [events, setEvents] = useState<AdminEphemeralEventItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [reasonById, setReasonById] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(
    async (search = query) => {
      setLoading(true);
      try {
        setEvents(await getAdminEvents(search));
      } catch (err) {
        showToast(errorMessage(err, t('common.loadFailed')), 'error');
      } finally {
        setLoading(false);
      }
    },
    [query, showToast, errorMessage, t],
  );

  useEffect(() => {
    void load('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleModerate = async (eventId: string, hide: boolean) => {
    const reason = (reasonById[eventId] ?? '').trim();
    if (hide && !reason) {
      showToast(t('admin.moderation.reasonRequired'), 'error');
      return;
    }
    setBusyId(eventId);
    try {
      await moderateAdminEvent(eventId, hide ? 'hidden' : 'active', reason);
      showToast(t('admin.events.moderationUpdated'), 'success');
      setReasonById((prev) => ({ ...prev, [eventId]: '' }));
      await load();
    } catch (err) {
      showToast(errorMessage(err, t('common.actionFailed')), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (eventId: string) => {
    if (!window.confirm(t('events.manager.deleteConfirm'))) return;
    setBusyId(eventId);
    try {
      await deleteAdminEvent(eventId);
      showToast(t('events.manager.deleted'), 'success');
      await load();
    } catch (err) {
      showToast(errorMessage(err, t('common.actionFailed')), 'error');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void load(query);
        }}
        className="flex gap-2"
      >
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('admin.events.searchPlaceholder')}
          className="flex-1 rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-xs text-slate-100 placeholder-slate-400 focus:border-sky-500 focus:outline-none"
        />
        <button
          type="submit"
          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-200 hover:border-slate-500"
        >
          <Search className="h-3.5 w-3.5" />
          <span>{t('common.search')}</span>
        </button>
      </form>

      {loading ? (
        <div className="flex items-center justify-center py-12 text-slate-400">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          {t('common.loading')}
        </div>
      ) : events.length === 0 ? (
        <div className="rounded-2xl border border-slate-800 bg-[#111623] p-6 text-center text-sm text-slate-400">
          {t('admin.events.empty')}
        </div>
      ) : (
        <div className="space-y-3">
          {events.map((ev) => {
            const isHidden = ev.moderationStatus === 'hidden';
            const title = resolveLocalizedText(ev.name, gameLocale) || ev.id;
            return (
              <div
                key={ev.id}
                className="space-y-3 rounded-2xl border border-slate-800 bg-[#111623] p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-slate-100">{title}</span>
                      <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-xs text-sky-300">
                        /e/{ev.id}
                      </span>
                      <span
                        className={`rounded px-2 py-0.5 text-xs font-bold uppercase ${
                          isHidden
                            ? 'bg-rose-950/70 text-rose-300'
                            : ev.effectiveStatus === 'archived'
                              ? 'bg-amber-950/70 text-amber-300'
                              : 'bg-emerald-950/70 text-emerald-300'
                        }`}
                      >
                        {t(`admin.events.status.${isHidden ? 'hidden' : ev.effectiveStatus}`)}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-400">
                      {t('admin.events.owner')} <span className="text-slate-200">@{ev.owner.username}</span>
                      {ev.owner.suspendedAt ? ` (${t('admin.moderation.statusSuspended')})` : ''}
                      {' · '}
                      {[
                        t('events.revision', { revision: ev.revision }),
                        t('events.manager.endsAt', { date: new Date(ev.endsAt).toLocaleDateString(locale) }),
                        t('events.manager.purgeAt', { date: new Date(ev.purgeAt).toLocaleDateString(locale) }),
                      ].join(' · ')}
                    </p>
                    {ev.moderationReason && (
                      <p className="mt-1 text-xs text-rose-300">{t('admin.events.reason', { reason: ev.moderationReason })}</p>
                    )}
                  </div>

                  <Link
                    to="/e/$eventId"
                    params={{ eventId: ev.id }}
                    target="_blank"
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-xs text-sky-300 hover:border-sky-500"
                  >
                    <span>{t('events.manager.open')}</span>
                    <ExternalLink className="h-3 w-3" />
                  </Link>
                </div>

                <div className="flex flex-col gap-2 sm:flex-row">
                  <input
                    type="text"
                    value={reasonById[ev.id] ?? ''}
                    onChange={(e) => setReasonById((prev) => ({ ...prev, [ev.id]: e.target.value }))}
                    placeholder={t('admin.moderation.reasonPlaceholder')}
                    className="flex-1 rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-1.5 text-xs text-slate-100 placeholder-slate-400 focus:border-sky-500 focus:outline-none"
                  />
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busyId === ev.id}
                      onClick={() => void handleModerate(ev.id, !isHidden)}
                      className={`inline-flex items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-bold text-white disabled:opacity-50 ${
                        isHidden
                          ? 'bg-emerald-600 hover:bg-emerald-500'
                          : 'bg-amber-600 hover:bg-amber-500'
                      }`}
                    >
                      {isHidden ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                      <span>
                        {isHidden ? t('admin.moderation.restoreRuleset') : t('admin.events.hide')}
                      </span>
                    </button>
                    <button
                      type="button"
                      disabled={busyId === ev.id}
                      onClick={() => void handleDelete(ev.id)}
                      className="inline-flex items-center gap-1 rounded-xl bg-rose-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-rose-500 disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>{t('events.manager.deleteNow')}</span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
