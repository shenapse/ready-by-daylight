import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useBlocker } from '@tanstack/react-router';
import { CheckCircle2, CircleDashed, ExternalLink, Eye, EyeOff, ImagePlus, LayoutGrid, RefreshCw, Trash2 } from 'lucide-react';
import { formatMessage, useI18n } from '../../i18n';
import { ApiClientError, previewWatchGallery, publishWatchGallery, withdrawWatchGallery } from '../../lib/api';
import { useApp } from '../../lib/context';
import {
  DESCRIPTION_MAX,
  type DraftBase,
  draftContent,
  embedCode,
  type GalleryCandidate,
  galleryCandidates,
  type GalleryDraft,
  galleryKind,
  type GallerySearch,
  galleryUrl,
  initialDraft,
  INTRODUCTION_MAX,
  isDiscordInvite,
  isWebsiteUrl,
  readLogo,
  rebaseAfterWithdrawal,
  TEAM_NAME_MAX,
} from '../../lib/gallery';
import { useSignOutGuard } from '../../lib/signOut';
import type { GalleryContent, GallerySettings, GalleryViolationDisplay, PublicGallery, WatchlistDetails } from '../../lib/types';
import { useAction } from '../../lib/useAction';
import { diffBuilds, targetName } from '../../lib/watch';
import { useConfirm } from '../ConfirmDialog';
import { Dialog } from '../Dialog';
import { GalleryView } from '../gallery/GalleryView';
import { CodeBlock } from '../ProjectMcpPanel';
import { Badge, Button, buttonClass, inputClass, Notice, Panel, StateText } from '../ui';
import { BuildDiffList } from './WatchBuildDiff';
import { BuildStateText, RelativeTime } from './WatchStatus';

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
  const { t, locale, locales } = useI18n();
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
  const [embedLocale, setEmbedLocale] = useState(locale);
  const [logoFailed, setLogoFailed] = useState(false);
  const logoInput = useRef<HTMLInputElement>(null);

  /** The gallery's revision as last loaded, also for what goes on after a request. */
  const loadedRevision = useRef(0);
  loadedRevision.current = gallery?.revision ?? 0;

  const restart = (from: WatchlistDetails) => {
    const next = { revision: from.gallery?.revision ?? 0, draft: initialDraft(from) };
    setBase(next);
    setDraft(next.draft);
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

  const candidates = useMemo(() => galleryCandidates({ builds, gallery }), [builds, gallery]);
  const fullMatches = builds.filter(({ build }) => build.mode === 'full_squad').length;
  const chosen = candidates.filter(({ build }) => draft.sheets[build.id]);
  const changed = candidates.filter(({ state, canTakeCurrent }) => state === 'changed' && canTakeCurrent);
  const { settings } = draft;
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
  const setSheet = (buildId: string, sheet: GalleryDraft['sheets'][string] | null) =>
    setDraft(({ sheets: { [buildId]: _, ...others }, ...rest }) => ({ ...rest, sheets: sheet ? { ...others, [buildId]: sheet } : others }));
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
    if (error instanceof ApiClientError && error.code === 'gallery_changed') void onReload();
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
  const chooseLogo = async (file: File) => {
    setLogoFailed(false);
    try {
      set({ logo: await readLogo(file) });
    } catch {
      setLogoFailed(true);
    }
  };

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
              <div className="mt-2 space-y-2">
                <p className="text-xs text-slate-400">{t('watch.gallery.embedNote')}</p>
                <label className="flex flex-wrap items-center gap-2 text-xs font-semibold text-slate-400">
                  {t('watch.gallery.embedLanguage')}
                  <select
                    value={embedLocale}
                    onChange={(e) => setEmbedLocale(e.target.value)}
                    className="rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-slate-100 focus:border-sky-500 focus:outline-none"
                  >
                    {locales.map(({ code, nativeName }) => (
                      <option key={code} value={code}>
                        {nativeName}
                      </option>
                    ))}
                  </select>
                </label>
                <CodeBlock
                  title="HTML"
                  code={embedCode(
                    window.location.origin,
                    gallery.id,
                    gallery.settings.teamName ?? formatMessage(embedLocale, 'gallery.title'),
                    embedLocale,
                  )}
                />
                <p className="text-xs text-slate-400">{t('watch.gallery.embedHeight')}</p>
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
        {fullMatches > 0 && <Notice>{t('watch.gallery.fullMatches', { count: fullMatches })}</Notice>}
        {candidates.length === 0 ? (
          <p className="text-xs text-slate-400">{t('watch.gallery.noBuilds')}</p>
        ) : (
          <ul className="space-y-2">
            {candidates.map((candidate) => (
              <CandidateRow
                key={candidate.build.id}
                candidate={candidate}
                chosen={draft.sheets[candidate.build.id] ?? null}
                isPublished={gallery?.isPublished ?? false}
                disabled={!canManage}
                gameLocale={gameLocale}
                onChange={(sheet) => setSheet(candidate.build.id, sheet)}
              />
            ))}
          </ul>
        )}
      </Panel>

      <Panel title={t('watch.gallery.profile')} description={t('watch.gallery.profileNote')}>
        <fieldset disabled={!canManage} className="grid gap-3 disabled:opacity-60 sm:grid-cols-2">
          <TextField label={t('watch.gallery.teamName')} value={settings.teamName} max={TEAM_NAME_MAX} onChange={(teamName) => set({ teamName })} />
          <div className="space-y-1 text-xs">
            <span className="font-semibold text-slate-400">{t('watch.gallery.logo')}</span>
            <div className="flex items-center gap-2">
              {settings.logo && <img src={settings.logo} alt="" className="h-10 w-10 rounded-lg object-contain" />}
              <input
                ref={logoInput}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                aria-label={t('watch.gallery.logo')}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) void chooseLogo(file);
                }}
              />
              <Button icon={ImagePlus} onClick={() => logoInput.current?.click()}>
                {t('watch.gallery.chooseLogo')}
              </Button>
              {settings.logo && (
                <Button icon={Trash2} onClick={() => set({ logo: null })}>
                  {t('common.remove')}
                </Button>
              )}
            </div>
            {logoFailed && (
              <p role="alert" className="text-rose-300">
                {t('watch.gallery.logoFailed')}
              </p>
            )}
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
        </fieldset>
      </Panel>

      <Panel title={t('watch.gallery.display')}>
        <fieldset disabled={!canManage} className="space-y-4 text-xs disabled:opacity-60">
          <Check label={t('watch.gallery.showPlayerNames')} note={t('watch.gallery.showPlayerNamesNote')} checked={settings.showPlayerNames} onChange={(showPlayerNames) => set({ showPlayerNames })} />
          <Check label={t('watch.gallery.showDates')} note={t('watch.gallery.showDatesNote')} checked={settings.showDates} onChange={(showDates) => set({ showDates })} />
          <Choice
            label={t('watch.gallery.defaultGroup')}
            value={settings.defaultGroup}
            options={(['killer', 'side'] as const).map((value) => ({ value, label: t(`gallery.group.by.${value}`) }))}
            onChange={(defaultGroup) => set({ defaultGroup })}
          />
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
            disabled={!canPublish || busy !== null || chosen.length === 0 || !websiteOk || !discordOk || (isPublic && !isDirty && gallery.endedSheets === 0)}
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
          busy={busy === 'publish'}
          onClose={() => setReview(null)}
          onPublish={publish}
        />
      )}
    </div>
  );
}

function CandidateRow({
  candidate: { build, published, state, canTakeCurrent },
  chosen,
  isPublished,
  disabled,
  gameLocale,
  onChange,
}: {
  candidate: GalleryCandidate;
  chosen: GalleryDraft['sheets'][string] | null;
  /** Whether the gallery itself is public. */
  isPublished: boolean;
  disabled: boolean;
  gameLocale: string;
  onChange: (sheet: GalleryDraft['sheets'][string] | null) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const takesCurrent = !published || (canTakeCurrent && (state !== 'changed' || chosen?.update === true));
  const shown = takesCurrent ? build : published;
  return (
    <li className="space-y-2 rounded-xl border border-slate-800 bg-[#0b0f19] p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <label className="flex min-w-0 cursor-pointer items-center gap-2.5">
          <input
            type="checkbox"
            checked={chosen !== null}
            disabled={disabled}
            onChange={(e) => onChange(e.target.checked ? { description: published?.description ?? '', update: false } : null)}
            className="h-4 w-4 shrink-0"
          />
          <span className="wrap-anywhere min-w-0">
            <span className="font-bold text-slate-100">{build.title}</span>{' '}
            <span className="text-slate-400">{t(`gallery.kind.${galleryKind(shown.build)}`)}</span>
          </span>
        </label>
        <span className="flex flex-wrap items-center gap-2">
          {/* The published copy is checked on its own: a fixed draft does not make it valid. */}
          <BuildStateText status={shown.status} count={shown.violationCount} />
          {isPublished && published ? (
            state === 'changed' ? (
              <Badge tone="warning">{t('watch.gallery.sheet.changed')}</Badge>
            ) : (
              <Badge tone="good">{t('watch.gallery.sheet.published')}</Badge>
            )
          ) : (
            <Badge>
              <CircleDashed className="h-3 w-3" aria-hidden="true" />
              {t('watch.gallery.sheet.unpublished')}
            </Badge>
          )}
        </span>
      </div>
      {published && state === 'changed' && (
        <div className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-950/15 p-2.5">
          <p className="font-semibold text-amber-200">{t('watch.gallery.sheet.diff')}</p>
          <BuildDiffList
            diff={diffBuilds(published.build, build.build, gameLocale)}
            title={published.title === build.title ? null : { before: published.title, after: build.title }}
          />
          {canTakeCurrent ? (
            <label className="flex cursor-pointer items-center gap-2 font-semibold text-slate-200">
              <input
                type="checkbox"
                checked={chosen?.update ?? false}
                disabled={disabled || !chosen}
                onChange={(e) => chosen && onChange({ ...chosen, update: e.target.checked })}
                className="h-4 w-4"
              />
              {t('watch.gallery.sheet.update')}
            </label>
          ) : (
            <p className="text-slate-300">{t('watch.gallery.sheet.nowFullMatch')}</p>
          )}
        </div>
      )}
      {chosen && (
        <label className="block text-slate-400">
          {t('watch.gallery.sheet.description')}
          <textarea
            rows={2}
            maxLength={DESCRIPTION_MAX}
            value={chosen.description}
            disabled={disabled}
            onChange={(e) => onChange({ ...chosen, description: e.target.value })}
            className={`mt-1 ${inputClass}`}
          />
        </label>
      )}
    </li>
  );
}

function PreviewDialog({
  review: { preview, hiddenSheets },
  rulesetName,
  isUnlisted,
  isUpdate,
  busy,
  onClose,
  onPublish,
}: {
  review: Review;
  rulesetName: string;
  isUnlisted: boolean;
  isUpdate: boolean;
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
          <Button tone="primary" busy={busy} onClick={onPublish}>
            {t(isUpdate ? 'watch.gallery.update' : 'watch.gallery.publish')}
          </Button>
        </>
      }
    >
      {isUnlisted && (
        <Notice tone="warning" title={t('watch.gallery.unlisted')}>
          <p>{t('watch.gallery.unlistedNote', { name: rulesetName, path: preview.ruleset.path })}</p>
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
      <div className={`grid gap-2 ${options.length === 3 ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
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
