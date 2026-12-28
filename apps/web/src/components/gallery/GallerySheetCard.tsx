import React, { memo, useMemo } from 'react';
import type { BuildViolation } from '@rbd/core';
import { AlertTriangle, CheckCircle2, CircleDashed, Download, Wrench } from 'lucide-react';
import { useI18n } from '../../i18n';
import { useApp } from '../../lib/context';
import { playerCount } from '../../lib/gallery';
import type { EntityView } from '../../lib/entityView';
import type { PublicGallerySheet } from '../../lib/types';
import { explainViolations, type WatchRules } from '../../lib/useWatchRules';
import { BuildOverview } from '../BuildOverview';
import { Button, buttonClass, StateText } from '../ui';
import { ViolationList } from '../ViolationList';
import { RelativeTime } from '../watch/WatchStatus';

function State({ sheet }: { sheet: PublicGallerySheet }): React.JSX.Element {
  const { t } = useI18n();
  switch (sheet.status) {
    case 'valid':
      return (
        <StateText tone="good" icon={CheckCircle2}>
          {t('gallery.sheet.valid')}
        </StateText>
      );
    case 'invalid':
      return (
        <StateText tone="bad" icon={AlertTriangle}>
          {t('gallery.sheet.invalid', { count: sheet.violationCount })}
        </StateText>
      );
    case 'checking':
      return <StateText icon={CircleDashed}>{t('gallery.sheet.checking')}</StateText>;
  }
}

/** One published build. Everything on it comes from the public answer. Memoized, because a gallery can have hundreds. */
export const GallerySheetCard = memo(function GallerySheetCard({
  sheet,
  rules,
  view,
  crafterHref,
  onDownload,
  underKiller = false,
  heading: Heading = 'h4',
}: {
  sheet: PublicGallerySheet;
  /** Only of the version that the sheet was checked against. */
  rules: WatchRules | null;
  view: EntityView;
  /** Null where the sheet has no public address yet. */
  crafterHref: string | null;
  onDownload: (sheet: PublicGallerySheet, violations: BuildViolation[]) => void;
  /** A heading above names the Killer and the side. Otherwise the card does. */
  underKiller?: boolean;
  heading?: React.ElementType;
}): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale } = useApp();
  const violations = useMemo(() => explainViolations(sheet, rules, gameLocale), [sheet, rules, gameLocale]);

  const details = [sheet.description && t('gallery.sheet.description'), sheet.dates && t('gallery.sheet.dates')].filter(Boolean);

  return (
    <article data-players={playerCount(sheet.build)} className="flex min-w-0 flex-col gap-2 rounded-xl border border-slate-800 bg-[#0b0f19] p-2.5">
      <div className="flex flex-wrap items-center gap-x-3">
        <Heading className="wrap-anywhere min-w-0 text-sm font-bold text-slate-100">{sheet.title}</Heading>
        <State sheet={sheet} />
      </div>

      <BuildOverview
        title={sheet.title}
        build={sheet.build}
        violations={violations}
        view={view}
        gameLocale={gameLocale}
        underKiller={underKiller}
      />

      {violations.length > 0 && <ViolationList build={sheet.build} violations={violations} rules={rules} gameLocale={gameLocale} />}

      <div className="mt-auto flex flex-wrap items-start justify-end gap-2">
        {details.length > 0 && (
          <details className="min-w-0 flex-1 text-xs text-slate-300 open:basis-full">
            <summary className="w-fit cursor-pointer py-1.5 text-slate-400 hover:text-slate-200">{details.join(' · ')}</summary>
            <div className="space-y-1.5 pb-1">
              {sheet.description && <p className="wrap-anywhere whitespace-pre-line leading-relaxed">{sheet.description}</p>}
              {sheet.dates && (
                <p className="text-slate-400">
                  <RelativeTime at={sheet.dates.publishedAt} label="gallery.sheet.publishedAt" />
                  {sheet.dates.updatedAt !== sheet.dates.publishedAt && (
                    <>
                      {' · '}
                      <RelativeTime at={sheet.dates.updatedAt} label="gallery.sheet.updatedAt" />
                    </>
                  )}
                  {' · '}
                  <RelativeTime at={sheet.dates.checkedAt} label="gallery.sheet.checkedAt" />
                </p>
              )}
            </div>
          </details>
        )}
        <Button
          icon={Download}
          disabled={sheet.status === 'checking'}
          aria-label={t('gallery.sheet.png')}
          title={t(sheet.status === 'checking' ? 'gallery.sheet.checkingNote' : 'gallery.sheet.png')}
          onClick={() => onDownload(sheet, violations)}
        >
          PNG
        </Button>
        {crafterHref && (
          <a
            href={crafterHref}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t('gallery.sheet.openCrafter')}
            title={t('gallery.sheet.openCrafter')}
            className={buttonClass('plain')}
          >
            <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
            Crafter
          </a>
        )}
      </div>
    </article>
  );
});
