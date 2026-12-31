import React, { useState } from 'react';
import { RARITIES, type Rarity } from '@rbd/catalog';
import { type CompiledKiller, type MutationScope, RARITY_CATEGORIES, type RarityAllowance, type RuleBlock, type RuleCategory, type RuledCategory, type RuleListKind } from '@rbd/core';
import { ListChecks } from 'lucide-react';
import { useI18n } from '../../../i18n';
import {
  convertRuleList,
  isFarReaching,
  letThroughByRarity,
  killerMapListEdit,
  listableMaps,
  listableSlugs,
  mapListState,
  poolMapListEdit,
  poolMapListState,
  previewRuleList,
  ruleListEdit,
  ruleListState,
  rulesOfScope,
  type RuleListState,
  sameRuleList,
} from '../../../lib/ruleEditing';
import { allowanceKey, useAllowanceLabel } from '../../allowances';
import { type ConfirmEffect, EffectList, useConfirm } from '../../ConfirmDialog';
import { Button, Notice } from '../../ui';
import { usePreview } from '../context';
import { categoryLabel, EntityChip, Segmented } from '../parts';
import { useNameList } from './confirmed';
import { AddPicker } from './AddPicker';
import { RemoveButton, ToggleChip, useScopeLabel } from './fields';
import { usePendingInput } from './pending';

type Mode = RuleListKind | 'none';
const MODES: readonly Mode[] = ['none', 'blacklist', 'whitelist'];

/** Names the unapplied form for a whole list. */
const listInputLabel = (t: (key: string, params?: Record<string, string>) => string, category: RuledCategory, scope: string): string =>
  t('studio.edit.pending.list', { category: categoryLabel(t as Parameters<typeof categoryLabel>[0], category), scope });

/** Changes the kind of list a file uses for a category, or many of its entries at once. */
export function RuleListEditor({ scope, category }: { scope: MutationScope; category: RuleCategory }): React.JSX.Element {
  const { t } = useI18n();
  const { ruleset } = usePreview();
  const [open, setOpen] = useState(false);
  const block = rulesOfScope(ruleset, scope)?.rules[category];
  const current = ruleListState(block);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
        <span>{t('studio.edit.list.current', { mode: t(`studio.edit.list.mode.${current.list ?? 'none'}`) })}</span>
        {/* Only the form's own buttons close it, so that prepared changes are not lost by a second click. */}
        <Button icon={ListChecks} aria-expanded={open} disabled={open} aria-label={`${t('studio.edit.list.open')}: ${categoryLabel(t, category)}`} onClick={() => setOpen(true)}>
          {t('studio.edit.list.open')}…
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
  const { ruleset, editing } = usePreview();
  const scopeLabel = useScopeLabel();
  if (!editing) return null;
  const current = ruleListState(block);
  return (
    <ListForm
      category={category}
      current={current}
      block={block}
      universe={listableSlugs(ruleset, editing.catalog, scope, category)}
      about={(mode) => t(`studio.edit.list.about.${mode}`)}
      scopeName={scopeLabel(scope)}
      rarities={(RARITY_CATEGORIES as readonly RuleCategory[]).includes(category) ? RARITIES.filter((rarity) => !block?.banRarities.some((ban) => ban.rarity === rarity)) : []}
      emptyWhitelist={t('studio.edit.list.emptyWhitelist')}
      others={t('studio.edit.list.others')}
      initial={initial}
      onClose={onClose}
      onApply={(next) =>
        editing.apply(
          t('studio.edit.did.list', { category: categoryLabel(t, category), mode: t(`studio.edit.list.mode.${next.list ?? 'none'}`), scope: scopeLabel(scope) }),
          ruleListEdit(scope, category, current, next),
        )
      }
    />
  );
}

/** The list of maps of the pool, or of one killer. */
export function MapListEditor({ killer }: { killer?: Pick<CompiledKiller, 'killerSlug' | 'mapList'> }): React.JSX.Element | null {
  const { t } = useI18n();
  const { ruleset, editing, killerName } = usePreview();
  const [open, setOpen] = useState(false);
  if (!editing) return null;
  const owner = killer ? 'killer' : 'pool';
  const current = killer ? mapListState(killer.mapList) : poolMapListState(ruleset);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
        <span>{t('studio.edit.list.current', { mode: t(`studio.edit.list.mode.${current.list ?? 'none'}`) })}</span>
        <Button icon={ListChecks} aria-expanded={open} disabled={open} aria-label={`${t('studio.edit.list.open')}: ${categoryLabel(t, 'maps')}`} onClick={() => setOpen(true)}>
          {t('studio.edit.list.open')}…
        </Button>
      </div>
      {open && <MapListForm key={JSON.stringify(current)} owner={owner} killerSlug={killer?.killerSlug} current={current} scopeName={killer ? killerName(killer.killerSlug) : t('studio.edit.pool')} onClose={() => setOpen(false)} />}
    </div>
  );
}

export function MapListForm({
  owner,
  killerSlug,
  current,
  scopeName,
  onClose,
  initial,
}: {
  owner: 'pool' | 'killer';
  /** Required for `killer`. */
  killerSlug?: string;
  current: RuleListState;
  /** Names the file in the undo list. */
  scopeName: string;
  onClose: () => void;
  initial?: RuleListState;
}): React.JSX.Element | null {
  const { t } = useI18n();
  const { ruleset, editing } = usePreview();
  if (!editing) return null;
  return (
    <ListForm
      category="maps"
      current={current}
      universe={listableMaps(ruleset, editing.catalog, owner)}
      scopeName={scopeName}
      about={(mode) => t(`studio.edit.mapList.${owner}.${mode}`)}
      emptyWhitelist={t(`studio.edit.mapList.${owner}.empty`)}
      others={t(`studio.edit.mapList.${owner}.others`)}
      initial={initial}
      onClose={onClose}
      onApply={(next) =>
        editing.apply(
          t('studio.edit.did.list', { category: categoryLabel(t, 'maps'), mode: t(`studio.edit.list.mode.${next.list ?? 'none'}`), scope: scopeName }),
          killerSlug === undefined ? poolMapListEdit(current, next, editing.catalog) : killerMapListEdit(killerSlug, current, next),
        )
      }
    />
  );
}

function ListForm({
  category,
  scopeName,
  current,
  block,
  universe,
  rarities = [],
  about,
  emptyWhitelist,
  others,
  initial,
  onClose,
  onApply,
}: {
  category: RuledCategory;
  /** The file the list belongs to. */
  scopeName: string;
  current: RuleListState;
  /** The rule block of the list, for its exceptions. */
  block?: RuleBlock;
  /** Everything the list can decide on. */
  universe: readonly string[];
  /** What a whitelist can let through as a whole. */
  rarities?: readonly Rarity[];
  about: (mode: Mode) => string;
  emptyWhitelist: string;
  /** What else still applies. */
  others: string;
  initial?: RuleListState;
  onClose: () => void;
  onApply: (next: RuleListState) => boolean;
}): React.JSX.Element {
  const { t } = useI18n();
  const { nameOf, editing } = usePreview();
  const confirm = useConfirm();
  const listed = useNameList();
  const [next, setNext] = useState<RuleListState>(initial ?? current);
  const allowanceLabel = useAllowanceLabel();
  const allowed = next.rarities ?? [];
  const setAllowed = (entries: RarityAllowance[]) => setNext({ list: next.list, slugs: next.slugs, ...(entries.length > 0 && { rarities: entries }) });
  const { banned, lifted, keptExceptions, endedExceptions } = previewRuleList(block, next, universe, current);
  const changed = !sameRuleList(current, next);
  const input = listInputLabel(t, category, scopeName);
  usePendingInput(editing?.pending, changed ? input : null);
  const names = (slugs: readonly string[]) => listed(slugs.map((slug) => nameOf(category, slug)));
  const effects: ConfirmEffect[] = [
    ...(banned.length > 0 ? [{ tone: 'bad' as const, text: t('studio.edit.list.banned', { count: banned.length, names: names(banned) }) }] : []),
    ...(lifted.length > 0 ? [{ tone: 'good' as const, text: t('studio.edit.list.lifted', { count: lifted.length, names: names(lifted) }) }] : []),
  ];
  const apply = async () => {
    if (isFarReaching(current, next, { banned, lifted })) {
      const confirmed = await confirm({
        title: t('studio.edit.confirm.list.title', { category: categoryLabel(t, category), scope: scopeName }),
        body: about(next.list ?? 'none'),
        effects: effects.length > 0 ? effects : [{ text: t('studio.edit.list.noEffect') }],
        confirm: t('studio.edit.confirm.list.apply'),
      });
      if (!confirmed) return;
    }
    if (onApply(next)) onClose();
  };
  return (
    <div className="space-y-3 rounded-xl border border-sky-500/30 bg-[#0b0f19] p-3 text-xs">
      <p className="font-semibold text-sky-200">{t('studio.edit.list.trial')}</p>
      <p className="font-semibold text-slate-100">{t('studio.edit.list.target', { scope: scopeName })}</p>
      <Segmented
        label={t('studio.edit.list.kind')}
        options={MODES.map((mode) => ({ value: mode, label: t(`studio.edit.list.mode.${mode}`) }))}
        value={next.list ?? 'none'}
        onChange={(mode) => setNext(convertRuleList(current, mode === 'none' ? null : mode, universe))}
      />
      <p className="text-xs text-slate-400">{about(next.list ?? 'none')}</p>
      {next.list !== null && (
        <>
          <div className="flex flex-wrap gap-1.5">
            <Button onClick={() => setNext(convertRuleList(current, next.list, universe))}>{t('studio.edit.list.sameEffect')}</Button>
            {/* Entries outside the pool stay listed: this form does not decide on them. */}
            <Button onClick={() => setNext({ ...next, slugs: [...new Set([...next.slugs, ...universe.filter((slug) => !letThroughByRarity(next, slug))])] })}>{t('studio.edit.list.all')}</Button>
            <Button onClick={() => setNext({ list: next.list, slugs: [] })}>{t('studio.edit.list.empty')}</Button>
          </div>
          {next.list === 'whitelist' && (rarities.length > 0 || next.rarities) && (
            <div role="group" aria-label={t('studio.edit.list.rarities')} className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 font-semibold text-slate-300">{t('studio.edit.list.rarities')}</span>
              {rarities.map((rarity) => {
                const pressed = allowed.some((entry) => entry.rarity === rarity && !entry.itemType);
                return (
                  <ToggleChip
                    key={rarity}
                    pressed={pressed}
                    onClick={() => setAllowed(pressed ? allowed.filter((entry) => entry.rarity !== rarity || entry.itemType) : [...allowed, { rarity }])}
                  >
                    {t(`studio.rarity.${rarity}`)}
                  </ToggleChip>
                );
              })}
              {/* Those for one type of item are written in the file. Here they can only be taken off. */}
              {allowed
                .filter(({ itemType }) => itemType)
                .map((entry) => (
                  <span key={allowanceKey(entry)} className="inline-flex items-center gap-1 text-slate-200">
                    {allowanceLabel(entry)}
                    <RemoveButton label={t('studio.edit.list.removeEntry', { name: allowanceLabel(entry) })} onClick={() => setAllowed(allowed.filter((other) => other !== entry))} />
                  </span>
                ))}
            </div>
          )}
          <AddPicker
            label={t('studio.edit.list.add')}
            reach={scopeName}
            category={category}
            slugs={universe.filter((slug) => !next.slugs.includes(slug) && !letThroughByRarity(next, slug))}
            note={t('studio.edit.list.trial')}
            onAdd={(slugs) => setNext({ ...next, slugs: [...next.slugs, ...slugs] })}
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
      {next.list === 'whitelist' && next.slugs.length === 0 && allowed.length === 0 && <Notice tone="warning">{emptyWhitelist}</Notice>}
      {changed && (
        <Notice title={t('studio.edit.list.preview')}>
          {banned.length + lifted.length === 0 && <p>{t('studio.edit.list.noEffect')}</p>}
          <EffectList effects={effects} />
          {keptExceptions > 0 && <p>{t('studio.edit.list.kept', { count: keptExceptions })}</p>}
          {endedExceptions > 0 && <p>{t('studio.edit.list.ended', { count: endedExceptions })}</p>}
          <p className="text-slate-300">{others}</p>
        </Notice>
      )}
      <div className="flex flex-wrap gap-2">
        <Button tone="info" disabled={!changed} onClick={() => void apply()}>
          {t('studio.edit.applyChanges')}
        </Button>
        <Button onClick={onClose}>{t('common.cancel')}</Button>
      </div>
    </div>
  );
}
