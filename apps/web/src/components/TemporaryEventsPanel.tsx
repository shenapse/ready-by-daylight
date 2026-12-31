import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  type BalancingFileMap,
  compileRuleset,
  type ExportPolicy,
  exportPolicyOf,
  type PublicationReview,
  reviewPublication,
  unpackBundleZip,
  type HotfixOverlay,
} from '@rbd/core';
import { Link } from '@tanstack/react-router';
import { FolderKanban, Loader2, Plus, RefreshCw, Upload } from 'lucide-react';
import { useI18n } from '../i18n';
import {
  ApiClientError,
  createEphemeralEvent,
  hotfixToResolve,
  listMyEphemeralEvents,
  reviewToAcknowledge,
  updateEphemeralEventBundle,
} from '../lib/api';
import { useApp } from '../lib/context';
import { useErrorMessage } from '../lib/eligibility';
import { EligibilityReasons } from './DiscordEligibilityPanel';
import { DocsLink } from './DocsLink';
import { PublicationReviewDialog } from './PublicationReview';
import { newEventVisibility } from '../lib/rulesetSettings';
import { shareUrl } from '../lib/shareLinks';
import type { EphemeralEventItem, EphemeralEventLimits, HotfixResolution } from '../lib/types';
import { HotfixResolutionChoice } from './Hotfix';
import { PublicationSettings } from './PublicationSettings';
import { TemporaryEventCard } from './TemporaryEventCard';
import { Button, ZipButton } from './ui';

/** The headings, and so the addresses, of the documentation are translated. */
const LOCAL_MCP_PAGE: Record<string, string> = {
  en: 'guides/llm-authoring/#local-mcp-rbd-mcp-and-rbd-serve',
  ja: 'guides/llm-authoring/#ローカル-mcprbd-mcp-と-rbd-serve',
};

export function TemporaryEventsPanel(): React.JSX.Element {
  const { t, locale } = useI18n();
  const { gameLocale, auth, showToast } = useApp();
  const errorMessage = useErrorMessage();

  const [events, setEvents] = useState<EphemeralEventItem[]>([]);
  const [limits, setLimits] = useState<EphemeralEventLimits>({
    maxActivePerUser: 3,
    maxDurationDays: 30,
    defaultDurationDays: 14,
    graceDays: 14,
    maxBytes: 2 * 1024 * 1024,
    updateIntervalMs: 5 * 60_000,
  });
  const [loading, setLoading] = useState(true);

  // New event form
  const [stagedFiles, setStagedFiles] = useState<BalancingFileMap | null>(null);
  const [stagedFileName, setStagedFileName] = useState('');
  const [unpackError, setUnpackError] = useState<string | null>(null);
  const [durationDays, setDurationDays] = useState(14);
  const [showGroups, setShowGroups] = useState(false);
  const [exportPolicy, setExportPolicy] = useState<ExportPolicy | null>(null);
  const manifestVisibility = useMemo(
    () => (stagedFiles ? compileRuleset(stagedFiles).ruleset?.visibility : undefined),
    [stagedFiles],
  );
  const visibility = newEventVisibility(manifestVisibility, { showGroups, exportPolicy });
  const [creating, setCreating] = useState(false);

  // Per-event action busy states
  const [busyEventId, setBusyEventId] = useState<string | null>(null);
  // An update of an event with a live hotfix waits for a decision about it.
  const [pendingHotfix, setPendingHotfix] = useState<{
    event: EphemeralEventItem;
    files: BalancingFileMap;
    hotfix: HotfixOverlay;
    resolution: HotfixResolution | null;
  } | null>(null);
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
      showToast(errorMessage(err, t('common.loadFailed')), 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast, errorMessage, t]);

  useEffect(() => {
    void loadEvents();
  }, [loadEvents]);

  /** The settings chosen for one file do not carry over to the next, but those chosen before the first one stay. */
  const stage = (files: BalancingFileMap | null, fileName = '', reset = stagedFiles !== null) => {
    setStagedFiles(files);
    setStagedFileName(fileName);
    if (!reset) return;
    setShowGroups(false);
    setExportPolicy(null);
  };

  const handleSelectZip = async (file: File) => {
    setUnpackError(null);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const files = unpackBundleZip(bytes);
      stage(files, file.name);
    } catch (err) {
      stage(null);
      setUnpackError(errorMessage(err, t('organizer.publish.invalidZip')));
    }
  };

  const create = async (files: BalancingFileMap, acknowledgeNewlyAllowed: string | undefined) => {
    setCreating(true);
    try {
      const res = await createEphemeralEvent({
        files,
        durationDays,
        visibility,
        ...(acknowledgeNewlyAllowed ? { acknowledgeNewlyAllowed } : {}),
      });
      setPendingReview(null);
      showToast(t('events.manager.created'), 'success');
      stage(null, '', true);
      await loadEvents();
      if (typeof window !== 'undefined') {
        const url = shareUrl(window.location.origin, { kind: 'event', eventId: res.event.id }, 'rules');
        void navigator.clipboard.writeText(url).catch(() => undefined);
      }
    } catch (err) {
      const review = reviewToAcknowledge(err);
      if (review) {
        setPendingReview({ review, publish: (token) => create(files, token) });
      } else {
        showToast(errorMessage(err, t('common.actionFailed')), 'error');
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
    event: EphemeralEventItem,
    files: BalancingFileMap,
    options: { acknowledgeNewlyAllowed?: string; hotfixResolution?: HotfixResolution } = {},
  ) => {
    setBusyEventId(event.id);
    try {
      const res = await updateEphemeralEventBundle(event.id, {
        files,
        expectedRevision: event.revision,
        ...options,
      });
      setPendingReview(null);
      setPendingHotfix(null);
      showToast(t('events.manager.updated', { rev: res.event.revision }), 'success');
      await loadEvents();
    } catch (err) {
      const hotfix = hotfixToResolve(err);
      // The server compares with the event's current revision.
      const review = reviewToAcknowledge(err);
      if (hotfix) {
        setPendingHotfix({ event, files, hotfix, resolution: null });
      } else if (review) {
        setPendingReview({
          review,
          publish: (token) => updateBundle(event, files, { ...options, acknowledgeNewlyAllowed: token }),
        });
      } else {
        showToast(errorMessage(err, t('workspace.actionFailed')), 'error');
        if (err instanceof ApiClientError && err.code === 'event_conflict') {
          setPendingReview(null);
          setPendingHotfix(null);
          await loadEvents();
        }
      }
    } finally {
      setBusyEventId(null);
    }
  };

  const handleUpdateBundle = async (event: EphemeralEventItem, file: File) => {
    let files: BalancingFileMap;
    try {
      files = unpackBundleZip(new Uint8Array(await file.arrayBuffer()));
    } catch (err) {
      showToast(errorMessage(err, t('workspace.actionFailed')), 'error');
      return;
    }
    await updateBundle(event, files);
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
            <span className="rounded-full border border-violet-500/40 bg-violet-950/50 px-2.5 py-0.5 font-mono text-xs font-semibold text-violet-200">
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

        <p className="text-xs leading-relaxed text-slate-400">
          {t('events.manager.projectTip')}{' '}
          <Link to="/workspace" className="inline-flex items-center gap-1 font-semibold text-sky-300 hover:text-sky-200">
            <FolderKanban className="h-3.5 w-3.5" aria-hidden="true" />
            {t('nav.workspace')}
          </Link>
        </p>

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
            <label className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-slate-700 bg-[#0b0f19] px-4 py-4 text-xs text-slate-300 transition hover:border-sky-500/70">
              <Upload className="h-4 w-4 text-sky-300" />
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
              <span className="font-mono text-slate-100">
                {t('events.manager.durationDays', { days: durationDays })}
              </span>
            </label>
            <input
              type="range"
              min={1}
              max={limits.maxDurationDays}
              value={durationDays}
              onChange={(e) => setDurationDays(Number(e.target.value))}
              className="w-full"
            />
          </div>

          <PublicationSettings
            value={visibility}
            onChange={(next) => {
              setShowGroups(next.showGroups);
              // Only a choice made here counts as one: another file may start with another policy.
              if (exportPolicyOf(next) !== exportPolicyOf(visibility)) setExportPolicy(exportPolicyOf(next));
            }}
          />
        </div>

        <button
          type="submit"
          disabled={creating || !stagedFiles || isSuspended || quotaReached || ineligible}
          className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-sky-700 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-sky-600 disabled:opacity-50"
        >
          {creating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
          <span>{t('events.manager.createButton')}</span>
        </button>

        {ineligible && eventEligibility && (
          <div role="alert" className="space-y-1 rounded-xl border border-amber-500/40 bg-amber-950/25 p-3 text-xs">
            <p className="font-semibold text-amber-100">{t('events.manager.notEligible')}</p>
            <EligibilityReasons eligibility={eventEligibility} />
          </div>
        )}

        {quotaReached && (
          <p className="text-center text-xs text-amber-300">
            {t('events.manager.quotaReached', { max: limits.maxActivePerUser })}
          </p>
        )}

        <p className="text-xs text-slate-400">
          {t('events.manager.mcpTip')} <DocsLink page={LOCAL_MCP_PAGE[locale] ?? LOCAL_MCP_PAGE.en!} label={t('events.manager.otherWays')} />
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
            {events.map((ev) => (
              <TemporaryEventCard
                key={ev.id}
                event={ev}
                maxDurationDays={limits.maxDurationDays}
                showProjectLink
                canWrite={!isSuspended && !ineligible}
                onChanged={loadEvents}
              >
                {!ev.projectId && ev.effectiveStatus === 'active' && ev.moderationStatus !== 'hidden' && (
                  <ZipButton
                    label={t('events.manager.updateZip')}
                    icon={Upload}
                    busy={busyEventId === ev.id}
                    disabled={isSuspended || ineligible}
                    onFile={(file) => void handleUpdateBundle(ev, file)}
                  />
                )}
              </TemporaryEventCard>
            ))}
            <p className="text-xs text-slate-400">
              {t('events.manager.intervalNote', { minutes: Math.round(limits.updateIntervalMs / 60_000) })}
            </p>
          </div>
        )}
      </div>

      {pendingHotfix && !pendingReview && (
        <div className="space-y-3 rounded-2xl border border-slate-800 bg-[#111623] p-5 lg:col-span-12">
          <HotfixResolutionChoice
            hotfix={pendingHotfix.hotfix}
            value={pendingHotfix.resolution}
            onChange={(resolution) => setPendingHotfix({ ...pendingHotfix, resolution })}
          />
          <div className="flex flex-wrap gap-2">
            <Button
              tone="primary"
              busy={busyEventId !== null}
              disabled={pendingHotfix.resolution === null}
              onClick={() =>
                void updateBundle(pendingHotfix.event, pendingHotfix.files, {
                  hotfixResolution: pendingHotfix.resolution ?? undefined,
                })
              }
            >
              {t('events.manager.continueUpdate')}
            </Button>
            <Button onClick={() => setPendingHotfix(null)}>{t('common.cancel')}</Button>
          </div>
        </div>
      )}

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
