import React, { useState } from 'react';
import { compareNames } from '@rbd/catalog';
import { COMBO_CATEGORIES, COMBO_KINDS, type ComboKind, type ComboRuleMutation, type ExceptionTarget, type MutationScope } from '@rbd/core';
import { Ban } from 'lucide-react';
import { useI18n } from '../../../i18n';
import { type DraftChange, sameScope } from '../../../lib/draftChanges';
import { comboCardId } from '../../../lib/projectPreview';
import { type AuthoredCombo, authoredCombos, COMBO_TARGETS, hasCombo, listableSlugs, maxComboPerks, rulesOfScope } from '../../../lib/ruleEditing';
import { Button, Panel } from '../../ui';
import { usePreview } from '../context';
import { KeptDetails } from '../memory';
import { ComboChips, comboLabel, EntityChip, selectClass, useTargetLabel } from '../parts';
import { RuleCard } from '../RuleCard';
import { AddPicker } from './AddPicker';
import { Unsaved } from './DraftChanges';
import { ExceptionTag, ExemptSelect, RemoveButton, scopeId, useScopeLabel } from './fields';
import { usePendingInput } from './pending';
import { ReasonEditor } from './ReasonEditor';

function useComboEdits() {
  const { t } = useI18n();
  const { editing, nameOf } = usePreview();
  const scopeLabel = useScopeLabel();
  const targetLabel = useTargetLabel();
  return {
    names: (kind: ComboKind, perks: readonly string[]) => perks.map((perk) => nameOf(COMBO_CATEGORIES[kind], perk)).join(' + '),
    edit(scope: MutationScope, kind: ComboKind, perks: readonly string[], action: ComboRuleMutation['action'], target?: ExceptionTarget): boolean {
      if (!editing) return false;
      const params = { name: this.names(kind, perks), scope: scopeLabel(scope) };
      const label =
        action === 'add'
          ? t('studio.edit.did.ban', params)
          : action === 'remove'
            ? t('studio.edit.did.unban', params)
            : t(`studio.edit.did.exception.${action === 'add_exception' ? 'add' : 'remove'}`, { ...params, target: targetLabel(target ?? {}) });
      const combo = [...perks] as unknown as ComboRuleMutation['combo'];
      return editing.apply(label, [{ op: 'comboRule', args: { scope, ...COMBO_TARGETS[kind], action, combo, target } }]);
    },
  };
}

/** One combination ban of one file, with its exceptions. */
function ComboRow({ scope, combo: { kind, perks, except } }: { scope: MutationScope; combo: AuthoredCombo }): React.JSX.Element {
  const { t } = useI18n();
  const targetLabel = useTargetLabel();
  const edits = useComboEdits();
  return (
    <li className="flex flex-wrap items-center gap-x-2 gap-y-1.5 py-2 text-xs">
      <span className="inline-flex max-w-full items-center">
        <ComboChips kind={kind} perks={perks} tone="banned" fixed />
        <RemoveButton label={t('studio.edit.liftBan', { name: edits.names(kind, perks) })} onClick={() => edits.edit(scope, kind, perks, 'remove')} />
      </span>
      <span className="text-xs text-slate-400">{comboLabel(t, kind)}</span>
      <ReasonEditor scope={scope} entry={{ kind: 'combo', combo: kind, perks }} name={edits.names(kind, perks)} />
      {except.map(({ killer, group }) => {
        const target = { killer, group };
        return <ExceptionTag key={`${killer}|${group}`} target={targetLabel(target)} onRemove={() => edits.edit(scope, kind, perks, 'remove_exception', target)} />;
      })}
      {scope.kind !== 'killer' && (
        <ExemptSelect scope={scope} exceptions={except} label={t('studio.edit.addException')} onPick={(target) => edits.edit(scope, kind, perks, 'add_exception', target)} />
      )}
    </li>
  );
}

/** Collects the perks of a new combination ban. */
function ComboForm({ scope, kinds = COMBO_KINDS, initial = [] }: { scope: MutationScope; kinds?: readonly ComboKind[]; initial?: readonly string[] }): React.JSX.Element {
  const { t } = useI18n();
  const { ruleset, editing, nameOf } = usePreview();
  const edits = useComboEdits();
  const [kind, setKind] = useState<ComboKind>(kinds[0]!);
  const [perks, setPerks] = useState<readonly string[]>(initial);
  const category = COMBO_CATEGORIES[kind];
  const max = maxComboPerks(kind);
  const exists = hasCombo(rulesOfScope(ruleset, scope), kind, perks);
  usePendingInput(editing?.pending, perks.length > initial.length ? t('studio.edit.pending.combo', { names: edits.names(kind, perks) }) : null);
  const choose = (next: ComboKind) => {
    // Perks belong to one side; between the two kinds for Survivors they can stay.
    if (COMBO_CATEGORIES[next] !== category) setPerks(initial);
    setKind(next);
  };
  return (
    <div className="space-y-2">
      <select aria-label={t('studio.edit.combo.kind')} value={kind} onChange={(e) => choose(e.target.value as ComboKind)} className={`${selectClass} max-w-full`}>
        {kinds.map((option) => (
          <option key={option} value={option}>
            {comboLabel(t, option)}
          </option>
        ))}
      </select>
      {perks.length > 0 && (
        <ul aria-label={t('studio.edit.combo.chosen')} className="flex flex-wrap gap-1.5">
          {perks.map((perk) => (
            <li key={perk} className="inline-flex items-center">
              <EntityChip category={category} slug={perk} onClick={null} />
              <RemoveButton label={t('studio.edit.removeMember', { name: nameOf(category, perk) })} onClick={() => setPerks(perks.filter((other) => other !== perk))} />
            </li>
          ))}
        </ul>
      )}
      {perks.length < max ? (
        <AddPicker
          label={t('studio.edit.combo.pick')}
          category={category}
          slugs={editing ? listableSlugs(ruleset, editing.catalog, scope, category).filter((slug) => !perks.includes(slug)) : []}
          max={max - perks.length}
          onAdd={(chosen) => setPerks([...perks, ...chosen])}
        />
      ) : (
        <p className="text-xs text-slate-400">{t(perks.length > max ? 'studio.edit.combo.tooMany' : 'studio.edit.combo.full', { max })}</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          tone="danger"
          icon={Ban}
          disabled={perks.length < 2 || perks.length > max || exists}
          onClick={() => {
            if (edits.edit(scope, kind, perks, 'add')) setPerks(initial);
          }}
        >
          {t('studio.edit.combo.add')}
        </Button>
        <span role="status" className="text-xs text-slate-400">
          {exists ? t('studio.edit.combo.exists') : perks.length < 2 ? t('studio.edit.combo.hint') : ''}
        </span>
      </div>
    </div>
  );
}

/** A combination takes a row of its own, so fewer of them fill a screen. */
const OPEN_COMBOS = 6;

/** The combination bans of one file, for one side of the match. */
export function ComboEditor({ scope, kinds, children }: { scope: MutationScope; kinds: readonly ComboKind[]; children?: React.ReactNode }): React.JSX.Element {
  const { t } = useI18n();
  const { ruleset, editing } = usePreview();
  const id = comboCardId(scope, kinds.includes('killerCombos') ? 'killer' : 'survivor');
  const changed = (change: DraftChange) => sameScope(change.scope, scope) && change.subject.kind === 'combo' && kinds.includes(change.subject.combo);
  const unsaved = editing?.changes.filter(changed).length ?? 0;
  const combos = authoredCombos(rulesOfScope(ruleset, scope)).filter(({ kind }) => kinds.includes(kind));
  return (
    <RuleCard
      title={t('manage.section.combos')}
      summary={combos.length > 0 ? t('studio.card.banned', { count: combos.length }) : t('studio.card.nothing')}
      fold={{ id, count: combos.length, max: OPEN_COMBOS, empty: combos.length === 0 && unsaved === 0 && !children }}
      unsaved={unsaved}
      // Above the list and never folded with it: a long list is no detour to a new ban, and perks chosen for one stay in sight.
      lead={
        <KeptDetails id={id} className="rounded-xl border border-slate-800 bg-[#0b0f19] p-3">
          <summary className="cursor-pointer text-xs font-semibold text-slate-300">{t('studio.edit.combo.new')}</summary>
          <div className="pt-2">
            <ComboForm scope={scope} kinds={kinds} />
          </div>
        </KeptDetails>
      }
    >
      <Unsaved match={changed} />
      {combos.length > 0 && (
        <ul className="divide-y divide-slate-800/70">
          {combos.map((combo) => (
            <ComboRow key={`${combo.kind}-${combo.perks.join('+')}`} scope={scope} combo={combo} />
          ))}
        </ul>
      )}
      {children}
    </RuleCard>
  );
}

/** Every file's combination bans with one perk, for the Equipment tab. */
export function PerkCombosEditor({ category, slug }: { category: 'survivor_perks' | 'killer_perks'; slug: string }): React.JSX.Element | null {
  const { t } = useI18n();
  const { ruleset, editing, nameOf, killerName, gameLocale } = usePreview();
  const scopeLabel = useScopeLabel();
  const [chosen, setChosen] = useState('general');
  if (!editing) return null;
  const groups = ruleset.groups.map(({ slug: groupSlug }): MutationScope => ({ kind: 'group', groupSlug }));
  const killers = Object.values(ruleset.killers)
    .filter(({ status }) => status !== 'out_of_pool')
    .map(({ killerSlug }) => killerSlug)
    .sort((a, b) => compareNames(killerName(a), killerName(b), gameLocale))
    .map((killerSlug): MutationScope => ({ kind: 'killer', killerSlug }));
  const scopes: MutationScope[] = [{ kind: 'general' }, ...groups, ...killers];
  const scope = scopes.find((option) => scopeId(option) === chosen) ?? scopes[0]!;
  const options = (list: readonly MutationScope[]) =>
    list.map((option) => (
      <option key={scopeId(option)} value={scopeId(option)}>
        {scopeLabel(option)}
      </option>
    ));
  return (
    <Panel title={t('studio.edit.combo.heading', { name: nameOf(category, slug) })} description={t('studio.edit.combo.note')}>
      <Unsaved showScope match={({ subject }) => subject.kind === 'combo' && subject.perks.includes(slug)} />
      {scopes.map((option) => {
        const combos = authoredCombos(rulesOfScope(ruleset, option), slug);
        return (
          combos.length > 0 && (
            <div key={scopeId(option)}>
              <h3 className="text-xs font-semibold text-slate-200">{scopeLabel(option)}</h3>
              <ul className="divide-y divide-slate-800/70">
                {combos.map((combo) => (
                  <ComboRow key={`${combo.kind}-${combo.perks.join('+')}`} scope={option} combo={combo} />
                ))}
              </ul>
            </div>
          )
        );
      })}
      <div className="space-y-2 rounded-xl border border-slate-800 bg-[#0b0f19] p-3">
        <p className="text-xs font-semibold text-slate-300">{t('studio.edit.combo.new')}</p>
        <select aria-label={t('studio.edit.combo.scope')} value={scopeId(scope)} onChange={(e) => setChosen(e.target.value)} className={`${selectClass} max-w-full`}>
          {options([scopes[0]!])}
          {groups.length > 0 && <optgroup label={t('explorer.tab.groups')}>{options(groups)}</optgroup>}
          <optgroup label={t('studio.tab.killers')}>{options(killers)}</optgroup>
        </select>
        <ComboForm key={slug} scope={scope} kinds={COMBO_KINDS.filter((kind) => COMBO_CATEGORIES[kind] === category)} initial={[slug]} />
      </div>
    </Panel>
  );
}
