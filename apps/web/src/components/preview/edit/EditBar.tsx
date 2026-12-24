import React from 'react';
import { packBundleZip } from '@rbd/core';
import { AlertTriangle, Download, FilePenLine, GitMerge, Lock, RefreshCw, Save, Trash2, Undo2 } from 'lucide-react';
import { useI18n } from '../../../i18n';
import { downloadZip } from '../../../lib/download';
import { draftFiles } from '../../../lib/projectDraft';
import type { EditBlocker } from '../../../lib/projects';
import type { DraftController } from '../../../lib/useProjectDraft';
import { useConfirm } from '../../ConfirmDialog';
import { Badge, Button, Loading, Notice } from '../../ui';
import { DraftNotice } from './DraftNotice';
import { RemoveButton } from './fields';
import type { PendingInputs } from './pending';

/** Why the files cannot be edited here. */
export function EditBlocked({ blocker }: { blocker: EditBlocker }): React.JSX.Element {
  const { t } = useI18n();
  return (
    <Notice tone="warning" title={t('studio.edit.blockedTitle')}>
      <p>{t(`studio.edit.blocked.${blocker}`)}</p>
    </Notice>
  );
}

export interface EditBarProps {
  controller: DraftController;
  fileName: string;
  /** Edit mode is open; otherwise the bar only reminds of unsaved edits. */
  editing: boolean;
  /** Unsaved edits can go on being edited. */
  editable: boolean;
  onEdit: () => void;
  /** Errors in the draft; the page then shows an earlier state, on every tab. */
  errors?: number;
  onErrors?: () => void;
  /** What forms hold that saving would leave out. */
  pending?: PendingInputs;
}

/** The state of the draft, always in view while there is something to edit or save. */
export function EditBar({ controller, fileName, editing, editable, onEdit, errors = 0, onErrors, pending }: EditBarProps): React.JSX.Element | null {
  const { t } = useI18n();
  const confirm = useConfirm();
  const { draft, dirty, loadError, busy, conflict, failed, notice, dismissNotice, dismissFailed, undo, discard, save, rebase, retry } = controller;
  if (!editing && !dirty) return null;
  if (!draft) {
    return loadError ? (
      <Notice tone="error">
        <p>{loadError}</p>
        <Button icon={RefreshCw} onClick={retry}>
          {t('common.refresh')}
        </Button>
      </Notice>
    ) : (
      <Loading label={t('studio.edit.loading')} />
    );
  }
  const last = draft.steps.at(-1);
  const count = dirty ? draft.steps.length : 0;
  const confirmDiscard = async () => {
    const confirmed = await confirm({ title: t('studio.edit.discardConfirm', { count }), body: t('studio.edit.discardNote'), confirm: t('studio.edit.discard'), danger: true });
    if (confirmed) discard();
  };
  const confirmSave = async () => {
    if (!pending || (await pending.confirmOmission())) await save();
  };
  return (
    <section
      aria-label={t('studio.edit.bar')}
      className={`sticky bottom-20 z-30 lg:bottom-3 space-y-2.5 rounded-2xl border p-3 shadow-xl shadow-black/50 backdrop-blur-md sm:px-4 ${
        conflict ? 'border-rose-500/60 bg-[#1f1220]/95' : dirty ? 'border-amber-500/60 bg-[#1b1a1e]/95' : 'border-sky-500/40 bg-[#111a2b]/95'
      }`}
    >
      <DraftNotice notice={notice} onUndo={undo} onDismiss={dismissNotice} />
      {conflict && (
        <div role="alert" className="space-y-2 text-xs text-rose-100">
          <p className="font-bold">{t('studio.edit.conflict')}</p>
          <p>{t('studio.edit.conflictNote')}</p>
          <div className="flex flex-wrap gap-2">
            {editable && (
              <Button tone="info" icon={GitMerge} busy={busy === 'rebase'} disabled={busy !== null} onClick={() => void rebase()}>
                {t('studio.edit.rebase')}
              </Button>
            )}
            <Button icon={Download} onClick={() => downloadZip(packBundleZip(draftFiles(draft)), `${fileName}-draft.zip`)}>
              {t('studio.edit.download')}
            </Button>
          </div>
        </div>
      )}
      {errors > 0 && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-rose-100">
          <AlertTriangle className="h-4 w-4 shrink-0 text-rose-300" aria-hidden="true" />
          <p className="min-w-0 flex-1 basis-48">{t('studio.edit.invalidBar', { count: errors })}</p>
          {onErrors && <Button onClick={onErrors}>{t('studio.source.show')}</Button>}
        </div>
      )}
      {failed.length > 0 && (
        <div role="alert" className="max-h-32 space-y-1 overflow-y-auto text-xs text-amber-100">
          <div className="flex items-start justify-between gap-2">
            <p className="font-bold">{t('studio.edit.rebaseFailed', { count: failed.length })}</p>
            <RemoveButton label={t('common.close')} onClick={dismissFailed} />
          </div>
          <ul className="list-disc space-y-0.5 pl-4">
            {failed.map(({ label, reason }, index) => (
              <li key={index}>
                {label} — {reason}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <FilePenLine className={`h-4 w-4 shrink-0 ${dirty ? 'text-amber-300' : 'text-sky-300'}`} aria-hidden="true" />
        <div className="min-w-0 flex-1 basis-48 text-xs">
          <p role="status" className="font-bold text-slate-100">
            {dirty ? t('studio.edit.unsaved', { count }) : t('studio.edit.clean')}
          </p>
          <p className="truncate text-slate-400">{last && dirty ? t('studio.edit.last', { label: last.label }) : t('studio.edit.hint')}</p>
        </div>
        {!editable && dirty && (
          <Badge tone="warning">
            <Lock className="h-3 w-3" />
            {t('studio.edit.readOnly')}
          </Badge>
        )}
        {!editing && editable && (
          <Button tone="info" onClick={onEdit}>
            {t('studio.edit.resume')}
          </Button>
        )}
        {!editable && !conflict && (
          <Button icon={Download} onClick={() => downloadZip(packBundleZip(draftFiles(draft)), `${fileName}-draft.zip`)}>
            {t('studio.edit.download')}
          </Button>
        )}
        {editing && (
          <Button icon={Undo2} disabled={busy !== null || !last} title={last?.label} onClick={undo}>
            {t('studio.edit.undo')}
          </Button>
        )}
        <Button icon={Trash2} disabled={busy !== null || !dirty} onClick={() => void confirmDiscard()}>
          {t('studio.edit.discard')}
        </Button>
        {editable && (
          <Button tone="primary" icon={Save} busy={busy === 'save'} disabled={busy !== null || !dirty || conflict} onClick={() => void confirmSave()}>
            {t('studio.edit.save')}
          </Button>
        )}
      </div>
    </section>
  );
}
