import React, { useState } from 'react';
import { type LocalizedText, resolveLocalizedText } from '@rbd/catalog';
import { type MutationScope, mutateGeneralNotes, mutateGroup, mutateKillerSettings, TEXT_LIMITS } from '@rbd/core';
import { NotebookPen, Plus } from 'lucide-react';
import { useI18n } from '../../../i18n';
import { sameScope } from '../../../lib/draftChanges';
import type { FileMutation } from '../../../lib/projectDraft';
import { cleanText, rulesOfScope, sameText } from '../../../lib/ruleEditing';
import { CollapsibleNotes } from '../../CollapsibleNotes';
import { Button } from '../../ui';
import { usePreview } from '../context';
import { Unsaved } from './DraftChanges';
import { LocalizedTextField, useScopeLabel } from './fields';
import { TextDialog } from './TextDialog';

/** The notes of one file, with the button that writes them. */
export function NotesEditor({ scope }: { scope: MutationScope }): React.JSX.Element | null {
  const { t } = useI18n();
  const { ruleset, editing, gameLocale } = usePreview();
  const scopeLabel = useScopeLabel();
  const [open, setOpen] = useState(false);
  if (!editing) return null;
  const notes = scope.kind === 'general' ? ruleset.general.notes : rulesOfScope(ruleset, scope)?.notes;
  const shown = resolveLocalizedText(notes, gameLocale);
  const name = scopeLabel(scope);
  const write = (next: LocalizedText | null) => {
    const mutate: FileMutation = (files) =>
      scope.kind === 'general'
        ? mutateGeneralNotes(files, next, editing.catalog)
        : scope.kind === 'group'
          ? mutateGroup(files, { groupSlug: scope.groupSlug, action: 'update', notes: next }, editing.catalog)
          : mutateKillerSettings(files, scope.killerSlug, { notes: next }, editing.catalog);
    editing.apply(t(next === null ? 'studio.edit.did.notesRemove' : 'studio.edit.did.notes', { name }), mutate);
  };
  return (
    <div className="space-y-2">
      {shown && <CollapsibleNotes key={shown} text={shown} />}
      <Button icon={shown ? NotebookPen : Plus} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {t(shown ? 'studio.edit.notes.change' : 'studio.edit.notes.add')}…
      </Button>
      <Unsaved match={(change) => sameScope(change.scope, scope) && change.subject.kind === 'notes'} />
      {open && <NotesDialog name={name} current={notes} onApply={write} onClose={() => setOpen(false)} />}
    </div>
  );
}

export function NotesDialog({
  name,
  current,
  onApply,
  onClose,
}: {
  name: string;
  current: LocalizedText | undefined;
  onApply: (notes: LocalizedText | null) => void;
  onClose: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const [notes, setNotes] = useState<LocalizedText>(current ?? '');
  const title = t('studio.edit.pending.notes', { name });
  return (
    <TextDialog
      wide
      title={title}
      pendingLabel={title}
      changed={!sameText(notes, current)}
      onApply={() => onApply(cleanText(notes))}
      onRemove={current === undefined ? undefined : () => onApply(null)}
      removeLabel={t('studio.edit.notes.remove')}
      onClose={onClose}
    >
      <p className="text-xs text-slate-400">{t('studio.edit.notes.shown')}</p>
      <LocalizedTextField label={t('studio.edit.notes')} value={notes} onChange={setNotes} maxLength={TEXT_LIMITS.notes} multiline />
    </TextDialog>
  );
}
