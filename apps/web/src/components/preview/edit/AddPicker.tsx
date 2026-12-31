import React, { useMemo, useState } from 'react';
import { compareNames } from '@rbd/catalog';
import type { RuledCategory } from '@rbd/core';
import { Check, type LucideIcon, Plus } from 'lucide-react';
import { useI18n } from '../../../i18n';
import { createSlugFilter } from '../../../lib/entitySearch';
import { usePreviewDisplay } from '../../../lib/previewDisplay';
import { type ConfirmEffect, EffectList } from '../../ConfirmDialog';
import { Dialog } from '../../Dialog';
import { EntityIcon } from '../../EntityIcon';
import { SearchInput } from '../../SearchInput';
import { Button, type ButtonTone } from '../../ui';
import { usePreview } from '../context';
import { entityCategoryOf, RuledEntityIcon } from '../parts';
import { chipToggleClass } from './fields';
import { usePendingInput } from './pending';

/** More than this many are not worth scrolling through: searching is quicker. */
const SHOWN = 200;

export interface AddPickerProps {
  /** Names the button and the dialog: what is added, and to what. */
  label: string;
  /** Whom the addition concerns, kept in view on the button, the title and the button that adds. */
  reach?: string;
  category: RuledCategory | 'killers';
  /** Where the entries are of more than one category, that of each: for its name and icon. */
  categoryOf?: (slug: string) => RuledCategory;
  /** What can be chosen. Without anything, there is no button. */
  slugs: readonly string[];
  onAdd: (slugs: string[]) => void;
  /** Names the button that adds; defaults to "Add 3". */
  confirm?: (count: number) => string;
  icon?: LucideIcon;
  tone?: ButtonTone;
  /** What choosing something means. */
  note?: string;
  /** Said next to an entry, such as that another file bans it already. */
  hint?: (slug: string) => string | undefined;
  /** What the choice so far changes beyond itself. */
  effects?: (slugs: readonly string[]) => ConfirmEffect[];
  /** With 1, choosing an entry is enough. */
  max?: number;
}

/** A button that opens a dialog to choose what to add. Nothing changes before the choice is confirmed there. */
export function AddPicker(props: AddPickerProps): React.JSX.Element | null {
  const { slugs, icon = Plus, tone = 'info' } = props;
  const { t } = useI18n();
  const label = props.reach === undefined ? props.label : t('studio.edit.withReach', { label: props.label, reach: props.reach });
  const [open, setOpen] = useState(false);
  if (slugs.length === 0 && !open) return null;
  return (
    <>
      <Button tone={tone} icon={icon} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {label}…
      </Button>
      {open && <AddDialog {...props} onClose={() => setOpen(false)} />}
    </>
  );
}

export function AddDialog({
  label,
  reach,
  category,
  categoryOf,
  slugs,
  onAdd,
  confirm,
  tone = 'primary',
  note,
  hint,
  effects,
  max = Infinity,
  onClose,
  initial = [],
}: AddPickerProps & { onClose: () => void; initial?: readonly string[] }): React.JSX.Element {
  const { t } = useI18n();
  const { editing, killerName, nameOf, gameLocale } = usePreview();
  // Names stay in any case: choosing the wrong icon would change the rules.
  const icons = usePreviewDisplay().style !== 'names';
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState<readonly string[]>(initial);
  const single = max === 1;
  const reached = (text: string) => (reach === undefined ? text : t('studio.edit.withReach', { label: text, reach }));
  // Finding out can mean compiling the draft: only when the choice changes, not while searching.
  const consequences = useMemo(() => (chosen.length > 0 && effects ? effects(chosen) : []), [chosen, effects]);
  const nameIn = (slug: string) => (category === 'killers' ? killerName(slug) : nameOf(categoryOf?.(slug) ?? category, slug));
  const matches = createSlugFilter(query, category === 'killers' ? 'killer' : entityCategoryOf(category), slugs, gameLocale);
  // What there is something to say about, such as "already banned", is rarely what is looked for.
  const found = (matches ? slugs.filter(matches) : [...slugs]).sort(
    (a, b) => Number(!!hint?.(a)) - Number(!!hint?.(b)) || compareNames(nameIn(a), nameIn(b), gameLocale),
  );
  const iconCategory = (slug: string) => (categoryOf?.(slug) ?? category) as Exclude<RuledCategory, 'maps'>;
  const changed = chosen.length !== initial.length || chosen.some((slug) => !initial.includes(slug));
  // Leaving the place would close the dialog, and with it the choice.
  usePendingInput(editing?.pending, changed ? reached(label) : null);
  const close = async () => {
    if (!changed || !editing || (await editing.pending.confirmLoss(reached(label)))) onClose();
  };
  const add = (picked: readonly string[]) => {
    onClose();
    onAdd([...picked]);
  };
  const choose = (slug: string) => {
    if (single) return add([slug]);
    setChosen(chosen.includes(slug) ? chosen.filter((other) => other !== slug) : [...chosen, slug]);
  };
  return (
    <Dialog
      wide
      title={reached(label)}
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
            <Button tone={tone === 'danger' ? 'danger' : 'primary'} disabled={chosen.length === 0} onClick={() => add(chosen)}>
              {chosen.length === 0 ? t('studio.edit.add.nothing') : reached(confirm ? confirm(chosen.length) : t('studio.edit.add.confirm', { count: chosen.length }))}
            </Button>
          )}
        </>
      }
    >
      {note && <p className="text-xs text-slate-400">{note}</p>}
      <SearchInput value={query} onChange={setQuery} />
      {found.length === 0 ? (
        <p role="status" className="text-xs text-slate-400">
          {query.trim() ? t('common.noMatches', { query: query.trim() }) : t('common.none')}
        </p>
      ) : (
        <ul aria-label={label} className="flex max-h-[40vh] flex-wrap content-start gap-1.5 overflow-y-auto p-0.5">
          {found.slice(0, SHOWN).map((slug) => {
            const pressed = chosen.includes(slug);
            const said = hint?.(slug);
            return (
              <li key={slug}>
                <button
                  type="button"
                  aria-pressed={single ? undefined : pressed}
                  disabled={!pressed && chosen.length >= max}
                  onClick={() => choose(slug)}
                  className={`inline-flex min-h-8 items-center gap-1.5 text-left ${chipToggleClass(pressed)}`}
                >
                  {!icons ? null : category === 'killers' ? (
                    <EntityIcon category="killer" slug={slug} label={nameIn(slug)} alt="" className="h-6 w-6" />
                  ) : (
                    category !== 'maps' && <RuledEntityIcon category={iconCategory(slug)} slug={slug} className="h-6 w-6" />
                  )}
                  <span>
                    {nameIn(slug)}
                    {said && <span className="block font-normal text-slate-400">{said}</span>}
                  </span>
                  {pressed && <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {found.length > SHOWN && <p className="text-xs text-slate-400">{t('studio.edit.moreMatches', { count: found.length - SHOWN })}</p>}
      {chosen.length > 0 && (
        <p className="text-xs text-slate-200">
          <strong>{t('studio.edit.add.choice')}</strong> {chosen.map(nameIn).join(t('common.listSeparator'))}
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
