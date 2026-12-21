import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  GitBranch,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  ShieldAlert,
  Trash2,
  XCircle,
} from 'lucide-react';
import { useI18n } from '../i18n';
import {
  ApiClientError,
  approveGitHubRun,
  createGitHubLink,
  deleteGitHubLink,
  getGitHubRun,
  getGitHubSync,
  githubConnectUrl,
  listGitHubRuns,
  rejectGitHubRun,
  reviewToAcknowledge,
  syncGitHubLink,
  updateGitHubLink,
} from '../lib/api';
import { useApp } from '../lib/context';
import { useErrorMessage } from '../lib/eligibility';
import type {
  GitHubLink,
  GitHubRunStatus,
  GitHubSyncRun,
  GitHubSyncRunDetail,
  GitHubSyncStatus,
  GitHubTrigger,
} from '../lib/types';
import { PublicationReviewPanel, useReviewAcknowledgement } from './PublicationReview';
import { RulesetDiffView } from './RulesetDiffView';

const KNOWN_REDIRECTS = new Set([
  'authorized',
  'cancelled',
  'state_mismatch',
  'session_mismatch',
  'failed',
  'not_configured',
  'forbidden',
  'org_suspended',
  'eligibility_unmet',
  'org_representative_recheck_required',
]);

/** Shows the result of a GitHub redirect (`/organizer?github=...`) once. */
export function useGitHubRedirectNotice(onAuthorized?: () => void): void {
  const { t } = useI18n();
  const { showToast } = useApp();
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    const result = url.searchParams.get('github');
    if (!result) return;
    const key = KNOWN_REDIRECTS.has(result) ? result : 'failed';
    showToast(t(`organizer.github.redirect.${key}`), result === 'authorized' ? 'success' : 'error');
    url.searchParams.delete('github');
    url.searchParams.delete('org');
    window.history.replaceState(null, '', url.pathname + url.search + url.hash);
    if (result === 'authorized') onAuthorized?.();
  }, [showToast, t, onAuthorized]);
}

/** Reads `?org=<slug>&github=...` once, so the Organizer page can open the right tab after GitHub. */
export function readGitHubRedirectOrg(): string | null {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  return params.get('github') ? params.get('org') : null;
}

const STATUS_STYLE: Record<GitHubRunStatus, string> = {
  queued: 'border-sky-500/40 bg-sky-950/40 text-sky-200',
  running: 'border-sky-500/40 bg-sky-950/40 text-sky-200',
  published: 'border-emerald-500/40 bg-emerald-950/40 text-emerald-200',
  unchanged: 'border-slate-600 bg-slate-900/60 text-slate-300',
  awaiting_approval: 'border-amber-500/50 bg-amber-950/40 text-amber-200',
  superseded: 'border-slate-700 bg-slate-900/60 text-slate-400',
  failed: 'border-rose-500/45 bg-rose-950/40 text-rose-200',
  rejected: 'border-rose-500/30 bg-rose-950/30 text-rose-300',
  cancelled: 'border-slate-700 bg-slate-900/60 text-slate-400',
};

const shortSha = (sha: string | null) => (sha ? sha.slice(0, 7) : '—');

function StatusBadge({ status }: { status: GitHubRunStatus }): React.JSX.Element {
  const { t } = useI18n();
  return (
    <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold ${STATUS_STYLE[status]}`}>
      {t(`organizer.github.status.${status}`)}
    </span>
  );
}

export interface GitHubSyncPanelProps {
  orgSlug: string;
  /** Existing ruleset slugs of the organization, offered as link targets. */
  rulesetSlugs: string[];
}

/**
 * Organizer → GitHub: connects repositories through the read-only GitHub App, configures one
 * source per ruleset, and shows sync history, errors and changes waiting for approval.
 */
export function GitHubSyncPanel({ orgSlug, rulesetSlugs }: GitHubSyncPanelProps): React.JSX.Element {
  const { t, locale } = useI18n();
  const { showToast } = useApp();
  const errorMessage = useErrorMessage();
  const [status, setStatus] = useState<GitHubSyncStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setStatus(await getGitHubSync(orgSlug));
    } catch (err) {
      showToast(errorMessage(err, t('organizer.github.loadFailed')), 'error');
    } finally {
      setLoading(false);
    }
  }, [orgSlug, showToast, errorMessage, t]);

  useEffect(() => {
    setLoading(true);
    void load();
  }, [load]);
  useGitHubRedirectNotice(load);

  const run = async (key: string, action: () => Promise<unknown>, success?: string) => {
    setBusy(key);
    try {
      await action();
      if (success) showToast(success, 'success');
      await load();
    } catch (err) {
      showToast(errorMessage(err, t('organizer.github.actionFailed')), 'error');
    } finally {
      setBusy(null);
    }
  };

  if (loading && !status) {
    return (
      <div className="flex items-center gap-2 rounded-2xl border border-slate-800 bg-[#111623] p-5 text-xs text-slate-400">
        <Loader2 className="h-4 w-4 animate-spin" />
        {t('common.loading')}
      </div>
    );
  }

  return (
    <div className="space-y-4 rounded-2xl border border-slate-800 bg-[#111623] p-5">
      <div>
        <h2 className="flex items-center gap-2 text-base font-bold text-slate-100">
          <GitBranch className="h-4 w-4 text-sky-300" />
          {t('organizer.github.heading')}
        </h2>
        <p className="mt-1 text-xs leading-relaxed text-slate-400">{t('organizer.github.description')}</p>
      </div>

      {status && !status.configured && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-950/25 p-3 text-xs text-amber-100">
          {t('organizer.github.notConfigured')}
        </div>
      )}

      {status?.configured && status.canManage && (
        <ConnectSection status={status} orgSlug={orgSlug} rulesetSlugs={rulesetSlugs} onCreated={load} />
      )}
      {status?.configured && !status.canManage && (
        <p className="text-xs text-slate-400">{t('organizer.github.managersOnly')}</p>
      )}

      <div className="space-y-3">
        {(status?.links ?? []).length === 0 ? (
          <p className="text-xs text-slate-500">{t('organizer.github.noLinks')}</p>
        ) : (
          status!.links.map((link) => (
            <LinkCard
              key={link.id}
              link={link}
              orgSlug={orgSlug}
              canManage={status!.canManage}
              busy={busy}
              onAction={run}
              onChanged={load}
              locale={locale}
            />
          ))
        )}
      </div>
    </div>
  );
}

function ConnectSection({
  status,
  orgSlug,
  rulesetSlugs,
  onCreated,
}: {
  status: GitHubSyncStatus;
  orgSlug: string;
  rulesetSlugs: string[];
  onCreated: () => Promise<void>;
}): React.JSX.Element {
  const { t } = useI18n();
  const { showToast } = useApp();
  const errorMessage = useErrorMessage();
  const repositories = status.grant?.repositories ?? [];
  const [repoKey, setRepoKey] = useState('');
  const [rulesetSlug, setRulesetSlug] = useState(rulesetSlugs[0] ?? '');
  const [branch, setBranch] = useState('main');
  const [directory, setDirectory] = useState('');
  const [trigger, setTrigger] = useState<GitHubTrigger>('push');
  const [saving, setSaving] = useState(false);
  const linkedSlugs = useMemo(() => new Set(status.links.map((l) => l.rulesetSlug)), [status.links]);

  useEffect(() => {
    const first = repositories[0];
    if (!repoKey && first) {
      setRepoKey(`${first.installationId}:${first.repositoryId}`);
      setBranch(first.defaultBranch);
    }
  }, [repositories, repoKey]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const [installationId, repositoryId] = repoKey.split(':').map(Number);
    if (!installationId || !repositoryId || !rulesetSlug.trim()) return;
    setSaving(true);
    try {
      await createGitHubLink(orgSlug, {
        rulesetSlug: rulesetSlug.trim(),
        installationId,
        repositoryId,
        branch: branch.trim(),
        directory: directory.trim(),
        trigger,
      });
      showToast(t('organizer.github.linkCreated'), 'success');
      await onCreated();
    } catch (err) {
      showToast(errorMessage(err, t('organizer.github.actionFailed')), 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3 rounded-xl border border-slate-800 bg-[#0b0f19] p-4">
      <div className="flex flex-wrap items-center gap-2">
        <a
          href={githubConnectUrl(orgSlug)}
          className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-sky-500"
        >
          <ExternalLink className="h-3.5 w-3.5" />
          {status.grant ? t('organizer.github.reauthorize') : t('organizer.github.authorize')}
        </a>
        {status.canInstall && (
          <a
            href={githubConnectUrl(orgSlug, true)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 px-3.5 py-2 text-xs font-semibold text-slate-200 hover:border-slate-500"
          >
            {t('organizer.github.install')}
          </a>
        )}
        {status.grant && (
          <span className="text-[11px] text-slate-400">
            {t('organizer.github.grantInfo', {
              login: status.grant.githubLogin,
              count: status.grant.repositories.length,
              time: new Date(status.grant.expiresAt).toLocaleTimeString(),
            })}
          </span>
        )}
      </div>
      <p className="text-[11px] leading-relaxed text-slate-500">{t('organizer.github.permissionsNote')}</p>

      {status.grant && repositories.length === 0 && (
        <p className="text-xs text-amber-200">{t('organizer.github.noRepositories')}</p>
      )}
      {status.grant && repositories.length > 0 && (
        <form onSubmit={(e) => void submit(e)} className="grid gap-2.5 md:grid-cols-2">
          <label className="space-y-1 text-[11px] text-slate-400">
            <span>{t('organizer.github.field.ruleset')}</span>
            <input
              list={`github-rulesets-${orgSlug}`}
              required
              value={rulesetSlug}
              onChange={(e) => setRulesetSlug(e.target.value)}
              placeholder="season-1"
              className="w-full rounded-lg border border-slate-700 bg-[#070a10] px-3 py-2 font-mono text-xs text-slate-100"
            />
            <datalist id={`github-rulesets-${orgSlug}`}>
              {rulesetSlugs
                .filter((slug) => !linkedSlugs.has(slug))
                .map((slug) => (
                  <option key={slug} value={slug} />
                ))}
            </datalist>
          </label>
          <label className="space-y-1 text-[11px] text-slate-400">
            <span>{t('organizer.github.field.repository')}</span>
            <select
              value={repoKey}
              onChange={(e) => {
                setRepoKey(e.target.value);
                const repo = repositories.find((r) => `${r.installationId}:${r.repositoryId}` === e.target.value);
                if (repo) setBranch(repo.defaultBranch);
              }}
              className="w-full rounded-lg border border-slate-700 bg-[#070a10] px-3 py-2 text-xs text-slate-100"
            >
              {repositories.map((repo) => (
                <option key={`${repo.installationId}:${repo.repositoryId}`} value={`${repo.installationId}:${repo.repositoryId}`}>
                  {repo.fullName}
                  {repo.private ? ` (${t('organizer.github.private')})` : ''}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-[11px] text-slate-400">
            <span>{t('organizer.github.field.branch')}</span>
            <input
              required
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-[#070a10] px-3 py-2 font-mono text-xs text-slate-100"
            />
          </label>
          <label className="space-y-1 text-[11px] text-slate-400">
            <span>{t('organizer.github.field.directory')}</span>
            <input
              value={directory}
              onChange={(e) => setDirectory(e.target.value)}
              placeholder={t('organizer.github.field.directoryPlaceholder')}
              className="w-full rounded-lg border border-slate-700 bg-[#070a10] px-3 py-2 font-mono text-xs text-slate-100"
            />
          </label>
          <fieldset className="space-y-1 text-[11px] text-slate-400 md:col-span-2">
            <legend>{t('organizer.github.field.trigger')}</legend>
            <div className="flex flex-wrap gap-3 text-xs text-slate-200">
              {(['push', 'release'] as const).map((value) => (
                <label key={value} className="inline-flex items-center gap-1.5">
                  <input type="radio" name={`trigger-${orgSlug}`} checked={trigger === value} onChange={() => setTrigger(value)} />
                  {t(`organizer.github.trigger.${value}`)}
                </label>
              ))}
            </div>
          </fieldset>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex w-fit items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-50 md:col-span-2"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {t('organizer.github.createLink')}
          </button>
        </form>
      )}
    </div>
  );
}

function LinkCard({
  link,
  orgSlug,
  canManage,
  busy,
  onAction,
  onChanged,
  locale,
}: {
  link: GitHubLink;
  orgSlug: string;
  canManage: boolean;
  busy: string | null;
  onAction: (key: string, action: () => Promise<unknown>, success?: string) => Promise<void>;
  onChanged: () => Promise<void>;
  locale: string;
}): React.JSX.Element {
  const { t } = useI18n();
  const [showHistory, setShowHistory] = useState(link.pendingApprovals > 0);
  const [editing, setEditing] = useState(false);
  const [branch, setBranch] = useState(link.branch);
  const [directory, setDirectory] = useState(link.directory);
  const [trigger, setTrigger] = useState<GitHubTrigger>(link.trigger);

  return (
    <div className="space-y-2.5 rounded-xl border border-slate-800 bg-[#0b0f19] p-4 text-xs">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono font-bold text-slate-100">{link.rulesetSlug}</span>
            <span className="text-slate-500">←</span>
            <span className="font-mono text-sky-200">
              {link.repositoryFullName}@{link.branch}
              {link.directory ? `/${link.directory}` : ''}
            </span>
            <span className="rounded-full border border-slate-700 px-2 py-0.5 text-[11px] text-slate-300">
              {t(`organizer.github.trigger.${link.trigger}`)}
            </span>
            {link.enabled ? (
              <span className="inline-flex items-center gap-1 text-[11px] text-emerald-300">
                <CheckCircle2 className="h-3 w-3" />
                {t('organizer.github.enabled')}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-[11px] text-amber-300">
                <Pause className="h-3 w-3" />
                {t('organizer.github.paused', { reason: pausedReasonText(link.pausedReason, t) })}
              </span>
            )}
          </div>
          <div className="text-[11px] text-slate-400">
            {t('organizer.github.responsible', {
              user: link.responsibleUsername ?? '—',
              login: link.linkedGithubLogin || '—',
            })}
          </div>
          <div className="text-[11px] text-slate-400">
            {t('organizer.github.lastSynced', {
              sha: shortSha(link.lastSyncedSha),
              time: link.lastSyncedAt ? new Date(link.lastSyncedAt).toLocaleString() : '—',
            })}
          </div>
          {link.lastErrorCode && (
            <div className="flex items-start gap-1 text-[11px] text-rose-300">
              <XCircle className="mt-0.5 h-3 w-3 shrink-0" />
              <span>
                <span className="font-mono">{link.lastErrorCode}</span>
                {link.lastErrorMessage ? ` — ${link.lastErrorMessage}` : ''}
              </span>
            </div>
          )}
          {link.pendingApprovals > 0 && (
            <div className="flex items-center gap-1 text-[11px] font-semibold text-amber-200">
              <ShieldAlert className="h-3 w-3" />
              {t('organizer.github.pendingApprovals', { count: link.pendingApprovals })}
            </div>
          )}
        </div>
        {link.latestRun && <StatusBadge status={link.latestRun.status} />}
      </div>

      {canManage && (
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            disabled={!link.enabled || busy === `sync:${link.id}`}
            onClick={() => void onAction(`sync:${link.id}`, () => syncGitHubLink(orgSlug, link.id), t('organizer.github.syncQueued'))}
            className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 px-2.5 py-1 font-semibold text-sky-200 hover:bg-sky-950/40 disabled:opacity-50"
          >
            <RefreshCw className="h-3 w-3" />
            {t('organizer.github.syncNow')}
          </button>
          <button
            type="button"
            disabled={busy === `toggle:${link.id}`}
            onClick={() =>
              void onAction(
                `toggle:${link.id}`,
                () => updateGitHubLink(orgSlug, link.id, { enabled: !link.enabled }),
                link.enabled ? t('organizer.github.pausedToast') : t('organizer.github.resumedToast'),
              )
            }
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1 font-semibold text-slate-200 hover:border-slate-500"
          >
            {link.enabled ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
            {link.enabled ? t('organizer.github.pause') : t('organizer.github.resume')}
          </button>
          <button
            type="button"
            onClick={() => setEditing((v) => !v)}
            className="rounded-lg border border-slate-700 px-2.5 py-1 font-semibold text-slate-200 hover:border-slate-500"
          >
            {t('organizer.github.edit')}
          </button>
          <button
            type="button"
            disabled={busy === `delete:${link.id}`}
            onClick={() => {
              if (!window.confirm(t('organizer.github.deleteConfirm', { ruleset: link.rulesetSlug }))) return;
              void onAction(`delete:${link.id}`, () => deleteGitHubLink(orgSlug, link.id), t('organizer.github.deleted'));
            }}
            className="inline-flex items-center gap-1 rounded-lg border border-rose-500/35 px-2.5 py-1 font-semibold text-rose-300 hover:bg-rose-950/50"
          >
            <Trash2 className="h-3 w-3" />
            {t('organizer.github.delete')}
          </button>
        </div>
      )}

      {canManage && editing && (
        <form
          className="grid gap-2 rounded-lg border border-slate-800 p-3 md:grid-cols-3"
          onSubmit={(e) => {
            e.preventDefault();
            void onAction(
              `edit:${link.id}`,
              async () => {
                await updateGitHubLink(orgSlug, link.id, { branch, directory, trigger });
                setEditing(false);
              },
              t('organizer.github.saved'),
            );
          }}
        >
          <input
            value={branch}
            onChange={(e) => setBranch(e.target.value)}
            aria-label={t('organizer.github.field.branch')}
            className="rounded-lg border border-slate-700 bg-[#070a10] px-2.5 py-1.5 font-mono text-xs text-slate-100"
          />
          <input
            value={directory}
            onChange={(e) => setDirectory(e.target.value)}
            aria-label={t('organizer.github.field.directory')}
            placeholder={t('organizer.github.field.directoryPlaceholder')}
            className="rounded-lg border border-slate-700 bg-[#070a10] px-2.5 py-1.5 font-mono text-xs text-slate-100"
          />
          <select
            value={trigger}
            onChange={(e) => setTrigger(e.target.value as GitHubTrigger)}
            aria-label={t('organizer.github.field.trigger')}
            className="rounded-lg border border-slate-700 bg-[#070a10] px-2.5 py-1.5 text-xs text-slate-100"
          >
            <option value="push">{t('organizer.github.trigger.push')}</option>
            <option value="release">{t('organizer.github.trigger.release')}</option>
          </select>
          <p className="text-[11px] text-slate-500 md:col-span-3">{t('organizer.github.editNote')}</p>
          <button type="submit" className="w-fit rounded-lg bg-sky-600 px-3 py-1.5 font-bold text-white hover:bg-sky-500">
            {t('common.save')}
          </button>
        </form>
      )}

      <button
        type="button"
        onClick={() => setShowHistory((v) => !v)}
        className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-300 hover:text-white"
      >
        {showHistory ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
        {t('organizer.github.history')}
      </button>
      {showHistory && (
        <RunHistory link={link} orgSlug={orgSlug} canManage={canManage} onChanged={onChanged} locale={locale} />
      )}
    </div>
  );
}

function pausedReasonText(reason: string | null, t: (key: string, params?: Record<string, string | number>) => string): string {
  const known = [
    'paused_by_manager',
    'paused_by_platform_admin',
    'responsible_ineligible',
    'responsible_not_manager',
    'responsible_removed',
    'responsible_demoted',
    'org_suspended',
    'org_representative_recheck_required',
    'installation_removed',
    'installation_suspended',
    'repository_removed',
    'repository_access_lost',
  ];
  return reason && known.includes(reason) ? t(`organizer.github.pauseReason.${reason}`) : (reason ?? '—');
}

function RunHistory({
  link,
  orgSlug,
  canManage,
  onChanged,
  locale,
}: {
  link: GitHubLink;
  orgSlug: string;
  canManage: boolean;
  onChanged: () => Promise<void>;
  locale: string;
}): React.JSX.Element {
  const { t } = useI18n();
  const { showToast } = useApp();
  const errorMessage = useErrorMessage();
  const [runs, setRuns] = useState<GitHubSyncRun[] | null>(null);
  const [openRunId, setOpenRunId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const list = await listGitHubRuns(orgSlug, link.id);
      setRuns(list);
      const waiting = list.find((r) => r.status === 'awaiting_approval');
      if (waiting) setOpenRunId((current) => current ?? waiting.id);
    } catch (err) {
      showToast(errorMessage(err, t('organizer.github.loadFailed')), 'error');
    }
  }, [orgSlug, link.id, showToast, errorMessage, t]);

  useEffect(() => {
    void load();
  }, [load, link.latestRun?.id, link.latestRun?.status]);

  if (!runs) {
    return <Loader2 className="h-4 w-4 animate-spin text-slate-500" />;
  }
  if (runs.length === 0) return <p className="text-[11px] text-slate-500">{t('organizer.github.noRuns')}</p>;

  return (
    <ul className="space-y-1.5">
      {runs.map((run) => (
        <li key={run.id} className="rounded-lg border border-slate-800 bg-[#070a10] px-3 py-2">
          <button
            type="button"
            onClick={() => setOpenRunId((current) => (current === run.id ? null : run.id))}
            className="flex w-full flex-wrap items-center justify-between gap-2 text-left"
          >
            <span className="flex flex-wrap items-center gap-2 text-[11px] text-slate-300">
              <StatusBadge status={run.status} />
              <span>{t(`organizer.github.source.${run.source}`)}</span>
              <span className="font-mono text-slate-400">{shortSha(run.commitSha ?? run.eventSha)}</span>
              {run.releaseTag && <span className="font-mono text-slate-400">{run.releaseTag}</span>}
              {run.versionTag && <span className="font-mono text-emerald-300">{run.versionTag}</span>}
              {run.commitMessage && <span className="max-w-[18rem] truncate text-slate-500">{run.commitMessage}</span>}
            </span>
            <span className="text-[11px] text-slate-500">{new Date(run.createdAt).toLocaleString()}</span>
          </button>
          {run.errorCode && run.status !== 'unchanged' && (
            <p className="mt-1 text-[11px] text-rose-300">
              <span className="font-mono">{run.errorCode}</span>
              {run.errorMessage ? ` — ${run.errorMessage}` : ''}
            </p>
          )}
          {openRunId === run.id && (
            <RunDetail
              orgSlug={orgSlug}
              runId={run.id}
              canManage={canManage}
              onDecided={async () => {
                await load();
                await onChanged();
              }}
            />
          )}
        </li>
      ))}
    </ul>
  );
}

function RunDetail({
  orgSlug,
  runId,
  canManage,
  onDecided,
}: {
  orgSlug: string;
  runId: string;
  canManage: boolean;
  onDecided: () => Promise<void>;
}): React.JSX.Element {
  const { t } = useI18n();
  const { showToast, gameLocale } = useApp();
  const errorMessage = useErrorMessage();
  const [detail, setDetail] = useState<GitHubSyncRunDetail | null>(null);
  const [overrideHotfix, setOverrideHotfix] = useState(false);
  const [deciding, setDeciding] = useState(false);
  const review = detail?.review ?? null;
  const { acknowledged, setAcknowledged, acknowledgement, ready } = useReviewAcknowledgement(review);

  const load = useCallback(async () => {
    try {
      setDetail(await getGitHubRun(orgSlug, runId));
    } catch (err) {
      showToast(errorMessage(err, t('organizer.github.loadFailed')), 'error');
    }
  }, [orgSlug, runId, showToast, errorMessage, t]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!detail) return <Loader2 className="mt-2 h-4 w-4 animate-spin text-slate-500" />;
  const waiting = detail.status === 'awaiting_approval';
  const hotfixConflict = detail.approvalReasons.includes('hotfix_conflict');

  const approve = async () => {
    setDeciding(true);
    try {
      const result = await approveGitHubRun(orgSlug, runId, {
        acknowledgeNewlyAllowed: acknowledgement,
        overrideHotfix: hotfixConflict ? overrideHotfix : undefined,
      });
      showToast(t('organizer.github.approved', { version: result.version.versionTag }), 'success');
      await onDecided();
    } catch (err) {
      if (reviewToAcknowledge(err) || (err instanceof ApiClientError && err.code === 'review_changed')) {
        showToast(t('organizer.github.reviewChanged'), 'error');
        await load();
      } else {
        showToast(errorMessage(err, t('organizer.github.actionFailed')), 'error');
      }
    } finally {
      setDeciding(false);
    }
  };

  const reject = async () => {
    setDeciding(true);
    try {
      await rejectGitHubRun(orgSlug, runId);
      showToast(t('organizer.github.rejected'), 'success');
      await onDecided();
    } catch (err) {
      showToast(errorMessage(err, t('organizer.github.actionFailed')), 'error');
    } finally {
      setDeciding(false);
    }
  };

  return (
    <div className="mt-2 space-y-3 border-t border-slate-800 pt-3">
      {waiting && (
        <div className="space-y-1 rounded-lg border border-amber-500/40 bg-amber-950/25 p-3 text-[11px] text-amber-100">
          <p className="flex items-center gap-1 font-bold">
            <AlertTriangle className="h-3.5 w-3.5" />
            {t('organizer.github.awaitingTitle')}
          </p>
          <ul className="list-disc pl-5">
            {detail.approvalReasons.map((reason) => (
              <li key={reason}>{t(`organizer.github.reason.${reason}`)}</li>
            ))}
          </ul>
        </div>
      )}
      {detail.diagnostics.length > 0 && (
        <ul className="space-y-1 text-[11px] text-rose-200">
          {detail.diagnostics.map((d, i) => (
            <li key={i}>
              <span className="font-mono">{d.file ?? ''}</span> {d.message}
            </li>
          ))}
        </ul>
      )}
      {review && (
        <PublicationReviewPanel
          review={review}
          locale={gameLocale}
          acknowledged={acknowledged}
          onAcknowledgedChange={waiting && canManage ? setAcknowledged : undefined}
        />
      )}
      {detail.diff && <RulesetDiffView diff={detail.diff} locale={gameLocale} />}
      {waiting && canManage && (
        <div className="space-y-2">
          {hotfixConflict && (
            <label className="flex items-start gap-2 text-[11px] text-amber-100">
              <input type="checkbox" checked={overrideHotfix} onChange={(e) => setOverrideHotfix(e.target.checked)} />
              <span>{t('organizer.github.overrideHotfix')}</span>
            </label>
          )}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={deciding || !ready || (hotfixConflict && !overrideHotfix)}
              onClick={() => void approve()}
              className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              {deciding && <Loader2 className="h-3 w-3 animate-spin" />}
              {t('organizer.github.approve')}
            </button>
            <button
              type="button"
              disabled={deciding}
              onClick={() => void reject()}
              className="rounded-lg border border-rose-500/40 px-3 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-950/40"
            >
              {t('organizer.github.reject')}
            </button>
          </div>
        </div>
      )}
      <p className="text-[10px] text-slate-500">
        {t('organizer.github.runMeta', { attempts: detail.attempts })}
      </p>
    </div>
  );
}
