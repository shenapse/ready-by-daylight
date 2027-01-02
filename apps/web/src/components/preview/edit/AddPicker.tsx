import React, { useState } from 'react';
import type { RuledCategory } from '@rbd/core';
import { type LucideIcon, Plus } from 'lucide-react';
import { useI18n } from '../../../i18n';
import { usePreviewDisplay } from '../../../lib/previewDisplay';
import type { ConfirmEffect } from '../../ConfirmDialog';
import { EntityPickerDialog } from '../../EntityPickerDialog';
import { Button, type ButtonTone } from '../../ui';
import { usePreview } from '../context';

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

/** The dialog for entries of the project on display, which guards a choice that has not been added. */
export function AddDialog({
  label,
  reach,
  confirm,
  onClose,
  ...rest
}: AddPickerProps & { onClose: () => void; initial?: readonly string[] }): React.JSX.Element {
  const { t } = useI18n();
  const { editing, killerName, nameOf, gameLocale } = usePreview();
  // Names stay in any case: choosing the wrong icon would change the rules.
  const showIcons = usePreviewDisplay().style !== 'names';
  const { category, categoryOf } = rest;
  const reached = (text: string) => (reach === undefined ? text : t('studio.edit.withReach', { label: text, reach }));
  const title = reached(label);
  return (
    <EntityPickerDialog
      {...rest}
      label={label}
      title={title}
      nameOf={(slug) => (category === 'killers' ? killerName(slug) : nameOf(categoryOf?.(slug) ?? category, slug))}
      gameLocale={gameLocale}
      showIcons={showIcons}
      confirm={(count) => reached(confirm ? confirm(count) : t('studio.edit.add.confirm', { count }))}
      confirmLoss={editing ? () => editing.pending.confirmLoss(title) : undefined}
      pending={editing?.pending}
      onClose={onClose}
    />
  );
}
