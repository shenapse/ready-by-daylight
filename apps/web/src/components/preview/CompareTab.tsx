import React, { useMemo, useState } from 'react';
import {
  type ComboDifference,
  type CommonDifferences,
  COMPARE_CATEGORIES,
  type CompareTarget,
  compareTargets,
  differenceSources,
  type EntityDifference,
  formatTargetComparison,
  groupExplanations,
  type LimitDifference,
  MAX_COMPARE_TARGETS,
  splitComparison,
  type TargetComparison,
  type TargetPair,
} from '@rbd/core';
import { ArrowLeftRight, ArrowRight, Copy, Plus, X } from 'lucide-react';
import { useI18n } from '../../i18n';
import { useApp } from '../../lib/context';
import {
  addCompareTarget,
  blockedGroups,
  type CompareSelection,
  isExistingStack,
  swapCompareBase,
  targetKey,
} from '../../lib/projectPreview';
import { ColorBadge } from '../ColorBadge';
import { EntityIcon } from '../EntityIcon';
import { Badge, Button, buttonClass, Notice, Panel } from '../ui';
import { usePreview } from './context';
import { useKept } from './memory';
import { categoryLabel, ComboChips, comboLabel, EntityChip, KillerSelect, Segmented, useLimitLabel } from './parts';

export interface CompareTabProps {
  selection: CompareSelection;
  onSelection: (selection: CompareSelection) => void;
}

/** One base against up to three killers or group combinations of the displayed version. */
export function CompareTab({ selection, onSelection }: CompareTabProps): React.JSX.Element {
  const { t, locale } = useI18n();
  const { showToast } = useApp();
  const { ruleset, gameLocale } = usePreview();
  const [display, setDisplay] = useKept<'list' | 'text'>('compare:display', 'list');
  const [view, setView] = useKept<'pairs' | 'patterns'>('compare:view', 'pairs');
  const { base, targets } = selection;
  const comparison = useMemo(
    () => (targets.length > 0 ? compareTargets(ruleset, base, targets) : null),
    [ruleset, base, targets],
  );
  const shownView = targets.length > 1 ? view : 'pairs';
  const text = useMemo(
    () => comparison && formatTargetComparison(ruleset, comparison, { locale, entityLocale: gameLocale, view: shownView }),
    [ruleset, comparison, locale, gameLocale, shownView],
  );
  const hasStack = [base, ...targets].some(({ kind }) => kind === 'groups');
  const copy = () =>
    void navigator.clipboard.writeText(text ?? '').then(
      () => showToast(t('common.copied'), 'success'),
      () => {
        showToast(t('studio.compare.copyFailed'), 'error');
        setDisplay('text');
      },
    );

  return (
    <div className="space-y-4">
      <Panel title={t('studio.compare.heading')} description={t('studio.compare.note')}>
        <TargetPicker selection={selection} onSelection={onSelection} />
        <p className="text-xs text-slate-400">{t('studio.compare.leftOut')}</p>
        {hasStack && <p className="text-xs text-amber-200">{t('studio.compare.stackNote')}</p>}
      </Panel>
      {!comparison ? (
        <Notice>{t('studio.compare.choose')}</Notice>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Segmented
              label={t('studio.compare.format')}
              value={display}
              onChange={setDisplay}
              options={[
                { value: 'list', label: t('studio.compare.list') },
                { value: 'text', label: t('studio.compare.text') },
              ]}
            />
            {targets.length > 1 && (
              <Segmented
                label={t('studio.compare.arrangement')}
                value={view}
                onChange={setView}
                options={[
                  { value: 'pairs', label: t('studio.compare.pairs') },
                  { value: 'patterns', label: t('studio.compare.patterns') },
                ]}
              />
            )}
            <Button icon={Copy} onClick={copy}>
              {t('studio.compare.copy')}
            </Button>
          </div>
          {display === 'text' ? (
            <pre className="wrap-anywhere whitespace-pre-wrap rounded-2xl border border-slate-800 bg-[#0b0f19] p-4 font-mono text-xs leading-relaxed text-slate-200">{text}</pre>
          ) : shownView === 'patterns' ? (
            <Patterns comparison={comparison} />
          ) : (
            <Pairs comparison={comparison} onSwap={(index) => onSelection(swapCompareBase(selection, index))} />
          )}
        </>
      )}
    </div>
  );
}

// --- Choosing ------------------------------------------------------------------

/** What a target is called: the killer, or the General rules with its groups. */
function TargetLabel({ target }: { target: CompareTarget }): React.JSX.Element {
  const { t } = useI18n();
  const { killerName, groupName, groupColor, membership } = usePreview();
  if (target.kind === 'killer') {
    const name = killerName(target.killerSlug);
    return (
      <span className="inline-flex items-center gap-1.5">
        <EntityIcon category="killer" slug={target.killerSlug} label={name} alt="" className="h-6 w-6" />
        {name}
      </span>
    );
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {t('explorer.tab.general')}
      {target.groupSlugs.map((slug) => (
        <React.Fragment key={slug}>
          <span className="text-slate-400">+</span>
          <ColorBadge label={groupName(slug)} color={groupColor(slug)} />
        </React.Fragment>
      ))}
      {target.groupSlugs.length > 0 && !isExistingStack(membership, target.groupSlugs) && (
        <Badge tone="warning">{t('studio.compare.hypothetical')}</Badge>
      )}
    </span>
  );
}

function TargetPicker({ selection, onSelection }: CompareTabProps): React.JSX.Element {
  const { t } = useI18n();
  const { base, targets } = selection;
  const [open, setOpen] = useState<'base' | 'target' | null>(targets.length === 0 ? 'target' : null);
  const full = targets.length >= MAX_COMPARE_TARGETS;
  const role = open === 'target' && full ? null : open;
  const taken = new Set([base, ...targets].map(targetKey));

  const pick = (target: CompareTarget) => {
    if (role === 'base') {
      const index = targets.findIndex((candidate) => targetKey(candidate) === targetKey(target));
      onSelection(index >= 0 ? swapCompareBase(selection, index) : { base: target, targets });
      setOpen(null);
    } else {
      const next = addCompareTarget(selection, target);
      onSelection(next);
      if (next.targets.length >= MAX_COMPARE_TARGETS) setOpen(null);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-100">
        <button type="button" aria-expanded={role === 'base'} onClick={() => setOpen(role === 'base' ? null : 'base')} className={buttonClass(role === 'base' ? 'info' : 'plain')}>
          <span className="text-xs uppercase tracking-wider text-slate-400">{t('studio.compare.base')}</span>
          <TargetLabel target={base} />
        </button>
        <ArrowRight className="h-4 w-4 text-slate-500" aria-hidden="true" />
        {targets.map((target, index) => (
          <span key={targetKey(target)} className="inline-flex items-center rounded-xl border border-slate-700 bg-slate-800/70">
            <button
              type="button"
              title={t('studio.compare.makeBase')}
              onClick={() => onSelection(swapCompareBase(selection, index))}
              className="inline-flex items-center gap-1.5 rounded-l-xl px-3 py-1.5 font-semibold hover:bg-slate-700/70"
            >
              <TargetLabel target={target} />
              <ArrowLeftRight className="h-3 w-3 text-slate-400" aria-hidden="true" />
              <span className="sr-only">{t('studio.compare.makeBase')}</span>
            </button>
            <button
              type="button"
              aria-label={t('common.remove')}
              onClick={() => onSelection({ base, targets: targets.filter((_, i) => i !== index) })}
              className="self-stretch rounded-r-xl px-2 text-slate-400 hover:bg-rose-950/60 hover:text-rose-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </span>
        ))}
        <Button icon={Plus} aria-expanded={role === 'target'} disabled={full} onClick={() => setOpen(role === 'target' ? null : 'target')}>
          {t('studio.compare.add')}
        </Button>
      </div>
      {role && (
        <div className="grid gap-4 rounded-xl border border-slate-800 bg-[#0b0f19] p-3 md:grid-cols-2">
          <div className="space-y-2">
            <h3 className="text-xs font-semibold text-slate-300">{t('studio.compare.killer')}</h3>
            <KillerSelect
              value=""
              placeholder={t('crafter.killer.selectKiller')}
              label={t(role === 'base' ? 'studio.compare.base' : 'studio.compare.add')}
              onChange={(killerSlug) => pick({ kind: 'killer', killerSlug })}
            />
          </div>
          <StackPicker taken={taken} onPick={(groupSlugs) => pick({ kind: 'groups', groupSlugs })} />
        </div>
      )}
    </div>
  );
}

/** Combinations killers really have come first; any other that is allowed can be put together. */
function StackPicker({ taken, onPick }: { taken: ReadonlySet<string>; onPick: (groupSlugs: string[]) => void }): React.JSX.Element {
  const { t } = useI18n();
  const { ruleset, membership, groupName } = usePreview();
  const [custom, setCustom] = useState<string[]>([]);
  const blocked = blockedGroups(ruleset, custom);
  const existing = [{ groupSlugs: [] as string[], killers: membership.unassigned }, ...membership.patterns];
  return (
    <div className="space-y-2">
      <h3 className="text-xs font-semibold text-slate-300">{t('studio.compare.stack')}</h3>
      <ul className="flex flex-wrap gap-1.5">
        {existing.map(({ groupSlugs, killers }) => (
          <li key={groupSlugs.join('+')}>
            <button
              type="button"
              disabled={taken.has(targetKey({ kind: 'groups', groupSlugs }))}
              onClick={() => onPick(groupSlugs)}
              className={buttonClass()}
            >
              <TargetLabel target={{ kind: 'groups', groupSlugs }} />
              <span className="font-normal text-slate-400">{t('studio.killerCount', { count: killers.length })}</span>
            </button>
          </li>
        ))}
      </ul>
      {ruleset.groups.length > 0 && (
        <fieldset className="space-y-2 border-t border-slate-800 pt-2">
          <legend className="float-left mb-1 w-full text-xs text-slate-400">{t('studio.compare.custom')}</legend>
          <div className="clear-both flex flex-wrap gap-x-3 gap-y-1.5">
            {ruleset.groups.map(({ slug }) => (
              <label
                key={slug}
                title={blocked.has(slug) ? t('studio.compare.exclusive') : undefined}
                className={`inline-flex items-center gap-1.5 text-xs ${blocked.has(slug) ? 'text-slate-400' : 'text-slate-200'}`}
              >
                <input
                  type="checkbox"
                  checked={custom.includes(slug)}
                  disabled={blocked.has(slug)}
                  onChange={(e) => setCustom(e.target.checked ? [...custom, slug] : custom.filter((group) => group !== slug))}
                />
                {groupName(slug)}
              </label>
            ))}
          </div>
          {blocked.size > 0 && <p className="text-xs text-slate-400">{t('studio.compare.exclusive')}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              disabled={custom.length === 0 || taken.has(targetKey({ kind: 'groups', groupSlugs: custom }))}
              onClick={() => {
                onPick(ruleset.groups.map(({ slug }) => slug).filter((slug) => custom.includes(slug)));
                setCustom([]);
              }}
            >
              {t('studio.compare.use')}
            </Button>
            {custom.length > 0 && !isExistingStack(membership, custom) && <Badge tone="warning">{t('studio.compare.hypothetical')}</Badge>}
          </div>
        </fieldset>
      )}
    </div>
  );
}

// --- Results -------------------------------------------------------------------

type Differences = Omit<TargetPair, 'target'>;

const size = ({ entities, combos, limits }: Record<keyof Differences, unknown[]>): number => entities.length + combos.length + limits.length;

function Pairs({ comparison, onSwap }: { comparison: TargetComparison; onSwap: (index: number) => void }): React.JSX.Element {
  const { t } = useI18n();
  const { base, pairs } = comparison;
  const { common: shared, own: owns } = useMemo(() => splitComparison(comparison), [comparison]);
  const targets = pairs.map(({ target }) => target);
  return (
    <div className="space-y-4">
      {size(shared) > 0 && (
        <details className="rounded-2xl border border-slate-800 bg-[#111623] p-4">
          <summary className="cursor-pointer text-sm font-bold text-slate-200">
            {t('studio.compare.shared', { count: size(shared) })}
          </summary>
          <div className="pt-3">
            <DifferenceList differences={shared} base={base} targets={targets} />
          </div>
        </details>
      )}
      {pairs.map((pair, index) => {
        const own = owns[index]!;
        return (
          <section key={targetKey(pair.target)} className="space-y-3 rounded-2xl border border-sky-500/30 bg-[#111623] p-4">
            <h2 className="flex flex-wrap items-center gap-2 text-sm font-bold text-slate-100">
              <TargetLabel target={base} />
              <ArrowRight className="h-4 w-4 text-slate-500" aria-hidden="true" />
              <button
                type="button"
                title={t('studio.compare.makeBase')}
                onClick={() => onSwap(index)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-transparent px-1.5 py-0.5 hover:border-sky-500/60 hover:bg-sky-950/40"
              >
                <TargetLabel target={pair.target} />
                <ArrowLeftRight className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                <span className="sr-only">{t('studio.compare.makeBase')}</span>
              </button>
              <span className="text-xs font-normal text-slate-400">{t('studio.compare.differences', { count: size(own) })}</span>
            </h2>
            {size(own) === 0 ? (
              <p className="text-xs text-slate-400">{t(size(shared) > 0 ? 'studio.compare.onlyShared' : 'studio.compare.same')}</p>
            ) : (
              <DifferenceList differences={own} base={base} targets={targets} />
            )}
          </section>
        );
      })}
    </div>
  );
}

/** `targets` names those that share a difference with this one, or, for common differences, those each reason is about. */
export function DifferenceList({
  differences,
  base,
  targets,
}: {
  differences: Differences | CommonDifferences;
  base: CompareTarget;
  targets: readonly CompareTarget[];
}): React.JSX.Element {
  const { t } = useI18n();
  const { killerName, groupName } = usePreview();
  const limitLabel = useLimitLabel();
  const separator = t('common.listSeparator');
  const nameOf = (target: CompareTarget) =>
    target.kind === 'killer' ? killerName(target.killerSlug) : [t('explorer.tab.general'), ...target.groupSlugs.map(groupName)].join(' + ');
  const namesOf = (indexes: readonly number[]) => indexes.flatMap((index) => (targets[index] ? [nameOf(targets[index])] : [])).join(separator);
  const also = (difference: object) => {
    const names = 'sides' in difference || !('sharedWith' in difference) ? '' : namesOf(difference.sharedWith as number[]);
    return names ? t('studio.compare.also', { targets: names }) : undefined;
  };
  /** Targets with the same difference may have it for different reasons: then each reason names its targets. */
  const explain = <T extends object>(difference: T | (T & { sides: T[] }), why: (difference: T) => string): string[] => {
    const reasons = groupExplanations('sides' in difference ? difference.sides : [difference as T], why);
    if (reasons.length === 1) return reasons[0]!.text ? [reasons[0]!.text] : [];
    return reasons.filter(({ text }) => text).map(({ text, sides }) => `${namesOf(sides)}:${text.includes('\n') ? '\n' : ' '}${text}`);
  };
  const why = (difference: Pick<EntityDifference, 'from' | 'to'>) =>
    differenceSources(difference)
      .map(({ kind, where, reason }) => {
        const rule = reason ? `${where} — ${reason}` : where;
        if (kind === 'hotfix') return reason ? t('studio.compare.byHotfixReason', { reason }) : t('studio.compare.byHotfix');
        return kind === 'exception' ? t('studio.compare.byException', { rule }) : kind === 'base' ? t('studio.compare.onlyInBase', { base: nameOf(base), rule }) : rule;
      })
      .join('\n');
  const limit = (value: number | null) => value ?? t('review.limit.none');
  return (
    <div className="space-y-3 text-xs">
      {COMPARE_CATEGORIES.map((category) => {
        const own = (differences.entities as EntityDifference[]).filter((difference) => difference.category === category);
        if (own.length === 0) return null;
        return (
          <div key={category} className="space-y-1.5">
            <h3 className="font-semibold text-slate-300">{categoryLabel(t, category)}</h3>
            {(['banned', 'allowed', 'out_of_pool'] as const).map((status) => {
              const moved = own.filter(({ to }) => to.status === status);
              if (moved.length === 0) return null;
              return (
                <div key={status} className="flex flex-wrap items-center gap-1.5">
                  <span className={`w-16 shrink-0 font-semibold ${status === 'banned' ? 'text-rose-300' : status === 'allowed' ? 'text-emerald-300' : 'text-slate-400'}`}>
                    {t(`review.status.${status}`)}
                  </span>
                  {moved.map((difference) => (
                    <span key={difference.slug} className={also(difference) ? 'opacity-70' : undefined}>
                      <EntityChip
                        category={category}
                        slug={difference.slug}
                        tone={status}
                        detail={[...explain(difference, why), also(difference)].filter(Boolean).join('\n')}
                      />
                    </span>
                  ))}
                </div>
              );
            })}
          </div>
        );
      })}
      {differences.combos.length > 0 && (
        <div className="space-y-1.5">
          <h3 className="font-semibold text-slate-300">{t('manage.section.combos')}</h3>
          <ul className="space-y-1.5">
            {(differences.combos as ComboDifference[]).map((difference) => {
              const { kind, perks, to } = difference;
              return (
                <li key={`${kind}-${perks.join('+')}`} className="flex flex-wrap items-center gap-2">
                  <span className={`font-semibold ${to ? 'text-rose-300' : 'text-emerald-300'}`}>{t(to ? 'review.comboBanned' : 'studio.compare.comboFree')}</span>
                  <ComboChips kind={kind} perks={perks} tone={to ? 'banned' : 'allowed'} />
                  <span className="text-xs text-slate-400">
                    {comboLabel(t, kind)} · <span className="font-mono">{explain(difference, ({ from, to }) => (to ?? from)?.provenance?.file ?? '').join(' / ')}</span> {also(difference)}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {differences.limits.length > 0 && (
        <div className="space-y-1.5">
          <h3 className="font-semibold text-slate-300">{t('studio.teamLimits')}</h3>
          <ul className="space-y-1">
            {(differences.limits as LimitDifference[]).map((difference) => {
              const { limit: kind, key, from, to } = difference;
              return (
                <li key={`${kind}-${key ?? ''}`} className="flex flex-wrap items-center gap-2 text-slate-300">
                  {limitLabel(kind, key)}:
                  <span className="text-slate-400">{limit(from.value)}</span>
                  <ArrowRight className="h-3 w-3 text-slate-500" aria-hidden="true" />
                  <strong className="text-slate-100">{limit(to.value)}</strong>
                  <span className="text-xs text-slate-400">
                    <span className="font-mono">{explain(difference, ({ from, to }) => (to.provenance ?? from.provenance)?.file ?? '').join(' / ')}</span> {also(difference)}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

function Patterns({ comparison }: { comparison: TargetComparison }): React.JSX.Element {
  const { t } = useI18n();
  const limitLabel = useLimitLabel();
  const { base, pairs, patterns } = comparison;
  const sides = [base, ...pairs.map(({ target }) => target)];
  if (patterns.entities.length + patterns.combos.length + patterns.limits.length === 0) {
    return <Notice>{t('studio.compare.same')}</Notice>;
  }
  return (
    <div className="space-y-4 text-xs">
      {patterns.entities.map(({ statuses, entities }) => (
        <section key={statuses.join('|')} className="space-y-3 rounded-2xl border border-slate-800 bg-[#111623] p-4">
          <ul className="flex flex-wrap gap-x-4 gap-y-1.5">
            {sides.map((side, index) => (
              <li key={targetKey(side)} className="inline-flex items-center gap-1.5 text-slate-100">
                <TargetLabel target={side} />
                <span className={`font-semibold ${statuses[index] === 'allowed' ? 'text-emerald-300' : statuses[index] === 'banned' ? 'text-rose-300' : 'text-slate-400'}`}>
                  {t(`review.status.${statuses[index]}`)}
                </span>
              </li>
            ))}
          </ul>
          {COMPARE_CATEGORIES.map((category) => {
            const own = entities.filter((entity) => entity.category === category);
            return own.length === 0 ? null : (
              <div key={category} className="space-y-1.5">
                <h3 className="font-semibold text-slate-300">{categoryLabel(t, category)}</h3>
                <div className="flex flex-wrap gap-1.5">
                  {own.map(({ slug }) => (
                    <EntityChip key={slug} category={category} slug={slug} />
                  ))}
                </div>
              </div>
            );
          })}
        </section>
      ))}
      {patterns.combos.length > 0 && (
        <Panel title={t('manage.section.combos')}>
          <ul className="space-y-2">
            {patterns.combos.map(({ kind, perks, banned }) => (
              <li key={`${kind}-${perks.join('+')}`} className="flex flex-wrap items-center gap-2">
                <ComboChips kind={kind} perks={perks} />
                <span className="font-semibold text-rose-300">{t('review.comboBanned')}:</span>
                {sides.filter((_, index) => banned[index]).map((side) => (
                  <TargetLabel key={targetKey(side)} target={side} />
                ))}
              </li>
            ))}
          </ul>
        </Panel>
      )}
      {patterns.limits.length > 0 && (
        <Panel title={t('studio.teamLimits')}>
          <ul className="space-y-2">
            {patterns.limits.map(({ limit, key, values }) => (
              <li key={`${limit}-${key ?? ''}`} className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <span className="text-slate-300">{limitLabel(limit, key)}</span>
                {sides.map((side, index) => (
                  <span key={targetKey(side)} className="inline-flex items-center gap-1.5">
                    <TargetLabel target={side} />
                    <strong>{values[index] ?? t('review.limit.none')}</strong>
                  </span>
                ))}
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </div>
  );
}
