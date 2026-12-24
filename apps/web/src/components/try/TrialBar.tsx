import React from 'react';
import { AlertTriangle, Download, FilePenLine, RotateCcw, Save, Undo2 } from 'lucide-react';
import { useI18n } from '../../i18n';
import { useApp } from '../../lib/context';
import type { ProjectDraft } from '../../lib/projectDraft';
import { DraftNotice, type DraftNoticeState } from '../preview/edit/DraftNotice';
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
  onReset: () => void;
  onDownload: () => void;
  onSave: () => void;
}

const ignore = () => undefined;

/** What has been changed without an account, and the two ways to keep it. */
export function TrialBar({ draft, dirty, stored, errors = 0, onErrors, notice = null, onDismissNotice = ignore, onUndo, onReset, onDownload, onSave }: TrialBarProps): React.JSX.Element {
  const { t } = useI18n();
  const { human } = useApp();
  const last = draft.steps.at(-1);
  return (
    <section
      aria-label={t('try.bar')}
      className={`sticky bottom-20 z-30 lg:bottom-3 space-y-2.5 rounded-2xl border p-3 shadow-xl shadow-black/50 backdrop-blur-md sm:px-4 ${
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
        <FilePenLine className="h-4 w-4 shrink-0 text-sky-300" aria-hidden="true" />
        <div className="min-w-0 flex-1 basis-48 text-xs">
          <p role="status" className="font-bold text-slate-100">
            {dirty ? t('try.edits', { count: draft.steps.length }) : t('try.noEdits')}
          </p>
          {stored ? (
            <p className="truncate text-slate-400">{last ? t('studio.edit.last', { label: last.label }) : t('try.keptHere')}</p>
          ) : (
            <p className="text-amber-200">{t('try.notStored')}</p>
          )}
        </div>
        <Button icon={Undo2} disabled={!last} title={last?.label} onClick={onUndo}>
          {t('studio.edit.undo')}
        </Button>
        <Button icon={RotateCcw} disabled={!last} onClick={onReset}>
          {t('try.reset')}
        </Button>
        <Button tone="info" icon={Download} onClick={onDownload}>
          {t('try.download')}
        </Button>
        {/* The local studio has no accounts or projects. */}
        {human.backendAvailable && (
          <Button tone="primary" icon={Save} onClick={onSave}>
            {t('try.save')}
          </Button>
        )}
      </div>
    </section>
  );
}
