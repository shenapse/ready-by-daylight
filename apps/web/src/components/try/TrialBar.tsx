import React, { useState } from 'react';
import { AlertTriangle, Download, FilePenLine, Redo2, Save, Trash2, Undo2 } from 'lucide-react';
import { useI18n } from '../../i18n';
import { useApp } from '../../lib/context';
import type { DraftChange } from '../../lib/draftChanges';
import type { ProjectDraft } from '../../lib/projectDraft';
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
  onReset: () => void;
  onDownload: () => void;
  onSave: () => void;
}

const ignore = () => undefined;

/** What has been changed without an account, and the two ways to keep it. */
export function TrialBar({ draft, dirty, stored, errors = 0, onErrors, notice = null, onDismissNotice = ignore, onUndo, onRedo = ignore, changes, pending, onReset, onDownload, onSave }: TrialBarProps): React.JSX.Element {
  const { t } = useI18n();
  const { human } = useApp();
  const [reviewing, setReviewing] = useState(false);
  const last = draft.steps.at(-1);
  const next = draft.undone.at(-1);
  // With errors, the changes on display are those of an earlier state.
  const count = (errors === 0 && changes?.length) || draft.steps.length;
  return (
    <>
      <section
        aria-label={t('try.bar')}
        className={`sticky bottom-20 z-30 lg:bottom-3 space-y-2.5 rounded-2xl border p-2 shadow-xl shadow-black/50 backdrop-blur-md sm:px-4 ${
          stored ? 'border-sky-500/40 bg-[#111a2b]/95' : 'border-amber-500/60 bg-[#1b1a1e]/95'
        }`}
      >
        <DraftNotice notice={notice} onUndo={onUndo} onDismiss={onDismissNotice} />
        {errors > 0 && (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-rose-100">
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-300" aria-hidden="true" />
            <p className="min-w-0 flex-1 basis-48">{t('studio.edit.invalidBar', { count: errors })}</p>
            <Button onClick={onErrors}>{t('studio.source.show')}</Button>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <FilePenLine className="hidden h-4 w-4 shrink-0 text-sky-300 sm:block" aria-hidden="true" />
          <div className="min-w-0 flex-1 basis-24 text-xs sm:basis-48">
            <p role="status" className="font-bold text-slate-100">
              {!dirty ? t('try.noEdits') : changes ? <ReviewLink onClick={() => setReviewing(true)}>{t('try.edits', { count })}</ReviewLink> : t('try.edits', { count })}
            </p>
            {stored ? (
              <p className="hidden truncate text-slate-400 sm:block">{last ? t('studio.edit.last', { label: last.label }) : t('try.keptHere')}</p>
            ) : (
              <p className="text-amber-200">{t('try.notStored')}</p>
            )}
          </div>
          {last && (
            <Button icon={Undo2} title={last.label} onClick={onUndo}>
              <span className="sr-only sm:not-sr-only">{t('studio.edit.undo')}</span>
            </Button>
          )}
          {next && (
            <Button icon={Redo2} title={next.label} onClick={onRedo}>
              <span className="sr-only sm:not-sr-only">{t('studio.edit.redo')}</span>
            </Button>
          )}
          {last && (
            <Button tone="danger" icon={Trash2} title={t('try.reset')} onClick={onReset}>
              <span className="sr-only sm:not-sr-only">{t('try.reset')}…</span>
            </Button>
          )}
          <Button tone="info" icon={Download} title={t('try.download')} onClick={onDownload}>
            <span className="sr-only sm:not-sr-only">{t('try.download')}</span>
          </Button>
          {/* The local studio has no accounts or projects. */}
          {human.backendAvailable && (
            <Button tone="primary" icon={Save} aria-label={`${t('try.save')}…`} onClick={onSave}>
              <span className="sm:hidden">{t('common.save')}…</span>
              <span className="hidden sm:inline">{t('try.save')}…</span>
            </Button>
          )}
        </div>
      </section>
      {/* Outside the bar, whose blur would confine the dialog to it. */}
      {reviewing && dirty && changes && <ChangesDialog changes={changes} omitted={pending?.labels()} errors={errors} onClose={() => setReviewing(false)} />}
    </>
  );
}
