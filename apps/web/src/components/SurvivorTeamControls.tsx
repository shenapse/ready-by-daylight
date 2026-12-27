import React, { useId, useMemo } from 'react';
import type { AnyRuleset, BuildLoadout, BuildMode } from '@rbd/core';
import { AlertTriangle, Info } from 'lucide-react';
import { useI18n } from '../i18n';
import {
  effectiveMaxSurvivors,
  getSoleCheck,
  MAX_SURVIVORS,
  MIN_SURVIVORS,
  type Roster,
  setSurvivorCount,
  type SoleCheck,
  soleChecksDiffer,
  withSoleCheck,
} from '../lib/buildState';
import { getRuleKillerSlug, getSurvivors } from '../lib/loadout';
import { Button, SELECTED_SEGMENT } from './ui';

export interface SurvivorSizeControlProps {
  build: BuildLoadout;
  roster: Roster;
  onChange: (next: { build: BuildLoadout; roster: Roster }) => void;
  ruleset: AnyRuleset | null;
  /** A watched build stays what it is: only what fits this mode can be chosen. */
  lockedMode?: BuildMode | null;
  /** How a team that shrinks to one Survivor is checked; `personal` by default. A locked mode comes first. */
  soleCheck?: SoleCheck;
  ref?: React.Ref<HTMLDivElement>;
}

const GROUP = 'inline-flex max-w-full items-center rounded-xl border border-slate-800 bg-[#090d16] p-0.5 text-xs';
const OPTION = 'inline-flex items-center gap-1 rounded-lg px-2 py-1 font-semibold transition disabled:cursor-not-allowed disabled:opacity-40';
const IDLE = 'text-slate-400 enabled:hover:text-slate-100';

/** How many Survivors the build is for. Nothing on the Killer's side. */
export function SurvivorSizeControl({
  build,
  roster,
  onChange,
  lockedMode,
  ruleset,
  soleCheck,
  ref,
}: SurvivorSizeControlProps): React.JSX.Element | null {
  const { t } = useI18n();
  if (build.mode === 'solo_killer') return null;
  const size = getSurvivors(build).length;
  const limit = effectiveMaxSurvivors(ruleset, getRuleKillerSlug(build));
  return (
    <div className="inline-flex shrink-0 items-center gap-1.5">
      <span className="text-xs font-semibold text-slate-400">{t('crafter.survivor.count')}</span>
      <div ref={ref} role="group" aria-label={t('crafter.survivor.count')} className={GROUP}>
        {Array.from({ length: MAX_SURVIVORS - MIN_SURVIVORS + 1 }, (_, i) => {
          const count = MIN_SURVIVORS + i;
          const active = size === count;
          // Past the ruleset's limit the team is in violation, but the choice stays open and the size is never changed for you.
          const overLimit = count > limit ? t('crafter.survivor.overLimit', { limit }) : undefined;
          const locked = lockedMode === 'solo_survivor' && !active;
          return (
            <button
              key={count}
              type="button"
              aria-pressed={active}
              disabled={locked}
              title={locked ? t('watch.fix.lockedMode') : overLimit}
              onClick={() => onChange(setSurvivorCount(build, roster, count, lockedMode ? 'team' : soleCheck))}
              className={`${OPTION} ${active ? SELECTED_SEGMENT : overLimit ? 'text-amber-300 enabled:hover:text-amber-200' : IDLE}`}
            >
              {t('crafter.survivor.teamSizeCount', { count })}
              {overLimit && <AlertTriangle className="h-3 w-3" aria-label={overLimit} />}
            </button>
          );
        })}
      </div>
    </div>
  );
}

const CHECKS: readonly SoleCheck[] = ['personal', 'team'];

/**
 * For authors, who try rules on both: whether a single Survivor is one player of a team or all of it.
 * Only shown while the answer changes the result; hiding it leaves the build's mode as it is.
 */
export function SoleCheckControl({
  build,
  onChange,
  ruleset,
}: {
  build: BuildLoadout;
  onChange: (check: SoleCheck) => void;
  ruleset: AnyRuleset | null;
}): React.JSX.Element | null {
  const { t } = useI18n();
  const noteId = useId();
  const current = getSoleCheck(build);
  const matters = useMemo(() => soleChecksDiffer(build, ruleset), [build, ruleset]);
  if (!current || !matters) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <div className="inline-flex max-w-full flex-wrap items-center gap-1.5">
        <span className="text-xs font-semibold text-slate-400">{t('crafter.survivor.check')}</span>
        <div role="group" aria-label={t('crafter.survivor.check')} aria-describedby={noteId} className={GROUP}>
          {CHECKS.map((check) => {
            const active = check === current;
            return (
              <button
                key={check}
                type="button"
                aria-pressed={active}
                onClick={() => onChange(check)}
                className={`${OPTION} ${active ? SELECTED_SEGMENT : IDLE}`}
              >
                {t(`crafter.survivor.check.${check}`)}
              </button>
            );
          })}
        </div>
      </div>
      <p id={noteId} className="min-w-0 flex-1 basis-64 text-xs text-slate-400">
        {t(`crafter.survivor.check.${current}Note`)}
      </p>
    </div>
  );
}

/**
 * Says that an opened build is a whole team of one, which players no longer make here, and offers the
 * way out of it. There is none back, and nothing changes until it is taken.
 */
export function TeamOfOneNotice({ build, onChange }: { build: BuildLoadout; onChange: (build: BuildLoadout) => void }): React.JSX.Element | null {
  const { t } = useI18n();
  if (getSoleCheck(build) !== 'team') return null;
  return (
    <div role="note" className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-slate-300">
      <p className="flex min-w-0 items-start gap-1.5">
        <Info className="mt-px h-3.5 w-3.5 shrink-0 text-sky-300" aria-hidden="true" />
        {t('crafter.survivor.teamOfOne')}
      </p>
      <Button onClick={() => onChange(withSoleCheck(build, 'personal'))}>{t('crafter.survivor.teamOfOneToPersonal')}</Button>
    </div>
  );
}
