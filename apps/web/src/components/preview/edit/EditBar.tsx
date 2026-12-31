import React, { useRef, useState } from 'react';
import { packBundleZip } from '@rbd/core';
import { AlertTriangle, Download, FilePenLine, GitMerge, History, Loader2, Lock, Redo2, RefreshCw, Save, Trash2, Undo2 } from 'lucide-react';
import { useI18n } from '../../../i18n';
import { downloadZip } from '../../../lib/download';
import type { DraftChange } from '../../../lib/draftChanges';
import { useReview } from '../../../lib/editorGuide';
import { draftFiles } from '../../../lib/projectDraft';
import type { EditBlocker } from '../../../lib/projects';
import { useKeepFocus } from '../../../lib/useKeepFocus';
import type { DraftController } from '../../../lib/useProjectDraft';
import { useConfirm } from '../../ConfirmDialog';
import { Badge, Button, Notice } from '../../ui';
import { BAR_CLASS, BAR_HINT_CLASS, BAR_ROW_CLASS, BAR_STATE_CLASS, BarButton, BarNotices } from './BarParts';
import { ChangesDialog } from './DraftChanges';
import { DraftNotice, ReviewLink, useEmptiedRemark } from './DraftNotice';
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
  const { draft, dirty, kept, restoredAt, dismissRestored, loadError, busy, conflict, failed, notice, remark, dismissNotice, dismissFailed, undo, redo, discard, save, rebase, retry } = controller;
  // A save has its own message.
  const review = useReview(dirty, busy === 'save');
  useEmptiedRemark(review.emptied, remark);
  const bar = useRef<HTMLElement>(null);
  // Most of the buttons come and go with the edits.
  useKeepFocus(bar);
  // Outside Edit Mode the bar would leave along with the list, and with it the reason and the place for the focus.
  const [seen, setSeen] = useState(0);
  if (editing && seen !== review.emptied) setSeen(review.emptied);
  if (!editing && !dirty && review.emptied === seen) return null;
  const frame = {
    ref: bar,
    tabIndex: -1,
    'aria-label': t('studio.edit.bar'),
    className: `${BAR_CLASS} focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
      conflict ? 'border-rose-500/60 bg-[#1f1220]/95' : dirty ? 'border-amber-500/60 bg-[#1b1a1e]/95' : 'border-sky-500/40 bg-[#111a2b]/95'
    }`,
  };
  const announcement = <DraftNotice notice={notice} onUndo={undo} onDismiss={dismissNotice} />;
  // The same bar as below: another tab may drop the draft while the focus and the notice are here.
  if (!draft) {
    return (
      <>
        <section {...frame}>
          {announcement}
          {editing && loadError ? (
            <Notice tone="error">
              <p>{loadError}</p>
              <Button icon={RefreshCw} onClick={retry}>
                {t('common.refresh')}
              </Button>
            </Notice>
          ) : (
            <p className="flex items-center gap-2 p-2 text-xs text-slate-300">
              {editing && <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />}
              {t(editing ? 'studio.edit.loading' : 'studio.edit.clean')}
            </p>
          )}
        </section>
      </>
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
      <section {...frame}>
        {announcement}
        <BarNotices>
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
            <div role="alert" className="max-h-32 space-y-1 overflow-y-auto text-xs text-amber-100 short:max-h-none">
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
          {dirty && !kept && <p className="text-xs text-amber-200">{t('studio.edit.notKept')}</p>}
        </BarNotices>
        <div className={BAR_ROW_CLASS}>
          <FilePenLine className={`h-4 w-4 shrink-0 max-sm:hidden short:hidden ${dirty ? 'text-amber-300' : 'text-sky-300'}`} aria-hidden="true" />
          <div className={BAR_STATE_CLASS}>
            <p role="status" className="font-bold text-slate-100">
              {dirty ? (
                <ReviewLink short={t('studio.edit.unsavedShort', { count })} onClick={() => review.setShown(true)}>
                  {t('studio.edit.unsaved', { count })}
                </ReviewLink>
              ) : (
                t('studio.edit.clean')
              )}
            </p>
            <p className={BAR_HINT_CLASS}>{last && dirty ? t('studio.edit.last', { label: last.label }) : t('studio.edit.hint')}</p>
            {dirty && kept && <p className={BAR_HINT_CLASS}>{t('studio.edit.kept')}</p>}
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
            <BarButton icon={Download} label={t('studio.edit.download')} onClick={() => downloadZip(packBundleZip(draftFiles(draft)), `${fileName}-draft.zip`)} />
          )}
          {/* Without anything to undo or save, the bar only says so. */}
          {editing && last && (
            <BarButton icon={Undo2} label={t('studio.edit.undo')} disabled={busy !== null} title={`${t('studio.edit.undo')} – ${last.label}`} onClick={undo} />
          )}
          {editing && next && (
            <BarButton icon={Redo2} label={t('studio.edit.redo')} disabled={busy !== null} title={`${t('studio.edit.redo')} – ${next.label}`} onClick={redo} />
          )}
          {dirty && <BarButton tone="danger" icon={Trash2} label={`${t('studio.edit.discard')}…`} disabled={busy !== null} onClick={() => void confirmDiscard()} />}
          {editable && dirty && (
            <BarButton
              tone="primary"
              icon={Save}
              label={`${t('studio.edit.review')}…`}
              shortLabel={`${t('common.save')}…`}
              busy={busy === 'save'}
              disabled={!canSave}
              aria-haspopup="dialog"
              aria-label={`${t('studio.edit.review')}…`}
              onClick={() => review.setShown(true)}
            />
          )}
        </div>
      </section>
      {/* Outside the bar, whose blur would confine the dialog to it. */}
      {review.shown && (
        <ChangesDialog changes={changes} omitted={pending?.labels()} errors={errors} onClose={() => review.setShown(false)} onSave={canSave ? () => void save() : undefined} />
      )}
    </>
  );
}
