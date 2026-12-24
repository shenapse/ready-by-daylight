import React, { useState } from 'react';
import type { MutationScope, RuleBlock, RuleCategory, RuleListKind } from '@rbd/core';
import { ListChecks } from 'lucide-react';
import { useI18n } from '../../../i18n';
import { convertRuleList, listableSlugs, previewRuleList, ruleListEdit, ruleListState, rulesOfScope, type RuleListState, sameRuleList } from '../../../lib/ruleEditing';
import { Button, Notice } from '../../ui';
import { usePreview } from '../context';
import { categoryLabel, EntityChip, Segmented } from '../parts';
import { EntityPicker, RemoveButton, useScopeLabel } from './fields';

type Mode = RuleListKind | 'none';
const MODES: readonly Mode[] = ['none', 'blacklist', 'whitelist'];
/** Names shown of a longer list of changes. */
const NAMED = 8;

/** Changes the kind of list a file uses for a category, or many of its entries at once. */
export function RuleListEditor({ scope, category }: { scope: MutationScope; category: RuleCategory }): React.JSX.Element {
  const { t } = useI18n();
  const { ruleset } = usePreview();
  const [open, setOpen] = useState(false);
  const block = rulesOfScope(ruleset, scope)?.rules[category];
  const current = ruleListState(block);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
        <span>{t('studio.edit.list.current', { mode: t(`studio.edit.list.mode.${current.list ?? 'none'}`) })}</span>
        <Button icon={ListChecks} aria-expanded={open} aria-label={`${t('studio.edit.list.open')}: ${categoryLabel(t, category)}`} onClick={() => setOpen(!open)}>
          {t('studio.edit.list.open')}
        </Button>
      </div>
      {/* Starts over once the list changed, for example by undoing. */}
      {open && <RuleListForm key={JSON.stringify(current)} scope={scope} category={category} block={block} onClose={() => setOpen(false)} />}
    </div>
  );
}

/** Nothing is written before the change has been shown and applied. */
export function RuleListForm({
  scope,
  category,
  block,
  onClose,
  initial,
}: {
  scope: MutationScope;
  category: RuleCategory;
  block: RuleBlock | undefined;
  onClose: () => void;
  /** Opens with this change prepared instead of the list as it is. */
  initial?: RuleListState;
}): React.JSX.Element | null {
  const { t } = useI18n();
  const { ruleset, editing, nameOf } = usePreview();
  const scopeLabel = useScopeLabel();
  const current = ruleListState(block);
  const [next, setNext] = useState<RuleListState>(initial ?? current);
  if (!editing) return null;
  const universe = listableSlugs(ruleset, editing.catalog, scope, category);
  const { banned, lifted, keptExceptions, endedExceptions } = previewRuleList(block, next, universe);
  const changed = !sameRuleList(current, next);
  const names = (slugs: readonly string[]) =>
    slugs
      .slice(0, NAMED)
      .map((slug) => nameOf(category, slug))
      .join(t('common.listSeparator')) + (slugs.length > NAMED ? ` +${slugs.length - NAMED}` : '');
  const apply = () => {
    const label = t('studio.edit.did.list', { category: categoryLabel(t, category), mode: t(`studio.edit.list.mode.${next.list ?? 'none'}`), scope: scopeLabel(scope) });
    if (editing.apply(label, ruleListEdit(scope, category, current, next, editing.catalog))) onClose();
  };
  return (
    <div className="space-y-3 rounded-xl border border-sky-500/30 bg-[#0b0f19] p-3 text-xs">
      <Segmented
        label={t('studio.edit.list.kind')}
        options={MODES.map((mode) => ({ value: mode, label: t(`studio.edit.list.mode.${mode}`) }))}
        value={next.list ?? 'none'}
        onChange={(mode) => setNext(convertRuleList(current, mode === 'none' ? null : mode, universe))}
      />
      <p className="text-[11px] text-slate-400">{t(`studio.edit.list.about.${next.list ?? 'none'}`)}</p>
      {next.list !== null && (
        <>
          <div className="flex flex-wrap gap-1.5">
            <Button onClick={() => setNext(convertRuleList(current, next.list, universe))}>{t('studio.edit.list.sameEffect')}</Button>
            {/* Entries outside the pool stay listed: this form does not decide on them. */}
            <Button onClick={() => setNext({ ...next, slugs: [...new Set([...next.slugs, ...universe])] })}>{t('studio.edit.list.all')}</Button>
            <Button onClick={() => setNext({ ...next, slugs: [] })}>{t('studio.edit.list.empty')}</Button>
          </div>
          <EntityPicker
            category={category}
            killerSlug={scope.kind === 'killer' ? scope.killerSlug : undefined}
            exclude={next.slugs}
            onPick={(slug) => setNext({ ...next, slugs: [...next.slugs, slug] })}
          />
          <p className="font-semibold text-slate-300">{t('studio.edit.list.entries', { count: next.slugs.length })}</p>
          {next.slugs.length > 0 && (
            <ul className="flex max-h-60 flex-wrap gap-1.5 overflow-y-auto">
              {next.slugs.map((slug) => (
                <li key={slug} className="inline-flex items-center">
                  <EntityChip category={category} slug={slug} tone={next.list === 'whitelist' ? 'allowed' : 'banned'} onClick={null} />
                  <RemoveButton
                    label={t('studio.edit.list.removeEntry', { name: nameOf(category, slug) })}
                    onClick={() => setNext({ ...next, slugs: next.slugs.filter((other) => other !== slug) })}
                  />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {next.list === 'whitelist' && next.slugs.length === 0 && <Notice tone="warning">{t('studio.edit.list.emptyWhitelist')}</Notice>}
      {changed && (
        <Notice title={t('studio.edit.list.preview')}>
          {banned.length + lifted.length === 0 && <p>{t('studio.edit.list.noEffect')}</p>}
          {banned.length > 0 && <p className="text-rose-200">{t('studio.edit.list.banned', { count: banned.length, names: names(banned) })}</p>}
          {lifted.length > 0 && <p className="text-emerald-200">{t('studio.edit.list.lifted', { count: lifted.length, names: names(lifted) })}</p>}
          {keptExceptions > 0 && <p>{t('studio.edit.list.kept', { count: keptExceptions })}</p>}
          {endedExceptions > 0 && <p>{t('studio.edit.list.ended', { count: endedExceptions })}</p>}
          <p className="text-slate-300">{t('studio.edit.list.others')}</p>
        </Notice>
      )}
      <div className="flex flex-wrap gap-2">
        <Button tone="info" disabled={!changed} onClick={apply}>
          {t('studio.edit.applyChanges')}
        </Button>
        <Button onClick={onClose}>{t('common.cancel')}</Button>
      </div>
    </div>
  );
}
