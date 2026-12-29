import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { resolveLocalizedText } from '@rbd/catalog';
import { Link } from '@tanstack/react-router';
import {
  Ban,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  ExternalLink,
  Eye,
  EyeOff,
  Flag,
  GitBranch,
  Loader2,
  RefreshCw,
  ScrollText,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Sparkles,
  Users,
  XCircle,
} from 'lucide-react';
import { AdminRepresentativeRechecks, AdminRequestProof } from '../components/AdminEligibilityReview';
import { AdminEventsPanel } from '../components/AdminEventsPanel';
import { AdminReportsPanel } from '../components/AdminReportsPanel';
import { useI18n } from '../i18n';
import { useErrorMessage } from '../lib/eligibility';
import { usePageParams } from '../lib/usePageParams';
import {
  getAdminAuditLogs,
  getAdminOrganizations,
  getAdminOrgRequests,
  getAdminRulesetVersions,
  getAdminUsers,
  moderateAdminRuleset,
  moderateAdminVersion,
  restoreAdminOrganization,
  restoreAdminUser,
  reviewAdminOrgRequest,
  pauseAdminOrgGithubSync,
  suspendAdminOrganization,
  suspendAdminUser,
  updateAdminUserRole,
} from '../lib/api';
import { useApp } from '../lib/context';
import type {
  AdminAuditLogItem,
  AdminModerationOrgItem,
  AdminOrgRequestItem,
  AuthUser,
  OrgRequestStatus,
  OrgVersionItem,
  PlatformRole,
  RulesetModerationStatus,
} from '../lib/types';
import { SELECTED_TAB } from '../components/ui';

const TABS = ['requests', 'reports', 'events', 'moderation', 'users', 'audit'] as const;
type AdminTab = (typeof TABS)[number];
const ADMIN_ONLY: readonly AdminTab[] = ['events', 'moderation', 'users'];

export function AdminPage(): React.JSX.Element {
  const { t } = useI18n();
  const { auth, gameLocale, showToast } = useApp();
  const errorMessage = useErrorMessage();

  // A suspended account keeps its role but not its powers.
  const role = auth.user?.suspendedAt ? undefined : auth.user?.platformRole;
  const isAuthorized = role === 'admin' || role === 'reviewer';
  const isAdmin = role === 'admin';

  const [params, setParams] = usePageParams();
  const activeTab = TABS.find((tab) => tab === params.tab && (isAdmin || !ADMIN_ONLY.includes(tab))) ?? 'requests';
  const setActiveTab = (tab: AdminTab) => setParams({ tab });
  const [statusFilter, setStatusFilter] = useState<'all' | OrgRequestStatus>('pending');
  const [requests, setRequests] = useState<AdminOrgRequestItem[]>([]);
  const [organizations, setOrganizations] = useState<AdminModerationOrgItem[]>([]);
  const [moderationQuery, setModerationQuery] = useState('');
  const [orgReasonById, setOrgReasonById] = useState<Record<string, string>>({});
  const [rulesetReasonById, setRulesetReasonById] = useState<Record<string, string>>({});
  const [versionReasonById, setVersionReasonById] = useState<Record<string, string>>({});
  const [expandedRulesetIds, setExpandedRulesetIds] = useState<Record<string, boolean>>({});
  const [versionsByRulesetId, setVersionsByRulesetId] = useState<Record<string, OrgVersionItem[]>>({});
  const [users, setUsers] = useState<AuthUser[]>([]);
  const [userReasonById, setUserReasonById] = useState<Record<string, string>>({});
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
      showToast(errorMessage(err, t('common.loadFailed')), 'error');
    } finally {
      setLoading(false);
    }
  }, [isAuthorized, statusFilter, showToast, errorMessage, t]);

  const loadUsers = useCallback(async () => {
    if (!isAdmin) return;
    setLoading(true);
    try {
      setUsers(await getAdminUsers());
    } catch (err) {
      showToast(errorMessage(err, t('common.loadFailed')), 'error');
    } finally {
      setLoading(false);
    }
  }, [isAdmin, showToast, errorMessage, t]);

  const loadAuditLogs = useCallback(async () => {
    if (!isAuthorized) return;
    setLoading(true);
    try {
      setAuditLogs(await getAdminAuditLogs(150));
    } catch (err) {
      showToast(errorMessage(err, t('common.loadFailed')), 'error');
    } finally {
      setLoading(false);
    }
  }, [isAuthorized, showToast, errorMessage, t]);

  const loadOrganizations = useCallback(async () => {
    if (!isAdmin) return;
    setLoading(true);
    try {
      setOrganizations(await getAdminOrganizations());
    } catch (err) {
      showToast(errorMessage(err, t('common.loadFailed')), 'error');
    } finally {
      setLoading(false);
    }
  }, [isAdmin, showToast, errorMessage, t]);

  const loadRulesetVersions = useCallback(
    async (rulesetId: string) => {
      try {
        const list = await getAdminRulesetVersions(rulesetId);
        setVersionsByRulesetId((prev) => ({ ...prev, [rulesetId]: list }));
      } catch (err) {
        showToast(errorMessage(err, t('common.loadFailed')), 'error');
      }
    },
    [showToast, errorMessage, t],
  );

  useEffect(() => {
    if (!isAuthorized) return;
    if (activeTab === 'requests') void loadRequests();
    else if (activeTab === 'moderation' && isAdmin) void loadOrganizations();
    else if (activeTab === 'users' && isAdmin) void loadUsers();
    else if (activeTab === 'audit') void loadAuditLogs();
  }, [activeTab, isAuthorized, isAdmin, loadRequests, loadOrganizations, loadUsers, loadAuditLogs]);

  const filteredOrganizations = useMemo(() => {
    const q = moderationQuery.trim().toLowerCase();
    if (!q) return organizations;
    return organizations.filter(
      (org) =>
        org.name.toLowerCase().includes(q) ||
        org.slug.toLowerCase().includes(q) ||
        org.owner.username.toLowerCase().includes(q) ||
        org.rulesets.some(
          (rs) =>
            rs.slug.toLowerCase().includes(q) ||
            resolveLocalizedText(rs.name, gameLocale).toLowerCase().includes(q),
        ),
    );
  }, [organizations, moderationQuery, gameLocale]);

  const handleSuspendOrg = async (orgId: string) => {
    const reason = (orgReasonById[orgId] ?? '').trim();
    if (!reason) {
      showToast(t('admin.moderation.reasonRequired'), 'error');
      return;
    }
    setBusyId(`org:${orgId}`);
    try {
      const res = await suspendAdminOrganization(orgId, reason);
      showToast(
        t('admin.moderation.orgSuspended', {
          links: res.pausedGithubLinks,
          invites: res.revokedInvites,
        }),
        'success',
      );
      setOrgReasonById((prev) => ({ ...prev, [orgId]: '' }));
      await loadOrganizations();
    } catch (err) {
      showToast(errorMessage(err, t('common.actionFailed')), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleRestoreOrg = async (orgId: string) => {
    const reason = (orgReasonById[orgId] ?? '').trim();
    setBusyId(`org:${orgId}`);
    try {
      await restoreAdminOrganization(orgId, reason);
      showToast(t('admin.moderation.orgRestored'), 'success');
      setOrgReasonById((prev) => ({ ...prev, [orgId]: '' }));
      await loadOrganizations();
    } catch (err) {
      showToast(errorMessage(err, t('common.actionFailed')), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handlePauseOrgGithub = async (orgId: string) => {
    const reason = (orgReasonById[orgId] ?? '').trim();
    setBusyId(`github:${orgId}`);
    try {
      const res = await pauseAdminOrgGithubSync(orgId, reason);
      showToast(t('admin.moderation.githubPaused', { count: res.pausedCount }), 'success');
      await loadOrganizations();
    } catch (err) {
      showToast(errorMessage(err, t('common.actionFailed')), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleModerateRuleset = async (rulesetId: string, status: RulesetModerationStatus) => {
    const reason = (rulesetReasonById[rulesetId] ?? '').trim();
    if (status !== 'active' && !reason) {
      showToast(t('admin.moderation.reasonRequired'), 'error');
      return;
    }
    setBusyId(`rs:${rulesetId}`);
    try {
      await moderateAdminRuleset(rulesetId, status, reason);
      showToast(t('admin.moderation.rulesetUpdated', { status }), 'success');
      setRulesetReasonById((prev) => ({ ...prev, [rulesetId]: '' }));
      await loadOrganizations();
    } catch (err) {
      showToast(errorMessage(err, t('common.actionFailed')), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleVersions = (rulesetId: string) => {
    setExpandedRulesetIds((prev) => {
      const next = !prev[rulesetId];
      if (next && !versionsByRulesetId[rulesetId]) {
        void loadRulesetVersions(rulesetId);
      }
      return { ...prev, [rulesetId]: next };
    });
  };

  const handleModerateVersion = async (rulesetId: string, versionId: string, hidden: boolean) => {
    const reason = (versionReasonById[versionId] ?? '').trim();
    if (hidden && !reason) {
      showToast(t('admin.moderation.reasonRequired'), 'error');
      return;
    }
    setBusyId(`ver:${versionId}`);
    try {
      await moderateAdminVersion(rulesetId, versionId, hidden, reason);
      showToast(
        hidden ? t('admin.moderation.versionHidden') : t('admin.moderation.versionRestored'),
        'success',
      );
      setVersionReasonById((prev) => ({ ...prev, [versionId]: '' }));
      await Promise.all([loadRulesetVersions(rulesetId), loadOrganizations()]);
    } catch (err) {
      showToast(errorMessage(err, t('common.actionFailed')), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleReview = async (id: string, decision: 'approve' | 'reject') => {
    const feedback = (feedbackById[id] ?? '').trim();
    if (decision === 'reject' && !feedback) {
      showToast(t('admin.requests.feedbackRequired'), 'error');
      return;
    }
    setBusyId(id);
    try {
      await reviewAdminOrgRequest(id, decision, feedback);
      showToast(t(`admin.requests.done.${decision}`), 'success');
      await loadRequests();
    } catch (err) {
      showToast(errorMessage(err, t('common.actionFailed')), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleRoleChange = async (userId: string, nextRole: PlatformRole) => {
    setBusyId(userId);
    try {
      const res = await updateAdminUserRole(userId, nextRole);
      setUsers((prev) => prev.map((u) => (u.id === userId ? res.user : u)));
      showToast(t('admin.users.roleUpdated', { role: t(`admin.role.${nextRole}`) }), 'success');
    } catch (err) {
      showToast(errorMessage(err, t('common.actionFailed')), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleSuspendUser = async (userId: string, deleteEvents: boolean) => {
    const reason = (userReasonById[userId] ?? '').trim();
    if (!reason) {
      showToast(t('admin.moderation.reasonRequired'), 'error');
      return;
    }
    setBusyId(`user:${userId}`);
    try {
      const res = await suspendAdminUser(userId, reason, deleteEvents);
      setUsers((prev) => prev.map((u) => (u.id === userId ? res.user : u)));
      setUserReasonById((prev) => ({ ...prev, [userId]: '' }));
      showToast(t('admin.users.suspended', { deleted: res.deletedEvents }), 'success');
    } catch (err) {
      showToast(errorMessage(err, t('common.actionFailed')), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleRestoreUser = async (userId: string) => {
    setBusyId(`user:${userId}`);
    try {
      const res = await restoreAdminUser(userId, (userReasonById[userId] ?? '').trim());
      setUsers((prev) => prev.map((u) => (u.id === userId ? res.user : u)));
      setUserReasonById((prev) => ({ ...prev, [userId]: '' }));
      showToast(t('admin.users.restored'), 'success');
    } catch (err) {
      showToast(errorMessage(err, t('common.actionFailed')), 'error');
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
          className="mt-4 inline-flex items-center gap-2 rounded-xl bg-sky-700 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-600"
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
              {t('oauth.signedInAs', { user: auth.user?.username ?? '—' })} ({t(`admin.role.${role}`)})
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            if (activeTab === 'requests') void loadRequests();
            else if (activeTab === 'moderation') void loadOrganizations();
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
              ? SELECTED_TAB
              : 'border-slate-800 bg-[#111623] text-slate-300'
          }`}
        >
          <ClipboardList className="h-4 w-4" />
          {t('admin.requests.heading')}
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('reports')}
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-4 py-2 text-xs font-semibold sm:text-sm ${
            activeTab === 'reports'
              ? SELECTED_TAB
              : 'border-slate-800 bg-[#111623] text-slate-300'
          }`}
        >
          <Flag className="h-4 w-4" />
          {t('admin.reports.heading')}
        </button>

        {isAdmin && (
          <button
            type="button"
            onClick={() => setActiveTab('events')}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-4 py-2 text-xs font-semibold sm:text-sm ${
              activeTab === 'events'
                ? SELECTED_TAB
                : 'border-slate-800 bg-[#111623] text-slate-300'
            }`}
          >
            <Sparkles className="h-4 w-4" />
            {t('admin.events.heading')}
          </button>
        )}

        {isAdmin && (
          <button
            type="button"
            onClick={() => setActiveTab('moderation')}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-4 py-2 text-xs font-semibold sm:text-sm ${
              activeTab === 'moderation'
                ? SELECTED_TAB
                : 'border-slate-800 bg-[#111623] text-slate-300'
            }`}
          >
            <ShieldOff className="h-4 w-4" />
            {t('admin.moderation.heading')}
          </button>
        )}

        {isAdmin && (
          <button
            type="button"
            onClick={() => setActiveTab('users')}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-4 py-2 text-xs font-semibold sm:text-sm ${
              activeTab === 'users'
                ? SELECTED_TAB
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
              ? SELECTED_TAB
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
          <AdminRepresentativeRechecks />
          <div className="flex flex-wrap gap-1.5">
            {(['pending', 'approved', 'rejected', 'all'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`rounded-lg border px-3 py-1.5 text-xs font-semibold capitalize ${
                  statusFilter === st
                    ? SELECTED_TAB
                    : 'border-slate-800 bg-[#111623] text-slate-300'
                }`}
              >
                {st === 'all' ? t('common.all') : t(`organizer.requests.status.${st}`)}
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
              {t('admin.requests.empty')}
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
                          className={`rounded px-2 py-0.5 text-xs font-bold uppercase ${
                            req.status === 'approved'
                              ? 'bg-emerald-950/70 text-emerald-300'
                              : req.status === 'rejected'
                                ? 'bg-rose-950/70 text-rose-300'
                                : 'bg-amber-950/70 text-amber-300'
                          }`}
                        >
                          {t(`organizer.requests.status.${req.status}`)}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-slate-400">
                        {t('admin.requests.applicant')}{' '}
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
                        <span>{t('admin.requests.contact')}</span>
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>

                  {req.description && (
                    <p className="mt-3 text-sm text-slate-300">{req.description}</p>
                  )}
                  {req.applicantNotes && (
                    <div className="mt-2 rounded-xl border border-slate-800 bg-[#0b0f19] p-3 text-xs text-slate-300">
                      <span className="font-semibold text-slate-400">{t('admin.requests.notes')} </span>
                      {req.applicantNotes}
                    </div>
                  )}

                  <AdminRequestProof request={req} />

                  {req.status === 'pending' ? (
                    <div className="mt-4 flex flex-col gap-2 sm:flex-row">
                      <input
                        type="text"
                        value={feedbackById[req.id] ?? ''}
                        onChange={(e) =>
                          setFeedbackById((prev) => ({ ...prev, [req.id]: e.target.value }))
                        }
                        placeholder={t('admin.requests.feedbackPlaceholder')}
                        className="flex-1 rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-xs text-slate-100 placeholder-slate-400 focus:border-sky-500 focus:outline-none"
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
                        {t('admin.requests.reviewedBy', { name: req.reviewerUsername ?? t('admin.role.reviewer') })}{' '}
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

      {/* MODERATION */}
      {activeTab === 'moderation' && isAdmin && (
        <div className="space-y-4">
          <input
            type="search"
            value={moderationQuery}
            onChange={(e) => setModerationQuery(e.target.value)}
            placeholder={t('admin.moderation.searchPlaceholder')}
            className="w-full rounded-xl border border-slate-700 bg-[#111623] px-3.5 py-2 text-xs text-slate-100 placeholder-slate-400 focus:border-sky-500 focus:outline-none sm:max-w-md"
          />

          {loading ? (
            <div className="flex items-center justify-center py-12 text-slate-400">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              {t('common.loading')}
            </div>
          ) : filteredOrganizations.length === 0 ? (
            <div className="rounded-2xl border border-slate-800 bg-[#111623] p-6 text-center text-sm text-slate-400">
              {t('admin.moderation.empty')}
            </div>
          ) : (
            <div className="space-y-4">
              {filteredOrganizations.map((org) => {
                const isSuspended = org.suspendedAt !== null;
                return (
                  <div
                    key={org.id}
                    className={`rounded-2xl border bg-[#111623] p-4 sm:p-5 ${
                      isSuspended ? 'border-rose-500/45' : 'border-slate-800'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-base font-bold text-slate-100">{org.name}</h3>
                          <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-xs text-sky-300">
                            /{org.slug}
                          </span>
                          <span
                            className={`rounded px-2 py-0.5 text-xs font-bold uppercase ${
                              isSuspended
                                ? 'bg-rose-950/80 text-rose-300'
                                : 'bg-emerald-950/70 text-emerald-300'
                            }`}
                          >
                            {isSuspended
                              ? t('admin.moderation.statusSuspended')
                              : t('admin.moderation.statusActive')}
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-slate-400">
                          {t('admin.moderation.orgMeta', {
                            owner: org.owner.displayName || org.owner.username,
                            members: org.memberCount,
                            links: org.activeGithubLinkCount,
                          })}
                        </p>
                        {isSuspended && org.suspendedReason && (
                          <p className="mt-1 text-xs text-rose-300">{org.suspendedReason}</p>
                        )}
                      </div>
                    </div>

                    <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                      <input
                        type="text"
                        value={orgReasonById[org.id] ?? ''}
                        onChange={(e) =>
                          setOrgReasonById((prev) => ({ ...prev, [org.id]: e.target.value }))
                        }
                        placeholder={t('admin.moderation.reasonPlaceholder')}
                        className="flex-1 rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-xs text-slate-100 placeholder-slate-400 focus:border-sky-500 focus:outline-none"
                      />
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={busyId === `github:${org.id}` || org.activeGithubLinkCount === 0}
                          onClick={() => void handlePauseOrgGithub(org.id)}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-950/40 px-3 py-2 text-xs font-semibold text-amber-200 hover:bg-amber-900/50 disabled:opacity-50"
                        >
                          <GitBranch className="h-3.5 w-3.5" />
                          {t('admin.moderation.pauseGithub')}
                        </button>
                        {isSuspended ? (
                          <button
                            type="button"
                            disabled={busyId === `org:${org.id}`}
                            onClick={() => void handleRestoreOrg(org.id)}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            {t('admin.moderation.restoreOrg')}
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={busyId === `org:${org.id}`}
                            onClick={() => void handleSuspendOrg(org.id)}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-3 py-2 text-xs font-bold text-white hover:bg-rose-500 disabled:opacity-50"
                          >
                            <Ban className="h-3.5 w-3.5" />
                            {t('admin.moderation.suspendOrg')}
                          </button>
                        )}
                      </div>
                    </div>

                    {org.rulesets.length > 0 && (
                      <div className="mt-4 space-y-2 border-t border-slate-800/80 pt-4">
                        {org.rulesets.map((rs) => {
                          const expanded = Boolean(expandedRulesetIds[rs.id]);
                          const versions = versionsByRulesetId[rs.id] ?? [];
                          return (
                            <div
                              key={rs.id}
                              className="rounded-xl border border-slate-800 bg-[#0b0f19] p-3"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() => handleToggleVersions(rs.id)}
                                    className="inline-flex items-center gap-1 text-left text-xs font-bold text-slate-100 hover:text-amber-300"
                                  >
                                    {expanded ? (
                                      <ChevronDown className="h-3.5 w-3.5" />
                                    ) : (
                                      <ChevronRight className="h-3.5 w-3.5" />
                                    )}
                                    <span>{resolveLocalizedText(rs.name, gameLocale) || rs.slug}</span>
                                  </button>
                                  <span className="font-mono text-xs text-sky-300">
                                    /{rs.slug}
                                  </span>
                                  <span
                                    className={`rounded px-1.5 py-0.5 text-xs font-bold uppercase ${
                                      rs.moderationStatus === 'hidden'
                                        ? 'bg-rose-950/80 text-rose-300'
                                        : rs.moderationStatus === 'unlisted'
                                          ? 'bg-amber-950/80 text-amber-300'
                                          : 'bg-emerald-950/70 text-emerald-300'
                                    }`}
                                  >
                                    {rs.moderationStatus === 'hidden'
                                      ? t('admin.moderation.rulesetHidden')
                                      : rs.moderationStatus === 'unlisted'
                                        ? t('admin.moderation.rulesetUnlisted')
                                        : t('admin.moderation.statusActive')}
                                  </span>
                                  {!rs.isListed && (
                                    <span className="rounded bg-slate-800 px-1.5 py-0.5 text-xs text-slate-300">
                                      {t('admin.moderation.orgUnlisted')}
                                    </span>
                                  )}
                                  <span className="text-xs text-slate-400">
                                    {t('admin.moderation.versionsMeta', {
                                      total: rs.versionCount,
                                      hidden: rs.hiddenVersionCount,
                                    })}
                                  </span>
                                </div>
                              </div>
                              {rs.moderationReason && (
                                <p className="mt-1 text-xs text-amber-200/90">
                                  {rs.moderationReason}
                                </p>
                              )}
                              <div className="mt-2.5 flex flex-col gap-2 sm:flex-row">
                                <input
                                  type="text"
                                  value={rulesetReasonById[rs.id] ?? ''}
                                  onChange={(e) =>
                                    setRulesetReasonById((prev) => ({
                                      ...prev,
                                      [rs.id]: e.target.value,
                                    }))
                                  }
                                  placeholder={t('admin.moderation.reasonPlaceholder')}
                                  className="flex-1 rounded-lg border border-slate-700 bg-[#111623] px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-400 focus:border-sky-500 focus:outline-none"
                                />
                                <div className="flex flex-wrap gap-1.5">
                                  {rs.moderationStatus !== 'active' && (
                                    <button
                                      type="button"
                                      disabled={busyId === `rs:${rs.id}`}
                                      onClick={() => void handleModerateRuleset(rs.id, 'active')}
                                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                                    >
                                      <Eye className="h-3 w-3" />
                                      {t('admin.moderation.restoreRuleset')}
                                    </button>
                                  )}
                                  {rs.moderationStatus !== 'unlisted' && (
                                    <button
                                      type="button"
                                      disabled={busyId === `rs:${rs.id}`}
                                      onClick={() => void handleModerateRuleset(rs.id, 'unlisted')}
                                      className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-950/40 px-2.5 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-900/50 disabled:opacity-50"
                                    >
                                      <EyeOff className="h-3 w-3" />
                                      {t('admin.moderation.unlistRuleset')}
                                    </button>
                                  )}
                                  {rs.moderationStatus !== 'hidden' && (
                                    <button
                                      type="button"
                                      disabled={busyId === `rs:${rs.id}`}
                                      onClick={() => void handleModerateRuleset(rs.id, 'hidden')}
                                      className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
                                    >
                                      <Ban className="h-3 w-3" />
                                      {t('admin.moderation.hideRuleset')}
                                    </button>
                                  )}
                                </div>
                              </div>

                              {expanded && (
                                <div className="mt-3 space-y-2 border-t border-slate-800/80 pt-3">
                                  {versions.length === 0 ? (
                                    <p className="text-xs text-slate-400">
                                      {t('common.loading')}
                                    </p>
                                  ) : (
                                    versions.map((ver) => {
                                      const isHidden = ver.hiddenAt !== null && ver.hiddenAt !== undefined;
                                      return (
                                        <div
                                          key={ver.id}
                                          className="flex flex-col gap-2 rounded-lg border border-slate-800 bg-[#111623] p-2.5 sm:flex-row sm:items-center"
                                        >
                                          <div className="min-w-0 flex-1">
                                            <div className="flex flex-wrap items-center gap-2 text-xs">
                                              <span className="font-mono font-semibold text-slate-100">
                                                {ver.versionTag}
                                              </span>
                                              <span
                                                className={`rounded px-1.5 py-0.5 text-xs font-bold uppercase ${
                                                  isHidden
                                                    ? 'bg-rose-950/80 text-rose-300'
                                                    : 'bg-emerald-950/70 text-emerald-300'
                                                }`}
                                              >
                                                {isHidden
                                                  ? t('admin.moderation.rulesetHidden')
                                                  : t('admin.moderation.statusActive')}
                                              </span>
                                              <span className="text-xs text-slate-400">
                                                {new Date(ver.createdAt).toLocaleString()}
                                              </span>
                                            </div>
                                            {isHidden && ver.hiddenReason && (
                                              <p className="mt-0.5 text-xs text-rose-300">
                                                {ver.hiddenReason}
                                              </p>
                                            )}
                                          </div>
                                          <div className="flex flex-1 gap-1.5 sm:max-w-md">
                                            <input
                                              type="text"
                                              value={versionReasonById[ver.id] ?? ''}
                                              onChange={(e) =>
                                                setVersionReasonById((prev) => ({
                                                  ...prev,
                                                  [ver.id]: e.target.value,
                                                }))
                                              }
                                              placeholder={t('admin.moderation.reasonPlaceholder')}
                                              className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-[#0b0f19] px-2 py-1 text-xs text-slate-100 placeholder-slate-400 focus:border-sky-500 focus:outline-none"
                                            />
                                            <button
                                              type="button"
                                              disabled={busyId === `ver:${ver.id}`}
                                              onClick={() =>
                                                void handleModerateVersion(rs.id, ver.id, !isHidden)
                                              }
                                              className={`shrink-0 rounded-lg px-2.5 py-1 text-xs font-semibold text-white disabled:opacity-50 ${
                                                isHidden
                                                  ? 'bg-emerald-600 hover:bg-emerald-500'
                                                  : 'bg-rose-600 hover:bg-rose-500'
                                              }`}
                                            >
                                              {isHidden
                                                ? t('admin.moderation.restoreVersion')
                                                : t('admin.moderation.hideVersion')}
                                            </button>
                                          </div>
                                        </div>
                                      );
                                    })
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ABUSE REPORTS QUEUE */}
      {activeTab === 'reports' && <AdminReportsPanel isAdmin={isAdmin} />}

      {/* TEMPORARY EVENTS MODERATION */}
      {activeTab === 'events' && isAdmin && <AdminEventsPanel />}

      {/* PLATFORM USERS */}
      {activeTab === 'users' && isAdmin && (
        <div className="overflow-x-auto rounded-2xl border border-slate-800 bg-[#111623]">
          {/* Wide enough that no column is crushed; phones scroll sideways. */}
          <table className="w-full min-w-[64rem] text-left text-xs">
            <thead className="border-b border-slate-800 bg-[#0b0f19] text-xs uppercase tracking-wider text-slate-400">
              <tr>
                <th className="px-4 py-3">{t('admin.users.col.user')}</th>
                <th className="px-4 py-3">Discord ID</th>
                <th className="px-4 py-3">{t('admin.users.col.role')}</th>
                <th className="px-4 py-3">{t('admin.users.col.status')}</th>
                <th className="px-4 py-3">{t('admin.users.col.joined')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {users.map((u) => {
                const isSuspended = Boolean(u.suspendedAt);
                const isSelf = u.id === auth.user?.id;
                return (
                  <tr key={u.id} className="hover:bg-slate-900/40">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-1.5">
                        <span className="font-semibold text-slate-100">
                          {u.displayName || u.username}
                        </span>
                        {isSuspended && (
                          <span className="shrink-0 whitespace-nowrap rounded bg-rose-950/70 px-1.5 py-0.5 text-xs font-bold uppercase text-rose-300">
                            {t('admin.moderation.statusSuspended')}
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-400">@{u.username}</div>
                      {u.suspendedReason && (
                        <div className="mt-0.5 text-xs text-rose-300">{u.suspendedReason}</div>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 font-mono text-slate-400">{u.discordId}</td>
                    <td className="px-4 py-3">
                      <select
                        disabled={busyId === u.id}
                        value={u.platformRole}
                        onChange={(e) => void handleRoleChange(u.id, e.target.value as PlatformRole)}
                        className="rounded-lg border border-slate-700 bg-[#0b0f19] px-2.5 py-1 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                      >
                        <option value="user">{t('admin.role.user')}</option>
                        <option value="reviewer">{t('admin.role.reviewer')}</option>
                        <option value="admin">{t('admin.role.admin')}</option>
                      </select>
                    </td>
                    <td className="px-4 py-3">
                      {!isSelf && (
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            value={userReasonById[u.id] ?? ''}
                            onChange={(e) =>
                              setUserReasonById((prev) => ({ ...prev, [u.id]: e.target.value }))
                            }
                            placeholder={t('admin.moderation.reasonPlaceholder')}
                            className="w-72 rounded-lg border border-slate-700 bg-[#0b0f19] px-2 py-1 text-xs text-slate-100 placeholder-slate-400 focus:border-sky-500 focus:outline-none"
                          />
                          {isSuspended ? (
                            <button
                              type="button"
                              disabled={busyId === `user:${u.id}`}
                              onClick={() => void handleRestoreUser(u.id)}
                              className="shrink-0 whitespace-nowrap rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                            >
                              {t('admin.users.restore')}
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={busyId === `user:${u.id}`}
                              onClick={() => void handleSuspendUser(u.id, true)}
                              className="shrink-0 whitespace-nowrap rounded-lg bg-rose-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
                            >
                              {t('admin.users.suspendAndPurge')}
                            </button>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-slate-400">
                      {new Date(u.createdAt).toLocaleDateString()}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* AUDIT LOGS */}
      {activeTab === 'audit' && (
        <div className="overflow-x-auto rounded-2xl border border-slate-800 bg-[#111623]">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 bg-[#0b0f19] text-xs uppercase tracking-wider text-slate-400">
              <tr>
                <th className="px-4 py-3">{t('admin.audit.col.time')}</th>
                <th className="px-4 py-3">{t('admin.audit.col.actor')}</th>
                <th className="px-4 py-3">{t('admin.audit.col.action')}</th>
                <th className="px-4 py-3">{t('admin.audit.col.target')}</th>
                <th className="px-4 py-3">{t('admin.audit.col.metadata')}</th>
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
                  <td className="max-w-md truncate px-4 py-2.5 font-mono text-xs text-slate-400">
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
