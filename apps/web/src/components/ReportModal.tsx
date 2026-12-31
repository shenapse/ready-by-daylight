import React, { useRef, useState } from 'react';
import { Flag, Loader2, X } from 'lucide-react';
import { useI18n } from '../i18n';
import { ApiClientError, submitAbuseReport } from '../lib/api';
import { useApp } from '../lib/context';
import { useErrorMessage } from '../lib/eligibility';
import type { AbuseReportReasonCategory } from '../lib/types';
import { useDialog } from '../lib/useDialog';
import { useConfirmedClose } from '../lib/useUnsavedInput';
import { HumanGate } from './HumanGate';

export interface ReportModalProps {
  targetType: 'ephemeral_ruleset' | 'ruleset' | 'build_gallery';
  targetId: string;
  targetLabel: string;
  onClose: () => void;
  onSubmitted: () => void;
}

const REASON_CATEGORIES: AbuseReportReasonCategory[] = [
  'spam',
  'impersonation',
  'inappropriate',
  'other',
];

export function ReportModal({
  targetType,
  targetId,
  targetLabel,
  onClose: onClosed,
  onSubmitted,
}: ReportModalProps): React.JSX.Element {
  const { t } = useI18n();
  const errorMessage = useErrorMessage();
  const { human, markHumanRequired } = useApp();
  // Logged-in visitors count as verified.
  const needsHumanCheck = !human.verified && human.backendAvailable;
  const [reasonCategory, setReasonCategory] = useState<AbuseReportReasonCategory>('spam');
  const [details, setDetails] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const onClose = useConfirmedClose(details.trim() !== '', onClosed);
  useDialog(panelRef, true, onClose);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (needsHumanCheck) return;
    setSubmitting(true);
    setError(null);
    try {
      await submitAbuseReport({
        targetType,
        targetId,
        reasonCategory,
        details: details.trim(),
      });
      onSubmitted();
      onClosed();
    } catch (err) {
      // The check has expired since it was passed: ask for it again, keeping what was written.
      if (err instanceof ApiClientError && err.code === 'human_verification_required') {
        markHumanRequired();
      }
      setError(errorMessage(err, t('report.submitFailed')));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="report-modal-title"
        className="max-h-full w-full max-w-md overflow-y-auto rounded-2xl border border-slate-800 bg-[#111623] p-5 shadow-2xl focus:outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2">
          <h2 id="report-modal-title" className="flex items-center gap-2 text-base font-bold text-slate-100">
            <Flag className="h-4 w-4 text-amber-400" />
            <span>{t('report.title')}</span>
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="rounded-lg p-1 text-slate-400 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mt-1 text-xs text-slate-400">
          {t('report.targetLabel', { target: targetLabel })}
        </p>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-3">
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-300">
              {t('report.reasonLabel')}
            </label>
            <select
              value={reasonCategory}
              onChange={(e) => setReasonCategory(e.target.value as AbuseReportReasonCategory)}
              className="w-full rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
            >
              {REASON_CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {t(`report.reason.${cat}`)}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-300">
              {t('report.detailsLabel')}
            </label>
            <textarea
              rows={3}
              maxLength={2000}
              value={details}
              onChange={(e) => setDetails(e.target.value)}
              placeholder={t('report.detailsPlaceholder')}
              className="w-full rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-xs text-slate-100 placeholder-slate-400 focus:border-sky-500 focus:outline-none"
            />
          </div>

          {needsHumanCheck && <HumanGate compact onVerified={() => setError(null)} />}

          {error && (
            <p role="alert" className="rounded-lg border border-rose-500/40 bg-rose-950/35 px-3 py-2 text-xs text-rose-200">
              {error}
            </p>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-slate-700 bg-slate-800/80 px-3.5 py-2 text-xs font-semibold text-slate-200 hover:border-slate-500"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              disabled={submitting || needsHumanCheck}
              className="inline-flex items-center gap-1.5 rounded-xl bg-sky-700 px-4 py-2 text-xs font-bold text-white hover:bg-sky-600 disabled:opacity-50"
            >
              {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Flag className="h-3.5 w-3.5" />}
              <span>{t('report.submit')}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
