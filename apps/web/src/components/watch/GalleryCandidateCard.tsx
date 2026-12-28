import React, { memo, useId, useMemo, useState } from 'react';
import { CircleDashed } from 'lucide-react';
import { useI18n } from '../../i18n';
import { useApp } from '../../lib/context';
import {
  DESCRIPTION_MAX,
  type GalleryCandidate,
  type GalleryDraft,
  groupedBuild,
  matchupName,
  playerCount,
  sectionKind,
  sheetKiller,
  shownCopy,
} from '../../lib/gallery';
import type { WatchBuild, WatchBuildStatus, WatchGallerySheet, WatchlistDetails } from '../../lib/types';
import { explainViolations, rulesOfCheck, type WatchRules } from '../../lib/useWatchRules';
import { diffBuilds } from '../../lib/watch';
import { BuildOverview } from '../BuildOverview';
import { Badge, inputClass } from '../ui';
import { ViolationList } from '../ViolationList';
import { BuildDiffList } from './WatchBuildDiff';
import { BuildStateText } from './WatchStatus';

type ChosenSheet = GalleryDraft['sheets'][string];

/** The result of a copy. The number of violations opens the reasons, also for a copy that is not in view. */
function CopyState({
  copy,
  status,
  label,
  note,
  rules: loadedRules,
  target,
}: {
  copy: WatchBuild | WatchGallerySheet;
  /** May say less than the copy itself, whose last result can be out of date. */
  status: WatchBuildStatus;
  label?: React.ReactNode;
  note?: React.ReactNode;
  rules: WatchRules | null;
  target: WatchlistDetails['target'];
}): React.JSX.Element {
  const { gameLocale } = useApp();
  const [isOpen, setIsOpen] = useState(false);
  const reasonsId = useId();
  const rules = rulesOfCheck(loadedRules, target, copy.checkedVersionKey);
  const violations = useMemo(() => explainViolations(copy, rules, gameLocale), [copy, rules, gameLocale]);
  const hasReasons = violations.length > 0;
  return (
    <>
      <div className="flex min-h-8 flex-wrap items-center gap-x-2.5">
        {label}
        <BuildStateText
          status={status}
          count={copy.violationCount}
          reasons={hasReasons ? { id: reasonsId, isOpen, onToggle: () => setIsOpen(!isOpen) } : undefined}
        />
        {note}
      </div>
      {isOpen && hasReasons && (
        <div className="py-1">
          <ViolationList id={reasonsId} build={copy.build} violations={violations} rules={rules} gameLocale={gameLocale} />
        </div>
      )}
    </>
  );
}

/** One build that may be published, as visitors would see it with the current choice. Memoized, because every key typed changes the draft. */
export const GalleryCandidateCard = memo(function GalleryCandidateCard({
  candidate,
  chosen,
  rules: loadedRules,
  target,
  disabled,
  underKiller,
  heading: Heading,
  onChange,
}: {
  candidate: GalleryCandidate;
  chosen: ChosenSheet | null;
  rules: WatchRules | null;
  target: WatchlistDetails['target'];
  disabled: boolean;
  /** A heading above names the Killer and the side. */
  underKiller: boolean;
  heading: React.ElementType;
  onChange: (buildId: string, sheet: ChosenSheet | null) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale } = useApp();
  const { build, published, state, canTakeCurrent, isLive } = candidate;
  const shown = shownCopy(candidate, chosen?.update ?? false);
  // The copy of a withdrawn gallery is not checked again, so that it passed holds only for the version it was for.
  const isStale = published !== null && !isLive && published.checkedVersionKey !== target.versionKey;
  const statusOf = (copy: typeof shown) => (copy === published && isStale && copy.status === 'valid' ? 'unchecked' : copy.status);
  const rules = rulesOfCheck(loadedRules, target, shown.checkedVersionKey);
  const violations = useMemo(() => explainViolations(shown, rules, gameLocale), [shown, rules, gameLocale]);

  const place = { kind: sectionKind(shown.build), killer: sheetKiller(shown) };
  const grouped = groupedBuild(candidate);
  const isElsewhere = place.kind !== sectionKind(grouped) || place.killer !== sheetKiller({ build: grouped });
  const change = (patch: Partial<ChosenSheet>) => chosen && onChange(build.id, { ...chosen, ...patch });

  return (
    <article data-players={playerCount(grouped)} className="flex min-w-0 flex-col gap-2 rounded-xl border border-slate-800 bg-[#0b0f19] p-2.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <Heading className="min-w-0 flex-[1_1_12rem] text-sm font-bold text-slate-100">
          <label className="flex cursor-pointer items-center gap-2.5 py-1">
            <input
              type="checkbox"
              checked={chosen !== null}
              disabled={disabled}
              onChange={(e) => onChange(build.id, e.target.checked ? { description: published?.description ?? '', update: false } : null)}
              className="h-4 w-4 shrink-0"
            />
            <span className="wrap-anywhere min-w-0">{shown.title}</span>
          </label>
        </Heading>
        {!isLive ? (
          <Badge>
            <CircleDashed className="h-3 w-3" aria-hidden="true" />
            {t('watch.gallery.sheet.unpublished')}
          </Badge>
        ) : state === 'changed' ? (
          <Badge tone="warning">{t('watch.gallery.sheet.changed')}</Badge>
        ) : (
          <Badge tone="good">{t('watch.gallery.sheet.published')}</Badge>
        )}
      </div>

      {/* The published copy is checked on its own: a fixed build does not make it valid. */}
      {published && state === 'changed' ? (
        <div className="space-y-1">
          <ul>
            {[published, build].map((copy) => (
              <li key={copy === build ? 'current' : 'published'}>
                <CopyState
                  copy={copy}
                  status={statusOf(copy)}
                  label={
                    <span className={copy === shown ? 'font-semibold text-slate-200' : 'text-slate-400'}>
                      {t(copy === build ? 'watch.gallery.sheet.current' : 'watch.gallery.sheet.copy')}
                    </span>
                  }
                  note={copy === shown && <span className="text-sky-300">{t('watch.gallery.sheet.shown')}</span>}
                  rules={loadedRules}
                  target={target}
                />
              </li>
            ))}
          </ul>
          {/* Above whatever the choice changes, so that it stays under the pointer. */}
          {canTakeCurrent ? (
            <label className="flex w-fit cursor-pointer items-center gap-2 py-1 font-semibold text-slate-200">
              <input
                type="checkbox"
                checked={chosen?.update ?? false}
                disabled={disabled || !chosen}
                onChange={(e) => change({ update: e.target.checked })}
                className="h-4 w-4"
              />
              {t('watch.gallery.sheet.update')}
            </label>
          ) : (
            <p className="text-slate-300">{t('watch.gallery.sheet.nowFullMatch')}</p>
          )}
        </div>
      ) : (
        <div>
          <CopyState copy={shown} status={statusOf(shown)} rules={loadedRules} target={target} />
        </div>
      )}

      {isElsewhere && (
        <p className="text-amber-200">{t('watch.gallery.sheet.elsewhere', { place: matchupName(t, place, gameLocale) })}</p>
      )}
      <BuildOverview
        title={shown.title}
        build={shown.build}
        violations={violations}
        view="icons"
        gameLocale={gameLocale}
        underKiller={underKiller && !isElsewhere}
      />

      {published && state === 'changed' && (
        <div className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-950/15 p-2.5">
          <p className="font-semibold text-amber-200">{t('watch.gallery.sheet.diff')}</p>
          <BuildDiffList
            diff={diffBuilds(published.build, build.build, gameLocale)}
            title={published.title === build.title ? null : { before: published.title, after: build.title }}
          />
        </div>
      )}

      {chosen && (
        <details>
          <summary className="cursor-pointer truncate py-1 text-slate-400 hover:text-slate-200">
            {chosen.description.trim()
              ? t('watch.gallery.sheet.descriptionLine', { text: chosen.description.trim().split('\n')[0]! })
              : t('watch.gallery.sheet.noDescription')}
          </summary>
          <label className="block pt-1 text-slate-400">
            {t('watch.gallery.sheet.description')}
            <textarea
              rows={3}
              maxLength={DESCRIPTION_MAX}
              value={chosen.description}
              disabled={disabled}
              onChange={(e) => change({ description: e.target.value })}
              className={`mt-1 ${inputClass}`}
            />
          </label>
        </details>
      )}
    </article>
  );
});
