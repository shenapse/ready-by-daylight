import React, { useRef } from 'react';
import { AlertTriangle, Download, FilePenLine, Redo2, Save, Trash2, Undo2 } from 'lucide-react';
import { useI18n } from '../../i18n';
import { useApp } from '../../lib/context';
import type { DraftChange } from '../../lib/draftChanges';
import type { ProjectDraft } from '../../lib/projectDraft';
import { useKeepFocus } from '../../lib/useKeepFocus';
import { BAR_CLASS, BAR_HINT_CLASS, BAR_ROW_CLASS, BAR_STATE_CLASS, BarButton, BarNotices } from '../preview/edit/BarParts';
import { ChangesDialog } from '../preview/edit/DraftChanges';
import { DraftNotice, type DraftNoticeState, ReviewLink } from '../preview/edit/DraftNotice';
import type { PendingInputs } from '../preview/edit/pending';
import { Button } from '../ui';

export interface TrialBarProps {
  draft: ProjectDraft;
  dirty: boolean;
  /** The browser keeps the draft for the next visit. */
  stored: boolean;
  /** Errors in the draft; the page then shows an earlier state, on every tab. */
  errors?: number;
  onErrors: () => void;
  notice?: DraftNoticeState | null;
  onDismissNotice?: () => void;
  onUndo: () => void;
  onRedo?: () => void;
  /** What the draft changes in the files it started from; absent when they cannot be shown. */
  changes?: readonly DraftChange[];
  pending?: PendingInputs;
  /** The list of the changes is open. */
  reviewing?: boolean;
  onReviewing?: (open: boolean) => void;
  onReset: () => void;
  onDownload: () => void;
  onSave: () => void;
}

const ignore = () => undefined;

/** What has been changed without an account, and the two ways to keep it. */
export function TrialBar({ draft, dirty, stored, errors = 0, onErrors, notice = null, onDismissNotice = ignore, onUndo, onRedo = ignore, changes, pending, reviewing = false, onReviewing = ignore, onReset, onDownload, onSave }: TrialBarProps): React.JSX.Element {
  const { t } = useI18n();
  const { human } = useApp();
  const bar = useRef<HTMLElement>(null);
  // Undo, Redo and the count of edits come and go with the draft.
  useKeepFocus(bar);
  const last = draft.steps.at(-1);
  const next = draft.undone.at(-1);
  // With errors, the changes on display are those of an earlier state.
  const count = (errors === 0 && changes?.length) || draft.steps.length;
  return (
    <>
      <section
        ref={bar}
        tabIndex={-1}
        aria-label={t('editor.bar')}
        className={`${BAR_CLASS} focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
          stored ? 'border-sky-500/40 bg-[#111a2b]/95' : 'border-amber-500/60 bg-[#1b1a1e]/95'
        }`}
      >
        <DraftNotice notice={notice} onUndo={onUndo} onDismiss={onDismissNotice} />
        <BarNotices>
          {errors > 0 && (
            <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-rose-100">
              <AlertTriangle className="h-4 w-4 shrink-0 text-rose-300" aria-hidden="true" />
              <p className="min-w-0 flex-1 basis-48">{t('studio.edit.invalidBar', { count: errors })}</p>
              <Button onClick={onErrors}>{t('studio.source.show')}</Button>
            </div>
          )}
          {!stored && <p className="text-xs text-amber-200">{t('editor.notStored')}</p>}
        </BarNotices>
        <div className={BAR_ROW_CLASS}>
          <FilePenLine className="h-4 w-4 shrink-0 text-sky-300 max-sm:hidden short:hidden" aria-hidden="true" />
          <div className={BAR_STATE_CLASS}>
            <p role="status" className="font-bold text-slate-100">
              {!dirty ? t('editor.noEdits') : changes ? <ReviewLink onClick={() => onReviewing(true)}>{t('editor.edits', { count })}</ReviewLink> : t('editor.edits', { count })}
            </p>
            {stored && <p className={BAR_HINT_CLASS}>{last ? t('studio.edit.last', { label: last.label }) : t('editor.keptHere')}</p>}
          </div>
          {last && <BarButton icon={Undo2} label={t('studio.edit.undo')} title={`${t('studio.edit.undo')} – ${last.label}`} onClick={onUndo} />}
          {next && <BarButton icon={Redo2} label={t('studio.edit.redo')} title={`${t('studio.edit.redo')} – ${next.label}`} onClick={onRedo} />}
          {last && <BarButton tone="danger" icon={Trash2} label={`${t('editor.reset')}…`} onClick={onReset} />}
          <BarButton tone="info" icon={Download} label={t('editor.download')} onClick={onDownload} />
          {/* The local studio has no accounts or projects. */}
          {human.backendAvailable && (
            <BarButton tone="primary" icon={Save} label={`${t('editor.save')}…`} shortLabel={`${t('common.save')}…`} aria-label={`${t('editor.save')}…`} onClick={onSave} />
          )}
        </div>
      </section>
      {/* Outside the bar, whose blur would confine the dialog to it. */}
      {reviewing && dirty && changes && <ChangesDialog changes={changes} omitted={pending?.labels()} errors={errors} onClose={() => onReviewing(false)} />}
    </>
  );
}
