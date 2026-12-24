import React, { useState } from 'react';
import { ITEM_TYPES } from '@rbd/catalog';
import { type MutationScope, mutateTeamConstraints } from '@rbd/core';
import { AlertTriangle } from 'lucide-react';
import { useI18n } from '../../../i18n';
import { sameScope } from '../../../lib/draftChanges';
import { authoredLimit, broaderLimit, limitPatch, listableSlugs, rulesOfScope, type TeamLimit } from '../../../lib/ruleEditing';
import { usePreview } from '../context';
import { selectClass, useLimitLabel } from '../parts';
import { AddPicker } from './AddPicker';
import { Unsaved } from './DraftChanges';
import { RemoveButton, useScopeLabel } from './fields';

/** A team has four Survivors, so four copies are no limit. */
const TEAM = 4;

/** One limit: what this file sets, and what broader files make of it. */
function LimitRow({ scope, limit, onSet, onCancel }: { scope: MutationScope; limit: TeamLimit; onSet?: () => void; onCancel?: () => void }): React.JSX.Element | null {
  const { t } = useI18n();
  const { ruleset, editing } = usePreview();
  const scopeLabel = useScopeLabel();
  const limitLabel = useLimitLabel();
  if (!editing) return null;
  const label = limitLabel(limit.limit, limit.key);
  const constraints = rulesOfScope(ruleset, scope)?.teamConstraints;
  const own = authoredLimit(constraints, limit);
  const broader = broaderLimit(ruleset, scope, limit);
  const text = (value: number) =>
    value === 0 ? `0 (${t('explorer.constraints.notAllowed')})` : value === TEAM ? `${TEAM} (${t('explorer.constraints.noLimit')})` : String(value);
  const set = (value: number | null) => {
    const what = value === null ? t('studio.edit.limit.unset') : text(value);
    const done = editing.apply(t('studio.edit.did.limit', { name: label, value: what, scope: scopeLabel(scope) }), (files) =>
      mutateTeamConstraints(files, { scope, patch: limitPatch(limit, value) }, editing.catalog),
    );
    if (done) onSet?.();
  };
  const isPerk = limit.limit === 'perk_repetition';
  const values = Array.from({ length: TEAM + 1 }, (_, value) => value).filter((value) => value > 0 || limit.limit !== 'max_perk_repetition');
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-xs">
      <span className="min-w-0 flex-1 basis-40 text-slate-200">{label}</span>
      <span className="inline-flex items-center gap-1">
        <select
          aria-label={label}
          value={own ?? ''}
          onChange={(e) => set(e.target.value === '' ? null : Number(e.target.value))}
          className={`${selectClass} py-1`}
        >
          {/* A limit for one perk goes away with its row. */}
          {(!isPerk || own === undefined) && <option value="">{t(isPerk ? 'studio.edit.choose' : 'studio.edit.limit.unset')}</option>}
          {values.map((value) => (
            <option key={value} value={value}>
              {text(value)}
            </option>
          ))}
        </select>
        {isPerk && <RemoveButton label={t('studio.edit.limit.remove', { name: label })} onClick={() => (own === undefined ? onCancel?.() : set(null))} />}
      </span>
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

/** The limits one file sets for the Survivor team. */
export function LimitsEditor({ scope }: { scope: MutationScope }): React.JSX.Element {
  const { t } = useI18n();
  const { ruleset, editing } = usePreview();
  const constraints = rulesOfScope(ruleset, scope)?.teamConstraints;
  const perks = Object.keys(constraints?.perkRepetitionOverrides ?? {});
  const [added, setAdded] = useState<string | null>(null);
  // Chosen once: the section stays as the person left it while the limits change.
  const [open] = useState(constraints !== undefined);
  const pending = added !== null && !perks.includes(added) ? added : null;
  return (
    <details open={open} className="border-t border-slate-800 pt-3">
      <summary className="cursor-pointer text-xs font-semibold text-slate-300">{t('studio.teamLimits')}</summary>
      <div className="space-y-3 pt-2">
        <p className="text-xs text-slate-400">{t(scope.kind === 'general' ? 'studio.edit.limit.noteGeneral' : 'studio.edit.limit.note')}</p>
        <Unsaved match={(change) => sameScope(change.scope, scope) && change.subject.kind === 'limit'} />
        <ul className="divide-y divide-slate-800/70">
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
      </div>
    </details>
  );
}
