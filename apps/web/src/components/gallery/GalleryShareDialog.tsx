import React, { useState } from 'react';
import { Copy, Shield } from 'lucide-react';
import { useI18n } from '../../i18n';
import { useApp } from '../../lib/context';
import { filterSheets, type GallerySearch, galleryUrl, isNarrowed, NO_KILLER, viewSummary } from '../../lib/gallery';
import type { PublicGallerySheet } from '../../lib/types';
import { CopyableText, useCopyText } from '../CodeBlock';
import { Dialog } from '../Dialog';
import { EntityIcon } from '../EntityIcon';
import { Button, SELECTED_SEGMENT } from '../ui';
import { type EmbeddedGallery, GalleryEmbedFields, useGalleryEmbed } from './GalleryEmbedFields';

const MODES = ['link', 'embed'] as const;
const EVERYTHING: GallerySearch = {};

/** Gives any visitor the view that they have open, as a link or as the code for another website. */
export function GalleryShareDialog({
  galleryId,
  gallery,
  sheets,
  view,
  onClose,
}: {
  galleryId: string;
  gallery: EmbeddedGallery;
  sheets: readonly PublicGallerySheet[];
  view: GallerySearch;
  onClose: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale } = useApp();
  const [mode, setMode] = useState<(typeof MODES)[number]>('link');
  const [includesFilters, setIncludesFilters] = useState(true);
  const target = includesFilters ? view : EVERYTHING;
  const embed = useGalleryEmbed(galleryId, gallery, target);
  const isLink = mode === 'link';
  const copy = useCopyText(isLink ? galleryUrl(window.location.origin, galleryId, target) : embed.code);
  const shown = filterSheets(sheets, target, gameLocale).length;
  const code = (
    <div className="rounded-xl border border-slate-800 bg-[#0b0f19]">
      <CopyableText copy={copy} label={isLink ? t('gallery.share.link') : 'HTML'} wrap />
    </div>
  );
  return (
    <Dialog
      title={t('gallery.share.title')}
      onClose={onClose}
      initialFocus="[data-share-copy]"
      footer={
        <>
          <Button onClick={onClose}>{t('common.close')}</Button>
          <Button tone="primary" icon={Copy} data-share-copy onClick={copy.copy}>
            {t(copy.copied ? 'common.copied' : isLink ? 'gallery.share.copyLink' : 'gallery.share.copyCode')}
          </Button>
        </>
      }
    >
      <section className="space-y-1.5">
        <h3 className="text-xs font-semibold text-slate-400">{t('gallery.share.target')}</h3>
        <div role="status" className="space-y-1.5">
          <p className="flex items-center gap-2 font-semibold text-slate-100">
            {target.killer === NO_KILLER ? (
              <Shield className="h-5 w-5 shrink-0 text-amber-300" aria-hidden="true" />
            ) : (
              target.killer && <EntityIcon category="killer" slug={target.killer} role="killer" alt="" className="h-7 w-7 shrink-0 rounded-md" />
            )}
            <span className="wrap-anywhere min-w-0">{viewSummary(t, target, gameLocale)}</span>
          </p>
          <p className="text-xs text-slate-400">
            {t(isNarrowed(target) ? 'gallery.count.filtered' : 'gallery.count.all', { shown, count: sheets.length })}
          </p>
          {shown === 0 && <p className="rounded-xl border border-amber-500/40 bg-amber-950/25 p-3 text-xs text-amber-100">{t('gallery.share.none')}</p>}
        </div>
        {isNarrowed(view) && (
          <label className="flex min-h-11 items-center gap-2 text-xs font-semibold text-slate-200">
            <input type="checkbox" checked={includesFilters} onChange={(e) => setIncludesFilters(e.target.checked)} />
            {t('gallery.share.includeFilters')}
          </label>
        )}
      </section>
      <div
        role="group"
        aria-label={t('gallery.share.mode')}
        className="grid w-full grid-cols-2 rounded-xl border border-slate-800 bg-[#0b0f19] p-0.5 text-xs font-semibold"
      >
        {MODES.map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={mode === option}
            onClick={() => setMode(option)}
            className={`min-h-11 rounded-lg px-3 py-2 ${mode === option ? SELECTED_SEGMENT : 'text-slate-400 hover:text-slate-200'}`}
          >
            {t(`gallery.share.${option}`)}
          </button>
        ))}
      </div>
      {isLink ? (
        <>
          {code}
          <p className="text-xs text-slate-400">{t('gallery.share.linkNote')}</p>
        </>
      ) : (
        <GalleryEmbedFields embed={embed} fixable>
          {code}
        </GalleryEmbedFields>
      )}
    </Dialog>
  );
}
