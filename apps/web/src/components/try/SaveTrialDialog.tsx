import React, { useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Download, Save, X } from 'lucide-react';
import { useI18n } from '../../i18n';
import { createProject } from '../../lib/api';
import { useApp } from '../../lib/context';
import { type Trial, trialProjectFiles } from '../../lib/trial';
import { useAction } from '../../lib/useAction';
import { useDialog } from '../../lib/useDialog';
import { EligibilityReasons } from '../DiscordEligibilityPanel';
import { LoginPrompt } from '../LoginPrompt';
import { Button, inputClass, Loading, Notice } from '../ui';

/** Turns the draft into a personal project. This is where the login comes in, and never earlier. */
export function SaveTrialDialog({
  trial,
  name: shownName,
  onClose: onClosed,
  onDownload,
  onCreated,
}: {
  trial: Trial;
  name: string;
  onClose: () => void;
  onDownload: () => void;
  /** The project exists: the copy in the browser is no longer needed. */
  onCreated: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const { auth } = useApp();
  const navigate = useNavigate();
  const { busy, run } = useAction();
  const [name, setName] = useState(shownName.slice(0, 100));
  const panel = useRef<HTMLDivElement>(null);
  // The new project opens by itself, which nobody expects after closing the dialog.
  const onClose = () => {
    if (busy === null) onClosed();
  };
  useDialog(panel, true, onClose);
  const unmet = auth.eligibility && !auth.eligibility.personalProject.eligible ? auth.eligibility.personalProject : null;

  const create = () =>
    run('create', async () => {
      const own = name.trim();
      const project = await createProject({ name: own, files: trialProjectFiles(trial, own, shownName) });
      onCreated();
      // In the place of the editor with this dialog, which Back would open again without the draft.
      if (project.good) await navigate({ to: '/workspace/$projectId/preview', params: { projectId: project.id }, search: { edit: 1 }, replace: true });
      else await navigate({ to: '/workspace/$projectId', params: { projectId: project.id }, replace: true });
    });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs" onClick={onClose}>
      <div
        ref={panel}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="save-trial-title"
        className="max-h-full w-full max-w-lg space-y-4 overflow-y-auto rounded-2xl border border-slate-800 bg-[#111623] p-5 shadow-2xl focus:outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-2">
          <h2 id="save-trial-title" className="text-base font-bold text-slate-100">
            {t('editor.save')}
          </h2>
          <button type="button" onClick={onClose} aria-label={t('common.close')} className="rounded-lg p-1 text-slate-400 hover:text-white">
            <X className="h-4 w-4" />
          </button>
        </div>
        {auth.loading ? (
          <Loading label={t('common.loading')} />
        ) : !auth.authenticated ? (
          <LoginPrompt message={t('editor.loginNote')} />
        ) : unmet ? (
          <Notice tone="warning" title={t('workspace.notEligible')}>
            <EligibilityReasons eligibility={unmet} />
          </Notice>
        ) : (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              void create();
            }}
          >
            <p className="text-sm text-slate-300">{t('editor.createNote')}</p>
            <label className="block text-xs font-semibold text-slate-400">
              {t('workspace.name')}
              <input required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} className={`mt-1 ${inputClass}`} />
            </label>
            <Button type="submit" tone="primary" icon={Save} busy={busy === 'create'} disabled={!name.trim()}>
              {t('workspace.create')}
            </Button>
          </form>
        )}
        <div className="space-y-2 border-t border-slate-800 pt-4 text-xs text-slate-400">
          <p>{t('editor.downloadNote')}</p>
          <Button icon={Download} onClick={onDownload}>
            {t('editor.download')}
          </Button>
        </div>
      </div>
    </div>
  );
}
