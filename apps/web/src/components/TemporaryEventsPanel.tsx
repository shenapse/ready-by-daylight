import React, { useCallback, useEffect, useState } from 'react';
import { resolveLocalizedText } from '@rbd/catalog';
import {
  type BalancingFileMap,
  compileRuleset,
  type PublicationReview,
  reviewPublication,
  unpackBundleZip,
} from '@rbd/core';
import { Link } from '@tanstack/react-router';
import {
  Archive,
  CalendarClock,
  Check,
  ExternalLink,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
  Wrench,
} from 'lucide-react';
import { useI18n } from '../i18n';
import {
  createEphemeralEvent,
  deleteEphemeralEvent,
  listMyEphemeralEvents,
  reviewToAcknowledge,
  updateEphemeralEventBundle,
  updateEphemeralEventSettings,
} from '../lib/api';
import { useApp } from '../lib/context';
import { useErrorMessage } from '../lib/eligibility';
import { EligibilityReasons } from './DiscordEligibilityPanel';
import { PublicationReviewDialog } from './PublicationReview';
import type { EphemeralEventItem, EphemeralEventLimits } from '../lib/types';

export function TemporaryEventsPanel(): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale, auth, showToast } = useApp();
  const errorMessage = useErrorMessage();

  const [events, setEvents] = useState<EphemeralEventItem[]>([]);
  const [limits, setLimits] = useState<EphemeralEventLimits>({
    maxActivePerUser: 3,
    maxDurationDays: 30,
    defaultDurationDays: 14,
    graceDays: 14,
    maxBytes: 2 * 1024 * 1024,
    maxUpdates: 10,
  });
  const [loading, setLoading] = useState(true);

  // New event form
  const [stagedFiles, setStagedFiles] = useState<BalancingFileMap | null>(null);
  const [stagedFileName, setStagedFileName] = useState('');
  const [unpackError, setUnpackError] = useState<string | null>(null);
  const [durationDays, setDurationDays] = useState(14);
  const [hideTiers, setHideTiers] = useState(true);
  const [allowDownload, setAllowDownload] = useState(false);
  const [creating, setCreating] = useState(false);

  // Per-event action busy states
  const [busyEventId, setBusyEventId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  // A publication waiting for the acknowledgement of what it newly allows.
  const [pendingReview, setPendingReview] = useState<{
    review: PublicationReview;
    publish: (acknowledgement: string | undefined) => Promise<void>;
  } | null>(null);

  const loadEvents = useCallback(async () => {
    setLoading(true);
    try {
      const res = await listMyEphemeralEvents();
      setEvents(res.events);
      setLimits(res.limits);
      setDurationDays((prev) => Math.min(prev, res.limits.maxDurationDays));
    } catch (err) {
      showToast(errorMessage(err, 'Failed to load temporary events.'), 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadEvents();
  }, [loadEvents]);

  const handleSelectZip = async (file: File) => {
    setUnpackError(null);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const files = unpackBundleZip(bytes);
      setStagedFiles(files);
      setStagedFileName(file.name);
    } catch (err) {
      setStagedFiles(null);
      setStagedFileName('');
      setUnpackError(errorMessage(err, 'Could not unpack zip bundle.'));
    }
  };

  const create = async (files: BalancingFileMap, acknowledgeNewlyAllowed: string | undefined) => {
    setCreating(true);
    try {
      const res = await createEphemeralEvent({
        files,
        durationDays,
        visibility: hideTiers
          ? { showTiers: false, showTierAssignments: false }
          : { showTiers: true, showTierAssignments: true },
        allowDataDownload: allowDownload,
        ...(acknowledgeNewlyAllowed ? { acknowledgeNewlyAllowed } : {}),
      });
      setPendingReview(null);
      showToast(t('events.manager.created'), 'success');
      setStagedFiles(null);
      setStagedFileName('');
      await loadEvents();
      if (typeof window !== 'undefined') {
        const shareUrl = `${window.location.origin}/e/${encodeURIComponent(res.event.id)}`;
        void navigator.clipboard.writeText(shareUrl).catch(() => undefined);
      }
    } catch (err) {
      const review = reviewToAcknowledge(err);
      if (review) {
        setPendingReview({ review, publish: (token) => create(files, token) });
      } else {
        showToast(errorMessage(err, 'Failed to create temporary event.'), 'error');
      }
    } finally {
      setCreating(false);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!stagedFiles) return;
    // Creating is rate limited: review a first publication here rather than spend a request on it.
    const { ruleset, diagnostics } = compileRuleset(stagedFiles);
    const review = ruleset && reviewPublication(null, ruleset, { diagnostics });
    if (review?.acknowledgement.required) {
      const files = stagedFiles;
      setPendingReview({ review, publish: (token) => create(files, token) });
      return;
    }
    await create(stagedFiles, undefined);
  };

  const updateBundle = async (
    eventId: string,
    files: BalancingFileMap,
    acknowledgeNewlyAllowed: string | undefined,
  ) => {
    setBusyEventId(eventId);
    try {
      const res = await updateEphemeralEventBundle(eventId, {
        files,
        ...(acknowledgeNewlyAllowed ? { acknowledgeNewlyAllowed } : {}),
      });
      setPendingReview(null);
      showToast(t('events.manager.updated', { rev: res.event.revision }), 'success');
      await loadEvents();
    } catch (err) {
      // The server compares with the event's current revision.
      const review = reviewToAcknowledge(err);
      if (review) {
        setPendingReview({ review, publish: (token) => updateBundle(eventId, files, token) });
      } else {
        showToast(errorMessage(err, 'Failed to update event.'), 'error');
      }
    } finally {
      setBusyEventId(null);
    }
  };

  const handleUpdateBundle = async (eventId: string, file: File) => {
    let files: BalancingFileMap;
    try {
      files = unpackBundleZip(new Uint8Array(await file.arrayBuffer()));
    } catch (err) {
      showToast(errorMessage(err, 'Failed to update event.'), 'error');
      return;
    }
    await updateBundle(eventId, files, undefined);
  };

  const handleToggleArchive = async (event: EphemeralEventItem) => {
    setBusyEventId(event.id);
    try {
      const archived = event.archivedAt === null;
      await updateEphemeralEventSettings(event.id, { archived });
      showToast(
        archived ? t('events.manager.archivedDone') : t('events.manager.unarchivedDone'),
        'success',
      );
      await loadEvents();
    } catch (err) {
      showToast(errorMessage(err, 'Failed to update event settings.'), 'error');
    } finally {
      setBusyEventId(null);
    }
  };

  const handleDelete = async (event: EphemeralEventItem) => {
    if (!window.confirm(t('events.manager.deleteConfirm'))) return;
    setBusyEventId(event.id);
    try {
      await deleteEphemeralEvent(event.id);
      showToast(t('events.manager.deleted'), 'success');
      await loadEvents();
    } catch (err) {
      showToast(errorMessage(err, 'Failed to delete event.'), 'error');
    } finally {
      setBusyEventId(null);
    }
  };

  const copyLink = async (key: string, path: string) => {
    if (typeof window === 'undefined') return;
    const url = `${window.location.origin}${path}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedKey(key);
      showToast(t('explorer.share.copied'), 'success');
      window.setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      showToast(url, 'info');
    }
  };

  const isSuspended = Boolean(auth.user?.suspendedAt);
  const eventEligibility = auth.eligibility?.temporaryEvent;
  const ineligible = eventEligibility !== undefined && !eventEligibility.eligible;
  const quotaReached = events.length >= limits.maxActivePerUser;

  return (
    <div className="grid gap-5 lg:grid-cols-12">
      {/* Create Temporary Event */}
      <form
        onSubmit={(e) => void handleCreate(e)}
        className="space-y-4 rounded-2xl border border-slate-800 bg-[#111623] p-5 lg:col-span-5"
      >
        <div>
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-bold text-slate-100">{t('events.manager.createHeading')}</h2>
            <span className="rounded-full border border-violet-500/40 bg-violet-950/50 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-violet-200">
              {events.length} / {limits.maxActivePerUser}
            </span>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-slate-400">
            {t('events.manager.createDescription', {
              maxDays: limits.maxDurationDays,
              graceDays: limits.graceDays,
            })}
          </p>
        </div>

        {isSuspended && (
          <div
            role="alert"
            className="rounded-xl border border-rose-500/45 bg-rose-950/35 p-3 text-xs text-rose-200"
          >
            <p className="font-semibold">{t('events.manager.userSuspended')}</p>
            {auth.user?.suspendedReason && <p className="mt-0.5">{auth.user.suspendedReason}</p>}
          </div>
        )}

        <div className="space-y-3">
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-300">
              {t('events.manager.zipLabel')}
            </label>
            <label className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-slate-700 bg-[#0b0f19] px-4 py-4 text-xs text-slate-300 transition hover:border-violet-500/70">
              <Upload className="h-4 w-4 text-violet-400" />
              <span>{stagedFileName || t('events.manager.zipPlaceholder')}</span>
              <input
                type="file"
                accept=".zip,application/zip"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handleSelectZip(file);
                  e.target.value = '';
                }}
              />
            </label>
            {unpackError && <p className="mt-1 text-xs text-rose-300">{unpackError}</p>}
          </div>

          <div>
            <label className="mb-1 flex items-center justify-between text-xs font-semibold text-slate-300">
              <span>{t('events.manager.durationLabel')}</span>
              <span className="font-mono text-violet-300">
                {t('events.manager.durationDays', { days: durationDays })}
              </span>
            </label>
            <input
              type="range"
              min={1}
              max={limits.maxDurationDays}
              value={durationDays}
              onChange={(e) => setDurationDays(Number(e.target.value))}
              className="w-full accent-violet-500"
            />
          </div>

          <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-slate-800 bg-[#0b0f19] px-3 py-2 text-xs text-slate-200">
            <input
              type="checkbox"
              checked={hideTiers}
              onChange={(e) => setHideTiers(e.target.checked)}
              className="h-4 w-4 rounded accent-violet-500"
            />
            <span>{t('events.manager.hideTiers')}</span>
          </label>

          <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-slate-800 bg-[#0b0f19] px-3 py-2 text-xs text-slate-200">
            <input
              type="checkbox"
              checked={allowDownload}
              onChange={(e) => setAllowDownload(e.target.checked)}
              className="h-4 w-4 rounded accent-violet-500"
            />
            <span>{t('organizer.visibility.allowDownload')}</span>
          </label>
        </div>

        <button
          type="submit"
          disabled={creating || !stagedFiles || isSuspended || quotaReached || ineligible}
          className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-violet-600 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-violet-500 disabled:opacity-50"
        >
          {creating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
          <span>{t('events.manager.createButton')}</span>
        </button>

        {ineligible && eventEligibility && (
          <div role="alert" className="space-y-1 rounded-xl border border-amber-500/40 bg-amber-950/25 p-3 text-[11px]">
            <p className="font-semibold text-amber-100">{t('events.manager.notEligible')}</p>
            <EligibilityReasons eligibility={eventEligibility} />
          </div>
        )}

        {quotaReached && (
          <p className="text-center text-[11px] text-amber-300">
            {t('events.manager.quotaReached', { max: limits.maxActivePerUser })}
          </p>
        )}

        <p className="text-[11px] text-slate-400">
          {t('events.manager.sandboxTip')}{' '}
          <Link to="/sandbox" className="font-semibold text-violet-300 underline decoration-dotted">
            {t('nav.sandbox')}
          </Link>
        </p>
      </form>

      {/* Active Temporary Events List */}
      <div className="space-y-3 rounded-2xl border border-slate-800 bg-[#111623] p-5 lg:col-span-7">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-bold text-slate-100">{t('events.manager.listHeading')}</h2>
          <button
            type="button"
            onClick={() => void loadEvents()}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-xs text-slate-300 hover:text-white"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{t('common.refresh')}</span>
          </button>
        </div>

        {loading && events.length === 0 ? (
          <div className="flex items-center justify-center py-10 text-xs text-slate-400">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            <span>{t('common.loading')}</span>
          </div>
        ) : events.length === 0 ? (
          <p className="py-10 text-center text-sm text-slate-400">{t('events.manager.empty')}</p>
        ) : (
          <div className="space-y-3">
            {events.map((ev) => {
              const title = resolveLocalizedText(ev.name, gameLocale) || ev.id;
              const isArchived = ev.effectiveStatus === 'archived';
              const remainingUpdates = Math.max(0, limits.maxUpdates - (ev.revision - 1));
              const busy = busyEventId === ev.id;
              const rulesPath = `/e/${encodeURIComponent(ev.id)}`;
              const craftPath = `/e/${encodeURIComponent(ev.id)}/craft`;

              return (
                <div
                  key={ev.id}
                  className="space-y-3 rounded-xl border border-slate-800 bg-[#0b0f19] p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-bold text-slate-100">{title}</span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                            isArchived
                              ? 'border border-amber-500/40 bg-amber-950/40 text-amber-200'
                              : 'border border-emerald-500/40 bg-emerald-950/40 text-emerald-200'
                          }`}
                        >
                          {isArchived
                            ? t('explorer.status.archived')
                            : t('organizer.lifecycle.activeBadge')}
                        </span>
                        <span className="font-mono text-[11px] text-slate-400">
                          rev-{ev.revision}
                        </span>
                      </div>
                      <p className="mt-1 flex flex-wrap items-center gap-3 text-[11px] text-slate-400">
                        <span className="inline-flex items-center gap-1">
                          <CalendarClock className="h-3 w-3" />
                          {t('events.manager.endsAt', {
                            date: new Date(ev.endsAt).toLocaleDateString(),
                          })}
                        </span>
                        <span>
                          {t('events.manager.purgeAt', {
                            date: new Date(ev.purgeAt).toLocaleDateString(),
                          })}
                        </span>
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void copyLink(`rules-${ev.id}`, rulesPath)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-xs font-medium text-slate-200 hover:border-slate-500"
                      >
                        {copiedKey === `rules-${ev.id}` ? (
                          <Check className="h-3.5 w-3.5 text-emerald-400" />
                        ) : (
                          <Link2 className="h-3.5 w-3.5" />
                        )}
                        <span>{t('events.manager.copyRulesLink')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void copyLink(`craft-${ev.id}`, craftPath)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-xs font-medium text-slate-200 hover:border-slate-500"
                      >
                        {copiedKey === `craft-${ev.id}` ? (
                          <Check className="h-3.5 w-3.5 text-emerald-400" />
                        ) : (
                          <Wrench className="h-3.5 w-3.5" />
                        )}
                        <span>{t('events.manager.copyCrafterLink')}</span>
                      </button>
                      <Link
                        to="/e/$eventId"
                        params={{ eventId: ev.id }}
                        className="inline-flex items-center gap-1 rounded-lg border border-violet-500/40 bg-violet-950/40 px-2.5 py-1 text-xs font-semibold text-violet-200 hover:bg-violet-900/50"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        <span>{t('events.manager.open')}</span>
                      </Link>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-2.5 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      {!isArchived && remainingUpdates > 0 && !isSuspended && (
                        <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-950/35 px-2.5 py-1 font-semibold text-sky-200 hover:bg-sky-900/45">
                          <Upload className="h-3.5 w-3.5" />
                          <span>
                            {t('events.manager.updateZip', { remaining: remainingUpdates })}
                          </span>
                          <input
                            type="file"
                            accept=".zip,application/zip"
                            disabled={busy}
                            className="hidden"
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              if (file) void handleUpdateBundle(ev.id, file);
                              e.target.value = '';
                            }}
                          />
                        </label>
                      )}

                      <button
                        type="button"
                        disabled={busy || isSuspended}
                        onClick={() => void handleToggleArchive(ev)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/70 px-2.5 py-1 text-slate-200 hover:border-slate-500 disabled:opacity-50"
                      >
                        <Archive className="h-3.5 w-3.5" />
                        <span>
                          {ev.archivedAt === null
                            ? t('events.manager.archiveNow')
                            : t('events.manager.unarchive')}
                        </span>
                      </button>
                    </div>

                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleDelete(ev)}
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-950/35 px-2.5 py-1 font-semibold text-rose-200 hover:bg-rose-900/50 disabled:opacity-50"
                    >
                      {busy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="h-3.5 w-3.5" />
                      )}
                      <span>{t('events.manager.deleteNow')}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {pendingReview && (
        <PublicationReviewDialog
          review={pendingReview.review}
          locale={gameLocale}
          busy={creating || busyEventId !== null}
          onConfirm={(token) => void pendingReview.publish(token)}
          onCancel={() => setPendingReview(null)}
        />
      )}
    </div>
  );
}
