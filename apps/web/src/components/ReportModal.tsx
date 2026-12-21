import React, { useState } from 'react';
import { Flag, Loader2, X } from 'lucide-react';
import { useI18n } from '../i18n';
import { submitAbuseReport } from '../lib/api';
import type { AbuseReportReasonCategory } from '../lib/types';

export interface ReportModalProps {
  targetType: 'ephemeral_ruleset' | 'ruleset';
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
  onClose,
  onSubmitted,
}: ReportModalProps): React.JSX.Element {
  const { t } = useI18n();
  const [reasonCategory, setReasonCategory] = useState<AbuseReportReasonCategory>('spam');
  const [details, setDetails] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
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
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('report.submitFailed'));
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
        role="dialog"
        aria-modal="true"
        aria-labelledby="report-modal-title"
        className="w-full max-w-md rounded-2xl border border-slate-800 bg-[#111623] p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2">
          <h2 id="report-modal-title" className="flex items-center gap-2 text-base font-bold text-slate-100">
            <Flag className="h-4 w-4 text-rose-400" />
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
              className="w-full rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-xs text-slate-100 focus:border-rose-500 focus:outline-none"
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
              className="w-full rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:border-rose-500 focus:outline-none"
            />
          </div>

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
              disabled={submitting}
              className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-bold text-white hover:bg-rose-500 disabled:opacity-50"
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
