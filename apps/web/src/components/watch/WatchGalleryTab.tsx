import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useBlocker } from '@tanstack/react-router';
import { CheckCircle2, ExternalLink, Eye, EyeOff, LayoutGrid, RefreshCw } from 'lucide-react';
import { PUBLISHER_NAME_MAX } from '@rbd/core';
import { useI18n } from '../../i18n';
import { ApiClientError, previewWatchGallery, publishWatchGallery, withdrawWatchGallery } from '../../lib/api';
import { useApp } from '../../lib/context';
import { describeRepresentative } from '../../lib/eligibility';
import {
  CANDIDATE_FILTERS,
  type CandidateFilter,
  type DraftBase,
  draftContent,
  type GalleryCandidate,
  galleryCandidates,
  type GalleryDraft,
  type GallerySearch,
  galleryUrl,
  groupSheets,
  headingBlocks,
  initialDraft,
  INTRODUCTION_MAX,
  isDiscordInvite,
  isPersonalName,
  isWebsiteUrl,
  matchesFilter,
  rebaseAfterWithdrawal,
} from '../../lib/gallery';
import { useSignOutGuard } from '../../lib/signOut';
import type { GalleryContent, GallerySettings, GalleryViolationDisplay, PublicGallery, WatchGallery, WatchlistDetails } from '../../lib/types';
import { useAction } from '../../lib/useAction';
import { useGradual } from '../../lib/useGradual';
import { useWatchRules } from '../../lib/useWatchRules';
import { targetName } from '../../lib/watch';
import { useConfirm } from '../ConfirmDialog';
import { Dialog } from '../Dialog';
import { type EmbeddedGallery, GalleryEmbedFields, useGalleryEmbed } from '../gallery/GalleryEmbedFields';
import { GalleryView } from '../gallery/GalleryView';
import { KillerGroups } from '../KillerGroup';
import { CodeBlock } from '../CodeBlock';
import { Button, buttonClass, inputClass, Notice, Panel, StateText } from '../ui';
import { BuildFilter } from './BuildFilter';
import { GalleryCandidateCard } from './GalleryCandidateCard';
import { RelativeTime } from './WatchStatus';

const WHOLE_GALLERY: GallerySearch = {};
const VIOLATION_DISPLAYS: readonly GalleryViolationDisplay[] = ['collapse', 'warn', 'hide'];

interface Review {
  /** The gallery that the preview was made for. Another one needs another review. */
  expectedRevision: number;
  /** What was reviewed is what gets published, even if a build changes while the dialog is open. */
  content: GalleryContent;
  preview: PublicGallery;
  hiddenSheets: number;
}

/** Chooses what the public sees of the watchlist. Nothing here is published before the preview is confirmed. */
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
  // The revision that the draft started from. A newer one waits until the person decides.
  const [base, setBase] = useState<DraftBase>(() => ({ revision: gallery?.revision ?? 0, draft: initialDraft(details) }));
  const [draft, setDraft] = useState<GalleryDraft>(base.draft);
  const [review, setReview] = useState<Review | null>(null);
  /** A preview was dropped because the gallery changed under it. */
  const [reviewDropped, setReviewDropped] = useState(false);
  const [filter, setFilter] = useState<CandidateFilter>('all');
  /** Changed by hand since the filter was chosen. These stay, so that a click never removes what it was on. */
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());

  /** The gallery's revision as last loaded, also for what goes on after a request. */
  const loadedRevision = useRef(0);
  loadedRevision.current = gallery?.revision ?? 0;

  const restart = (from: WatchlistDetails) => {
    const next = { revision: from.gallery?.revision ?? 0, draft: initialDraft(from) };
    setBase(next);
    setDraft(next.draft);
    setTouched(new Set());
  };
  const isDirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(base.draft), [draft, base]);
  const isOutdated = (gallery?.revision ?? 0) !== base.revision;
  useEffect(() => {
    if (isOutdated && !isDirty) restart(details);
  });
  // One's own publication also brings a new revision, perhaps before its answer.
  const isReviewStale = review !== null && busy !== 'publish' && review.expectedRevision !== (gallery?.revision ?? 0);
  useEffect(() => {
    if (!isReviewStale) return;
    setReview(null);
    setReviewDropped(true);
  }, [isReviewStale]);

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
    const expectedRevision = base.revision;
    setReviewDropped(false);
    void run(
      'preview',
      async () => {
        const answer = await previewWatchGallery(watchlist.id, content);
        if (loadedRevision.current === expectedRevision) setReview({ expectedRevision, content, ...answer });
        else setReviewDropped(true);
      },
      { onError: onChanged },
    );
  };
  const publish = () => {
    if (!review) return;
    void run(
      'publish',
      async () => {
        const next = await publishWatchGallery(watchlist.id, { ...review.content, expectedRevision: review.expectedRevision });
        setReview(null);
        restart(next);
        onDetails(next);
      },
      {
        success: t('watch.gallery.published'),
        onError: (error) => {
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
    const before = loadedRevision.current;
    await run(
      'withdraw',
      async () => {
        const next = await withdrawWatchGallery(watchlist.id);
        setBase((current) => rebaseAfterWithdrawal(current, before, next.gallery?.revision ?? 0));
        onDetails(next);
      },
      { success: t('watch.gallery.withdrawn') },
    );
  };

  const { representativeStatus } = watchlist;
  const representativeNotice = canManage && representativeStatus !== null && representativeStatus !== 'verified' && (
    <RepresentativeNotice status={representativeStatus} orgSlug={org?.slug} onReload={onReload} />
  );
  const isPublic = gallery !== null && gallery.isPublished && !gallery.isHiddenByModerator && target.available;
  const canPublish = canManage && target.available && !gallery?.isHiddenByModerator && !isOutdated;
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

      {reviewDropped && !(isOutdated && isDirty) && <Notice tone="warning">{t('watch.gallery.reviewAgain')}</Notice>}
      {isOutdated && isDirty && (
        <Notice tone="warning" title={t('watch.gallery.outdated')}>
          <Button tone="attention" icon={RefreshCw} onClick={() => restart(details)}>
            {t('watch.gallery.reload')}
          </Button>
        </Notice>
      )}

      <Panel
        title={t('watch.gallery.builds')}
        description={t('watch.gallery.buildsNote')}
        actions={
          <div className="flex flex-wrap gap-2">
            {canManage && changed.some(({ build }) => draft.sheets[build.id] && !draft.sheets[build.id]!.update) && (
              <Button tone="attention" icon={RefreshCw} onClick={updateAll}>
                {t('watch.gallery.updateAll')}
              </Button>
            )}
            {canManage && chosen.length < candidates.length && <Button onClick={chooseAll}>{t('watch.gallery.chooseAll')}</Button>}
          </div>
        }
      >
        {candidates.length === 0 ? (
          <p className="text-xs text-slate-400">{t('watch.gallery.noBuilds')}</p>
        ) : (
          <>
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
            {listed.length === 0 && <p className="text-xs text-slate-400">{t('watch.gallery.filter.none')}</p>}
            <div className="space-y-4">
              <KillerGroups blocks={blocks} gameLocale={gameLocale} surface="page" headings={['h3', 'h4', 'h5']}>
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

      <Panel title={t('watch.gallery.profile')} description={t(org ? 'watch.gallery.profileNote.org' : 'watch.gallery.profileNote.personal')}>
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
      </Panel>

      <Panel title={t('watch.gallery.display')}>
        <fieldset disabled={!canManage} className="space-y-4 text-xs disabled:opacity-60">
          <Check label={t('watch.gallery.showPlayerNames')} note={t(org ? 'watch.gallery.showPlayerNamesNote.org' : 'watch.gallery.showPlayerNamesNote')} checked={settings.showPlayerNames} onChange={(showPlayerNames) => set({ showPlayerNames })} />
          <Check label={t('watch.gallery.showDates')} note={t('watch.gallery.showDatesNote')} checked={settings.showDates} onChange={(showDates) => set({ showDates })} />
          <Choice
            label={t('watch.gallery.violations')}
            value={settings.violationDisplay}
            options={VIOLATION_DISPLAYS.map((value) => ({
              value,
              label: t(`watch.gallery.violations.${value}`),
              note: t(`watch.gallery.violations.${value}Note`),
            }))}
            onChange={(violationDisplay) => set({ violationDisplay })}
          />
        </fieldset>
      </Panel>

      {canManage && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {isDirty && (
            <Button disabled={busy !== null} onClick={() => restart(details)}>
              {t('watch.gallery.discard')}
            </Button>
          )}
          <Button
            tone="primary"
            icon={Eye}
            busy={busy === 'preview'}
            disabled={!canPublish || busy !== null || chosen.length === 0 || !nameOk || !websiteOk || !discordOk || (isPublic && !isDirty && gallery.endedSheets === 0 && gallery.withheld.length === 0)}
            onClick={openPreview}
          >
            {t('watch.gallery.preview')}
          </Button>
          {chosen.length === 0 && candidates.length > 0 && <p className="w-full text-right text-xs text-slate-400">{t('watch.gallery.chooseOne')}</p>}
        </div>
      )}

      {review && (
        <PreviewDialog
          review={review}
          rulesetName={targetName(t, target, gameLocale)}
          isUnlisted={target.isUnlisted}
          isUpdate={gallery?.isPublished ?? false}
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

function WithheldFields({ fields }: { fields: WatchGallery['withheld'] }): React.JSX.Element {
  const { t } = useI18n();
  return <p>{fields.map((field) => t(`watch.gallery.withheld.${field}`)).join(t('common.listSeparator'))}</p>;
}

/** The last step before anything is published. */
export function PreviewDialog({
  review: { preview, hiddenSheets },
  rulesetName,
  isUnlisted,
  isUpdate,
  withheld,
  representativeNotice,
  busy,
  onClose,
  onPublish,
}: {
  review: Review;
  rulesetName: string;
  isUnlisted: boolean;
  isUpdate: boolean;
  /** What this publication deletes from what is stored. */
  withheld: WatchGallery['withheld'];
  /** What keeps the organization from publishing. The preview itself does not depend on it. */
  representativeNotice: React.ReactNode;
  busy: boolean;
  onClose: () => void;
  onPublish: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const [view, setView] = useState<GallerySearch>({});
  return (
    <Dialog
      title={t('watch.gallery.previewTitle')}
      onClose={onClose}
      wide
      keepOpen
      footer={
        <>
          <Button onClick={onClose}>{t('watch.gallery.back')}</Button>
          <Button tone="primary" busy={busy} disabled={Boolean(representativeNotice)} onClick={onPublish}>
            {t(isUpdate ? 'watch.gallery.update' : 'watch.gallery.publish')}
          </Button>
        </>
      }
    >
      {representativeNotice}
      {isUnlisted && (
        <Notice tone="warning" title={t('watch.gallery.unlisted')}>
          <p>{t('watch.gallery.unlistedNote', { name: rulesetName, path: preview.ruleset.path })}</p>
        </Notice>
      )}
      {withheld.length > 0 && (
        <Notice tone="warning" title={t('watch.gallery.withheldDelete')}>
          <WithheldFields fields={withheld} />
          <p>{t('watch.gallery.withheldDeleteNote')}</p>
        </Notice>
      )}
      <Notice>
        <ul className="list-disc space-y-1 pl-4">
          <li>{t('watch.gallery.linkNote')}</li>
          <li>{t('watch.gallery.pngNote')}</li>
        </ul>
      </Notice>
      {hiddenSheets > 0 && <Notice tone="warning">{t('watch.gallery.hiddenSheets', { count: hiddenSheets })}</Notice>}
      <GalleryView data={preview} view={view} onView={setView} surface="preview" />
    </Dialog>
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

function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string; note?: string }>;
  onChange: (value: T) => void;
}): React.JSX.Element {
  const name = useId();
  return (
    <fieldset className="space-y-2">
      <legend className="font-semibold text-slate-400">{label}</legend>
      <div className="grid gap-2 sm:grid-cols-3">
        {options.map((option) => (
          <label
            key={option.value}
            className={`flex cursor-pointer items-start gap-2 rounded-xl border p-3 transition focus-within:ring-2 focus-within:ring-sky-500/60 ${
              option.value === value ? 'border-sky-500 bg-sky-950/40' : 'border-slate-800 hover:border-slate-600'
            }`}
          >
            <input type="radio" name={name} checked={option.value === value} onChange={() => onChange(option.value)} className="mt-0.5" />
            <span className="min-w-0 space-y-1">
              <span className="block font-bold text-slate-100">{option.label}</span>
              {option.note && <span className="block leading-relaxed text-slate-400">{option.note}</span>}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
