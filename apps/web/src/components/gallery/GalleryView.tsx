import React, { useCallback, useMemo, useState } from 'react';
import { resolveLocalizedText } from '@rbd/catalog';
import type { BuildViolation } from '@rbd/core';
import { BookOpen, ExternalLink, Flag, Globe, Link2, MessageCircle } from 'lucide-react';
import { useI18n } from '../../i18n';
import { useApp } from '../../lib/context';
import { useEntityView } from '../../lib/entityView';
import {
  filterSheets,
  GALLERY_KINDS,
  gallerySheetPng,
  type GallerySearch,
  type SheetGroup,
  galleryUrl,
  groupSheets,
  killerName,
  listKillers,
  NO_KILLER,
} from '../../lib/gallery';
import type { PublicGallery, PublicGallerySheet } from '../../lib/types';
import { rulesOfVersion, useWatchRules } from '../../lib/useWatchRules';
import { EntityIcon } from '../EntityIcon';
import { EntityViewSwitch } from '../EntityViewSwitch';
import { ExportSheetDialog, type ExportSheetDialogProps } from '../ExportSheetDialog';
import { SearchInput } from '../SearchInput';
import { Button, buttonClass, SELECTED_SEGMENT } from '../ui';
import { RelativeTime } from '../watch/WatchStatus';
import { GallerySheetCard } from './GallerySheetCard';

const selectClass =
  'min-w-0 rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-xs text-slate-100 focus:border-sky-500 focus:outline-none';
const NEW_TAB = { target: '_blank', rel: 'noopener noreferrer' } as const;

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
  const [entityView, setEntityView] = useEntityView('gallery');
  const [png, setPng] = useState<ExportSheetDialogProps['sheet'] | null>(null);
  const closePng = useCallback(() => setPng(null), []);

  const group = view.group ?? gallery.defaultGroup;
  const killers = useMemo(() => listKillers(sheets, gameLocale), [sheets, gameLocale]);
  const shown = useMemo(() => filterSheets(sheets, view, gameLocale), [sheets, view, gameLocale]);
  const { groups, folded, foldedCount } = useMemo(() => {
    const invalid = gallery.collapseViolations ? shown.filter((sheet) => sheet.status === 'invalid') : [];
    const visible = invalid.length ? shown.filter((sheet) => sheet.status !== 'invalid') : shown;
    return {
      groups: groupSheets(visible, group, gameLocale),
      folded: groupSheets(invalid, group, gameLocale),
      foldedCount: invalid.length,
    };
  }, [shown, group, gameLocale, gallery.collapseViolations]);
  const isFiltered = Boolean(view.kind || view.killer || view.q);
  const rulesetName = resolveLocalizedText(ruleset.name, gameLocale) || ruleset.path;
  const Heading = surface === 'preview' ? 'h3' : 'h1';

  const download = (sheet: PublicGallerySheet, violations: BuildViolation[]) =>
    setPng(gallerySheetPng(sheet, ruleset, violations, { t, gameLocale, rulesetName }));
  const copyLink = (galleryId: string) =>
    void navigator.clipboard.writeText(galleryUrl(window.location.origin, galleryId, view)).then(
      () => showToast(t('common.copied'), 'success'),
      () => showToast(t('common.actionFailed'), 'error'),
    );
  const groupLabel = (key: string) =>
    group === 'side' ? t(`gallery.group.${key}`) : key === NO_KILLER ? t('gallery.commonRules') : killerName(key, gameLocale);

  const renderGroups = (entries: SheetGroup[]) =>
    entries.map(({ key, sheets: members }) => (
      <section key={key} className="space-y-2">
        <h2 className="flex items-center gap-2 text-sm font-bold text-slate-100">
          {group === 'killer' && key !== NO_KILLER && (
            <EntityIcon category="killer" slug={key} role="killer" alt="" className="h-7 w-7 rounded-md" />
          )}
          {groupLabel(key)}
          <span className="text-xs font-normal text-slate-400">({members.length})</span>
        </h2>
        {key === NO_KILLER && <p className="text-xs text-slate-400">{t('gallery.commonRulesNote')}</p>}
        <div className={`grid gap-3 ${surface === 'preview' ? 'md:grid-cols-2' : 'sm:grid-cols-2 xl:grid-cols-3'}`}>
          {members.map((sheet) => (
            <GallerySheetCard
              key={sheet.id}
              sheet={sheet}
              rules={rules}
              view={entityView}
              crafterHref={
                gallery.id !== null && surface !== 'preview'
                  ? `/?${new URLSearchParams({ gallery: gallery.id, sheet: sheet.id })}`
                  : null
              }
              onDownload={(violations) => download(sheet, violations)}
            />
          ))}
        </div>
      </section>
    ));

  return (
    <div className="space-y-4">
      <header className="space-y-3 rounded-2xl border border-slate-800 bg-[#111623] p-4 sm:p-5">
        <div className="flex items-start gap-3">
          {gallery.logo && <img src={gallery.logo} alt="" className="h-14 w-14 shrink-0 rounded-xl object-contain" />}
          <div className="min-w-0 space-y-1">
            <Heading className="wrap-anywhere text-lg font-bold text-slate-100">{gallery.teamName ?? t('gallery.title')}</Heading>
            <p className="wrap-anywhere text-xs text-slate-300">
              <span className="text-slate-400">{t('gallery.rules')}</span>{' '}
              <a href={ruleset.path} {...NEW_TAB} className="font-semibold text-sky-300 underline underline-offset-2">
                {rulesetName}
              </a>{' '}
              <span className="font-mono">{ruleset.versionLabel}</span> · {ruleset.orgName}
            </p>
            {gallery.updatedAt !== null && (
              <p className="text-xs text-slate-400">
                <RelativeTime at={gallery.updatedAt} label="gallery.updatedAt" />
              </p>
            )}
          </div>
        </div>
        {gallery.introduction && (
          <p className="wrap-anywhere whitespace-pre-line text-sm leading-relaxed text-slate-300">{gallery.introduction}</p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {gallery.websiteUrl && (
            <a href={gallery.websiteUrl} {...NEW_TAB} className={buttonClass('plain')}>
              <Globe className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="wrap-anywhere">{new URL(gallery.websiteUrl).hostname}</span>
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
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
        <p className="text-xs leading-relaxed text-slate-400">{t('gallery.publisherNote')}</p>
      </header>

      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label={t('gallery.group.label')} className="inline-flex rounded-xl border border-slate-800 bg-[#111623] p-0.5 text-xs font-semibold">
          {(['killer', 'side'] as const).map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={group === option}
              onClick={() => onView({ ...view, group: option })}
              className={`rounded-lg px-3 py-1.5 ${group === option ? SELECTED_SEGMENT : 'text-slate-400 hover:text-slate-200'}`}
            >
              {t(`gallery.group.by.${option}`)}
            </button>
          ))}
        </div>
        <select
          aria-label={t('gallery.filter.kind')}
          value={view.kind ?? ''}
          onChange={(e) => onView({ ...view, kind: GALLERY_KINDS.find((kind) => kind === e.target.value) })}
          className={selectClass}
        >
          <option value="">{t('gallery.filter.allKinds')}</option>
          {GALLERY_KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {t(`gallery.kind.${kind}`)}
            </option>
          ))}
        </select>
        <select
          aria-label={t('gallery.filter.killer')}
          value={view.killer ?? ''}
          onChange={(e) => onView({ ...view, killer: e.target.value || undefined })}
          className={selectClass}
        >
          <option value="">{t('gallery.filter.allKillers')}</option>
          {/* A shared link may name a Killer whose sheets are gone. */}
          {[...killers, ...(view.killer && !killers.includes(view.killer) ? [view.killer] : [])].map((slug) => (
            <option key={slug} value={slug}>
              {slug === NO_KILLER ? t('gallery.commonRules') : killerName(slug, gameLocale)}
            </option>
          ))}
        </select>
        <SearchInput
          value={view.q ?? ''}
          onChange={(q) => onView({ ...view, q: q || undefined })}
          placeholder={t('gallery.filter.search')}
          className="flex-[1_1_12rem]"
        />
        <EntityViewSwitch view={entityView} onChange={setEntityView} />
      </div>

      <p role="status" className="text-xs text-slate-400">
        {t(isFiltered ? 'gallery.count.filtered' : 'gallery.count.all', { shown: shown.length, count: sheets.length })}
      </p>

      {shown.length === 0 && (
        <div className="space-y-3 rounded-2xl border border-slate-800 bg-[#111623] p-6 text-center text-sm text-slate-300">
          <p>{t(isFiltered ? 'gallery.noMatches' : 'gallery.empty')}</p>
          {isFiltered && <Button onClick={() => onView({ group: view.group })}>{t('gallery.filter.clear')}</Button>}
        </div>
      )}

      {renderGroups(groups)}
      {foldedCount > 0 && (
        <details>
          <summary className="cursor-pointer text-sm font-semibold text-rose-300">
            {t('gallery.folded', { count: foldedCount })}
          </summary>
          <div className="mt-3 space-y-4">{renderGroups(folded)}</div>
        </details>
      )}

      {png && <ExportSheetDialog sheet={png} onClose={closePng} />}
    </div>
  );
}
