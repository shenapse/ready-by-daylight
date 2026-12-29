import React, { useCallback, useEffect, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { CheckCircle2, ExternalLink, Flag, Loader2, XCircle } from 'lucide-react';
import { useI18n } from '../i18n';
import { getAdminReports, moderateAdminGallery, updateAdminReport } from '../lib/api';
import { useApp } from '../lib/context';
import { useErrorMessage } from '../lib/eligibility';
import type { AbuseReportStatus, AdminAbuseReportItem } from '../lib/types';
import { Button, SELECTED_TAB } from './ui';

export function AdminReportsPanel({ isAdmin }: { isAdmin: boolean }): React.JSX.Element {
  const { t } = useI18n();
  const { showToast } = useApp();
  const errorMessage = useErrorMessage();

  const [statusFilter, setStatusFilter] = useState<'all' | AbuseReportStatus>('open');
  const [reports, setReports] = useState<AdminAbuseReportItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [noteById, setNoteById] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setReports(await getAdminReports(statusFilter === 'all' ? undefined : statusFilter));
    } catch (err) {
      showToast(errorMessage(err, t('common.loadFailed')), 'error');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, showToast, errorMessage, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleUpdateStatus = async (reportId: string, nextStatus: AbuseReportStatus) => {
    setBusyId(reportId);
    try {
      await updateAdminReport(reportId, nextStatus, (noteById[reportId] ?? '').trim());
      showToast(t('admin.reports.updated'), 'success');
      await load();
    } catch (err) {
      showToast(errorMessage(err, t('common.actionFailed')), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const moderateGallery = async (report: AdminAbuseReportItem, status: 'active' | 'hidden') => {
    setBusyId(report.id);
    try {
      await moderateAdminGallery(report.targetId, status, (noteById[report.id] ?? '').trim());
      showToast(t(status === 'hidden' ? 'admin.reports.galleryHidden' : 'admin.reports.galleryRestored'), 'success');
      await load();
    } catch (err) {
      showToast(errorMessage(err, t('common.actionFailed')), 'error');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-1.5">
        {(['open', 'resolved', 'dismissed', 'all'] as const).map((st) => (
          <button
            key={st}
            type="button"
            onClick={() => setStatusFilter(st)}
            className={`rounded-lg border px-3 py-1.5 text-xs font-semibold ${
              statusFilter === st
                ? SELECTED_TAB
                : 'border-slate-800 bg-[#111623] text-slate-300'
            }`}
          >
            {st === 'all' ? t('common.all') : t(`admin.reports.status.${st}`)}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-12 text-slate-400">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          {t('common.loading')}
        </div>
      ) : reports.length === 0 ? (
        <div className="rounded-2xl border border-slate-800 bg-[#111623] p-6 text-center text-sm text-slate-400">
          {t('admin.reports.empty')}
        </div>
      ) : (
        <div className="space-y-3">
          {reports.map((rep) => (
            <div
              key={rep.id}
              className="space-y-3 rounded-2xl border border-slate-800 bg-[#111623] p-4 sm:p-5"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Flag className="h-4 w-4 text-amber-400" />
                    <span className="rounded bg-amber-950/60 px-2 py-0.5 text-xs font-bold uppercase text-amber-200">
                      {t(`report.reason.${rep.reasonCategory}`)}
                    </span>
                    <span className="font-mono text-xs text-sky-300">{rep.targetLabel}</span>
                    <span className="rounded bg-slate-800 px-2 py-0.5 text-xs font-semibold uppercase text-slate-300">
                      {t(`admin.reports.target.${rep.targetType}`)}
                    </span>
                    <span
                      className={`rounded px-2 py-0.5 text-xs font-bold uppercase ${
                        rep.status === 'resolved'
                          ? 'bg-emerald-950/70 text-emerald-300'
                          : rep.status === 'dismissed'
                            ? 'bg-slate-800 text-slate-400'
                            : 'bg-amber-950/70 text-amber-300'
                      }`}
                    >
                      {t(`admin.reports.status.${rep.status}`)}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-400">
                    {new Date(rep.createdAt).toLocaleString()}
                    {rep.reporterUsername ? ` · @${rep.reporterUsername}` : ` · ${t('admin.reports.anonymous')}`}
                  </p>
                </div>

                {rep.targetType === 'ruleset' && /^[^/]+\/[^/]+$/.test(rep.targetLabel) && (
                  <Link
                    to="/rules/$orgSlug/$rulesetSlug"
                    params={{ orgSlug: rep.targetLabel.split('/')[0]!, rulesetSlug: rep.targetLabel.split('/')[1]! }}
                    search={{}}
                    target="_blank"
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-xs text-sky-300 hover:border-sky-500"
                  >
                    <span>{t('events.manager.open')}</span>
                    <ExternalLink className="h-3 w-3" />
                  </Link>
                )}
                {rep.gallery?.moderationStatus === 'active' && (
                  <Link
                    to="/gallery/$galleryId"
                    params={{ galleryId: rep.targetId }}
                    search={{}}
                    target="_blank"
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-xs text-sky-300 hover:border-sky-500"
                  >
                    <span>{t('events.manager.open')}</span>
                    <ExternalLink className="h-3 w-3" />
                  </Link>
                )}
                {rep.targetType === 'ephemeral_ruleset' && (
                  <Link
                    to="/e/$eventId"
                    params={{ eventId: rep.targetId }}
                    target="_blank"
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-xs text-sky-300 hover:border-sky-500"
                  >
                    <span>{t('events.manager.open')}</span>
                    <ExternalLink className="h-3 w-3" />
                  </Link>
                )}
              </div>

              {rep.targetType === 'build_gallery' && (
                <p className="wrap-anywhere text-xs text-slate-300">
                  {rep.gallery
                    ? t('admin.reports.galleryOwner', {
                        owner: rep.gallery.owner.kind === 'user' ? `${rep.gallery.owner.name} (${rep.gallery.owner.id})` : rep.gallery.owner.slug,
                        status: t(`admin.reports.galleryStatus.${rep.gallery.moderationStatus}`),
                      })
                    : t('admin.reports.galleryGone')}
                </p>
              )}

              {rep.details && (
                <p className="rounded-xl border border-slate-800 bg-[#0b0f19] p-3 text-xs text-slate-200">
                  {rep.details}
                </p>
              )}

              {rep.resolutionNote && (
                <p className="text-xs text-slate-400">
                  {t('admin.reports.note', { name: rep.resolverUsername ?? t('admin.role.admin') })} {rep.resolutionNote}
                </p>
              )}

              {isAdmin && rep.gallery?.moderationStatus === 'hidden' && (
                <Button disabled={busyId === rep.id} onClick={() => void moderateGallery(rep, 'active')}>
                  {t('admin.reports.galleryRestore')}
                </Button>
              )}

              {isAdmin && rep.status === 'open' && (
                <div className="flex flex-col gap-2 sm:flex-row">
                  <input
                    type="text"
                    value={noteById[rep.id] ?? ''}
                    onChange={(e) => setNoteById((prev) => ({ ...prev, [rep.id]: e.target.value }))}
                    placeholder={t('admin.reports.notePlaceholder')}
                    className="flex-1 rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-xs text-slate-100 placeholder-slate-400 focus:border-sky-500 focus:outline-none"
                  />
                  <div className="flex flex-wrap gap-2">
                    {rep.gallery?.moderationStatus === 'active' && (
                      <Button
                        tone="danger"
                        disabled={busyId === rep.id || !noteById[rep.id]?.trim()}
                        title={t('admin.reports.galleryHideNote')}
                        onClick={() => void moderateGallery(rep, 'hidden')}
                      >
                        {t('admin.reports.galleryHide')}
                      </Button>
                    )}
                    <button
                      type="button"
                      disabled={busyId === rep.id}
                      onClick={() => void handleUpdateStatus(rep.id, 'resolved')}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      <span>{t('admin.reports.resolve')}</span>
                    </button>
                    <button
                      type="button"
                      disabled={busyId === rep.id}
                      onClick={() => void handleUpdateStatus(rep.id, 'dismissed')}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-bold text-slate-200 hover:border-slate-500 disabled:opacity-50"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      <span>{t('admin.reports.dismiss')}</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
