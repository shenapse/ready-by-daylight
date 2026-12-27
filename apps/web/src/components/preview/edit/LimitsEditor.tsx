import React, { useState } from 'react';
import { ITEM_TYPES } from '@rbd/catalog';
import type { ExceptionTarget, MutationScope, ReviewLimitKind } from '@rbd/core';
import { AlertTriangle } from 'lucide-react';
import { useI18n } from '../../../i18n';
import { sameScope } from '../../../lib/draftChanges';
import { authoredLimit, broaderLimit, limitOperation, listableSlugs, rulesOfScope, type TeamLimit } from '../../../lib/ruleEditing';
import { usePreview } from '../context';
import { selectClass, useLimitLabel, useTargetLabel } from '../parts';
import { AddPicker } from './AddPicker';
import { Unsaved } from './DraftChanges';
import { ExemptSelect, RemoveButton, useScopeLabel } from './fields';

function limitBounds(kind: ReviewLimitKind): { min: number; max: number } {
  switch (kind) {
    case 'max_survivors':
    case 'max_perk_repetition':
      return { min: 1, max: 4 };
    case 'max_total_perks':
      return { min: 0, max: 16 };
    case 'killer_max_power_addons':
      return { min: 0, max: 2 };
    case 'max_perks_per_survivor':
    case 'perk_repetition':
    case 'item_type_cap':
    case 'killer_max_perks':
      return { min: 0, max: 4 };
  }
}

/** One limit: what this file sets, and what broader files make of it. */
function LimitRow({ scope, limit, onSet, onCancel }: { scope: MutationScope; limit: TeamLimit; onSet?: () => void; onCancel?: () => void }): React.JSX.Element | null {
  const { t } = useI18n();
  const { ruleset, editing } = usePreview();
  const scopeLabel = useScopeLabel();
  const limitLabel = useLimitLabel();
  const targetLabel = useTargetLabel();
  if (!editing) return null;
  const label = limitLabel(limit.limit, limit.key);
  const scopeRules = rulesOfScope(ruleset, scope);
  const own = authoredLimit(scopeRules, limit);
  const broader = broaderLimit(ruleset, scope, limit);
  const { min, max } = limitBounds(limit.limit);
  const text = (value: number) =>
    value === 0 ? `0 (${t('explorer.constraints.notAllowed')})` : value === max ? `${max} (${t('explorer.constraints.noLimit')})` : String(value);
  const set = (value: number | null) => {
    const what = value === null ? t('studio.edit.limit.unset') : text(value);
    const done = editing.apply(t('studio.edit.did.limit', { name: label, value: what, scope: scopeLabel(scope) }), [
      limitOperation(scope, limit, value),
    ]);
    if (done) onSet?.();
  };
  const isPerk = limit.limit === 'perk_repetition';
  const perkSlug = limit.key ?? '';
  const repetitionExceptions = isPerk
    ? (scopeRules?.teamConstraints?.perkRepetitionExceptions ?? []).filter((ex) => ex.slug === perkSlug)
    : [];
  // The cap this file sets for the perk; an exception only takes effect when it allows strictly more than this.
  const repetitionBase = own ?? scopeRules?.teamConstraints?.maxPerkRepetition ?? max;
  const hasIneffectiveException = repetitionExceptions.some((ex) => ex.limit <= repetitionBase);

  const setException = (target: ExceptionTarget, action: 'add' | 'remove', exLimit?: number) => {
    editing.apply(
      t(`studio.edit.did.limitException.${action}`, {
        name: label,
        target: targetLabel(target),
        scope: scopeLabel(scope),
      }),
      [
        {
          op: 'teamConstraints',
          args: {
            scope,
            patch: {
              perkRepetitionExceptions: [
                { slug: perkSlug, action, target, ...(exLimit !== undefined && { limit: exLimit }) },
              ],
            },
          },
        },
      ],
    );
  };

  const removePerkRow = () => {
    if (own === undefined && repetitionExceptions.length === 0) {
      onCancel?.();
      return;
    }
    editing.apply(
      t('studio.edit.did.limit', { name: label, value: t('studio.edit.limit.unset'), scope: scopeLabel(scope) }),
      [
        {
          op: 'teamConstraints',
          args: {
            scope,
            patch: {
              ...(own !== undefined && { perkRepetitionOverrides: { [perkSlug]: null } }),
              ...(repetitionExceptions.length > 0 && {
                perkRepetitionExceptions: repetitionExceptions.map((ex) => ({
                  slug: perkSlug,
                  action: 'remove' as const,
                  target: ex.killer ? { killer: ex.killer } : { group: ex.group! },
                })),
              }),
            },
          },
        },
      ],
    );
  };

  const values = Array.from({ length: max - min + 1 }, (_, index) => min + index);
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2 text-xs">
      <span className="min-w-0 flex-1 basis-40 text-slate-200">{label}</span>
      <span className="inline-flex items-center gap-1">
        <select
          aria-label={label}
          value={own ?? ''}
          onChange={(e) => set(e.target.value === '' ? null : Number(e.target.value))}
          className={`${selectClass} py-1`}
        >
          {/* A limit for one perk without exceptions goes away with its row. */}
          {(!isPerk || own === undefined || repetitionExceptions.length > 0) && (
            <option value="">{t(isPerk && repetitionExceptions.length === 0 ? 'studio.edit.choose' : 'studio.edit.limit.unset')}</option>
          )}
          {values.map((value) => (
            <option key={value} value={value}>
              {text(value)}
            </option>
          ))}
        </select>
        {isPerk && <RemoveButton label={t('studio.edit.limit.remove', { name: label })} onClick={removePerkRow} />}
      </span>
      {isPerk && scope.kind !== 'killer' && (
        <div className="flex w-full flex-wrap items-center gap-1.5 pt-0.5">
          {repetitionExceptions.map((ex) => {
            const target: ExceptionTarget = ex.killer ? { killer: ex.killer } : { group: ex.group! };
            const targetName = targetLabel(ex);
            const ineffective = ex.limit <= repetitionBase;
            return (
              <span
                key={`${ex.killer ?? ''}|${ex.group ?? ''}`}
                className={`inline-flex items-center gap-1 rounded-lg border pl-2 text-xs ${
                  ineffective ? 'border-amber-500/40 bg-amber-950/20 text-amber-200' : 'border-emerald-500/40 bg-emerald-950/30 text-emerald-200'
                }`}
              >
                {ineffective && (
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-label={t('studio.edit.limit.exceptionIneffective', { value: repetitionBase })} />
                )}
                <span>{targetName}:</span>
                <select
                  aria-label={`${label} — ${targetName}`}
                  value={ex.limit}
                  onChange={(e) => setException(target, 'add', Number(e.target.value))}
                  className={`rounded border bg-[#0b0f19] px-1 py-0.5 text-xs ${ineffective ? 'border-amber-500/30 text-amber-100' : 'border-emerald-500/30 text-emerald-100'}`}
                >
                  {[0, 1, 2, 3, 4].map((v) => (
                    <option key={v} value={v}>
                      {text(v)}
                    </option>
                  ))}
                </select>
                <RemoveButton
                  label={t('studio.edit.removeException', { target: targetName })}
                  onClick={() => setException(target, 'remove')}
                />
              </span>
            );
          })}
          <ExemptSelect
            scope={scope}
            label={t('studio.edit.limit.addException')}
            exceptions={repetitionExceptions}
            onPick={(target) => {
              setException(target, 'add', 4);
              onSet?.();
            }}
          />
          {hasIneffectiveException && (
            <p className="w-full text-xs text-amber-200">{t('studio.edit.limit.exceptionIneffective', { value: repetitionBase })}</p>
          )}
          <p className="w-full text-xs text-slate-500">{t('studio.edit.limit.exceptionNote')}</p>
        </div>
      )}
      {broader && own !== undefined && own > broader.value ? (
        <span role="status" className="flex w-full items-start gap-1.5 text-xs text-amber-200">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {t('studio.edit.limit.overruled', { scope: scopeLabel(broader.scope), value: broader.value })}
        </span>
      ) : (
        broader && <span className="w-full text-xs text-slate-400">{t('studio.edit.limit.inherited', { scope: scopeLabel(broader.scope), value: text(broader.value) })}</span>
      )}
    </li>
  );
}

/** The limits one file sets for the Survivor team and Killer slots. */
export function LimitsEditor({ scope }: { scope: MutationScope }): React.JSX.Element {
  const { t } = useI18n();
  const { ruleset, editing } = usePreview();
  const constraints = rulesOfScope(ruleset, scope)?.teamConstraints;
  const perks = [
    ...new Set([
      ...Object.keys(constraints?.perkRepetitionOverrides ?? {}),
      ...(constraints?.perkRepetitionExceptions ?? []).map((ex) => ex.slug),
    ]),
  ];
  const [added, setAdded] = useState<string | null>(null);
  const pending = added !== null && !perks.includes(added) ? added : null;
  return (
    <div className="space-y-3">
      <p className="text-xs text-slate-400">{t(scope.kind === 'general' ? 'studio.edit.limit.noteGeneral' : 'studio.edit.limit.note')}</p>
      <Unsaved match={(change) => sameScope(change.scope, scope) && change.subject.kind === 'limit'} />
      <ul className="divide-y divide-slate-800/70">
        <LimitRow scope={scope} limit={{ limit: 'max_survivors' }} />
        <LimitRow scope={scope} limit={{ limit: 'max_perks_per_survivor' }} />
        <LimitRow scope={scope} limit={{ limit: 'max_total_perks' }} />
        <LimitRow scope={scope} limit={{ limit: 'max_perk_repetition' }} />
        {ITEM_TYPES.map((key) => (
          <LimitRow key={key} scope={scope} limit={{ limit: 'item_type_cap', key }} />
        ))}
      </ul>
      <div className="space-y-2 rounded-xl border border-slate-800 bg-[#0b0f19] p-3">
        <p className="text-xs font-semibold text-slate-300">{t('explorer.constraints.repetitionOverrides')}</p>
        {(perks.length > 0 || pending) && (
          <ul className="divide-y divide-slate-800/70">
            {[...perks, ...(pending ? [pending] : [])].map((key) => (
              <LimitRow key={key} scope={scope} limit={{ limit: 'perk_repetition', key }} onSet={() => setAdded(null)} onCancel={() => setAdded(null)} />
            ))}
          </ul>
        )}
        <AddPicker
          label={t('studio.edit.limit.pick')}
          category="survivor_perks"
          slugs={editing ? listableSlugs(ruleset, editing.catalog, scope, 'survivor_perks').filter((slug) => !perks.includes(slug)) : []}
          max={1}
          onAdd={([slug]) => setAdded(slug!)}
        />
      </div>
      <div className="space-y-2 rounded-xl border border-slate-800 bg-[#0b0f19] p-3">
        <p className="text-xs font-semibold text-slate-300">{t('studio.killerLimits')}</p>
        <ul className="divide-y divide-slate-800/70">
          <LimitRow scope={scope} limit={{ limit: 'killer_max_perks' }} />
          <LimitRow scope={scope} limit={{ limit: 'killer_max_power_addons' }} />
        </ul>
      </div>
    </div>
  );
}
