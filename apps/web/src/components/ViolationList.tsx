import React from 'react';
import type { BuildLoadout, BuildViolation, BuildViolationCode } from '@rbd/core';
import { useI18n } from '../i18n';
import { describeViolationSource, localizeViolation } from '../lib/buildState';
import { getPlayerRef, getRuleKillerSlug } from '../lib/loadout';
import type { WatchRules } from '../lib/useWatchRules';
import { listPlayers } from '../lib/watch';
import { playerTitle } from './watch/WatchBuildDiff';

/** These are about the team. The slots they point at are examples, so nobody is named. */
const TEAM_CODES: ReadonlySet<BuildViolationCode> = new Set<BuildViolationCode>([
  'too_many_survivors',
  'team_combo_banned',
  'perk_repetition_exceeded',
  'item_type_cap_exceeded',
  'team_perk_cap_exceeded',
  'survivor_required_missing',
  'survivor_required_any_missing',
]);

interface Reason {
  text: string;
  source: string | null;
  count: number;
  /** Positions in the list of the build's players. */
  players: Set<number>;
}

/** Why a build breaks the rules, for whom, and whose rule it is where `rules` tell. The same reason is one line. */
export function ViolationList({
  id,
  build,
  violations,
  rules,
  gameLocale,
}: {
  id?: string;
  build: BuildLoadout;
  violations: readonly BuildViolation[];
  rules: WatchRules | null;
  gameLocale: string;
}): React.JSX.Element {
  const { t, locale } = useI18n();
  const players = listPlayers(build);
  const reasons = new Map<string, Reason>();
  for (const violation of violations) {
    const text = localizeViolation(t, violation);
    const source = describeViolationSource(t, violation, rules?.ruleset ?? null, getRuleKillerSlug(build), gameLocale);
    const key = JSON.stringify([text, source]);
    const reason = reasons.get(key) ?? { text, source, count: 0, players: new Set() };
    reasons.set(key, reason);
    reason.count += 1;
    if (TEAM_CODES.has(violation.code)) continue;
    const { role, survivorIndex } = getPlayerRef(violation.slotRef);
    // An opponent is no player of the build.
    const index = players.findIndex((player) => player.role === role && player.survivorIndex === survivorIndex);
    if (index >= 0) reason.players.add(index);
  }
  const names = (concerned: Reason['players']) => {
    if (players.length < 2 || concerned.size === 0) return null;
    if (concerned.size === players.length) return t('watch.violation.allPlayers', { count: players.length });
    const listed = players.filter((_, index) => concerned.has(index)).map((player) => playerTitle(t, build, player));
    return new Intl.ListFormat(locale).format(listed);
  };

  return (
    <ul id={id} className="space-y-1 rounded-lg border border-rose-500/20 bg-[#140d14] px-3 py-2 text-xs text-rose-100">
      {[...reasons].map(([key, { text, source, count, players: concerned }]) => {
        const note = [names(concerned), count > Math.max(1, concerned.size) && `×${count}`].filter(Boolean).join(' ');
        return (
          <li key={key} className="wrap-anywhere">
            <span>{text}</span>
            {note && <span className="font-semibold text-slate-200"> {note}</span>}
            {source && <span className="text-slate-400"> {t('crafter.violationSource.label', { source })}</span>}
          </li>
        );
      })}
    </ul>
  );
}
