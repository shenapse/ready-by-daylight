import React, { useState } from 'react';
import { packBundleZip } from '@rbd/core';
import { AlertTriangle, Download, FilePenLine, GitMerge, History, Lock, Redo2, RefreshCw, Save, Trash2, Undo2 } from 'lucide-react';
import { useI18n } from '../../../i18n';
import { downloadZip } from '../../../lib/download';
import type { DraftChange } from '../../../lib/draftChanges';
import { draftFiles } from '../../../lib/projectDraft';
import type { EditBlocker } from '../../../lib/projects';
import type { DraftController } from '../../../lib/useProjectDraft';
import { useConfirm } from '../../ConfirmDialog';
import { Badge, Button, Loading, Notice } from '../../ui';
import { ChangesDialog } from './DraftChanges';
import { DraftNotice, ReviewLink } from './DraftNotice';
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
  /** What the draft changes in the saved files. */
  changes?: readonly DraftChange[];
}

/** The state of the draft, always in view while there is something to edit or save. */
export function EditBar({ controller, fileName, editing, editable, onEdit, errors = 0, onErrors, pending, changes = [] }: EditBarProps): React.JSX.Element | null {
  const { t, locale } = useI18n();
  const confirm = useConfirm();
  const [reviewing, setReviewing] = useState(false);
  const { draft, dirty, kept, restoredAt, dismissRestored, loadError, busy, conflict, failed, notice, dismissNotice, dismissFailed, undo, redo, discard, save, rebase, retry } = controller;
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
  const next = draft.undone.at(-1);
  // With errors, the changes on display are those of an earlier state.
  const count = !dirty ? 0 : (errors === 0 && changes.length) || draft.steps.length;
  const confirmDiscard = async () => {
    const confirmed = await confirm({ title: t('studio.edit.discardConfirm', { count }), body: t('studio.edit.discardNote'), confirm: t('studio.edit.discard'), danger: true });
    if (confirmed) discard();
  };
  const canSave = editable && busy === null && dirty && !conflict;
  return (
    <>
      <section
        aria-label={t('studio.edit.bar')}
        className={`sticky bottom-20 z-30 lg:bottom-3 space-y-2.5 rounded-2xl border p-2 shadow-xl shadow-black/50 backdrop-blur-md sm:px-4 ${
          conflict ? 'border-rose-500/60 bg-[#1f1220]/95' : dirty ? 'border-amber-500/60 bg-[#1b1a1e]/95' : 'border-sky-500/40 bg-[#111a2b]/95'
        }`}
      >
        <DraftNotice notice={notice} onUndo={undo} onDismiss={dismissNotice} />
        {restoredAt !== null && dirty && (
          <div role="status" className="flex items-start gap-2 text-xs text-sky-100">
            <History className="h-4 w-4 shrink-0 text-sky-300" aria-hidden="true" />
            <p className="min-w-0 flex-1">{t('studio.edit.restored', { date: new Date(restoredAt).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' }) })}</p>
            <RemoveButton label={t('common.close')} onClick={dismissRestored} />
          </div>
        )}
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
          <FilePenLine className={`hidden h-4 w-4 shrink-0 sm:block ${dirty ? 'text-amber-300' : 'text-sky-300'}`} aria-hidden="true" />
          <div className="min-w-0 flex-1 basis-24 text-xs sm:basis-48">
            <p role="status" className="font-bold text-slate-100">
              {dirty ? <ReviewLink onClick={() => setReviewing(true)}>{t('studio.edit.unsaved', { count })}</ReviewLink> : t('studio.edit.clean')}
            </p>
            <p className="hidden truncate text-slate-400 sm:block">{last && dirty ? t('studio.edit.last', { label: last.label }) : t('studio.edit.hint')}</p>
            {dirty && <p className={kept ? 'hidden text-slate-400 sm:block' : 'text-amber-200'}>{t(kept ? 'studio.edit.kept' : 'studio.edit.notKept')}</p>}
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
            <Button icon={Download} title={t('studio.edit.download')} onClick={() => downloadZip(packBundleZip(draftFiles(draft)), `${fileName}-draft.zip`)}>
              <span className="sr-only sm:not-sr-only">{t('studio.edit.download')}</span>
            </Button>
          )}
          {/* Without anything to undo or save, the bar only says so. */}
          {editing && last && (
            <Button icon={Undo2} disabled={busy !== null} title={last.label} onClick={undo}>
              <span className="sr-only sm:not-sr-only">{t('studio.edit.undo')}</span>
            </Button>
          )}
          {editing && next && (
            <Button icon={Redo2} disabled={busy !== null} title={next.label} onClick={redo}>
              <span className="sr-only sm:not-sr-only">{t('studio.edit.redo')}</span>
            </Button>
          )}
          {dirty && (
            <Button tone="danger" icon={Trash2} title={t('studio.edit.discard')} disabled={busy !== null} onClick={() => void confirmDiscard()}>
              <span className="sr-only sm:not-sr-only">{t('studio.edit.discard')}…</span>
            </Button>
          )}
          {editable && dirty && (
            <Button tone="primary" icon={Save} busy={busy === 'save'} disabled={!canSave} aria-haspopup="dialog" aria-label={`${t('studio.edit.review')}…`} onClick={() => setReviewing(true)}>
              <span className="sm:hidden">{t('common.save')}…</span>
              <span className="hidden sm:inline">{t('studio.edit.review')}…</span>
            </Button>
          )}
        </div>
      </section>
      {/* Outside the bar, whose blur would confine the dialog to it. */}
      {reviewing && dirty && (
        <ChangesDialog changes={changes} omitted={pending?.labels()} errors={errors} onClose={() => setReviewing(false)} onSave={canSave ? () => void save() : undefined} />
      )}
    </>
  );
}
