import React, { useId, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { formatMessage, useI18n } from '../../i18n';
import { useApp } from '../../lib/context';
import {
  EMBED_HEIGHT,
  embedCode,
  embedHeight,
  galleryEmbedUrl,
  galleryName,
  type GallerySearch,
  hasLocks,
  headingName,
  lockNames,
} from '../../lib/gallery';
import type { PublicGallery } from '../../lib/types';

const FIELD = 'min-h-11 rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-slate-100 focus:border-sky-500 focus:outline-none';

/** What the title of the frame needs. */
export type EmbeddedGallery = Pick<PublicGallery['gallery'], 'teamName' | 'publisherType'>;

/** The choices for an embed, and the code that they make. It holds nothing but what is public. */
export function useGalleryEmbed(galleryId: string, gallery: EmbeddedGallery, view: GallerySearch) {
  const { locale } = useI18n();
  const [lang, setLang] = useState(locale);
  const [wantsFixed, setWantsFixed] = useState(false);
  /** Null until the person chooses one, because the usual height depends on the rest. */
  const [typedHeight, setTypedHeight] = useState<string | null>(null);
  const canFix = hasLocks(view);
  const fixed = canFix && wantsFixed;
  const height = embedHeight(typedHeight ?? '', fixed);
  const options = { lang, view, fixed, height };
  const { origin } = window.location;
  const inLang = (key: string, params?: Record<string, string | number>) => formatMessage(lang, key, params);
  const title = galleryName(inLang, gallery, fixed && view.killer ? headingName(inLang, { killer: view.killer }, lang) : undefined);
  return {
    view,
    lang,
    setLang,
    canFix,
    fixed,
    setWantsFixed,
    height,
    typedHeight,
    setTypedHeight,
    url: galleryEmbedUrl(origin, galleryId, options),
    code: embedCode(origin, galleryId, title, options),
  };
}

/** Language and height, what visitors cannot change, and the code. Share and Build Watch have them in common. */
export function GalleryEmbedFields({
  embed,
  fixable = false,
  children,
}: {
  embed: ReturnType<typeof useGalleryEmbed>;
  /** Offers to fix the Killer and the side of the view. */
  fixable?: boolean;
  /** The code. */
  children: React.ReactNode;
}): React.JSX.Element {
  const { t, locales } = useI18n();
  const { gameLocale } = useApp();
  const id = useId();
  const { view } = embed;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs font-semibold text-slate-400">
        <label className="flex items-center gap-2">
          {t('watch.gallery.embedLanguage')}
          <select value={embed.lang} onChange={(e) => embed.setLang(e.target.value)} className={FIELD}>
            {locales.map(({ code, nativeName }) => (
              <option key={code} value={code}>
                {nativeName}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2">
          {t('gallery.share.height')}
          <input
            type="number"
            min={EMBED_HEIGHT.min}
            max={EMBED_HEIGHT.max}
            step={EMBED_HEIGHT.step}
            value={embed.typedHeight ?? embed.height}
            onChange={(e) => embed.setTypedHeight(e.target.value)}
            // The code has a height within the limits all along. Afterwards the field shows it too.
            onBlur={() => embed.setTypedHeight((typed) => (typed?.trim() ? String(embed.height) : null))}
            className={`w-24 ${FIELD}`}
          />
          px
        </label>
      </div>
      {fixable && (
        <div className="space-y-1 text-xs">
          <label className={`flex min-h-11 items-center gap-2 font-semibold ${embed.canFix ? 'text-slate-200' : 'text-slate-500'}`}>
            <input
              type="checkbox"
              checked={embed.fixed}
              disabled={!embed.canFix}
              aria-describedby={`${id}-fixed`}
              onChange={(e) => embed.setWantsFixed(e.target.checked)}
            />
            {t('gallery.share.fix')}
          </label>
          <div id={`${id}-fixed`} className="space-y-1 text-slate-400">
            {!embed.canFix && <p>{t('gallery.share.fixUnavailable')}</p>}
            {embed.fixed && (
              <>
                <p>{t('gallery.share.fixNote', { items: lockNames(t, view, gameLocale) })}</p>
                {view.q && <p>{t('gallery.share.fixSearchNote', { q: view.q })}</p>}
                <p>{t('gallery.share.fixExitNote')}</p>
              </>
            )}
          </div>
        </div>
      )}
      {children}
      <a
        href={embed.url}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1.5 py-1 text-xs font-semibold text-sky-300 underline underline-offset-2"
      >
        {t('gallery.share.preview')}
        <ExternalLink className="h-3 w-3" aria-hidden="true" />
      </a>
      <p className="text-xs text-slate-400">{t('watch.gallery.embedHeight', { height: embed.height })}</p>
    </div>
  );
}
