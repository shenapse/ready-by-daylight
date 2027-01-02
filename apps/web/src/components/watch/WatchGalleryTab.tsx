import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useBlocker } from '@tanstack/react-router';
import { CheckCheck, CheckCircle2, ExternalLink, Eye, EyeOff, LayoutGrid, ListChecks, Pencil, RefreshCw } from 'lucide-react';
import { PUBLISHER_NAME_MAX } from '@rbd/core';
import { useI18n } from '../../i18n';
import { ApiClientError, previewWatchGallery, publishWatchGallery, setGalleryAutoPublish, withdrawWatchGallery } from '../../lib/api';
import { autoPublishTerms, pauseReason } from '../../lib/autoPublish';
import { useApp } from '../../lib/context';
import { describeRepresentative } from '../../lib/eligibility';
import {
  CANDIDATE_FILTERS,
  type CandidateFilter,
  countDraftChanges,
  type DraftBase,
  draftContent,
  type GalleryCandidate,
  galleryCandidates,
  type GalleryDraft,
  galleryMove,
  type GallerySearch,
  galleryUrl,
  type GalleryVersion,
  galleryVersion,
  groupSheets,
  headingBlocks,
  initialDraft,
  INTRODUCTION_MAX,
  isDiscordInvite,
  isPersonalName,
  isWebsiteUrl,
  matchesFilter,
  rebaseAfterWithdrawal,
  rebaseOnAutoPublish,
} from '../../lib/gallery';
import { useSignOutGuard } from '../../lib/signOut';
import type { GallerySettings, GalleryViolationDisplay, WatchGallery, WatchlistDetails } from '../../lib/types';
import { useAction } from '../../lib/useAction';
import { useGradual } from '../../lib/useGradual';
import { useBarHeight } from '../../lib/useStickyBar';
import { useWatchRules } from '../../lib/useWatchRules';
import { targetName } from '../../lib/watch';
import { ActionMenu } from '../ActionMenu';
import { useConfirm } from '../ConfirmDialog';
import { ContextBar, STICKY_TOP } from '../ContextBar';
import { type EmbeddedGallery, GalleryEmbedFields, useGalleryEmbed } from '../gallery/GalleryEmbedFields';
import { PublisherStatus } from '../gallery/GalleryPublisher';
import { KillerGroups } from '../KillerGroup';
import { CodeBlock } from '../CodeBlock';
import { Button, buttonClass, FOCUS_OUTLINE, inputClass, Notice, Panel, StateText } from '../ui';
import { BuildFilter } from './BuildFilter';
import { GalleryCandidateCard } from './GalleryCandidateCard';
import { PreviewDialog, type Review, WithheldFields } from './GalleryPreviewDialog';
import { RelativeTime } from './WatchStatus';

const WHOLE_GALLERY: GallerySearch = {};
const VIOLATION_DISPLAYS: readonly GalleryViolationDisplay[] = ['collapse', 'warn', 'hide'];

/** Chooses what the public sees of the watchlist. Only auto-publish, which is turned on here, goes without a preview. */
export function WatchGalleryTab({
  details,
  canManage,
  onDetails,
  onReload,
}: {
  details: WatchlistDetails;
  canManage: boolean;
  onDetails: (details: WatchlistDetails) => void;
  onReload: () => Promise<void>;
}): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale } = useApp();
  const confirm = useConfirm();
  const { busy, run } = useAction();
  const { watchlist, target, gallery, builds } = details;
  // The version that the draft started from. After somebody else's decision, a newer one waits until the person decides.
  const [base, setBase] = useState<DraftBase>(() => ({ ...galleryVersion(gallery), draft: initialDraft(details) }));
  const [draft, setDraft] = useState<GalleryDraft>(base.draft);
  const [review, setReview] = useState<Review | null>(null);
  /** The gallery of a preview that was dropped because it changed. */
  const [dropped, setDropped] = useState<GalleryVersion | null>(null);
  /** Auto-publish changed the sheets under the draft, which took them over. */
  const [isMerged, setIsMerged] = useState(false);
  const [filter, setFilter] = useState<CandidateFilter>('all');
  /** Changed by hand since the filter was chosen. These stay, so that a click never removes what it was on. */
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());

  /** Open at first where there is nothing to sum up. */
  const [isProfileOpen, setIsProfileOpen] = useState(
    () => !gallery || !(['teamName', 'introduction', 'websiteUrl', 'discordUrl'] as const).some((field) => gallery.settings[field]),
  );

  /** The gallery's version as last loaded, also for what goes on after a request. */
  const loaded = useRef(galleryVersion(gallery));
  loaded.current = galleryVersion(gallery);

  const restart = (from: WatchlistDetails) => {
    const next = { ...galleryVersion(from.gallery), draft: initialDraft(from) };
    setBase(next);
    setDraft(next.draft);
    setTouched(new Set());
    setIsMerged(false);
  };
  const changeCount = useMemo(() => countDraftChanges(base.draft, draft), [draft, base]);
  const isDirty = changeCount > 0;
  const move = galleryMove(base, loaded.current);
  useEffect(() => {
    if (move === 'none') return;
    if (!isDirty) restart(details);
    else if (move === 'auto') {
      const next = rebaseOnAutoPublish(base, draft, details);
      setBase(next.base);
      setDraft(next.draft);
      setIsMerged(true);
    }
  });
  /** Somebody else decided about the gallery, so the draft cannot go on top of it. */
  const isOutdated = move === 'decision';
  // One's own publication also brings a new version, perhaps before its answer.
  const isReviewStale = review !== null && busy !== 'publish' && galleryMove(review.version, loaded.current) !== 'none';
  useEffect(() => {
    if (!isReviewStale) return;
    setDropped(review!.version);
    setReview(null);
  }, [isReviewStale]);
  const dropReason = dropped ? galleryMove(dropped, loaded.current) : 'none';

  useSignOutGuard(() => (isDirty ? [t('watch.tab.gallery')] : null));
  useBlocker({
    shouldBlockFn: async ({ current, next }) => {
      if (!isDirty || (current.pathname === next.pathname && (next.search as { tab?: string }).tab === 'gallery')) return false;
      return !(await confirm({
        title: t('watch.gallery.leaveConfirm'),
        body: t('watch.gallery.leaveNote'),
        confirm: t('watch.gallery.discard'),
        danger: true,
      }));
    },
    enableBeforeUnload: () => isDirty,
  });

  const { showPlayerNames } = draft.settings;
  const candidates = useMemo(() => galleryCandidates({ builds, gallery }, { showPlayerNames }), [builds, gallery, showPlayerNames]);
  const hasViolations = candidates.some(({ build, published }) => build.status === 'invalid' || published?.status === 'invalid');
  const rules = useWatchRules(hasViolations ? target.path : null, target.versionKey);
  const setSheet = useCallback((buildId: string, sheet: GalleryDraft['sheets'][string] | null) => {
    setTouched((ids) => (ids.has(buildId) ? ids : new Set(ids).add(buildId)));
    setDraft(({ sheets: { [buildId]: _, ...others }, ...rest }) => ({ ...rest, sheets: sheet ? { ...others, [buildId]: sheet } : others }));
  }, []);
  const chosen = candidates.filter((candidate) => matchesFilter(candidate, 'chosen', draft));
  const listed = candidates.filter((candidate) => matchesFilter(candidate, filter, draft) || touched.has(candidate.build.id));
  // By the build as it is now, so that a choice never moves a card.
  const inPlace = (candidate: GalleryCandidate) => ({ build: candidate.build.build, candidate });
  const blocks = headingBlocks(groupSheets(listed.map(inPlace), gameLocale), candidates.map(inPlace));
  const count = useGradual(listed.length, filter);
  const rendered = new Set(blocks.flatMap(({ sections }) => sections.flatMap(({ sheets }) => sheets)).slice(0, count));
  const changed = candidates.filter(({ state }) => state === 'changed');
  const { settings } = draft;
  /** Reviewed, so that it may show more than a person. */
  const { org } = watchlist;
  const nameOk = org !== null || isPersonalName(settings.teamName);
  const websiteOk = isWebsiteUrl(settings.websiteUrl);
  const discordOk = isDiscordInvite(settings.discordUrl);
  const isProfileValid = nameOk && websiteOk && discordOk;
  // What is wrong stays in view.
  const isProfileShown = isProfileOpen || !isProfileValid;
  const bar = useRef<HTMLElement>(null);
  useBarHeight(bar, candidates.length > 0);

  if (target.type === 'ephemeral_ruleset') {
    return (
      <Panel title={t('watch.gallery.heading')} icon={LayoutGrid}>
        <Notice>{t('watch.gallery.eventsUnsupported')}</Notice>
      </Panel>
    );
  }

  const set = (patch: Partial<GallerySettings>) => setDraft((current) => ({ ...current, settings: { ...current.settings, ...patch } }));
  const publishedDescription = (candidate: GalleryCandidate) => candidate.published?.description ?? '';
  const chooseAll = () =>
    setDraft((current) => ({
      ...current,
      sheets: Object.fromEntries(
        candidates.map((candidate) => [
          candidate.build.id,
          current.sheets[candidate.build.id] ?? { description: publishedDescription(candidate), update: false },
        ]),
      ),
    }));
  const updateAll = () =>
    setDraft((current) => ({
      ...current,
      sheets: Object.fromEntries(
        Object.entries(current.sheets).map(([id, sheet]) => [id, changed.some(({ build }) => build.id === id) ? { ...sheet, update: true } : sheet]),
      ),
    }));

  const onChanged = (error: unknown): boolean => {
    // The second one lapsed while the page was open. After loading, the page explains it.
    if (error instanceof ApiClientError && ['gallery_changed', 'org_representative_recheck_required'].includes(error.code ?? '')) void onReload();
    return false;
  };
  const openPreview = () => {
    const content = draftContent(draft, candidates);
    const version = galleryVersion(base);
    setDropped(null);
    setIsMerged(false);
    void run(
      'preview',
      async () => {
        const answer = await previewWatchGallery(watchlist.id, content);
        if (galleryMove(version, loaded.current) === 'none') setReview({ version, content, ...answer });
        else setDropped(version);
      },
      { onError: onChanged },
    );
  };
  const publish = () => {
    if (!review) return;
    void run(
      'publish',
      async () => {
        const next = await publishWatchGallery(watchlist.id, { ...review.content, expectedRevision: review.version.revision });
        setReview(null);
        restart(next);
        onDetails(next);
      },
      {
        success: t('watch.gallery.published'),
        onError: (error) => {
          // Loading the gallery again tells whether it was auto-publish, somebody else, or only a build.
          if (error instanceof ApiClientError && error.code === 'gallery_changed') setDropped(review.version);
          setReview(null);
          return onChanged(error);
        },
      },
    );
  };
  const withdraw = async () => {
    const confirmed = await confirm({
      title: t('watch.gallery.withdrawConfirm'),
      body: t('watch.gallery.withdrawNote'),
      confirm: t('watch.gallery.withdraw'),
      danger: true,
    });
    if (!confirmed) return;
    const before = loaded.current;
    await run(
      'withdraw',
      async () => {
        const next = await withdrawWatchGallery(watchlist.id);
        setDropped(null);
        setBase((current) => rebaseAfterWithdrawal(current, before, galleryVersion(next.gallery)));
        onDetails(next);
      },
      { success: t('watch.gallery.withdrawn') },
    );
  };

  const autoPublish = gallery?.autoPublish ?? null;
  const switchAutoPublish = async (enabled: boolean) => {
    if (enabled && gallery) {
      const confirmed = await confirm({
        title: t('watch.auto.confirmTitle'),
        effects: autoPublishTerms(t, details, gallery.settings).map((text) => ({ text })),
        confirm: t('watch.auto.turnOn'),
      });
      if (!confirmed) return;
    }
    await run('auto', async () => onDetails(await setGalleryAutoPublish(watchlist.id, enabled)), {
      success: t(enabled ? 'watch.auto.turnedOn' : 'watch.auto.turnedOff'),
      onError: () => void onReload(),
    });
  };

  const { representativeStatus } = watchlist;
  const representativeNotice = canManage && representativeStatus !== null && representativeStatus !== 'verified' && (
    <RepresentativeNotice status={representativeStatus} orgSlug={org?.slug} onReload={onReload} />
  );
  const isPublished = gallery?.isPublished ?? false;
  // Without a public gallery there is always something to publish. Else also what only a publication clears.
  const isBarShown = isDirty || (isPublished ? gallery!.endedSheets > 0 || gallery!.withheld.length > 0 : candidates.length > 0);
  const isPublic = gallery !== null && gallery.isPublished && !gallery.isHiddenByModerator && target.available;
  const canPublish = canManage && target.available && !gallery?.isHiddenByModerator && move === 'none';
  const url = gallery && galleryUrl(window.location.origin, gallery.id);

  return (
    <div className="space-y-4">
      <Panel
        title={t('watch.gallery.heading')}
        icon={LayoutGrid}
        description={t('watch.gallery.description')}
        actions={
          isPublic ? (
            <StateText tone="good" icon={CheckCircle2}>
              {t('watch.gallery.state.public')}
              {autoPublish?.enabled && ` · ${t(`watch.auto.state.${autoPublish.status}`)}`}
            </StateText>
          ) : (
            <StateText icon={EyeOff}>{t(gallery?.isPublished ? 'watch.gallery.state.stopped' : 'watch.gallery.state.private')}</StateText>
          )
        }
      >
        {gallery?.isHiddenByModerator && (
          <Notice tone="error" title={t('watch.gallery.hidden')}>
            {gallery.moderationReason && <p className="wrap-anywhere">{gallery.moderationReason}</p>}
          </Notice>
        )}
        {gallery?.isPublished && !target.available && <Notice tone="warning">{t('watch.gallery.targetGone')}</Notice>}
        {gallery && url && gallery.isPublished && (
          <>
            <CodeBlock title={t('watch.gallery.url')} code={url} />
            <details>
              <summary className="cursor-pointer text-xs font-semibold text-sky-300">{t('watch.gallery.embed')}</summary>
              <div className="mt-2">
                <GalleryEmbed galleryId={gallery.id} gallery={{ teamName: gallery.settings.teamName, publisherType: gallery.publisherType }} />
              </div>
            </details>
            <div className="flex flex-wrap items-center gap-2">
              {isPublic && (
                <a href={gallery.path} target="_blank" rel="noopener noreferrer" className={buttonClass('info')}>
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  {t('watch.gallery.open')}
                </a>
              )}
              {canManage && (
                <Button tone="danger" icon={EyeOff} busy={busy === 'withdraw'} disabled={busy !== null} onClick={() => void withdraw()}>
                  {t('watch.gallery.withdraw')}
                </Button>
              )}
              <span className="text-xs text-slate-400">
                <RelativeTime at={gallery.updatedAt} label="watch.gallery.updatedAt" />
              </span>
            </div>
          </>
        )}
        {gallery && !gallery.isPublished && <p className="text-xs text-slate-400">{t('watch.gallery.sameUrl')}</p>}
        <AutoPublishSwitch
          gallery={gallery}
          // Like a withdrawal, turning it off takes nothing but the role.
          canTurnOff={watchlist.canManage}
          canTurnOn={canManage && isPublic && (representativeStatus === null || representativeStatus === 'verified')}
          busy={busy !== null}
          onChange={(enabled) => void switchAutoPublish(enabled)}
        />
        {!watchlist.canManage && <Notice>{t('watch.gallery.managersOnly')}</Notice>}
      </Panel>

      {gallery?.isPublished && gallery.endedSheets > 0 && (
        <Notice tone="warning" title={t('watch.gallery.ended', { count: gallery.endedSheets })}>
          <p>{t('watch.gallery.endedNote')}</p>
        </Notice>
      )}

      {representativeNotice}

      {gallery && gallery.withheld.length > 0 && (
        <Notice tone="warning" title={t('watch.gallery.withheld')}>
          <WithheldFields fields={gallery.withheld} />
          <p>{t(org ? 'watch.gallery.withheldNote.org' : 'watch.gallery.withheldNote.personal')}</p>
          {org && canManage && gallery.withheld.includes('teamName') && <p>{t('watch.gallery.withheldOrgName')}</p>}
          <p>{t(isPublic ? 'watch.gallery.withheldPublic' : 'watch.gallery.withheldPrivate')}</p>
          <p className="font-semibold">{t('watch.gallery.withheldStored')}</p>
        </Notice>
      )}

      {dropReason !== 'none' && !(isOutdated && isDirty) && (
        <Notice tone="warning">{t(dropReason === 'auto' ? 'watch.auto.reviewAgain' : 'watch.gallery.reviewAgain')}</Notice>
      )}
      {isMerged && isDirty && dropReason !== 'auto' && <Notice>{t('watch.auto.merged')}</Notice>}
      {isOutdated && isDirty && (
        <Notice tone="warning" title={t('watch.gallery.outdated')}>
          <Button tone="attention" icon={RefreshCw} onClick={() => restart(details)}>
            {t('watch.gallery.reload')}
          </Button>
        </Notice>
      )}

      <Panel title={t('watch.gallery.display')}>
        <fieldset disabled={!canManage} className="grid gap-x-6 gap-y-3 text-xs disabled:opacity-60 sm:grid-cols-3">
          <Check
            label={t('watch.gallery.showPlayerNames')}
            note={t(org ? 'watch.gallery.showPlayerNamesNote.org' : 'watch.gallery.showPlayerNamesNote')}
            checked={settings.showPlayerNames}
            onChange={(showPlayerNames) => set({ showPlayerNames })}
          />
          <Check
            label={t('watch.gallery.showDates')}
            note={t('watch.gallery.showDatesNote')}
            checked={settings.showDates}
            onChange={(showDates) => set({ showDates })}
          />
          <ViolationChoice value={settings.violationDisplay} onChange={(violationDisplay) => set({ violationDisplay })} />
        </fieldset>
      </Panel>

      <Panel
        title={t('watch.gallery.profile')}
        actions={
          <Button icon={canManage ? Pencil : undefined} aria-expanded={isProfileShown} disabled={!isProfileValid} onClick={() => setIsProfileOpen(!isProfileShown)}>
            {t(isProfileShown ? 'common.close' : canManage ? 'watch.gallery.profileEdit' : 'watch.build.details')}
          </Button>
        }
      >
        {isProfileShown ? (
          <>
            <p className="text-xs leading-relaxed text-slate-400">{t(org ? 'watch.gallery.profileNote.org' : 'watch.gallery.profileNote.personal')}</p>
            <fieldset disabled={!canManage} className="grid gap-3 disabled:opacity-60 sm:grid-cols-2">
              {org ? (
                <>
                  <div className="text-xs sm:col-span-2">
                    <Check
                      label={t('watch.gallery.showOrgName', { name: org.name })}
                      note={t('watch.gallery.showOrgNameNote')}
                      checked={settings.teamName !== null}
                      onChange={(isNamed) => set({ teamName: isNamed ? org.name : null })}
                    />
                  </div>
                  <TextField
                    label={t('watch.gallery.website')}
                    value={settings.websiteUrl}
                    max={500}
                    placeholder="https://"
                    error={websiteOk ? null : t('watch.gallery.websiteInvalid')}
                    onChange={(websiteUrl) => set({ websiteUrl })}
                  />
                  <TextField
                    label={t('watch.gallery.discord')}
                    value={settings.discordUrl}
                    max={500}
                    placeholder="https://discord.gg/"
                    error={discordOk ? null : t('watch.gallery.discordInvalid')}
                    onChange={(discordUrl) => set({ discordUrl })}
                  />
                  <div className="sm:col-span-2">
                    <TextField
                      label={t('watch.gallery.introduction')}
                      value={settings.introduction}
                      max={INTRODUCTION_MAX}
                      multiline
                      onChange={(introduction) => set({ introduction })}
                    />
                  </div>
                </>
              ) : (
                <TextField
                  label={t('watch.gallery.publisherName')}
                  value={settings.teamName}
                  // More than allowed, because the browser counts otherwise: the limit is in code points.
                  max={2 * PUBLISHER_NAME_MAX}
                  error={nameOk ? null : t('watch.gallery.publisherNameInvalid')}
                  onChange={(teamName) => set({ teamName })}
                />
              )}
            </fieldset>
          </>
        ) : (
          <PublisherSummary settings={settings} isOrganization={org !== null} />
        )}
      </Panel>

      <Panel
        title={t('watch.gallery.builds')}
        description={t('watch.gallery.buildsNote')}
      >
        {candidates.length === 0 ? (
          <p className="text-xs text-slate-400">{t('watch.gallery.noBuilds')}</p>
        ) : (
          <>
            <ContextBar ref={bar} label={t('watch.gallery.builds')} place={STICKY_TOP.page} className="flex-wrap">
              <BuildFilter
                value={filter}
                options={CANDIDATE_FILTERS.map((value) => ({
                  value,
                  label: t(value === 'all' ? 'watch.builds.all' : `watch.gallery.filter.${value}`, {
                    count: candidates.filter((candidate) => matchesFilter(candidate, value, draft)).length,
                  }),
                }))}
                onChange={(value) => {
                  setFilter(value);
                  setTouched(new Set());
                }}
              />
              <p role="status" className="min-w-0 px-1 text-xs text-slate-300">
                {t('watch.gallery.selected', { chosen: chosen.length, count: candidates.length })}
              </p>
              {canManage && (
                <ActionMenu
                  label={t('watch.gallery.bulk')}
                  icon={ListChecks}
                  className="ml-auto"
                  listClass="right-0 z-30 w-64 max-w-full"
                  items={[
                    {
                      key: 'all',
                      label: t('watch.gallery.chooseAll'),
                      icon: CheckCheck,
                      disabled: chosen.length === candidates.length,
                      onSelect: chooseAll,
                    },
                    {
                      key: 'update',
                      label: t('watch.gallery.updateAll'),
                      icon: RefreshCw,
                      disabled: !changed.some(({ build }) => draft.sheets[build.id] && !draft.sheets[build.id]!.update),
                      onSelect: updateAll,
                    },
                  ]}
                />
              )}
            </ContextBar>
            {listed.length === 0 && <p className="text-xs text-slate-400">{t('watch.gallery.filter.none')}</p>}
            <div className="space-y-4">
              <KillerGroups blocks={blocks} gameLocale={gameLocale} headings={['h3', 'h4', 'h5']}>
                {({ sheets }, place) =>
                  sheets
                    .filter((entry) => rendered.has(entry))
                    .map(({ candidate }) => (
                      <GalleryCandidateCard
                        key={candidate.build.id}
                        candidate={candidate}
                        chosen={draft.sheets[candidate.build.id] ?? null}
                        rules={rules}
                        target={target}
                        disabled={!canManage}
                        allowsDescription={org !== null}
                        onChange={setSheet}
                        {...place}
                      />
                    ))
                }
              </KillerGroups>
            </div>
          </>
        )}
      </Panel>

      {canManage && isBarShown && (
        <div data-publish-bar className="sticky bottom-[calc(4.25rem+env(safe-area-inset-bottom))] z-30 lg:bottom-3">
          <ContextBar label={t('watch.gallery.bar.label')} sticky={false} className="flex-wrap justify-end">
            <p role="status" className="min-w-0 flex-[1_1_10rem] px-1 text-xs font-semibold text-slate-200">
              {chosen.length === 0
                ? t('watch.gallery.chooseOne')
                : !isPublished
                  ? t('watch.gallery.selected', { chosen: chosen.length, count: candidates.length })
                  : t(isDirty ? 'watch.gallery.bar.changes' : 'watch.gallery.bar.upkeep', { count: changeCount })}
            </p>
            {isDirty && (
              <Button disabled={busy !== null} onClick={() => restart(details)}>
                {t('watch.gallery.discard')}
              </Button>
            )}
            <Button
              tone="primary"
              icon={Eye}
              busy={busy === 'preview'}
              disabled={!canPublish || busy !== null || chosen.length === 0 || !isProfileValid}
              onClick={openPreview}
            >
              {t('watch.gallery.preview')}
            </Button>
          </ContextBar>
        </div>
      )}

      {review && (
        <PreviewDialog
          review={review}
          rulesetName={targetName(t, target, gameLocale)}
          endedSheets={gallery?.isPublished ? gallery.endedSheets : 0}
          resumesAutoPublish={gallery !== null && !gallery.isPublished && gallery.autoPublish.enabled}
          withheld={gallery?.withheld ?? []}
          representativeNotice={representativeNotice}
          busy={busy === 'publish'}
          onClose={() => setReview(null)}
          onPublish={publish}
        />
      )}
    </div>
  );
}

/** Takes effect at once, unlike everything else on this tab. */
function AutoPublishSwitch({
  gallery,
  canTurnOn,
  canTurnOff,
  busy,
  onChange,
}: {
  gallery: WatchGallery | null;
  canTurnOn: boolean;
  canTurnOff: boolean;
  busy: boolean;
  onChange: (enabled: boolean) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const id = useId();
  const { enabled, pauseReason: pause } = gallery?.autoPublish ?? { enabled: false, pauseReason: null };
  const status = !gallery
    ? t('watch.auto.status.first')
    : !enabled
      ? t(gallery.isPublished ? 'watch.auto.status.off' : 'watch.auto.status.closed')
      : pause
        ? t('watch.auto.status.paused', { reason: pauseReason(t, pause) })
        : t('watch.auto.status.active');
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl border border-slate-800 bg-[#0b0f19] p-3 text-xs">
      <div className="min-w-0 flex-[1_1_14rem] space-y-0.5">
        <p id={`${id}-label`} className="font-semibold text-slate-200">
          {t('watch.auto.label')}
        </p>
        <p id={`${id}-status`} className={pause ? 'text-amber-200' : 'text-slate-400'}>
          {status}
        </p>
      </div>
      {pause === 'enabler_lost' && (
        <Button tone="attention" disabled={!canTurnOn || busy} onClick={() => onChange(true)}>
          {t('watch.auto.takeOver')}
        </Button>
      )}
      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-status`}
        disabled={busy || !(enabled ? canTurnOff : canTurnOn)}
        onClick={() => onChange(!enabled)}
        className={`relative h-6 w-11 shrink-0 rounded-full border transition disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS_OUTLINE} ${
          enabled ? 'border-sky-500 bg-sky-700' : 'border-slate-600 bg-slate-800'
        }`}
      >
        <span aria-hidden="true" className={`absolute top-0.5 left-0.5 h-4.5 w-4.5 rounded-full bg-white transition ${enabled ? 'translate-x-5' : ''}`} />
      </button>
    </div>
  );
}

/** Why the organization cannot publish, and where its owner renews the check. */
function RepresentativeNotice({
  status,
  orgSlug,
  onReload,
}: {
  status: NonNullable<WatchlistDetails['watchlist']['representativeStatus']>;
  orgSlug: string | undefined;
  onReload: () => Promise<void>;
}): React.JSX.Element {
  const { t } = useI18n();
  const { auth } = useApp();
  const isOwner = auth.memberships.some((membership) => membership.orgSlug === orgSlug && membership.role === 'owner');
  return (
    <Notice tone="warning" title={t('watch.gallery.representative')}>
      <p>{describeRepresentative({ status }, t)}</p>
      <p>{t('watch.gallery.representativeNote')}</p>
      {!isOwner && <p>{t('eligibility.representative.askOwner')}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {/* In a new tab, so that what is not published yet stays here. */}
        <Link to="/organizer" target="_blank" rel="noopener noreferrer" className={buttonClass('info')}>
          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          {t(isOwner ? 'eligibility.representative.recheckButton' : 'watch.gallery.representativeOpen')}
        </Link>
        <Button icon={RefreshCw} onClick={() => void onReload()}>
          {t('common.refresh')}
        </Button>
      </div>
    </Notice>
  );
}

/** The whole gallery for another website. Parts of it are made on the public page, where the filters are. */
function GalleryEmbed({ galleryId, gallery }: { galleryId: string; gallery: EmbeddedGallery }): React.JSX.Element {
  const { t } = useI18n();
  const embed = useGalleryEmbed(galleryId, gallery, WHOLE_GALLERY);
  return (
    <div className="space-y-2">
      <p className="text-xs text-slate-400">{t('watch.gallery.embedNote')}</p>
      <GalleryEmbedFields embed={embed}>
        <CodeBlock title="HTML" code={embed.code} wrap />
      </GalleryEmbedFields>
      <p className="text-xs text-slate-400">{t('watch.gallery.embedFixedHint')}</p>
    </div>
  );
}

function TextField({
  label,
  value,
  max,
  multiline = false,
  placeholder,
  error = null,
  onChange,
}: {
  label: string;
  value: string | null;
  max: number;
  multiline?: boolean;
  placeholder?: string;
  error?: string | null;
  onChange: (value: string | null) => void;
}): React.JSX.Element {
  const id = useId();
  const field = {
    value: value ?? '',
    maxLength: max,
    placeholder,
    'aria-invalid': error !== null,
    'aria-describedby': error ? id : undefined,
    className: `mt-1 ${inputClass}`,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange(e.target.value || null),
  };
  return (
    <div className="space-y-1 text-xs">
      <label className="block font-semibold text-slate-400">
        {label}
        {multiline ? <textarea rows={3} {...field} /> : <input type="text" {...field} />}
      </label>
      {error && (
        <p id={id} role="alert" className="text-rose-300">
          {error}
        </p>
      )}
    </div>
  );
}

function Check({ label, note, checked, onChange }: { label: string; note: string; checked: boolean; onChange: (checked: boolean) => void }): React.JSX.Element {
  return (
    <label className="flex cursor-pointer items-start gap-2.5">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 h-4 w-4 shrink-0" />
      <span>
        <span className="block font-semibold text-slate-200">{label}</span>
        <span className="block leading-relaxed text-slate-400">{note}</span>
      </span>
    </label>
  );
}

/** What visitors see of a published build that breaks the latest rules. */
function ViolationChoice({ value, onChange }: { value: GalleryViolationDisplay; onChange: (value: GalleryViolationDisplay) => void }): React.JSX.Element {
  const { t } = useI18n();
  const id = useId();
  return (
    <div className="space-y-1">
      <label className="block space-y-1 font-semibold text-slate-200">
        <span>{t('watch.gallery.violations')}</span>
        <select
          value={value}
          aria-describedby={id}
          onChange={(e) => onChange(e.target.value as GalleryViolationDisplay)}
          className={inputClass}
        >
          {VIOLATION_DISPLAYS.map((option) => (
            <option key={option} value={option}>
              {t(`watch.gallery.violations.${option}`)}
            </option>
          ))}
        </select>
      </label>
      <p id={id} className="leading-relaxed text-slate-400">
        {t(`watch.gallery.violations.${value}Note`)}
      </p>
    </div>
  );
}

/** What the gallery will say about its publisher. The status comes first, as visitors see it. */
function PublisherSummary({ settings, isOrganization }: { settings: GallerySettings; isOrganization: boolean }): React.JSX.Element {
  const { t } = useI18n();
  const type = !settings.teamName?.trim() ? 'anonymous' : isOrganization ? 'organization' : 'unverified';
  const more = (['introduction', 'websiteUrl', 'discordUrl'] as const).filter((field) => settings[field]?.trim());
  return (
    <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-slate-300">
      <PublisherStatus type={type} />
      {type !== 'anonymous' && <bdi className="wrap-anywhere min-w-0 font-semibold">{settings.teamName}</bdi>}
      {more.length > 0 && <span className="text-slate-400">· {more.map((field) => t(`watch.gallery.withheld.${field}`)).join(t('common.listSeparator'))}</span>}
    </p>
  );
}
