import React, { useMemo } from 'react';
import { getCatalog } from '@rbd/catalog';
import { type BuildSlotRef, type BuildViolation, validateBuild } from '@rbd/core';
import { AlertTriangle, CheckCircle2, CircleDashed, Download, Skull, User, Users, Wrench, type LucideIcon } from 'lucide-react';
import { useI18n } from '../../i18n';
import { describeViolationSource, localizeViolation } from '../../lib/buildState';
import { useApp } from '../../lib/context';
import type { EntityView } from '../../lib/entityView';
import { type GalleryKind, galleryKind, killerName } from '../../lib/gallery';
import { getPlayer, getRuleKillerSlug, getSlotContent, getSlotKey, listLoadoutSlots } from '../../lib/loadout';
import type { PublicGallerySheet } from '../../lib/types';
import type { WatchRules } from '../../lib/useWatchRules';
import { hasViolation, listPlayers } from '../../lib/watch';
import { EntityIcon } from '../EntityIcon';
import { Button, buttonClass, StateText } from '../ui';
import { playerName } from '../watch/WatchBuildDiff';
import { RelativeTime } from '../watch/WatchStatus';

const KIND_ICONS: Record<GalleryKind, LucideIcon> = { killer: Skull, solo: User, team: Users };
const KILLER: BuildSlotRef = { role: 'killer', slotType: 'character' };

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

/** One published build. Everything on it comes from the public answer. */
export function GallerySheetCard({
  sheet,
  rules,
  view,
  crafterHref,
  onDownload,
}: {
  sheet: PublicGallerySheet;
  /** Only of the version that the sheet was checked against. */
  rules: WatchRules | null;
  view: EntityView;
  /** Null where the sheet has no public address yet. */
  crafterHref: string | null;
  onDownload: (violations: BuildViolation[]) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale } = useApp();
  const { build } = sheet;
  const kind = galleryKind(build);
  const KindIcon = KIND_ICONS[kind];
  const killerSlug = getRuleKillerSlug(build);

  const violations = useMemo(() => {
    if (sheet.status !== 'invalid') return [];
    const live = rules ? validateBuild(build, rules.ruleset, getCatalog(), { locale: gameLocale }).violations : [];
    // What the check found stands if this page, such as one from before an update, finds something else.
    return live.length === sheet.violationCount ? live : sheet.violations;
  }, [sheet, rules, build, gameLocale]);

  const players = listPlayers(build);
  const violationList = (
    <ul className="space-y-1.5">
      {violations.map((violation, index) => {
        const source = describeViolationSource(t, violation, rules?.ruleset ?? null, killerSlug, gameLocale);
        return (
          <li key={`${violation.code}-${index}`} className="rounded-lg border border-rose-500/20 bg-[#140d14] px-3 py-2 text-xs text-rose-100">
            {localizeViolation(t, violation)}
            {source && <span className="mt-1 block text-slate-300">{t('crafter.violationSource.label', { source })}</span>}
          </li>
        );
      })}
    </ul>
  );

  return (
    <article className="flex flex-col gap-3 rounded-xl border border-slate-800 bg-[#0b0f19] p-3 sm:p-4">
      <div className="space-y-1">
        <h3 className="wrap-anywhere text-sm font-bold text-slate-100">{sheet.title}</h3>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-300">
          <span className="inline-flex items-center gap-1.5">
            <KindIcon className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
            {t(`gallery.kind.${kind}`)}
          </span>
          {killerSlug ? (
            <span className="inline-flex items-center gap-1.5">
              {kind !== 'killer' && <span className="text-slate-400">{t('gallery.sheet.against')}</span>}
              <EntityIcon category="killer" slug={killerSlug} role="killer" alt="" className="h-6 w-6 rounded-md" />
              <span className={hasViolation(violations, KILLER) ? 'text-rose-300' : ''}>{killerName(killerSlug, gameLocale)}</span>
            </span>
          ) : (
            <span title={t('gallery.commonRulesNote')} className="font-semibold text-amber-300">
              {t('gallery.commonRules')}
            </span>
          )}
          <State sheet={sheet} />
        </p>
        {sheet.description && <p className="wrap-anywhere whitespace-pre-line text-xs leading-relaxed text-slate-300">{sheet.description}</p>}
      </div>

      {players.map((player) => {
        const label = getPlayer(build, player)?.playerLabel;
        const filled = listLoadoutSlots(player).flatMap((slot) => {
          const content = getSlotContent(build, slot, gameLocale);
          return content ? [{ slot, content }] : [];
        });
        return (
          <div key={`${player.role}-${player.survivorIndex ?? 0}`} className="space-y-1.5">
            {(label || players.length > 1) && <h4 className="wrap-anywhere text-xs font-semibold text-slate-400">{label || playerName(t, player)}</h4>}
            {filled.length === 0 ? (
              <p className="text-xs text-slate-400">{t('gallery.sheet.empty')}</p>
            ) : (
              <ul className={view === 'detailed' ? 'grid grid-cols-2 gap-x-3 gap-y-1.5' : 'flex flex-wrap gap-1.5'}>
                {filled.map(({ slot, content }) => {
                  const broken = hasViolation(violations, slot);
                  return (
                    <li key={getSlotKey(slot)} title={content.name} className="flex min-w-0 items-center gap-1.5 text-xs text-slate-200">
                      <EntityIcon
                        category={content.category}
                        slug={content.slug}
                        role={content.role}
                        rarity={content.rarity}
                        alt={view === 'detailed' ? '' : content.name}
                        className={`h-8 w-8 shrink-0 rounded-md ${broken ? 'ring-2 ring-rose-500/60' : ''}`}
                      />
                      {view === 'detailed' && <span className={`wrap-anywhere min-w-0 ${broken ? 'text-rose-300' : ''}`}>{content.name}</span>}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        );
      })}

      {violations.length > 0 && violationList}

      {sheet.dates && (
        <p className="text-xs text-slate-400">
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

      <div className="mt-auto flex flex-wrap gap-2 pt-1">
        <Button
          icon={Download}
          disabled={sheet.status === 'checking'}
          title={sheet.status === 'checking' ? t('gallery.sheet.checkingNote') : undefined}
          onClick={() => onDownload(violations)}
        >
          {t('gallery.sheet.png')}
        </Button>
        {crafterHref && (
          <a href={crafterHref} target="_blank" rel="noopener noreferrer" className={buttonClass('plain')}>
            <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
            {t('gallery.sheet.openCrafter')}
          </a>
        )}
      </div>
    </article>
  );
}
