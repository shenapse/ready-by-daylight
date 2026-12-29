import React, { useCallback, useDeferredValue, useMemo, useState } from 'react';
import { resolveLocalizedText } from '@rbd/catalog';
import type { BuildViolation } from '@rbd/core';
import { BellRing, BookOpen, ExternalLink, Flag, Globe, Link2, MessageCircle, Share2 } from 'lucide-react';
import { useI18n } from '../../i18n';
import { useApp } from '../../lib/context';
import { type EntityView, useEntityView } from '../../lib/entityView';
import {
  filterSheets,
  GALLERY_KINDS,
  galleryKind,
  type GalleryLocks,
  gallerySheetPng,
  type GallerySearch,
  galleryUrl,
  groupSheets,
  hasLocks,
  headingBlocks,
  isNarrowed,
  listKillers,
} from '../../lib/gallery';
import type { PublicGallery, PublicGallerySheet } from '../../lib/types';
import { useGradual } from '../../lib/useGradual';
import { rulesOfVersion, useWatchRules } from '../../lib/useWatchRules';
import { EntityViewSwitch } from '../EntityViewSwitch';
import { ExportSheetDialog, type ExportSheetDialogProps } from '../ExportSheetDialog';
import { type CardPlace, KillerGroups } from '../KillerGroup';
import { SearchInput } from '../SearchInput';
import { SheetGrid } from '../SheetGrid';
import { Button, buttonClass, SELECTED_SEGMENT } from '../ui';
import { RelativeTime } from '../watch/WatchStatus';
import { FixedEmbedHeader, OpenWholeGallery } from './FixedEmbedHeader';
import { GalleryShareDialog } from './GalleryShareDialog';
import { GallerySheetCard } from './GallerySheetCard';
import { KillerFilter } from './KillerFilter';

const NEW_TAB = { target: '_blank', rel: 'noopener noreferrer' } as const;
const SEGMENTS = 'inline-flex rounded-xl border border-slate-800 bg-[#111623] p-0.5 text-xs font-semibold';
const segmentClass = (isSelected: boolean) =>
  `rounded-lg px-3 py-2 ${isSelected ? SELECTED_SEGMENT : 'text-slate-400 hover:text-slate-200'}`;
const NO_LOCKS: GalleryLocks = {};
/** The preview stands in a dialog, whose title is above the name of the gallery. */
const HEADINGS = {
  page: { title: 'h1', groups: ['h2', 'h3', 'h4'] },
  preview: { title: 'h3', groups: ['h4', 'h5', 'h6'] },
  // The title names the Killer, so that no group does.
  fixedKiller: { title: 'h1', groups: ['h2', 'h2', 'h3'] },
} as const;

/**
 * A gallery as visitors see it: on its page, inside another website, and in the publisher's preview.
 * Every link opens a new tab, because an embed must never turn into another page.
 */
export function GalleryView({
  data,
  view,
  locks = NO_LOCKS,
  onView,
  surface,
  languageSwitch,
  watchlistId = null,
  onReport,
}: {
  data: PublicGallery;
  view: GallerySearch;
  /** What a fixed embed shows for good. `view` holds it as well. */
  locks?: GalleryLocks;
  onView: (view: GallerySearch) => void;
  surface: 'page' | 'embed' | 'preview';
  /** For the header of a fixed embed. */
  languageSwitch?: React.ReactNode;
  /** Of the watchlist behind the gallery, for a visitor who may manage it. */
  watchlistId?: string | null;
  onReport?: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale, showToast } = useApp();
  const { gallery, ruleset, sheets } = data;
  const loadedRules = useWatchRules(sheets.some(({ status }) => status === 'invalid') ? ruleset.path : null, ruleset.versionLabel);
  const rules = rulesOfVersion(loadedRules, ruleset.versionLabel);
  const [chosenEntityView, setEntityView] = useEntityView('gallery');
  const [png, setPng] = useState<ExportSheetDialogProps['sheet'] | null>(null);
  const [isSharing, setIsSharing] = useState(false);
  const closePng = useCallback(() => setPng(null), []);

  const killers = useMemo(() => listKillers(filterSheets(sheets, { kind: view.kind }, gameLocale), gameLocale), [sheets, view.kind, gameLocale]);
  // The controls answer at once, and the list follows. Text, because the view is a new object each time.
  const listKey = useDeferredValue(JSON.stringify({ listView: view, entityView: chosenEntityView }));
  const { listView, entityView } = useMemo(() => JSON.parse(listKey) as { listView: GallerySearch; entityView: EntityView }, [listKey]);
  const isFolded = useCallback(
    ({ status }: PublicGallerySheet) => gallery.collapseViolations && status === 'invalid',
    [gallery.collapseViolations],
  );
  const shown = useMemo(() => filterSheets(sheets, listView, gameLocale), [sheets, listView, gameLocale]);
  const groups = useMemo(() => groupSheets(shown, gameLocale), [shown, gameLocale]);
  const count = useGradual(shown.length, listKey);
  const rendered = useMemo(
    () => new Set(groups.flatMap(({ sections }) => sections.flatMap((section) => section.sheets)).slice(0, count)),
    [groups, count],
  );
  const isFixed = hasLocks(locks);
  // A fixed embed is about its own part of the gallery, and counts nothing else.
  const inScope = useMemo(() => filterSheets(sheets, locks, gameLocale), [sheets, locks, gameLocale]);
  // Nothing to choose where the locked Killer has builds of one side only.
  const choosesKind = !locks.kind && (!locks.killer || new Set(inScope.map(({ build }) => galleryKind(build))).size > 1);
  const isFiltered = isNarrowed(listView, locks);
  const foldedCount = shown.filter(isFolded).length;
  const rulesetName = resolveLocalizedText(ruleset.name, gameLocale) || ruleset.path;
  const { title: Title, groups: groupLevels } = HEADINGS[surface === 'preview' ? 'preview' : locks.killer ? 'fixedKiller' : 'page'];

  const download = useCallback(
    (sheet: PublicGallerySheet, violations: BuildViolation[]) =>
      setPng(gallerySheetPng(sheet, ruleset, violations, { t, gameLocale, rulesetName })),
    [ruleset, t, gameLocale, rulesetName],
  );
  const copyLink = (galleryId: string) =>
    void navigator.clipboard.writeText(galleryUrl(window.location.origin, galleryId, view)).then(
      () => showToast(t('common.copied'), 'success'),
      () => showToast(t('common.actionFailed'), 'error'),
    );
  const renderCards = (members: readonly PublicGallerySheet[], { underKiller, heading }: CardPlace) =>
    members
      .filter((sheet) => rendered.has(sheet))
      .map((sheet) => (
        <GallerySheetCard
          key={sheet.id}
          sheet={sheet}
          rules={rules}
          view={entityView}
          underKiller={underKiller}
          heading={heading}
          crafterHref={
            gallery.id !== null && surface !== 'preview' ? `/?${new URLSearchParams({ gallery: gallery.id, sheet: sheet.id })}` : null
          }
          onDownload={download}
        />
      ));

  const rulesLine = (
    <p className="wrap-anywhere text-xs text-slate-300">
      <span className="text-slate-400">{t('gallery.rules')}</span>{' '}
      <a href={ruleset.path} {...NEW_TAB} className="font-semibold text-sky-300 underline underline-offset-2">
        {rulesetName}
      </a>{' '}
      <span className="font-mono">{ruleset.versionLabel}</span> · {ruleset.orgName}
      {gallery.updatedAt !== null && (
        <span className="text-slate-400">
          {' · '}
          <RelativeTime at={gallery.updatedAt} label="gallery.updatedAt" />
        </span>
      )}
    </p>
  );

  return (
    <div className={isFixed ? 'space-y-3' : 'space-y-4'}>
      {isFixed ? (
        <FixedEmbedHeader gallery={gallery} locks={locks} gameLocale={gameLocale} rules={rulesLine} languageSwitch={languageSwitch} />
      ) : (
        <header className="space-y-2 rounded-2xl border border-slate-800 bg-[#111623] p-3 sm:px-4">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="flex min-w-0 flex-[1_1_18rem] items-center gap-3">
              {gallery.logo && <img src={gallery.logo} alt="" className="h-11 w-11 shrink-0 rounded-lg object-contain" />}
              <div className="min-w-0">
                <Title className="wrap-anywhere text-base font-bold text-slate-100">{gallery.teamName ?? t('gallery.title')}</Title>
                {rulesLine}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {gallery.websiteUrl && (
                <a href={gallery.websiteUrl} {...NEW_TAB} className={buttonClass('plain')}>
                  <Globe className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="wrap-anywhere">{new URL(gallery.websiteUrl).hostname}</span>
                  <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                </a>
              )}
              {gallery.discordUrl && (
                <a href={gallery.discordUrl} {...NEW_TAB} className={buttonClass('plain')}>
                  <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />
                  Discord
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              )}
              {gallery.id !== null && surface === 'page' && (
                <Button icon={Share2} aria-haspopup="dialog" onClick={() => setIsSharing(true)}>
                  {t('gallery.share')}
                </Button>
              )}
              {gallery.id !== null && surface === 'embed' && (
                <Button icon={Link2} onClick={() => copyLink(gallery.id!)}>
                  {t('gallery.copyLink')}
                </Button>
              )}
              {surface === 'page' && watchlistId !== null && (
                <a href={`/watch/${encodeURIComponent(watchlistId)}?tab=gallery`} {...NEW_TAB} className={buttonClass('info')}>
                  <BellRing className="h-3.5 w-3.5" aria-hidden="true" />
                  {t('gallery.openWatch')}
                </a>
              )}
              {surface === 'embed' && gallery.id !== null && (
                <a href={galleryUrl('', gallery.id, view)} {...NEW_TAB} className={buttonClass('plain')}>
                  <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                  {t('gallery.openFull')}
                </a>
              )}
              {onReport && (
                <Button icon={Flag} onClick={onReport}>
                  {t('report.button')}
                </Button>
              )}
            </div>
          </div>
          <details className="text-xs text-slate-400">
            {/* Who publishes is unknown to RBD. That has to be in view also while the rest is folded. */}
            <summary className="w-fit cursor-pointer py-1 hover:text-slate-200">
              {t('gallery.about')} · {t('gallery.unverified')}
            </summary>
            <div className="space-y-2 pt-1 leading-relaxed">
              {gallery.introduction && <p className="wrap-anywhere whitespace-pre-line text-sm text-slate-300">{gallery.introduction}</p>}
              <p>{t('gallery.publisherNote')}</p>
            </div>
          </details>
        </header>
      )}

      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          {choosesKind && (
            <div role="group" aria-label={t('gallery.filter.kind')} className={SEGMENTS}>
              {([undefined, ...GALLERY_KINDS] as const).map((kind) => (
                <button
                  key={kind ?? 'all'}
                  type="button"
                  aria-pressed={view.kind === kind}
                  onClick={() => onView({ ...view, kind })}
                  className={segmentClass(view.kind === kind)}
                >
                  {t(kind ? `crafter.role.${kind}` : 'gallery.filter.all')}
                </button>
              ))}
            </div>
          )}
          {!locks.killer && (
            <KillerFilter value={view.killer} killers={killers} gameLocale={gameLocale} onChange={(killer) => onView({ ...view, killer })} />
          )}
          <SearchInput
            value={view.q ?? ''}
            onChange={(q) => onView({ ...view, q: q || undefined })}
            placeholder={t('gallery.filter.search')}
            className={isFixed ? 'flex-[1_1_100%] sm:flex-[1_1_14rem]' : 'flex-[1_1_14rem]'}
          />
          <EntityViewSwitch view={chosenEntityView} onChange={setEntityView} />
        </div>
        {/* In view only while something is filtered out. Screen readers always hear how many there are. */}
        <p role="status" className={isFiltered ? 'text-xs text-slate-400' : 'sr-only'}>
          {t(isFiltered ? 'gallery.count.filtered' : 'gallery.count.all', { shown: shown.length, count: inScope.length })}
          {foldedCount > 0 && ` · ${t('gallery.count.folded', { count: foldedCount })}`}
        </p>
      </div>

      {shown.length === 0 && (
        <div className="space-y-3 rounded-2xl border border-slate-800 bg-[#111623] p-6 text-center text-sm text-slate-300">
          {isFixed && inScope.length === 0 ? (
            <>
              <p>{t('gallery.fixed.empty')}</p>
              {gallery.id !== null && <OpenWholeGallery galleryId={gallery.id} />}
            </>
          ) : (
            <>
              <p>{t(isFiltered ? 'gallery.noMatches' : 'gallery.empty')}</p>
              {isFiltered &&
                (isFixed && view.q ? (
                  <Button onClick={() => onView({ ...view, q: undefined })}>{t('gallery.filter.clearSearch')}</Button>
                ) : (
                  <Button onClick={() => onView(locks)}>{t('gallery.filter.clear')}</Button>
                ))}
            </>
          )}
        </div>
      )}

      <KillerGroups
        blocks={headingBlocks(groups, sheets, isFolded)}
        gameLocale={gameLocale}
        surface={surface}
        headings={groupLevels}
        prominent
        hideKiller={locks.killer !== undefined}
      >
        {({ kind, sheets: members }, place) => {
          const folded = members.filter(isFolded);
          return (
            <>
              {renderCards(members.filter((sheet) => !isFolded(sheet)), place)}
              {folded.length > 0 && (
                <details className="gallery-violations">
                  <summary className="w-fit cursor-pointer py-1 text-sm font-semibold text-rose-300">
                    {t('gallery.folded', { count: folded.length })}
                  </summary>
                  <SheetGrid kind={kind} className="mt-2">
                    {renderCards(folded, place)}
                  </SheetGrid>
                </details>
              )}
            </>
          );
        }}
      </KillerGroups>

      {isSharing && gallery.id !== null && (
        <GalleryShareDialog
          galleryId={gallery.id}
          teamName={gallery.teamName}
          sheets={sheets}
          view={view}
          onClose={() => setIsSharing(false)}
        />
      )}
      {png && <ExportSheetDialog sheet={png} onClose={closePng} />}
    </div>
  );
}
