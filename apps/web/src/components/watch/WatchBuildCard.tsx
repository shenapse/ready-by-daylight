import React, { useMemo, useState } from 'react';
import { getCatalog } from '@rbd/catalog';
import { type BuildMode, type BuildSlotRef, validateBuild } from '@rbd/core';
import { Link } from '@tanstack/react-router';
import { Download, ExternalLink, History, Link2, MoreHorizontal, Skull, Trash2, User, Users, Wrench, type LucideIcon } from 'lucide-react';
import { useI18n } from '../../i18n';
import { createInitialBuild, describeViolationSource, localizeViolation } from '../../lib/buildState';
import { useApp } from '../../lib/context';
import { getPlayer, getRuleKillerSlug, getSlotContent, getSlotKey, listLoadoutSlots, setRuleKillerSlug, type SlotContent } from '../../lib/loadout';
import type { WatchBuild } from '../../lib/types';
import type { WatchRules } from '../../lib/useWatchRules';
import { actorName, hasViolation, listPlayers } from '../../lib/watch';
import { ActionMenu } from '../ActionMenu';
import { EntityIcon } from '../EntityIcon';
import { Badge, buttonClass } from '../ui';
import { playerName } from './WatchBuildDiff';
import { BuildStateText, RelativeTime } from './WatchStatus';

const MODE_ICONS: Record<BuildMode, LucideIcon> = {
  solo_killer: Skull,
  solo_survivor: User,
  survivor_squad: Users,
  full_squad: Users,
};
const VIOLATIONS_SHOWN = 3;
const CHARACTER: BuildSlotRef = { role: 'killer', slotType: 'character' };

export function WatchBuildCard({
  listId,
  build: watched,
  rules,
  canEdit,
  onHistory,
  onDownload,
  onDelete,
}: {
  listId: string;
  build: WatchBuild;
  rules: WatchRules | null;
  canEdit: boolean;
  onHistory: () => void;
  onDownload: () => void;
  onDelete: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale } = useApp();
  const [showAll, setShowAll] = useState(false);
  const { build } = watched;
  const broken = watched.status === 'invalid';
  const synced = watched.externalId !== null;
  const ModeIcon = MODE_ICONS[build.mode];

  const violations = useMemo(() => {
    if (!broken) return [];
    const live = rules ? validateBuild(build, rules.ruleset, getCatalog(), { locale: gameLocale }).violations : [];
    // The rules may have moved on since the check: then what the check found still explains its result.
    return live.length > 0 ? live : watched.violations;
  }, [broken, rules, build, gameLocale, watched.violations]);
  const shown = showAll ? violations : violations.slice(0, VIOLATIONS_SHOWN);

  const killerSlug = getRuleKillerSlug(build);
  const opponent = killerSlug
    ? getSlotContent(setRuleKillerSlug(createInitialBuild('solo_killer'), killerSlug), CHARACTER, gameLocale)
    : null;
  const icon = (slot: BuildSlotRef, content: SlotContent) => (
    <span
      key={getSlotKey(slot)}
      title={content.name}
      className={`shrink-0 rounded-md ${hasViolation(violations, slot) ? 'ring-2 ring-rose-500/60' : ''}`}
    >
      <EntityIcon category={content.category} slug={content.slug} role={content.role} rarity={content.rarity} label={content.name} className="h-7 w-7 rounded-md" />
    </span>
  );
  const divider = <span aria-hidden="true" className="h-5 w-px shrink-0 bg-slate-800" />;
  const players = listPlayers(build);

  const actionClass = (tone: 'primary' | 'plain') => `${buttonClass(tone)} justify-center max-sm:flex-1 max-sm:py-2`;
  // At the top right, and on phones at the end of the card.
  const actions = (
    <>
      {synced ? (
        watched.externalUrl && (
          <a href={watched.externalUrl} target="_blank" rel="noopener noreferrer" className={actionClass('plain')}>
            {t('watch.build.openSource')}
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </a>
        )
      ) : (
        <Link to="/" search={{ watch: listId, build: watched.id }} className={actionClass(broken ? 'primary' : 'plain')}>
          <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
          {t(broken ? 'watch.fix.action' : 'watch.build.open')}
        </Link>
      )}
      <ActionMenu
        label={t('watch.more')}
        icon={MoreHorizontal}
        items={[
          { key: 'history', label: t('watch.history.action'), icon: History, onSelect: onHistory },
          { key: 'png', label: t('watch.build.downloadPng'), icon: Download, onSelect: onDownload },
          {
            key: 'delete',
            label: t('watch.build.delete'),
            icon: Trash2,
            danger: true,
            disabled: synced || !canEdit,
            hint: synced ? t('watch.build.managedByApi') : undefined,
            onSelect: onDelete,
          },
        ]}
      />
    </>
  );

  return (
    <li className={`flex flex-col gap-2.5 rounded-xl border bg-[#0b0f19] p-3 sm:p-4 ${broken ? 'border-rose-500/40' : 'border-slate-800'}`}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
          <h3 className="flex min-w-0 items-center gap-2 text-sm font-bold text-slate-100">
            <ModeIcon className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
            <span className="truncate">{watched.title}</span>
          </h3>
          <BuildStateText status={watched.status} count={watched.violationCount} />
          {synced && (
            <Badge>
              <Link2 className="h-3 w-3" aria-hidden="true" />
              {t('watch.build.synced')} <span className="wrap-anywhere font-mono font-normal">{watched.externalId}</span>
            </Badge>
          )}
        </div>
        <div className="relative flex min-w-56 items-center justify-end gap-2 max-sm:hidden">{actions}</div>
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 p-0.5">
        {opponent && !getPlayer(build, { role: 'killer' }) && (
          <span className="flex shrink-0 items-center gap-1 text-xs text-slate-400">vs {icon(CHARACTER, opponent)}</span>
        )}
        {players.map((player) => {
          const filled = listLoadoutSlots(player).flatMap((slot) => {
            const content = getSlotContent(build, slot, gameLocale);
            return content ? [{ slot, content }] : [];
          });
          const perks = filled.filter(({ slot }) => slot.slotType === 'perk');
          const equipment = filled.filter(({ slot }) => slot.slotType !== 'perk');
          return (
            <span key={`${player.role}-${player.survivorIndex ?? 0}`} className="flex shrink-0 items-center gap-1">
              {players.length > 1 && (
                <span className="text-xs text-slate-400">{getPlayer(build, player)?.playerLabel || playerName(t, player)}</span>
              )}
              {player.role === 'killer' && opponent && icon(CHARACTER, opponent)}
              {perks.map(({ slot, content }) => icon(slot, content))}
              {equipment.length > 0 && divider}
              {equipment.map(({ slot, content }) => icon(slot, content))}
            </span>
          );
        })}
      </div>

      {shown.length > 0 && (
        <ul className="space-y-1.5">
          {shown.map((violation, index) => {
            const source = describeViolationSource(t, violation, rules?.ruleset ?? null, killerSlug, gameLocale);
            return (
              <li
                key={`${violation.code}-${index}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-500/20 bg-[#140d14] px-3 py-2 text-xs text-rose-100"
              >
                <span>{localizeViolation(t, violation)}</span>
                {source && (
                  <span className="wrap-anywhere min-w-0 rounded border border-slate-700/80 bg-slate-900/90 px-2 py-0.5 text-xs text-slate-300">
                    {t('crafter.violationSource.label', { source })}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {violations.length > shown.length && (
        <button type="button" onClick={() => setShowAll(true)} className="text-xs font-semibold text-sky-300 underline">
          {t('watch.build.showMore', { count: violations.length - shown.length })}
        </button>
      )}

      <p className="text-xs text-slate-400">
        {t('watch.build.updatedBy', { name: actorName(watched.updatedBy) ?? t('watch.actor.deleted') })} ·{' '}
        <RelativeTime at={watched.updatedAt} /> · {t('watch.build.revision', { revision: watched.revision })}
      </p>

      <div className="relative flex items-center gap-2 sm:hidden">{actions}</div>
    </li>
  );
}
