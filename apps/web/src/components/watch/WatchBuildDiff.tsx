import React from 'react';
import type { BuildLoadout } from '@rbd/core';
import { ArrowRight } from 'lucide-react';
import { useI18n } from '../../i18n';
import { getPlayer, type PlayerRef, type SlotContent } from '../../lib/loadout';
import { useApp } from '../../lib/context';
import type { WatchBuild } from '../../lib/types';
import { type BuildDiff, describeModeChange, diffBuilds } from '../../lib/watch';
import { EntityIcon } from '../EntityIcon';
import { getSlotLabel } from '../LoadoutTray';

type Translate = (key: string, params?: Record<string, string | number>) => string;

export const playerName = (t: Translate, { role, survivorIndex = 0 }: PlayerRef): string =>
  role === 'killer' ? t('crafter.role.killer') : t('crafter.survivor.heading', { index: survivorIndex + 1 });

/** What the build calls them, or else their number. */
export const playerTitle = (t: Translate, build: BuildLoadout, player: PlayerRef): string =>
  getPlayer(build, player)?.playerLabel?.trim() || playerName(t, player);

function Entity({ content }: { content: SlotContent | null }): React.JSX.Element {
  const { t } = useI18n();
  if (!content) return <>{t('common.none')}</>;
  return (
    <>
      <EntityIcon category={content.category} slug={content.slug} role={content.role} rarity={content.rarity} alt="" className="mr-1 inline-block h-5 w-5 rounded" />
      {content.name}
    </>
  );
}

/** One thing that changed, from what to what. */
export function DiffRow({ label, before, after }: { label: string; before: React.ReactNode; after: React.ReactNode }): React.JSX.Element {
  return (
    <li className="flex flex-wrap items-center gap-2 wrap-anywhere">
      <span className="text-slate-400">{label}</span>
      <del className="min-w-0 text-rose-300">{before}</del>
      <ArrowRight className="h-3 w-3 shrink-0 text-slate-500" aria-hidden="true" />
      <ins className="min-w-0 text-emerald-300 no-underline">{after}</ins>
    </li>
  );
}

const slotKey = ({ role, survivorIndex = 0, slotType, slotIndex = 0 }: BuildDiff['slots'][number]['slot']): string =>
  `${role}-${survivorIndex}-${slotType}-${slotIndex}`;

interface RowContent {
  key: string;
  label: string;
  before: React.ReactNode;
  after: React.ReactNode;
}

interface TextChange {
  before: string;
  after: string;
}

function diffRows(t: Translate, diff: BuildDiff, title?: TextChange | null, description?: TextChange | null): RowContent[] {
  const none = t('common.none');
  const change = diff.mode && describeModeChange(t, diff.mode.before, diff.mode.after);
  return [
    ...(title ? [{ key: 'title', label: t('watch.build.title'), before: title.before || none, after: title.after || none }] : []),
    ...(description
      ? [{ key: 'description', label: t('gallery.sheet.description'), before: description.before || none, after: description.after || none }]
      : []),
    ...(change
      ? [
          {
            key: 'mode',
            label: t(change.checkChanged ? 'crafter.survivor.check' : 'watch.build.mode'),
            before: change.before,
            after: change.after,
          },
        ]
      : []),
    ...(diff.teamSize
      ? [
          {
            key: 'teamSize',
            label: t('crafter.survivor.teamSize'),
            before: t('crafter.survivor.teamSizeCount', { count: diff.teamSize.before }),
            after: t('crafter.survivor.teamSizeCount', { count: diff.teamSize.after }),
          },
        ]
      : []),
    ...diff.slots.map(({ slot, before, after }) => ({
      key: slotKey(slot),
      label: slot.slotType === 'character' ? playerName(t, slot) : `${playerName(t, slot)} · ${getSlotLabel(t, slot)}`,
      before: <Entity content={before} />,
      after: <Entity content={after} />,
    })),
    ...diff.labels.map(({ player, before, after }) => ({
      key: `label-${player.role}-${player.survivorIndex ?? 0}`,
      label: `${playerName(t, player)} · ${t('crafter.survivor.playerLabelPlaceholder')}`,
      before: before || none,
      after: after || none,
    })),
  ];
}

/** Two versions that are both still open to choose: side by side, neither shown as removed. */
export function BuildComparison({
  theirs,
  mine,
  theirsLabel,
  mineLabel,
}: {
  theirs: Pick<WatchBuild, 'title' | 'build'>;
  mine: Pick<WatchBuild, 'title' | 'build'>;
  theirsLabel: string;
  mineLabel: string;
}): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale } = useApp();
  const diff = diffBuilds(theirs.build, mine.build, gameLocale);
  const sameLoadout = !diff.mode && !diff.teamSize && diff.slots.length === 0 && diff.labels.length === 0;
  const rows = diffRows(t, diff, theirs.title === mine.title ? null : { before: theirs.title, after: mine.title });
  const column = (heading: string, side: 'before' | 'after') => (
    <section className="min-w-0 space-y-2 rounded-xl border border-slate-800 bg-[#0b0f19] p-3">
      <h3 className="text-xs font-bold text-slate-100">{heading}</h3>
      <dl className="space-y-1.5 text-xs">
        {rows.map((row) => (
          <div key={row.key} className="wrap-anywhere">
            <dt className="text-slate-400">{row.label}</dt>
            <dd className="text-slate-200">{row[side]}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
  return (
    <>
      {sameLoadout && <p className="text-xs text-slate-400">{t('watch.conflict.sameLoadout')}</p>}
      {rows.length > 0 && (
        <div className="grid gap-2 sm:grid-cols-2">
          {column(theirsLabel, 'before')}
          {column(mineLabel, 'after')}
        </div>
      )}
    </>
  );
}

/** What differs between two versions of a build, one line per slot. */
export function BuildDiffList({
  diff,
  title,
  description,
}: {
  diff: BuildDiff;
  title?: TextChange | null;
  /** Of a published sheet. */
  description?: TextChange | null;
}): React.JSX.Element {
  const { t } = useI18n();
  const rows = diffRows(t, diff, title, description);
  if (rows.length === 0) {
    return <p className="text-xs text-slate-400">{t('watch.history.noChanges')}</p>;
  }
  return (
    <ul className="space-y-1 text-xs">
      {rows.map(({ key, ...row }) => (
        <DiffRow key={key} {...row} />
      ))}
    </ul>
  );
}
