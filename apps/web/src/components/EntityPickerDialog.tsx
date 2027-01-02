import React, { memo, useCallback, useDeferredValue, useMemo, useState } from 'react';
import { compareNames } from '@rbd/catalog';
import type { RuledCategory } from '@rbd/core';
import { Check } from 'lucide-react';
import { useI18n } from '../i18n';
import { createSlugFilter, type SlugFilter } from '../lib/entitySearch';
import { entityCategoryOf } from '../lib/ruleCategories';
import { type ConfirmEffect, EffectList } from './ConfirmDialog';
import { Dialog } from './Dialog';
import { chipToggleClass } from './preview/edit/fields';
import { type PendingInputs, usePendingInput } from './preview/edit/pending';
import { SubjectIcon } from './RuledIcon';
import { SearchInput } from './SearchInput';
import { Button, type ButtonTone } from './ui';

/** More than this many are not worth scrolling through: searching is quicker. */
const SHOWN = 200;

export interface PickerGroup {
  key: string;
  label: string;
  icon?: React.ReactNode;
}

type HintTone = 'muted' | 'amber';

export interface EntityPickerDialogProps {
  /** Names the list: what is chosen. */
  label: string;
  /** The heading, where it says more than the label. */
  title?: string;
  category: RuledCategory | 'killers';
  /** Where the entries are of more than one category, that of each: for its icon. */
  categoryOf?: (slug: string) => RuledCategory;
  slugs: readonly string[];
  nameOf: (slug: string) => string;
  gameLocale: string;
  showIcons?: boolean;
  /** What is chosen already. */
  initial?: readonly string[];
  /** Nothing may be the answer. By default only where something was chosen before, so that it can be taken back. */
  allowEmpty?: boolean;
  onAdd: (slugs: string[]) => void;
  onClose: () => void;
  /** Names the button that confirms; defaults to "Add 3". */
  confirm?: (count: number) => string;
  tone?: ButtonTone;
  /** What choosing something means. */
  note?: string;
  /** Said next to an entry, such as that another file bans it already. */
  hint?: (slug: string) => string | undefined;
  /** `amber` where a hint is a reason to look twice. */
  hintTone?: HintTone;
  /** Entries with a hint come after the others. */
  sortHintedLast?: boolean;
  /** What the choice so far changes beyond itself. */
  effects?: (slugs: readonly string[]) => ConfirmEffect[];
  /** With 1, choosing an entry is enough. */
  max?: number;
  /** Puts the entries below headings. Those without a group come last. */
  groupOf?: (slug: string) => PickerGroup | undefined;
  /** The order of the groups, by their keys; defaults to that of their labels. */
  groupOrder?: (keys: readonly string[]) => string[];
  /** Searches in another way than by the names of the entries. */
  filterOf?: (query: string) => SlugFilter | null;
  /** Asked before a changed choice is dropped. */
  confirmLoss?: () => Promise<boolean>;
  /** Records a changed choice under the title, for an editor that asks before it is left. */
  pending?: PendingInputs;
}

/** A dialog to choose entries by name and icon. Nothing changes before the choice is confirmed. */
export function EntityPickerDialog({
  label,
  title = label,
  category,
  categoryOf,
  slugs,
  nameOf,
  gameLocale,
  showIcons = true,
  initial = [],
  allowEmpty = initial.length > 0,
  onAdd,
  onClose,
  confirm,
  tone = 'primary',
  note,
  hint,
  hintTone = 'muted',
  sortHintedLast = true,
  effects,
  max = Infinity,
  groupOf,
  groupOrder,
  filterOf,
  confirmLoss,
  pending,
}: EntityPickerDialogProps): React.JSX.Element {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState<readonly string[]>(initial);
  const single = max === 1;
  // Finding out can mean compiling the draft: only when the choice changes, not while searching.
  const consequences = useMemo(() => (chosen.length > 0 && effects ? effects(chosen) : []), [chosen, effects]);
  const chosenSet = useMemo(() => new Set(chosen), [chosen]);
  // There can be hundreds of entries: the list may lag behind the typing, and is sorted only once.
  const searched = useDeferredValue(query);
  const entries = useMemo(
    () =>
      slugs
        .map((slug): Entry => ({ slug, label: nameOf(slug), hint: hint?.(slug) }))
        // What there is something to say about, such as "already banned", is rarely what is looked for.
        .sort((a, b) => (sortHintedLast ? Number(!!a.hint) - Number(!!b.hint) : 0) || compareNames(a.label, b.label, gameLocale)),
    [slugs, nameOf, hint, sortHintedLast, gameLocale],
  );
  const found = useMemo(() => {
    const matches = filterOf ? filterOf(searched) : createSlugFilter(searched, category === 'killers' ? 'killer' : entityCategoryOf(category), slugs, gameLocale);
    return matches ? entries.filter(({ slug }) => matches(slug)) : entries;
  }, [entries, filterOf, searched, category, slugs, gameLocale]);
  const groups = useMemo(() => groupOf && groupEntries(found, groupOf, groupOrder, gameLocale), [found, groupOf, groupOrder, gameLocale]);
  const changed = chosen.length !== initial.length || chosen.some((slug) => !initial.includes(slug));
  // Leaving the place would close the dialog, and with it the choice.
  usePendingInput(pending, changed ? title : null);
  const close = async () => {
    if (!changed || !confirmLoss || (await confirmLoss())) onClose();
  };
  const add = (picked: readonly string[]) => {
    onClose();
    onAdd([...picked]);
  };
  const choose = useCallback(
    (slug: string) => {
      if (single) {
        onClose();
        onAdd([slug]);
      } else setChosen((now) => (now.includes(slug) ? now.filter((other) => other !== slug) : [...now, slug]));
    },
    [single, onAdd, onClose],
  );
  const confirmLabel =
    chosen.length > 0
      ? (confirm?.(chosen.length) ?? t('studio.edit.add.confirm', { count: chosen.length }))
      : t(allowEmpty ? 'picker.chooseNone' : 'studio.edit.add.nothing');

  const entry = (each: Entry) => {
    const pressed = chosenSet.has(each.slug);
    return (
      <EntryChip
        key={each.slug}
        {...each}
        hintTone={hintTone}
        iconCategory={showIcons ? (category === 'killers' ? category : (categoryOf?.(each.slug) ?? category)) : undefined}
        pressed={pressed}
        isToggle={!single}
        disabled={!pressed && chosen.length >= max}
        onChoose={choose}
      />
    );
  };

  return (
    <Dialog
      wide
      title={title}
      onClose={() => void close()}
      initialFocus="[role=searchbox]"
      keepOpen={changed}
      footer={
        <>
          {!single && (
            <span role="status" className="mr-auto text-xs text-slate-400">
              {t(chosen.length >= max ? 'studio.edit.add.full' : 'studio.edit.add.chosen', { count: chosen.length })}
            </span>
          )}
          <Button onClick={() => void close()}>{t('common.cancel')}</Button>
          {!single && (
            <Button tone={tone === 'danger' ? 'danger' : 'primary'} disabled={chosen.length === 0 && !allowEmpty} onClick={() => add(chosen)}>
              {confirmLabel}
            </Button>
          )}
        </>
      }
    >
      {note && <p className="text-xs text-slate-400">{note}</p>}
      <SearchInput value={query} onChange={setQuery} />
      {found.length === 0 ? (
        <p role="status" className="text-xs text-slate-400">
          {searched.trim() ? t('common.noMatches', { query: searched.trim() }) : t('common.none')}
        </p>
      ) : groups ? (
        // `scroll-pt-8` is the height of a heading, which would cover what the keyboard reaches backwards.
        // All of them: a cut would leave groups out, and the headings make a long list easy to scan.
        <div role="group" aria-label={label} className="max-h-[40vh] scroll-pt-8 space-y-3 overflow-y-auto px-0.5 pb-0.5">
          {groups.map(({ group, entries: grouped }) => (
            <section key={group?.key ?? ''}>
              {group && (
                <h3 className="sticky top-0 z-10 flex items-center gap-1.5 bg-[#111623] py-1 text-xs font-bold text-slate-200">
                  {showIcons && group.icon}
                  {group.label}
                </h3>
              )}
              <ul aria-label={group?.label ?? label} className="flex flex-wrap gap-1.5">
                {grouped.map(entry)}
              </ul>
            </section>
          ))}
        </div>
      ) : (
        <ul aria-label={label} className="flex max-h-[40vh] flex-wrap content-start gap-1.5 overflow-y-auto p-0.5">
          {found.slice(0, SHOWN).map(entry)}
        </ul>
      )}
      {!groups && found.length > SHOWN && <p className="text-xs text-slate-400">{t('studio.edit.moreMatches', { count: found.length - SHOWN })}</p>}
      {chosen.length > 0 && (
        <p className="text-xs text-slate-200">
          <strong>{t('studio.edit.add.choice')}</strong> {chosen.map(nameOf).join(t('common.listSeparator'))}
        </p>
      )}
      {consequences.length > 0 && (
        <div role="status">
          <EffectList effects={consequences} />
        </div>
      )}
    </Dialog>
  );
}

/** What can be chosen, with what is shown for it. */
interface Entry {
  slug: string;
  label: string;
  hint: string | undefined;
}

/** One entry. It renders again only when something about it changes: a choice leaves the hundreds of others alone. */
const EntryChip = memo(function EntryChip({
  slug,
  label,
  hint,
  hintTone,
  iconCategory,
  pressed,
  isToggle,
  disabled,
  onChoose,
}: Entry & {
  hintTone: HintTone;
  /** Without one, there is no icon. */
  iconCategory: RuledCategory | 'killers' | undefined;
  pressed: boolean;
  isToggle: boolean;
  disabled: boolean;
  onChoose: (slug: string) => void;
}): React.JSX.Element {
  return (
    <li>
      <button
        type="button"
        aria-pressed={isToggle ? pressed : undefined}
        disabled={disabled}
        onClick={() => onChoose(slug)}
        className={`inline-flex min-h-8 items-center gap-1.5 text-left ${chipToggleClass(pressed)}`}
      >
        {iconCategory && <SubjectIcon category={iconCategory} slug={slug} label={label} className="h-6 w-6" />}
        <span>
          {label}
          {hint && <span className={`block font-normal ${hintTone === 'amber' ? 'text-amber-200' : 'text-slate-400'}`}>{hint}</span>}
        </span>
        {pressed && <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
      </button>
    </li>
  );
});

interface FilledGroup {
  /** `undefined` for the entries that belong to none. */
  group: PickerGroup | undefined;
  entries: Entry[];
}

/** Entries below their groups, each in the order given. */
function groupEntries(
  entries: readonly Entry[],
  groupOf: NonNullable<EntityPickerDialogProps['groupOf']>,
  order: EntityPickerDialogProps['groupOrder'],
  locale: string,
): FilledGroup[] {
  const groups = new Map<string, FilledGroup & { group: PickerGroup }>();
  const others: Entry[] = [];
  for (const entry of entries) {
    const group = groupOf(entry.slug);
    if (!group) {
      others.push(entry);
      continue;
    }
    const filled = groups.get(group.key);
    if (filled) filled.entries.push(entry);
    else groups.set(group.key, { group, entries: [entry] });
  }
  const sorted = order
    ? order([...groups.keys()]).flatMap((key) => groups.get(key) ?? [])
    : [...groups.values()].sort((a, b) => compareNames(a.group.label, b.group.label, locale));
  return others.length > 0 ? [...sorted, { group: undefined, entries: others }] : sorted;
}
