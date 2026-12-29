import React from 'react';
import { BookOpen, Shield } from 'lucide-react';
import { useI18n } from '../../i18n';
import { type GalleryLocks, galleryUrl, headingName, lockNames, NO_KILLER } from '../../lib/gallery';
import type { PublicGallery } from '../../lib/types';
import { EntityIcon } from '../EntityIcon';
import { buttonClass } from '../ui';

const NEW_TAB = { target: '_blank', rel: 'noopener noreferrer' } as const;

/** Leads out of a fixed embed: to all builds, because the frame shows a part of them only. */
export function OpenWholeGallery({ galleryId, short = false }: { galleryId: string; short?: boolean }): React.JSX.Element {
  const { t } = useI18n();
  return (
    <a
      href={galleryUrl('', galleryId)}
      {...NEW_TAB}
      aria-label={t('gallery.openAllNewTab')}
      title={t('gallery.openAllNewTab')}
      className={buttonClass('plain')}
    >
      <BookOpen className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span className={short ? 'max-[359px]:hidden' : ''}>{t('gallery.openAll')}</span>
    </a>
  );
}

/** What a fixed embed is about, who publishes it and by which rules, in as little height as possible. */
export function FixedEmbedHeader({
  gallery,
  locks,
  gameLocale,
  rules,
  languageSwitch,
}: {
  gallery: PublicGallery['gallery'];
  locks: GalleryLocks;
  gameLocale: string;
  /** The ruleset, its version and its organizer. */
  rules: React.ReactNode;
  languageSwitch: React.ReactNode;
}): React.JSX.Element {
  const { t } = useI18n();
  const { killer, kind } = locks;
  const publisher = gallery.teamName ?? t('gallery.title');
  return (
    <header className="space-y-1.5 rounded-2xl border border-slate-800 bg-[#111623] p-2 sm:px-3">
      <div className="flex items-start gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {killer === NO_KILLER ? (
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-amber-950/40 text-amber-300">
              <Shield className="h-6 w-6" aria-hidden="true" />
            </span>
          ) : (
            killer && <EntityIcon category="killer" slug={killer} role="killer" alt="" className="h-10 w-10 shrink-0 rounded-md" />
          )}
          <div className="min-w-0">
            <h1 className="wrap-anywhere text-base font-bold text-slate-100">
              {killer ? headingName(t, { killer }, gameLocale) : publisher}
            </h1>
            {kind && <p className="text-xs text-slate-300">{t(`crafter.role.${kind}`)}</p>}
            <p className="sr-only">{t('gallery.fixed.sr', { items: lockNames(t, locks, gameLocale) })}</p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {languageSwitch}
          {gallery.id !== null && <OpenWholeGallery galleryId={gallery.id} short />}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-300">
        {gallery.logo && <img src={gallery.logo} alt="" className="h-5 w-5 shrink-0 rounded object-contain" />}
        {killer && <span className="wrap-anywhere font-semibold">{publisher}</span>}
        {rules}
      </div>
      <details className="text-xs text-slate-400">
        {/* Who publishes is unknown to RBD. That has to be in view also while the rest is folded. */}
        <summary className="w-fit cursor-pointer py-1 hover:text-slate-200">
          {t('gallery.about')} · {t('gallery.unverified')}
        </summary>
        <div className="space-y-2 pt-1 leading-relaxed">
          {gallery.introduction && <p className="wrap-anywhere whitespace-pre-line text-sm text-slate-300">{gallery.introduction}</p>}
          <p>{t('gallery.publisherNote')}</p>
          {(gallery.websiteUrl || gallery.discordUrl) && (
            <p className="flex flex-wrap gap-x-4 gap-y-1 font-semibold text-sky-300">
              {gallery.websiteUrl && (
                <a href={gallery.websiteUrl} {...NEW_TAB} className="wrap-anywhere underline underline-offset-2">
                  {new URL(gallery.websiteUrl).hostname}
                </a>
              )}
              {gallery.discordUrl && (
                <a href={gallery.discordUrl} {...NEW_TAB} className="underline underline-offset-2">
                  Discord
                </a>
              )}
            </p>
          )}
          <p>{t('gallery.fixed.report')}</p>
        </div>
      </details>
    </header>
  );
}
