import React, { useCallback, useDeferredValue, useMemo, useState } from 'react';
import { resolveLocalizedText } from '@rbd/catalog';
import type { BuildViolation } from '@rbd/core';
import { BookOpen, ExternalLink, Flag, Globe, Link2, MessageCircle } from 'lucide-react';
import { useI18n } from '../../i18n';
import { useApp } from '../../lib/context';
import { type EntityView, useEntityView } from '../../lib/entityView';
import {
  countSheets,
  filterSheets,
  GALLERY_KINDS,
  gallerySheetPng,
  type GallerySearch,
  type SheetGroup,
  galleryUrl,
  groupSheets,
  headingBlocks,
  listKillers,
  sectionKind,
} from '../../lib/gallery';
import type { GalleryGroup, PublicGallery, PublicGallerySheet } from '../../lib/types';
import { useGradual } from '../../lib/useGradual';
import { rulesOfVersion, useWatchRules } from '../../lib/useWatchRules';
import { EntityViewSwitch } from '../EntityViewSwitch';
import { ExportSheetDialog, type ExportSheetDialogProps } from '../ExportSheetDialog';
import { type CardPlace, type HeadingLevels, KillerGroups, SectionTitle } from '../KillerGroup';
import { SearchInput } from '../SearchInput';
import { Button, buttonClass, SELECTED_SEGMENT } from '../ui';
import { RelativeTime } from '../watch/WatchStatus';
import { GallerySheetCard } from './GallerySheetCard';
import { KillerFilter } from './KillerFilter';

const NEW_TAB = { target: '_blank', rel: 'noopener noreferrer' } as const;
const SEGMENTS = 'inline-flex rounded-xl border border-slate-800 bg-[#111623] p-0.5 text-xs font-semibold';
const segmentClass = (isSelected: boolean) =>
  `rounded-lg px-3 py-2 ${isSelected ? SELECTED_SEGMENT : 'text-slate-400 hover:text-slate-200'}`;
/** The preview stands in a dialog, whose title is above the name of the gallery. */
const HEADINGS = {
  page: { title: 'h1', group: 'h2', section: 'h3', card: 'h4' },
  preview: { title: 'h3', group: 'h4', section: 'h5', card: 'h6' },
} as const;

/**
 * A gallery as visitors see it: on its page, inside another website, and in the publisher's preview.
 * Every link opens a new tab, because an embed must never turn into another page.
 */
export function GalleryView({
  data,
  view,
  onView,
  surface,
  onReport,
}: {
  data: PublicGallery;
  view: GallerySearch;
  onView: (view: GallerySearch) => void;
  surface: 'page' | 'embed' | 'preview';
  onReport?: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale, showToast } = useApp();
  const { gallery, ruleset, sheets } = data;
  const loadedRules = useWatchRules(sheets.some(({ status }) => status === 'invalid') ? ruleset.path : null, ruleset.versionLabel);
  const rules = rulesOfVersion(loadedRules, ruleset.versionLabel);
  const [chosenEntityView, setEntityView] = useEntityView('gallery');
  const [png, setPng] = useState<ExportSheetDialogProps['sheet'] | null>(null);
  const closePng = useCallback(() => setPng(null), []);

  const chosenGroup = view.group ?? gallery.defaultGroup;
  const killers = useMemo(() => listKillers(filterSheets(sheets, { kind: view.kind }, gameLocale), gameLocale), [sheets, view.kind, gameLocale]);
  // The controls answer at once, and the list follows. Text, because the view is a new object each time.
  const listKey = useDeferredValue(JSON.stringify({ view: { ...view, group: chosenGroup }, entityView: chosenEntityView }));
  const { listView, group, entityView } = useMemo(() => {
    const { view: listed, entityView: names } = JSON.parse(listKey) as { view: GallerySearch & { group: GalleryGroup }; entityView: EntityView };
    return { listView: listed, group: listed.group, entityView: names };
  }, [listKey]);
  const isFolded = useCallback(
    ({ status }: PublicGallerySheet) => gallery.collapseViolations && status === 'invalid',
    [gallery.collapseViolations],
  );
  const shown = useMemo(() => filterSheets(sheets, listView, gameLocale), [sheets, listView, gameLocale]);
  const groups = useMemo(() => groupSheets(shown, group, gameLocale), [shown, group, gameLocale]);
  const count = useGradual(shown.length, listKey);
  const rendered = useMemo(
    () => new Set(groups.flatMap(({ sections }) => sections.flatMap((section) => section.sheets)).slice(0, count)),
    [groups, count],
  );
  const isFiltered = Boolean(listView.kind || listView.killer || listView.q);
  const foldedCount = shown.filter(isFolded).length;
  const rulesetName = resolveLocalizedText(ruleset.name, gameLocale) || ruleset.path;
  const { title: Title, group: groupLevel, section: sectionLevel, card: cardLevel } = HEADINGS[surface === 'preview' ? 'preview' : 'page'];
  const GroupHeading = groupLevel;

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
  const renderGroups = (entries: readonly SheetGroup[], all: readonly PublicGallerySheet[], headings: HeadingLevels) => (
    <KillerGroups blocks={headingBlocks(entries, all, isFolded)} gameLocale={gameLocale} surface={surface} headings={headings}>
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
                <div className={`gallery-sheets gallery-sheets-${kind} mt-2`}>{renderCards(folded, place)}</div>
              </details>
            )}
          </>
        );
      }}
    </KillerGroups>
  );

  return (
    <div className="space-y-4">
      <header className="space-y-2 rounded-2xl border border-slate-800 bg-[#111623] p-3 sm:px-4">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="flex min-w-0 flex-[1_1_18rem] items-center gap-3">
            {gallery.logo && <img src={gallery.logo} alt="" className="h-11 w-11 shrink-0 rounded-lg object-contain" />}
            <div className="min-w-0">
              <Title className="wrap-anywhere text-base font-bold text-slate-100">{gallery.teamName ?? t('gallery.title')}</Title>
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
            {gallery.id !== null && surface !== 'preview' && (
              <Button icon={Link2} onClick={() => copyLink(gallery.id!)}>
                {t('gallery.copyLink')}
              </Button>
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

      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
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
          <KillerFilter value={view.killer} killers={killers} gameLocale={gameLocale} onChange={(killer) => onView({ ...view, killer })} />
          <SearchInput
            value={view.q ?? ''}
            onChange={(q) => onView({ ...view, q: q || undefined })}
            placeholder={t('gallery.filter.search')}
            className="flex-[1_1_14rem]"
          />
        </div>
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 text-xs text-slate-400">
          <p role="status" className="py-1">
            {t(isFiltered ? 'gallery.count.filtered' : 'gallery.count.all', { shown: shown.length, count: sheets.length })}
            {foldedCount > 0 && ` · ${t('gallery.count.folded', { count: foldedCount })}`}
          </p>
          <details className="open:max-sm:basis-full">
            <summary className="ml-auto w-fit cursor-pointer py-1 hover:text-slate-200">{t('gallery.display')}</summary>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <div role="group" aria-label={t('gallery.group.label')} className={SEGMENTS}>
                {(['killer', 'side'] as const).map((option) => (
                  <button
                    key={option}
                    type="button"
                    aria-pressed={chosenGroup === option}
                    onClick={() => onView({ ...view, group: option })}
                    className={segmentClass(chosenGroup === option)}
                  >
                    {t(`gallery.group.by.${option}`)}
                  </button>
                ))}
              </div>
              <EntityViewSwitch view={chosenEntityView} onChange={setEntityView} />
            </div>
          </details>
        </div>
      </div>

      {shown.length === 0 && (
        <div className="space-y-3 rounded-2xl border border-slate-800 bg-[#111623] p-6 text-center text-sm text-slate-300">
          <p>{t(isFiltered ? 'gallery.noMatches' : 'gallery.empty')}</p>
          {isFiltered && <Button onClick={() => onView({ group: view.group })}>{t('gallery.filter.clear')}</Button>}
        </div>
      )}

      {group === 'killer'
        ? renderGroups(groups, sheets, [groupLevel, sectionLevel, cardLevel])
        : groups.map(({ key: side, sections }) => (
            <section key={side} className="space-y-4">
              <GroupHeading className="flex items-center gap-2 text-base font-bold text-slate-100">
                <SectionTitle kind={sections[0]!.kind} count={countSheets(sections)} />
              </GroupHeading>
              {renderGroups(
                sections.map((section) => ({ key: section.killer, sections: [section] })),
                sheets.filter(({ build }) => sectionKind(build) === side),
                [sectionLevel, cardLevel, cardLevel],
              )}
            </section>
          ))}

      {png && <ExportSheetDialog sheet={png} onClose={closePng} />}
    </div>
  );
}
