import React, { useCallback, useEffect, useState } from 'react';
import { Link } from '@tanstack/react-router';
import {
  CheckCircle2,
  ClipboardList,
  ExternalLink,
  Loader2,
  RefreshCw,
  ScrollText,
  ShieldAlert,
  ShieldCheck,
  Users,
  XCircle,
} from 'lucide-react';
import { useI18n } from '../i18n';
import {
  getAdminAuditLogs,
  getAdminOrgRequests,
  getAdminUsers,
  reviewAdminOrgRequest,
  updateAdminUserRole,
} from '../lib/api';
import { useApp } from '../lib/context';
import type {
  AdminAuditLogItem,
  AdminOrgRequestItem,
  AuthUser,
  OrgRequestStatus,
  PlatformRole,
} from '../lib/types';

type AdminTab = 'requests' | 'users' | 'audit';

export function AdminPage(): React.JSX.Element {
  const { t } = useI18n();
  const { auth, showToast } = useApp();

  const role = auth.user?.platformRole;
  const isAuthorized = role === 'admin' || role === 'reviewer';
  const isAdmin = role === 'admin';

  const [activeTab, setActiveTab] = useState<AdminTab>('requests');
  const [statusFilter, setStatusFilter] = useState<'all' | OrgRequestStatus>('pending');
  const [requests, setRequests] = useState<AdminOrgRequestItem[]>([]);
  const [users, setUsers] = useState<AuthUser[]>([]);
  const [auditLogs, setAuditLogs] = useState<AdminAuditLogItem[]>([]);
  const [loading, setLoading] = useState(false);

  const [feedbackById, setFeedbackById] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadRequests = useCallback(async () => {
    if (!isAuthorized) return;
    setLoading(true);
    try {
      const list = await getAdminOrgRequests(statusFilter === 'all' ? undefined : statusFilter);
      setRequests(list);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to load requests.', 'error');
    } finally {
      setLoading(false);
    }
  }, [isAuthorized, statusFilter, showToast]);

  const loadUsers = useCallback(async () => {
    if (!isAdmin) return;
    setLoading(true);
    try {
      setUsers(await getAdminUsers());
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to load users.', 'error');
    } finally {
      setLoading(false);
    }
  }, [isAdmin, showToast]);

  const loadAuditLogs = useCallback(async () => {
    if (!isAuthorized) return;
    setLoading(true);
    try {
      setAuditLogs(await getAdminAuditLogs(150));
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to load audit logs.', 'error');
    } finally {
      setLoading(false);
    }
  }, [isAuthorized, showToast]);

  useEffect(() => {
    if (!isAuthorized) return;
    if (activeTab === 'requests') void loadRequests();
    else if (activeTab === 'users' && isAdmin) void loadUsers();
    else if (activeTab === 'audit') void loadAuditLogs();
  }, [activeTab, isAuthorized, isAdmin, loadRequests, loadUsers, loadAuditLogs]);

  const handleReview = async (id: string, decision: 'approve' | 'reject') => {
    const feedback = (feedbackById[id] ?? '').trim();
    if (decision === 'reject' && !feedback) {
      showToast('Please provide feedback explaining why the request is rejected.', 'error');
      return;
    }
    setBusyId(id);
    try {
      await reviewAdminOrgRequest(id, decision, feedback);
      showToast(`Request ${decision}d.`, 'success');
      await loadRequests();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Review failed.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleRoleChange = async (userId: string, nextRole: PlatformRole) => {
    setBusyId(userId);
    try {
      const res = await updateAdminUserRole(userId, nextRole);
      setUsers((prev) => prev.map((u) => (u.id === userId ? res.user : u)));
      showToast(`Updated role to ${nextRole}.`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Role update failed.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  if (auth.loading) {
    return (
      <div className="flex items-center justify-center py-20 text-slate-400">
        <Loader2 className="mr-2 h-5 w-5 animate-spin" />
        <span>{t('common.loading')}</span>
      </div>
    );
  }

  if (!isAuthorized) {
    return (
      <div className="mx-auto max-w-xl rounded-2xl border border-rose-500/35 bg-[#111623] p-6 text-center">
        <ShieldAlert className="mx-auto mb-3 h-10 w-10 text-rose-400" />
        <h1 className="text-lg font-bold text-slate-100">{t('admin.title')}</h1>
        <p className="mt-2 text-sm text-slate-400">{t('admin.accessDenied')}</p>
        <Link
          to="/organizer"
          className="mt-4 inline-flex items-center gap-2 rounded-xl bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-500"
        >
          {t('nav.organizer')}
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Header */}
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-[#111623] p-5">
        <div className="flex items-center gap-2.5">
          <ShieldCheck className="h-5 w-5 text-amber-400" />
          <div>
            <h1 className="text-lg font-bold text-slate-100 sm:text-xl">{t('admin.title')}</h1>
            <p className="text-xs text-slate-400">
              Signed in as <span className="font-semibold text-slate-200">{auth.user?.username}</span> ({role})
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            if (activeTab === 'requests') void loadRequests();
            else if (activeTab === 'users') void loadUsers();
            else void loadAuditLogs();
          }}
          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800/80 px-3 py-2 text-xs text-slate-200 hover:border-slate-500"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          <span>{t('common.refresh')}</span>
        </button>
      </section>

      {/* Tabs */}
      <div className="flex gap-1.5 overflow-x-auto pb-1">
        <button
          type="button"
          onClick={() => setActiveTab('requests')}
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-4 py-2 text-xs font-semibold sm:text-sm ${
            activeTab === 'requests'
              ? 'border-amber-500 bg-amber-500 text-slate-950'
              : 'border-slate-800 bg-[#111623] text-slate-300'
          }`}
        >
          <ClipboardList className="h-4 w-4" />
          {t('admin.requests.heading')}
        </button>

        {isAdmin && (
          <button
            type="button"
            onClick={() => setActiveTab('users')}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-4 py-2 text-xs font-semibold sm:text-sm ${
              activeTab === 'users'
                ? 'border-amber-500 bg-amber-500 text-slate-950'
                : 'border-slate-800 bg-[#111623] text-slate-300'
            }`}
          >
            <Users className="h-4 w-4" />
            {t('admin.users.heading')}
          </button>
        )}

        <button
          type="button"
          onClick={() => setActiveTab('audit')}
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-4 py-2 text-xs font-semibold sm:text-sm ${
            activeTab === 'audit'
              ? 'border-amber-500 bg-amber-500 text-slate-950'
              : 'border-slate-800 bg-[#111623] text-slate-300'
          }`}
        >
          <ScrollText className="h-4 w-4" />
          {t('admin.audit.heading')}
        </button>
      </div>

      {/* REQUESTS QUEUE */}
      {activeTab === 'requests' && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-1.5">
            {(['pending', 'approved', 'rejected', 'all'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`rounded-lg border px-3 py-1.5 text-xs font-semibold capitalize ${
                  statusFilter === st
                    ? 'border-rose-500 bg-rose-600 text-white'
                    : 'border-slate-800 bg-[#111623] text-slate-300'
                }`}
              >
                {st}
              </button>
            ))}
          </div>

          {loading ? (
            <div className="flex items-center justify-center py-12 text-slate-400">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              {t('common.loading')}
            </div>
          ) : requests.length === 0 ? (
            <div className="rounded-2xl border border-slate-800 bg-[#111623] p-6 text-center text-sm text-slate-400">
              No organization registration requests in this view.
            </div>
          ) : (
            <div className="space-y-3">
              {requests.map((req) => (
                <div
                  key={req.id}
                  className="rounded-2xl border border-slate-800 bg-[#111623] p-4 sm:p-5"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-base font-bold text-slate-100">{req.proposedName}</h3>
                        <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-xs text-sky-300">
                          /{req.proposedSlug}
                        </span>
                        <span
                          className={`rounded px-2 py-0.5 text-[11px] font-bold uppercase ${
                            req.status === 'approved'
                              ? 'bg-emerald-950/70 text-emerald-300'
                              : req.status === 'rejected'
                                ? 'bg-rose-950/70 text-rose-300'
                                : 'bg-amber-950/70 text-amber-300'
                          }`}
                        >
                          {req.status}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-slate-400">
                        Applicant:{' '}
                        <span className="text-slate-200">
                          {req.applicant.displayName || req.applicant.username} (@
                          {req.applicant.username})
                        </span>{' '}
                        • {new Date(req.createdAt).toLocaleString()}
                      </p>
                    </div>
                    {req.contactUrl && (
                      <a
                        href={req.contactUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-xs text-sky-300 hover:border-sky-500"
                      >
                        <span>Contact Link</span>
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>

                  {req.description && (
                    <p className="mt-3 text-sm text-slate-300">{req.description}</p>
                  )}
                  {req.applicantNotes && (
                    <div className="mt-2 rounded-xl border border-slate-800 bg-[#0b0f19] p-3 text-xs text-slate-300">
                      <span className="font-semibold text-slate-400">Applicant Notes: </span>
                      {req.applicantNotes}
                    </div>
                  )}

                  {req.status === 'pending' ? (
                    <div className="mt-4 flex flex-col gap-2 sm:flex-row">
                      <input
                        type="text"
                        value={feedbackById[req.id] ?? ''}
                        onChange={(e) =>
                          setFeedbackById((prev) => ({ ...prev, [req.id]: e.target.value }))
                        }
                        placeholder={t('admin.requests.feedbackPlaceholder')}
                        className="flex-1 rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:border-amber-500 focus:outline-none"
                      />
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={busyId === req.id}
                          onClick={() => void handleReview(req.id, 'approve')}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          {t('admin.requests.approve')}
                        </button>
                        <button
                          type="button"
                          disabled={busyId === req.id}
                          onClick={() => void handleReview(req.id, 'reject')}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-rose-500 disabled:opacity-50"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          {t('admin.requests.reject')}
                        </button>
                      </div>
                    </div>
                  ) : (
                    req.reviewFeedback && (
                      <div className="mt-3 rounded-xl border border-slate-800 bg-[#0b0f19] p-2.5 text-xs text-slate-400">
                        Reviewed by <span className="text-slate-200">{req.reviewerUsername ?? 'staff'}</span>:{' '}
                        {req.reviewFeedback}
                      </div>
                    )
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* PLATFORM USERS */}
      {activeTab === 'users' && isAdmin && (
        <div className="overflow-x-auto rounded-2xl border border-slate-800 bg-[#111623]">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 bg-[#0b0f19] text-[11px] uppercase tracking-wider text-slate-400">
              <tr>
                <th className="px-4 py-3">User</th>
                <th className="px-4 py-3">Discord ID</th>
                <th className="px-4 py-3">Platform Role</th>
                <th className="px-4 py-3">Joined</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {users.map((u) => (
                <tr key={u.id} className="hover:bg-slate-900/40">
                  <td className="px-4 py-3">
                    <div className="font-semibold text-slate-100">{u.displayName || u.username}</div>
                    <div className="text-[11px] text-slate-400">@{u.username}</div>
                  </td>
                  <td className="px-4 py-3 font-mono text-slate-400">{u.discordId}</td>
                  <td className="px-4 py-3">
                    <select
                      disabled={busyId === u.id}
                      value={u.platformRole}
                      onChange={(e) => void handleRoleChange(u.id, e.target.value as PlatformRole)}
                      className="rounded-lg border border-slate-700 bg-[#0b0f19] px-2.5 py-1 text-xs text-slate-100 focus:border-amber-500 focus:outline-none"
                    >
                      <option value="user">user</option>
                      <option value="reviewer">reviewer</option>
                      <option value="admin">admin</option>
                    </select>
                  </td>
                  <td className="px-4 py-3 text-slate-400">
                    {new Date(u.createdAt).toLocaleDateString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* AUDIT LOGS */}
      {activeTab === 'audit' && (
        <div className="overflow-x-auto rounded-2xl border border-slate-800 bg-[#111623]">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 bg-[#0b0f19] text-[11px] uppercase tracking-wider text-slate-400">
              <tr>
                <th className="px-4 py-3">Time</th>
                <th className="px-4 py-3">Actor</th>
                <th className="px-4 py-3">Action</th>
                <th className="px-4 py-3">Target</th>
                <th className="px-4 py-3">Metadata</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {auditLogs.map((log) => (
                <tr key={log.id} className="hover:bg-slate-900/40">
                  <td className="whitespace-nowrap px-4 py-2.5 text-slate-400">
                    {new Date(log.createdAt).toLocaleString()}
                  </td>
                  <td className="px-4 py-2.5 font-medium text-slate-200">
                    {log.actorUsername ?? log.actorUserId ?? 'system'}
                  </td>
                  <td className="px-4 py-2.5 font-mono text-amber-300">{log.action}</td>
                  <td className="px-4 py-2.5 font-mono text-slate-300">
                    {log.targetType}:{log.targetId.slice(0, 12)}
                  </td>
                  <td className="max-w-md truncate px-4 py-2.5 font-mono text-[11px] text-slate-400">
                    {JSON.stringify(log.metadata)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
