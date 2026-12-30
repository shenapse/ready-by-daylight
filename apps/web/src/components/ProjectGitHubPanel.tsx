import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  GitBranch,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Send,
  ShieldAlert,
  Trash2,
  Undo2,
  XCircle,
} from 'lucide-react';
import { useI18n } from '../i18n';
import {
  ApiClientError,
  approveGitHubRun,
  confirmGitHubSource,
  deleteGitHubLink,
  getGitHubRun,
  getGitHubSync,
  githubConnectUrl,
  listGitHubRuns,
  prepareGitHubSource,
  publishLatestRelease,
  rejectGitHubRun,
  returnProjectToRbd,
  reviewToAcknowledge,
  syncGitHubLink,
  updateGitHubLink,
} from '../lib/api';
import { useApp } from '../lib/context';
import { useErrorMessage } from '../lib/eligibility';
import { canContinueAutoPublish, sourceConfirmation } from '../lib/projects';
import type {
  AutoPublishDecision,
  GitHubAutoPublish,
  GitHubCandidateResponse,
  GitHubLink,
  GitHubPublishMode,
  GitHubRunStatus,
  GitHubSyncMode,
  GitHubSyncRun,
  GitHubSyncRunDetail,
  GitHubSyncStatus,
  ProjectDetail,
} from '../lib/types';
import { useAction } from '../lib/useAction';
import { Diagnostics } from './Diagnostics';
import { DocsLink } from './DocsLink';
import { EligibilityReasons } from './DiscordEligibilityPanel';
import { PublicationReviewPanel, useReviewAcknowledgement } from './PublicationReview';
import { RulesetDiffView } from './RulesetDiffView';
import { Badge, Button, buttonClass, inputClass, Loading, Notice, Panel } from './ui';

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
  'project_inactive',
]);

/** Shows the result of a GitHub redirect (`/workspace/<id>?github=...`) once. */
export function useGitHubRedirectNotice(): void {
  const { t } = useI18n();
  const { showToast } = useApp();
  useEffect(() => {
    const url = new URL(window.location.href);
    const result = url.searchParams.get('github');
    if (!result) return;
    const key = KNOWN_REDIRECTS.has(result) ? result : 'failed';
    showToast(t(`organizer.github.redirect.${key}`), result === 'authorized' ? 'success' : 'error');
    url.searchParams.delete('github');
    window.history.replaceState(null, '', url.pathname + url.search + url.hash);
  }, [showToast, t]);
}

const STATUS_STYLE: Record<GitHubRunStatus, string> = {
  queued: 'border-sky-500/40 bg-sky-950/40 text-sky-200',
  running: 'border-sky-500/40 bg-sky-950/40 text-sky-200',
  drafted: 'border-emerald-500/40 bg-emerald-950/40 text-emerald-200',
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
    <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-semibold ${STATUS_STYLE[status]}`}>
      {t(`organizer.github.status.${status}`)}
    </span>
  );
}

const POLL_MS = 5000;

/**
 * Project → GitHub: connects one repository folder through the read-only GitHub App. Moving to GitHub,
 * changing the source and returning to Ready by Daylight are separate, explicit steps.
 */
export function ProjectGitHubPanel({
  project,
  canAuthor,
  onProject,
  onReload,
}: {
  project: ProjectDetail;
  canAuthor: boolean;
  onProject: (project: ProjectDetail) => void;
  onReload: () => Promise<void>;
}): React.JSX.Element {
  const { t } = useI18n();
  const { showToast, auth } = useApp();
  const errorMessage = useErrorMessage();
  const { busy, run } = useAction();
  const [status, setStatus] = useState<GitHubSyncStatus | null>(null);
  const [changingSource, setChangingSource] = useState(false);
  const managed = project.management === 'github';
  const eligibility = auth.eligibility?.personalGithub;
  const blocked = project.owner.kind === 'personal' && eligibility && !eligibility.eligible ? eligibility : null;
  const allowed = canAuthor && !blocked;

  const load = useCallback(async () => {
    try {
      setStatus(await getGitHubSync(project.id));
    } catch (err) {
      showToast(errorMessage(err, t('organizer.github.loadFailed')), 'error');
    }
  }, [project.id, project.managementEpoch, showToast, errorMessage, t]);

  useEffect(() => {
    void load();
  }, [load]);

  // Follow a sync that is under way, then show its result in the project.
  const latest = status?.link?.latestRun;
  const running = latest?.status === 'queued' || latest?.status === 'running';
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => {
      void getGitHubSync(project.id)
        .then(async (next) => {
          setStatus(next);
          const state = next.link?.latestRun?.status;
          if (state !== 'queued' && state !== 'running') await onReload();
        })
        .catch(() => undefined);
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [running, project.id, onReload]);

  const act = (key: string, action: () => Promise<unknown>, success: string) =>
    void run(
      key,
      async () => {
        await action();
        await Promise.all([load(), onReload()]);
      },
      { success },
    );

  if (!status) return <Loading label={t('common.loading')} />;
  const { link, canManage } = status;
  const showConnect = status.configured && canManage && (!link || changingSource);

  return (
    <div className="space-y-4">
      <Panel
        title={t('organizer.github.heading')}
        icon={GitBranch}
        description={t('organizer.github.description')}
        actions={<DocsLink page="guides/workflows/" label={t('docs.workflowsLink')} />}
      >
        {!status.configured && <Notice tone="warning">{t('organizer.github.notConfigured')}</Notice>}
        {blocked && (
          <Notice tone="warning" title={t('organizer.github.personalRequirements')}>
            <EligibilityReasons eligibility={blocked} />
          </Notice>
        )}
        {!canManage && <p className="text-xs text-slate-400">{t('organizer.github.managersOnly')}</p>}
        {managed && !link && <Notice tone="warning">{t('organizer.github.unlinkedNotice')}</Notice>}
        {link && (
          <LinkCard
            key={`${link.id}:${link.updatedAt}`}
            link={link}
            projectId={project.id}
            canManage={canManage}
            allowed={allowed}
            hasGrant={status.grant !== null}
            canAutoPublish={status.canAutoPublish}
            busy={busy}
            act={act}
            changingSource={changingSource}
            onChangeSource={() => setChangingSource((open) => !open)}
          />
        )}
      </Panel>

      {showConnect && (
        <ConnectSection
          status={status}
          project={project}
          allowed={allowed}
          onConfirmed={(next) => {
            setChangingSource(false);
            onProject(next);
          }}
          onStale={async () => {
            await Promise.all([load(), onReload()]);
          }}
        />
      )}

      {managed && canManage && (
        <Panel title={t('organizer.github.returnHeading')} icon={Undo2} description={t('organizer.github.returnDescription')}>
          <Button
            tone="danger"
            icon={Undo2}
            busy={busy === 'return'}
            disabled={busy !== null || !allowed}
            onClick={() => {
              if (!window.confirm(t('organizer.github.returnConfirm'))) return;
              void run('return', async () => onProject(await returnProjectToRbd(project.id, project.managementEpoch)), {
                success: t('organizer.github.returned'),
              });
            }}
          >
            {t('organizer.github.returnButton')}
          </Button>
        </Panel>
      )}

      {status.configured && (
        <Panel title={t('organizer.github.history')} icon={RefreshCw}>
          <RunHistory
            projectId={project.id}
            canManage={canManage && allowed}
            refreshKey={`${latest?.id}:${latest?.status}`}
            onChanged={async () => {
              await Promise.all([load(), onReload()]);
            }}
          />
        </Panel>
      )}
    </div>
  );
}

function ModeFields({
  syncMode,
  publishMode,
  canAutoPublish,
  publishDecidedLater = false,
  onChange,
}: {
  syncMode: GitHubSyncMode;
  publishMode: GitHubPublishMode;
  canAutoPublish: boolean;
  /** A separate step asks how to publish, so it is not chosen here. */
  publishDecidedLater?: boolean;
  onChange: (modes: { syncMode: GitHubSyncMode; publishMode: GitHubPublishMode }) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <label className="space-y-1 text-xs text-slate-400">
        <span>{t('organizer.github.field.syncMode')}</span>
        <select
          value={syncMode}
          onChange={(e) => {
            const next = e.target.value as GitHubSyncMode;
            // Publishing pushes needs pushes to be synced.
            onChange({ syncMode: next, publishMode: next === 'manual' && publishMode === 'push' ? 'manual' : publishMode });
          }}
          className={inputClass}
        >
          <option value="push">{t('organizer.github.syncMode.push')}</option>
          <option value="manual">{t('organizer.github.syncMode.manual')}</option>
        </select>
      </label>
      {publishDecidedLater ? (
        <p className="self-end pb-2 text-xs leading-relaxed text-amber-200">{t('organizer.github.autoPublish.nextStep')}</p>
      ) : (
        <label className="space-y-1 text-xs text-slate-400">
          <span>{t('organizer.github.field.publishMode')}</span>
          <select
            value={publishMode}
            disabled={!canAutoPublish}
            onChange={(e) => {
              const next = e.target.value as GitHubPublishMode;
              onChange({ syncMode: next === 'push' ? 'push' : syncMode, publishMode: next });
            }}
            className={inputClass}
          >
            <option value="manual">{t('organizer.github.publishMode.manual')}</option>
            {canAutoPublish && <option value="push">{t('organizer.github.publishMode.push')}</option>}
            {canAutoPublish && <option value="release">{t('organizer.github.publishMode.release')}</option>}
          </select>
        </label>
      )}
      <p className="text-xs leading-relaxed text-slate-400 md:col-span-2">
        {t(canAutoPublish ? 'organizer.github.modesNoteOrg' : 'organizer.github.modesNotePersonal')}
      </p>
    </div>
  );
}

/**
 * The last step of changing the source of a project that publishes automatically: whether that goes on
 * is decided on its own, with neither answer chosen in advance.
 */
export function AutoPublishStep({
  autoPublish,
  source,
  syncMode,
  decision,
  busy,
  onDecide,
  onConfirm,
  onBack,
  onCancel,
}: {
  autoPublish: GitHubAutoPublish;
  /** The new repository, branch and folder. */
  source: string;
  syncMode: GitHubSyncMode;
  decision: AutoPublishDecision | null;
  busy: string | null;
  onDecide: (decision: AutoPublishDecision) => void;
  onConfirm: () => void;
  onBack: () => void;
  onCancel: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const canContinue = canContinueAutoPublish(autoPublish, syncMode);
  const mode = t(`organizer.github.publishMode.${autoPublish.publishMode}`);
  return (
    <fieldset className="space-y-3 rounded-xl border border-amber-500/45 bg-amber-950/25 p-3 text-xs text-amber-100">
      <legend className="px-1 text-sm font-bold">{t('organizer.github.autoPublish.heading')}</legend>
      <p className="leading-relaxed">{t('organizer.github.autoPublish.question', { mode, source })}</p>
      {(['manual', 'continue'] as const).map((option) => (
        <label key={option} className="flex items-start gap-2 rounded-lg border border-slate-700 bg-[#0b0f19] p-3 text-slate-200">
          <input
            type="radio"
            name="auto-publish"
            value={option}
            checked={decision === option}
            disabled={busy !== null || (option === 'continue' && !canContinue)}
            onChange={() => onDecide(option)}
            className="mt-0.5 h-4 w-4 accent-amber-500"
          />
          <span className="space-y-0.5">
            <span className="block font-semibold">{t(`organizer.github.autoPublish.${option}`, { mode })}</span>
            <span className="block text-xs text-slate-400">{t(`organizer.github.autoPublish.${option}Note`)}</span>
          </span>
        </label>
      ))}
      {!canContinue && <p>{t('organizer.github.autoPublish.needsPushSync')}</p>}
      <div className="flex flex-wrap gap-2">
        <Button
          tone="primary"
          icon={CheckCircle2}
          busy={busy === 'confirm'}
          disabled={busy !== null || decision === null || (decision === 'continue' && !canContinue)}
          onClick={onConfirm}
        >
          {t('organizer.github.applySource')}
        </Button>
        <Button disabled={busy !== null} onClick={onBack}>
          {t('organizer.github.autoPublish.back')}
        </Button>
        <Button disabled={busy !== null} onClick={onCancel}>
          {t('common.cancel')}
        </Button>
      </div>
    </fieldset>
  );
}

/**
 * Reads and checks a branch, then confirms exactly what was shown. If the current link publishes
 * automatically, a further step asks about that before anything is sent.
 */
function ConnectSection({
  status,
  project,
  allowed,
  onConfirmed,
  onStale,
}: {
  status: GitHubSyncStatus;
  project: ProjectDetail;
  allowed: boolean;
  onConfirmed: (project: ProjectDetail) => void;
  onStale: () => Promise<void>;
}): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale } = useApp();
  const { busy, run } = useAction();
  const { link, grant } = status;
  const repositories = grant?.repositories ?? [];
  const keyOf = (repo: { installationId: number; repositoryId: number }) => `${repo.installationId}:${repo.repositoryId}`;
  const initial = repositories.find((repo) => link && keyOf(repo) === keyOf(link)) ?? repositories[0];
  const [repoKey, setRepoKey] = useState(initial ? keyOf(initial) : '');
  const [branch, setBranch] = useState(link?.branch ?? initial?.defaultBranch ?? 'main');
  const [directory, setDirectory] = useState(link?.directory ?? '');
  const [modes, setModes] = useState<{ syncMode: GitHubSyncMode; publishMode: GitHubPublishMode }>({
    syncMode: link?.syncMode ?? 'push',
    // Never taken over from the current link: `AutoPublishStep` asks about that.
    publishMode: 'manual',
  });
  const [askingAutoPublish, setAskingAutoPublish] = useState(false);
  const [decision, setDecision] = useState<AutoPublishDecision | null>(null);
  const [prepared, setPrepared] = useState<GitHubCandidateResponse | null>(null);
  const [errors, setErrors] = useState<GitHubCandidateResponse['diagnostics']>([]);
  const [confirmed, setConfirmed] = useState(false);
  const repository = repositories.find((repo) => keyOf(repo) === repoKey) ?? initial;
  const switching = project.management === 'rbd';

  const reset = () => {
    setPrepared(null);
    setErrors([]);
    setConfirmed(false);
    setAskingAutoPublish(false);
    setDecision(null);
  };

  const prepare = (e: React.FormEvent) => {
    e.preventDefault();
    if (!repository) return;
    reset();
    void run(
      'prepare',
      async () =>
        setPrepared(
          await prepareGitHubSource(project.id, {
            installationId: repository.installationId,
            repositoryId: repository.repositoryId,
            branch: branch.trim(),
            directory: directory.trim(),
          }),
        ),
      {
        onError: (error) => {
          if (error instanceof ApiClientError) setErrors(error.details?.diagnostics ?? []);
        },
      },
    );
  };

  const confirm = () => {
    const confirmation = prepared && sourceConfirmation(prepared, modes, decision);
    if (!confirmation) return;
    void run(
      'confirm',
      async () => onConfirmed(await confirmGitHubSource(project.id, confirmation)),
      {
        success: t('organizer.github.linkCreated'),
        onError: (error) => {
          if (error instanceof ApiClientError && ['project_changed', 'candidate_expired', 'auto_publish_confirmation_required'].includes(error.code)) {
            reset();
            void onStale();
          }
        },
      },
    );
  };

  return (
    <Panel
      title={t(link ? 'organizer.github.changeHeading' : 'organizer.github.connectHeading')}
      icon={ExternalLink}
      description={t('organizer.github.permissionsNote')}
    >
      <div className="flex flex-wrap items-center gap-2">
        {allowed ? (
          <a href={githubConnectUrl(project.id)} className={buttonClass('info')}>
            <ExternalLink className="h-3.5 w-3.5" />
            {t(grant ? 'organizer.github.reauthorize' : 'organizer.github.authorize')}
          </a>
        ) : (
          <Button tone="info" icon={ExternalLink} disabled>
            {t('organizer.github.authorize')}
          </Button>
        )}
        {status.canInstall && allowed && (
          <a href={githubConnectUrl(project.id, true)} className={buttonClass()}>
            {t('organizer.github.install')}
          </a>
        )}
        {grant && (
          <span className="text-xs text-slate-400">
            {t('organizer.github.grantInfo', {
              login: grant.githubLogin,
              count: grant.repositories.length,
              time: new Date(grant.expiresAt).toLocaleTimeString(),
            })}
          </span>
        )}
      </div>
      {grant && repositories.length === 0 && (
        <p className="text-xs text-amber-200">{t('organizer.github.noRepositories')}</p>
      )}

      {repository && (
        <form onSubmit={prepare} className="grid gap-2.5 md:grid-cols-3">
          <label className="space-y-1 text-xs text-slate-400">
            <span>{t('organizer.github.field.repository')}</span>
            <select
              value={keyOf(repository)}
              onChange={(e) => {
                setRepoKey(e.target.value);
                const next = repositories.find((repo) => keyOf(repo) === e.target.value);
                if (next) setBranch(next.defaultBranch);
                reset();
              }}
              className={inputClass}
            >
              {repositories.map((repo) => (
                <option key={keyOf(repo)} value={keyOf(repo)}>
                  {repo.fullName}
                  {repo.private ? ` (${t('organizer.github.private')})` : ''}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-xs text-slate-400">
            <span>{t('organizer.github.field.branch')}</span>
            <input
              required
              value={branch}
              onChange={(e) => {
                setBranch(e.target.value);
                reset();
              }}
              className={`font-mono ${inputClass}`}
            />
          </label>
          <label className="space-y-1 text-xs text-slate-400">
            <span>{t('organizer.github.field.directory')}</span>
            <input
              value={directory}
              onChange={(e) => {
                setDirectory(e.target.value);
                reset();
              }}
              placeholder={t('organizer.github.field.directoryPlaceholder')}
              className={`font-mono ${inputClass}`}
            />
          </label>
          <div className="md:col-span-3">
            <Button type="submit" tone="info" icon={RefreshCw} busy={busy === 'prepare'} disabled={busy !== null || !allowed}>
              {t('organizer.github.prepare')}
            </Button>
          </div>
        </form>
      )}

      {errors.length > 0 && (
        <Notice tone="error" title={t('organizer.github.prepareInvalid')}>
          <Diagnostics items={errors} />
        </Notice>
      )}

      {prepared && (
        <div className="space-y-3 border-t border-slate-800 pt-3">
          <p className="text-xs text-slate-300">
            {t('organizer.github.candidate', {
              repository: prepared.candidate.repositoryFullName,
              branch: prepared.candidate.branch,
              sha: shortSha(prepared.candidate.commitSha),
              files: prepared.candidate.fileCount,
              time: new Date(prepared.candidate.expiresAt).toLocaleTimeString(),
            })}
          </p>
          {prepared.replacesUnusableDraft && <Notice tone="warning">{t('organizer.github.replacesUnusable')}</Notice>}
          <PublicationReviewPanel
            review={prepared.review}
            locale={gameLocale}
            title={t('organizer.github.candidateReview')}
            description={t('organizer.github.candidateReviewNote')}
          />
          {prepared.diff && <RulesetDiffView diff={prepared.diff} locale={gameLocale} />}
          {prepared.autoPublish && askingAutoPublish ? (
            <AutoPublishStep
              autoPublish={prepared.autoPublish}
              source={`${prepared.candidate.repositoryFullName}@${prepared.candidate.branch}${prepared.candidate.directory && `/${prepared.candidate.directory}`}`}
              syncMode={modes.syncMode}
              decision={decision}
              busy={busy}
              onDecide={setDecision}
              onConfirm={confirm}
              onBack={() => {
                setAskingAutoPublish(false);
                setDecision(null);
              }}
              onCancel={reset}
            />
          ) : (
            <>
              <ModeFields
                {...modes}
                canAutoPublish={status.canAutoPublish}
                publishDecidedLater={prepared.autoPublish !== null}
                onChange={setModes}
              />
              <label className="flex items-start gap-2 rounded-xl border border-amber-500/45 bg-amber-950/25 p-3 text-xs font-semibold text-amber-100">
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(e) => setConfirmed(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-amber-500"
                />
                <span>
                  {t(
                    switching
                      ? 'organizer.github.confirmSwitch'
                      : prepared.endsAccess
                        ? 'organizer.github.confirmChange'
                        : 'organizer.github.confirmReconnect',
                  )}
                </span>
              </label>
              <div className="flex flex-wrap gap-2">
                {prepared.autoPublish ? (
                  <Button tone="primary" disabled={busy !== null || !confirmed} onClick={() => setAskingAutoPublish(true)}>
                    {t('organizer.github.autoPublish.next')}
                  </Button>
                ) : (
                  <Button tone="primary" icon={CheckCircle2} busy={busy === 'confirm'} disabled={busy !== null || !confirmed} onClick={confirm}>
                    {t(switching ? 'organizer.github.createLink' : 'organizer.github.applySource')}
                  </Button>
                )}
                <a href={`https://github.com/${prepared.candidate.repositoryFullName}/commit/${prepared.candidate.commitSha}`} target="_blank" rel="noreferrer noopener" className={buttonClass()}>
                  <ExternalLink className="h-3.5 w-3.5" />
                  {t('organizer.github.openCommit')}
                </a>
                <Button disabled={busy !== null} onClick={reset}>
                  {t('common.cancel')}
                </Button>
              </div>
            </>
          )}
        </div>
      )}
    </Panel>
  );
}

function LinkCard({
  link,
  projectId,
  canManage,
  allowed,
  hasGrant,
  canAutoPublish,
  busy,
  act,
  changingSource,
  onChangeSource,
}: {
  link: GitHubLink;
  projectId: string;
  canManage: boolean;
  allowed: boolean;
  hasGrant: boolean;
  canAutoPublish: boolean;
  busy: string | null;
  act: (key: string, action: () => Promise<unknown>, success: string) => void;
  changingSource: boolean;
  onChangeSource: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const [modes, setModes] = useState({ syncMode: link.syncMode, publishMode: link.publishMode });
  const modesChanged = modes.syncMode !== link.syncMode || modes.publishMode !== link.publishMode;

  return (
    <div className="space-y-3 rounded-xl border border-slate-800 bg-[#0b0f19] p-4 text-xs">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-sky-200">
              {link.repositoryFullName}@{link.branch}
              {link.directory ? `/${link.directory}` : ''}
            </span>
            <Badge>{t(`organizer.github.syncMode.${link.syncMode}`)}</Badge>
            <Badge>{t(`organizer.github.publishMode.${link.publishMode}`)}</Badge>
            {link.enabled ? (
              <Badge tone="good">
                <CheckCircle2 className="h-3 w-3" />
                {t('organizer.github.enabled')}
              </Badge>
            ) : (
              <Badge tone="warning">
                <Pause className="h-3 w-3" />
                {t('organizer.github.paused', { reason: pausedReasonText(link.pausedReason, t) })}
              </Badge>
            )}
          </div>
          <p className="text-xs text-slate-400">
            {t('organizer.github.responsible', {
              user: link.responsibleUsername ?? '—',
              login: link.linkedGithubLogin || '—',
            })}
          </p>
          <p className="text-xs text-slate-400">
            {t('organizer.github.lastSynced', {
              sha: shortSha(link.lastSyncedSha),
              time: link.lastSyncedAt ? new Date(link.lastSyncedAt).toLocaleString() : '—',
            })}
          </p>
          {link.lastErrorCode && (
            <p className="flex items-start gap-1 text-xs text-rose-300">
              <XCircle className="mt-0.5 h-3 w-3 shrink-0" />
              <span>
                <span className="font-mono">{link.lastErrorCode}</span>
                {link.lastErrorMessage ? ` — ${link.lastErrorMessage}` : ''}
              </span>
            </p>
          )}
          {link.pendingApprovals > 0 && (
            <p className="flex items-center gap-1 text-xs font-semibold text-amber-200">
              <ShieldAlert className="h-3 w-3" />
              {t('organizer.github.pendingApprovals', { count: link.pendingApprovals })}
            </p>
          )}
        </div>
        {link.latestRun && <StatusBadge status={link.latestRun.status} />}
      </div>

      {canManage && (
        <>
          <div className="flex flex-wrap gap-1.5">
            <Button
              tone="info"
              icon={RefreshCw}
              busy={busy === 'sync'}
              disabled={busy !== null || !link.enabled || !allowed}
              onClick={() => act('sync', () => syncGitHubLink(projectId), t('organizer.github.syncQueued'))}
            >
              {t('organizer.github.syncNow')}
            </Button>
            {link.publishMode === 'release' && (
              <Button
                tone="primary"
                icon={Send}
                busy={busy === 'release'}
                disabled={busy !== null || !link.enabled || !allowed}
                onClick={() => {
                  if (!window.confirm(t('organizer.github.publishReleaseConfirm', { repository: link.repositoryFullName }))) return;
                  act('release', () => publishLatestRelease(projectId), t('organizer.github.publishReleaseQueued'));
                }}
              >
                {t('organizer.github.publishRelease')}
              </Button>
            )}
            {link.enabled ? (
              <Button
                icon={Pause}
                busy={busy === 'pause'}
                disabled={busy !== null}
                onClick={() => act('pause', () => updateGitHubLink(projectId, { enabled: false }), t('organizer.github.pausedToast'))}
              >
                {t('organizer.github.pause')}
              </Button>
            ) : (
              <Button
                icon={Play}
                busy={busy === 'resume'}
                disabled={busy !== null || !allowed || !hasGrant}
                onClick={() => act('resume', () => updateGitHubLink(projectId, { enabled: true }), t('organizer.github.resumedToast'))}
              >
                {t('organizer.github.resume')}
              </Button>
            )}
            <Button disabled={!allowed} aria-expanded={changingSource} onClick={onChangeSource}>
              {t('organizer.github.edit')}
            </Button>
            <Button
              tone="danger"
              icon={Trash2}
              busy={busy === 'delete'}
              disabled={busy !== null}
              onClick={() => {
                if (!window.confirm(t('organizer.github.deleteConfirm'))) return;
                act('delete', () => deleteGitHubLink(projectId), t('organizer.github.deleted'));
              }}
            >
              {t('organizer.github.delete')}
            </Button>
          </div>
          <p className="text-xs leading-relaxed text-slate-400">{t('organizer.github.syncNowNote')}</p>

          <div className="space-y-2 border-t border-slate-800 pt-3">
            <ModeFields {...modes} canAutoPublish={canAutoPublish} onChange={setModes} />
            {modesChanged && (
              <Button
                tone="primary"
                busy={busy === 'modes'}
                disabled={busy !== null || !allowed || !hasGrant}
                onClick={() => act('modes', () => updateGitHubLink(projectId, modes), t('organizer.github.saved'))}
              >
                {t('common.save')}
              </Button>
            )}
            {!hasGrant && allowed && (
              <p className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                {t('organizer.github.grantNeeded')}
                <a href={githubConnectUrl(projectId)} className="font-semibold text-sky-300 underline">
                  {t('organizer.github.authorize')}
                </a>
              </p>
            )}
          </div>
        </>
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
    'project_inactive',
  ];
  return reason && known.includes(reason) ? t(`organizer.github.pauseReason.${reason}`) : (reason ?? '—');
}

function RunHistory({
  projectId,
  canManage,
  refreshKey,
  onChanged,
}: {
  projectId: string;
  canManage: boolean;
  /** Changes when a run starts or finishes. */
  refreshKey: string;
  onChanged: () => Promise<void>;
}): React.JSX.Element {
  const { t } = useI18n();
  const { showToast } = useApp();
  const errorMessage = useErrorMessage();
  const [runs, setRuns] = useState<GitHubSyncRun[] | null>(null);
  const [openRunId, setOpenRunId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const list = await listGitHubRuns(projectId);
      setRuns(list);
      const waiting = list.find((r) => r.status === 'awaiting_approval');
      if (waiting) setOpenRunId((current) => current ?? waiting.id);
    } catch (err) {
      showToast(errorMessage(err, t('organizer.github.loadFailed')), 'error');
    }
  }, [projectId, showToast, errorMessage, t]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  if (!runs) {
    return <Loader2 className="h-4 w-4 animate-spin text-slate-500" />;
  }
  if (runs.length === 0) return <p className="text-xs text-slate-400">{t('organizer.github.noRuns')}</p>;

  return (
    <ul className="space-y-1.5">
      {runs.map((run) => (
        <li key={run.id} className="rounded-lg border border-slate-800 bg-[#070a10] px-3 py-2">
          <button
            type="button"
            onClick={() => setOpenRunId((current) => (current === run.id ? null : run.id))}
            className="flex w-full flex-wrap items-center justify-between gap-2 text-left"
          >
            <span className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
              <StatusBadge status={run.status} />
              <span>
                {t(`organizer.github.purpose.${run.purpose}`)} · {t(`organizer.github.source.${run.source}`)}
              </span>
              <span className="font-mono text-slate-400">{shortSha(run.commitSha ?? run.eventSha)}</span>
              {run.releaseTag && <span className="font-mono text-slate-400">{run.releaseTag}</span>}
              {run.versionTag && <span className="font-mono text-emerald-300">{run.versionTag}</span>}
              {run.commitMessage && <span className="max-w-[18rem] truncate text-slate-400">{run.commitMessage}</span>}
            </span>
            <span className="text-xs text-slate-400">{new Date(run.createdAt).toLocaleString()}</span>
          </button>
          {run.errorCode === 'content_unchanged' && (
            <p className="mt-1 text-xs text-slate-400">{t('organizer.github.contentUnchanged')}</p>
          )}
          {run.errorCode && run.status !== 'unchanged' && (
            <p className="mt-1 text-xs text-rose-300">
              <span className="font-mono">{run.errorCode}</span>
              {run.errorMessage ? ` — ${run.errorMessage}` : ''}
            </p>
          )}
          {openRunId === run.id && (
            <RunDetail
              projectId={projectId}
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
  projectId,
  runId,
  canManage,
  onDecided,
}: {
  projectId: string;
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
      setDetail(await getGitHubRun(projectId, runId));
    } catch (err) {
      showToast(errorMessage(err, t('organizer.github.loadFailed')), 'error');
    }
  }, [projectId, runId, showToast, errorMessage, t]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!detail) return <Loader2 className="mt-2 h-4 w-4 animate-spin text-slate-500" />;
  const waiting = detail.status === 'awaiting_approval';
  const hotfixConflict = detail.approvalReasons.includes('hotfix_conflict');

  const approve = async () => {
    setDeciding(true);
    try {
      const result = await approveGitHubRun(projectId, runId, {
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
        // Nothing is left to approve here: show what replaced it.
        if (err instanceof ApiClientError && ['approval_outdated', 'run_not_awaiting_approval'].includes(err.code)) {
          await onDecided();
        }
      }
    } finally {
      setDeciding(false);
    }
  };

  const reject = async () => {
    setDeciding(true);
    try {
      await rejectGitHubRun(projectId, runId);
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
        <div className="space-y-1 rounded-lg border border-amber-500/40 bg-amber-950/25 p-3 text-xs text-amber-100">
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
      <Diagnostics items={detail.diagnostics} />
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
            <label className="flex items-start gap-2 text-xs text-amber-100">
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
      <p className="text-xs text-slate-400">
        {t('organizer.github.runMeta', { attempts: detail.attempts })}
      </p>
    </div>
  );
}
