import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { unpackBundleZip } from '@rbd/core';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import {
  ArrowLeft,
  Bookmark,
  BookOpen,
  Bot,
  CalendarClock,
  Copy,
  Download,
  Eye,
  FilePenLine,
  FileStack,
  GitBranch,
  GitCompare,
  Link2,
  Pencil,
  RefreshCw,
  RotateCcw,
  Send,
  Settings2,
  Trash2,
  Upload,
  Users,
} from 'lucide-react';
import { Diagnostics } from '../components/Diagnostics';
import { DocsLink } from '../components/DocsLink';
import { EligibilityReasons, ReconfirmButton, useDiscordRedirectNotice } from '../components/DiscordEligibilityPanel';
import { HotfixSummary } from '../components/HotfixRulings';
import { LoginPrompt } from '../components/LoginPrompt';
import { ProjectGitHubPanel, useGitHubRedirectNotice } from '../components/ProjectGitHubPanel';
import { ProjectHistoryPanel, SnapshotLine } from '../components/ProjectHistory';
import { OpenLivePage, ProjectLiveSummary, UnpublishedBadge } from '../components/ProjectLive';
import { ProjectMembersPanel } from '../components/ProjectMembersPanel';
import { ProjectMcpPanel } from '../components/ProjectMcpPanel';
import { defaultPublishTarget, ProjectPublishPanel, publishBlocker } from '../components/ProjectPublishPanel';
import { type LiveSettings, ProjectVisibilityPanel, useLiveSettings } from '../components/ProjectVisibility';
import { PublicationReviewPanel } from '../components/PublicationReview';
import { RulesetDiffView } from '../components/RulesetDiffView';
import { TemporaryEventCard } from '../components/TemporaryEventCard';
import { Badge, Button, buttonClass, inputClass, Loading, Notice, Panel, SELECTED_TAB, ZipButton } from '../components/ui';
import { useI18n } from '../i18n';
import {
  ApiClientError,
  clearProjectBaseline,
  compareProject,
  copyProject,
  createShareLink,
  deleteProject,
  deleteProjectSnapshot,
  getProject,
  isUnanswered,
  listMyEphemeralEvents,
  projectExportUrl,
  reactivateProject,
  renameProject,
  restoreProject,
  revokeShareLink,
  setProjectBaseline,
  uploadProject,
} from '../lib/api';
import { useApp } from '../lib/context';
import { loadProjectDraft, storeProjectDraft } from '../lib/draftStorage';
import { formatDate, formatDateTime, useErrorMessage } from '../lib/eligibility';
import { clearProjectFormDrafts, loadSettingsDraft, settingsTarget, storeFormDraft, useKeptInput } from '../lib/formDraft';
import { isSnapshotId } from '../lib/projectPreview';
import { type EditBlocker, editBlocker, keepComparisons, PROJECT_SLUG, unmetForProject, unmetForSharing } from '../lib/projects';
import type { CompareBase, CompareRef, ProjectComparison, ProjectDetail, ProjectSnapshot, PublishTarget, SnapshotId, SnapshotName } from '../lib/types';
import { useAction } from '../lib/useAction';
import { usePageParams } from '../lib/usePageParams';
import { useReturnClick, useReturnTo } from '../lib/useReturn';

type ProjectTab = 'files' | 'publish' | 'events' | 'mcp' | 'github' | 'members' | 'settings';

const TABS = [
  { id: 'files', icon: FileStack },
  { id: 'publish', icon: Send },
  { id: 'events', icon: CalendarClock },
  { id: 'mcp', icon: Bot },
  { id: 'github', icon: GitBranch },
  { id: 'members', icon: Users },
  { id: 'settings', icon: Settings2 },
] as const satisfies ReadonlyArray<{ id: ProjectTab; icon: unknown }>;
/** Invited editors work on the files. The rest is for the project's own people, and the server refuses it. */
const GUEST_TABS: readonly ProjectTab[] = ['files', 'mcp', 'members'];

interface PanelProps {
  project: ProjectDetail;
  /** The person may change the project; the server has the last word. */
  canAuthor: boolean;
  onProject: (project: ProjectDetail) => void;
  onReload: () => Promise<void>;
}

export function ProjectPage(): React.JSX.Element {
  const { t } = useI18n();
  const { projectId } = useParams({ strict: false });
  const { auth } = useApp();
  useDiscordRedirectNotice();
  if (auth.loading) return <Loading label={t('common.loading')} />;
  if (!auth.authenticated) {
    return (
      <Panel title={t('workspace.heading')}>
        <LoginPrompt message={t('workspace.loginFirst')} />
      </Panel>
    );
  }
  return <ProjectView key={`${auth.user?.id}:${projectId}`} projectId={projectId ?? ''} />;
}

function ProjectView({ projectId }: { projectId: string }): React.JSX.Element {
  const { t, locale } = useI18n();
  const { auth, showToast } = useApp();
  const errorMessage = useErrorMessage();
  const { busy, run } = useAction();
  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [params, setParams] = usePageParams();
  const [firstTab] = useState<ProjectTab>(() => (new URLSearchParams(window.location.search).has('github') ? 'github' : 'files'));
  const setTab = (id: ProjectTab) => setParams({ tab: id });
  const [target, setTarget] = useState<PublishTarget | null>(null);
  useGitHubRedirectNotice();
  const userId = auth.user?.id ?? '';
  const unsaved = useMemo(() => loadProjectDraft(userId, projectId), [userId, projectId]);

  const live = useLiveSettings(project);

  // Only the newest answer counts, so that a slow reload never hides a later change.
  const sequence = useRef(0);
  const update = useCallback((next: ProjectDetail) => {
    sequence.current += 1;
    setProject((previous) => keepComparisons(next, previous));
  }, []);
  const load = useCallback(async () => {
    const own = ++sequence.current;
    try {
      const next = await getProject(projectId);
      if (own === sequence.current) {
        setProject(next);
        setFailure(null);
      }
    } catch (err) {
      const message = errorMessage(err, t('workspace.loadFailed'));
      if (err instanceof ApiClientError && err.status === 404) {
        setProject(null);
        setFailure(t('workspace.notFound'));
      } else {
        setFailure(message);
        showToast(message, 'error');
      }
    }
  }, [projectId, showToast, errorMessage, t]);

  useEffect(() => {
    void load();
    // MCP clients and GitHub change the files elsewhere: look again when the person comes back.
    const onFocus = () => void load();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [load]);

  if (!project) {
    return failure ? (
      <Notice tone="error">
        <p>{failure}</p>
        <Link to="/workspace" className="font-semibold underline">
          {t('workspace.back')}
        </Link>
      </Notice>
    ) : (
      <Loading label={t('common.loading')} />
    );
  }

  const inactive = project.inactivity?.inactive ?? false;
  const unmet = unmetForProject(project, auth);
  const suspended = project.owner.suspended ?? false;
  const canAuthor = !inactive && !unmet && !suspended;
  const blocker = editBlocker(project, auth);
  const props: PanelProps = { project, canAuthor, onProject: update, onReload: load };
  const tabs = TABS.filter(({ id }) =>
    project.isGuest ? GUEST_TABS.includes(id) : id !== 'events' || project.owner.kind === 'personal',
  );
  const tab = (tabs.find(({ id }) => id === params.tab) ?? tabs.find(({ id }) => id === firstTab))?.id ?? 'files';

  return (
    <div className="space-y-4">
      <ProjectHeader
        project={project}
        live={live}
        blocker={blocker}
        unsavedEdits={unsaved?.draft.steps.length ?? 0}
        onPublishTab={() => setTab('publish')}
        onRefresh={() => void load()}
      />

      {inactive && project.inactivity && (
        <Notice tone="warning" title={t('workspace.inactive.title')}>
          <p>{t('workspace.inactive.body', { date: formatDate(project.inactivity.deletedAt, locale) })}</p>
          <Button
            tone="primary"
            busy={busy === 'reactivate'}
            disabled={busy !== null || unmet !== null || project.isGuest}
            onClick={() =>
              void run('reactivate', async () => update(await reactivateProject(project.id)), {
                success: t('workspace.inactive.done'),
              })
            }
          >
            {t('workspace.inactive.reactivate')}
          </Button>
        </Notice>
      )}
      {unmet && (
        <Notice tone="warning" title={t('workspace.notEligible')}>
          <EligibilityReasons eligibility={unmet} />
        </Notice>
      )}
      {suspended && <Notice tone="error">{t(project.owner.kind === 'org' ? 'organizer.moderation.suspendedBody' : 'workspace.ownerSuspended')}</Notice>}
      {project.sourceErrorCode && (
        <Notice tone="error" title={t('workspace.sourceUnreadable')}>
          <p>
            <span className="font-mono">{project.sourceErrorCode}</span> — {t('workspace.lastGoodStays')}
          </p>
        </Notice>
      )}
      {project.published?.behindLive && (
        <Notice tone="warning">{t('workspace.behindLive', { version: project.published.version.versionTag })}</Notice>
      )}

      <div role="tablist" aria-label={project.name} className="flex gap-1.5 overflow-x-auto pb-1">
        {tabs.map(({ id, icon: Icon }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-semibold ${
              tab === id
                ? SELECTED_TAB
                : 'border-slate-800 bg-[#111623] text-slate-300 hover:border-slate-600'
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            {t(`workspace.tab.${id}`)}
            {id === 'events' && ` (${project.events.length})`}
          </button>
        ))}
      </div>

      {tab === 'files' && <FilesTab {...props} />}
      {tab === 'publish' && (
        <>
          <SharePanel project={project} canAuthor={canAuthor} onReload={load} />
          <ProjectPublishPanel
            project={project}
            canPublish={canAuthor}
            target={target ?? defaultPublishTarget(project)}
            onTarget={setTarget}
            onProject={update}
            onReload={load}
          />
        </>
      )}
      {tab === 'events' && (
        <EventsTab
          {...props}
          onPublish={(next) => {
            setTarget(next);
            setTab('publish');
          }}
        />
      )}
      {tab === 'mcp' && <ProjectMcpPanel project={project} canConnect={canAuthor || (project.owner.kind === 'personal' && suspended && !inactive && !unmet)} />}
      {tab === 'github' && (
        <ProjectGitHubPanel project={project} canAuthor={canAuthor} onProject={update} onReload={load} />
      )}
      {tab === 'members' && <ProjectMembersPanel project={project} canAuthor={canAuthor} />}
      {tab === 'settings' && <SettingsTab {...props} live={live} />}
    </div>
  );
}

/** What the project is, what players can open now, and the ways into the rules. */
export function ProjectHeader({
  project,
  live,
  blocker,
  unsavedEdits,
  onPublishTab,
  onRefresh,
}: {
  project: ProjectDetail;
  live: Pick<LiveSettings, 'ruleset' | 'failed'>;
  /** Why the person cannot edit the rules here, if so. */
  blocker: EditBlocker | null;
  /** Edits that only this browser has. */
  unsavedEdits: number;
  onPublishTab: () => void;
  onRefresh: () => void;
}): React.JSX.Element {
  const { t, locale } = useI18n();
  const onReturn = useReturnClick();
  const { published, share } = project;
  // Each event says so itself, below.
  const isChanged = project.owner.kind === 'org' && (published?.hasUnpublishedChanges ?? true);
  const preview = { to: '/workspace/$projectId/preview', params: { projectId: project.id } } as const;
  return (
    <section className="space-y-3 rounded-2xl border border-slate-800 bg-[#111623] p-4 sm:p-5">
      <Link to="/workspace" onClick={onReturn} className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-slate-200">
        <ArrowLeft className="h-3.5 w-3.5" />
        {t('workspace.back')}
      </Link>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1.5">
          <h1 className="break-words text-lg font-bold text-slate-100">{project.name}</h1>
          <p className="text-xs text-slate-400">
            {project.owner.kind === 'org' ? project.owner.orgName : t(project.isGuest ? 'workspace.shared' : 'workspace.personal')} ·{' '}
            <span className="font-mono">{project.slug}</span> · {t('workspace.revision', { revision: project.revision })}
          </p>
          <div className="flex flex-wrap gap-1.5">
            <Badge tone={project.management === 'github' ? 'info' : 'neutral'}>{t(`workspace.management.${project.management}`)}</Badge>
            {publishBlocker(project) && <Badge tone="bad">{t('workspace.state.invalid')}</Badge>}
            {isChanged && <UnpublishedBadge onlyFiles={published?.onlyFilesChanged ?? false} />}
            {project.owner.kind === 'org' && (
              <Badge tone={published ? 'good' : 'neutral'}>{published ? published.version.versionTag : t('workspace.unpublished')}</Badge>
            )}
            {/* Invited editors have no Publish tab, where the link is managed. */}
            {share && !project.isGuest && (
              <button
                type="button"
                onClick={onPublishTab}
                className="inline-flex items-center gap-1 rounded-full border border-sky-500/40 bg-sky-950/40 px-2 py-0.5 text-xs font-semibold text-sky-200 transition hover:bg-sky-900/50"
              >
                <Link2 className="h-3 w-3" aria-hidden="true" />
                {t('workspace.share.badge', {
                  date: new Date(share.expiresAt).toLocaleDateString(locale, { month: 'numeric', day: 'numeric' }),
                })}
              </button>
            )}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {project.good && (
            <>
              <Link {...preview} search={blocker ? {} : { edit: 1 }} className={buttonClass('primary')}>
                {blocker ? <BookOpen className="h-3.5 w-3.5" /> : <FilePenLine className="h-3.5 w-3.5" />}
                {t(blocker ? 'workspace.viewRules' : 'workspace.editRules')}
              </Link>
              {/* Only Edit Mode shows the edits that are not saved yet. */}
              <Link {...preview} search={{ ...(unsavedEdits > 0 && !blocker && { edit: 1 }), mode: 'player' }} className={buttonClass('info')}>
                <Eye className="h-3.5 w-3.5" />
                {t('studio.mode.player')}
              </Link>
            </>
          )}
          <Button icon={RefreshCw} onClick={onRefresh}>
            {t('common.refresh')}
          </Button>
        </div>
      </div>
      <ProjectLiveSummary project={project} live={live} onPublishTab={onPublishTab} />
      {/* The badge above says that GitHub manages the files. */}
      {blocker && blocker !== 'github' && <p className="text-xs text-slate-400">{t(`studio.edit.blocked.${blocker}`)}</p>}
      {unsavedEdits > 0 && project.good && (
        <Notice tone="warning" title={t('workspace.keptDraft')}>
          <p>{t('workspace.keptDraftNote', { count: unsavedEdits })}</p>
          <Link {...preview} search={blocker ? {} : { edit: 1 }} className={buttonClass('info')}>
            {blocker ? <BookOpen className="h-3.5 w-3.5" /> : <FilePenLine className="h-3.5 w-3.5" />}
            {t(blocker ? 'workspace.viewRules' : 'studio.edit.resume')}
          </Link>
        </Notice>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Files, versions and comparisons
// ---------------------------------------------------------------------------

function FilesTab({ project, canAuthor, onProject, onReload }: PanelProps): React.JSX.Element {
  const { t, locale } = useI18n();
  const { gameLocale, showToast } = useApp();
  const { busy, run } = useAction();
  const comparePanel = useRef<HTMLDivElement>(null);
  const [comparison, setComparison] = useState<{ base: CompareRef; baseName: string; revision: number; data: ProjectComparison } | null>(null);
  const writable = canAuthor && project.management === 'rbd';
  const shownComparison = comparison?.revision === project.revision ? comparison : null;

  /** Somebody else wrote first, or nobody knows what was written: show the newest state. */
  const onConflict = (error: unknown) => {
    if (isUnanswered(error) || (error instanceof ApiClientError && error.status === 409)) void onReload();
  };
  /** The server stores nothing when the files are those of the newest version. */
  const write = (request: () => Promise<ProjectDetail>, done: string) =>
    void run(
      'write',
      async () => {
        const next = await request();
        onProject(next);
        showToast(next.revision === project.revision ? t('workspace.unchanged') : done, 'success');
      },
      { onError: onConflict },
    );
  const restore = (from: 'good' | 'previous_good' | 'baseline' | 'published' | SnapshotId) => {
    if (!window.confirm(t('workspace.restoreConfirm'))) return;
    const chosen = isSnapshotId(from) ? { from: 'snapshot' as const, snapshotId: from } : { from };
    write(() => restoreProject(project.id, { ...chosen, expectedRevision: project.revision }), t('workspace.restored'));
  };
  const compare = (base: CompareRef) =>
    void run('compare', async () => {
      const data = await compareProject(project.id, base);
      const baseName = base === data.base?.id ? t('workspace.revision', { revision: data.base.revision }) : t(`workspace.snapshot.${base}`);
      setComparison({ base, baseName, revision: project.revision, data });
      // The history may be long, and the result stands below it.
      if (isSnapshotId(base)) requestAnimationFrame(() => comparePanel.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    });
  const setBaseline = (from: 'good' | 'previous_good' | 'published' | SnapshotId) => {
    const chosen = isSnapshotId(from) ? { from: 'snapshot' as const, snapshotId: from } : { from };
    void run('baseline', async () => onProject(await setProjectBaseline(project.id, chosen)), {
      success: t('workspace.baselineSet'),
      onError: onConflict,
    });
  };
  const deleteVersion = (id: SnapshotId) =>
    run('delete', () => deleteProjectSnapshot(project.id, id), { success: t('workspace.history.deleted'), onError: onConflict });

  const latestIsGood = project.source !== null && project.source.id === project.good?.id;
  const rows: Array<{ name: SnapshotName; snapshot: ProjectSnapshot | null }> = [
    { name: 'source', snapshot: project.source },
    // The same files twice say nothing: the newest row then stands for both.
    ...(latestIsGood ? [] : [{ name: 'good' as const, snapshot: project.good }]),
    { name: 'previous_good', snapshot: project.previousGood },
    { name: 'baseline', snapshot: project.baseline },
  ];
  const bases: CompareBase[] = [
    ...(project.previousGood ? (['previous_good'] as const) : []),
    ...(project.baseline ? (['baseline'] as const) : []),
    ...(project.published ? (['published'] as const) : []),
  ];

  return (
    <div className="space-y-4">
      <Panel
        title={t('workspace.files.heading')}
        icon={FileStack}
        description={t(project.management === 'github' ? 'workspace.files.githubNote' : 'workspace.files.rbdNote')}
        actions={
          <div className="flex flex-wrap items-center gap-3">
            <DocsLink page="schema/overview/" label={t('docs.schemaLink')} />
            {project.management === 'rbd' && (
              <ZipButton
                label={t('workspace.uploadZip')}
                icon={Upload}
                busy={busy === 'write'}
                disabled={busy !== null || !writable}
                onFile={(file) =>
                  write(async () => {
                    const files = unpackBundleZip(new Uint8Array(await file.arrayBuffer()));
                    return uploadProject(project.id, { files, expectedRevision: project.revision });
                  }, t('workspace.uploaded'))
                }
              />
            )}
          </div>
        }
      >
        {project.source && !project.source.valid && (
          <Notice tone="error" title={t('workspace.sourceInvalid')}>
            <p>{t('workspace.lastGoodStays')}</p>
          </Notice>
        )}
        <ul className="divide-y divide-slate-800 rounded-xl border border-slate-800 bg-[#0b0f19]">
          {rows.map(({ name, snapshot }) => (
            <li key={name} className="flex flex-wrap items-center justify-between gap-3 p-3 text-xs">
              <div className="min-w-0 space-y-1">
                <p className="font-bold text-slate-200">{t(`workspace.snapshot.${name}`)}</p>
                {snapshot ? <SnapshotLine snapshot={snapshot} /> : <p className="text-slate-400">{t('common.none')}</p>}
              </div>
              {snapshot && (
                <div className="flex flex-wrap gap-1.5">
                  {snapshot.valid && (
                    <Link
                      to="/workspace/$projectId/preview"
                      params={{ projectId: project.id }}
                      search={{ snapshot: name }}
                      className={buttonClass()}
                    >
                      <BookOpen className="h-3.5 w-3.5" />
                      {t('workspace.viewVersion')}
                    </Link>
                  )}
                  <a href={projectExportUrl(project.id, name)} download className={buttonClass()}>
                    <Download className="h-3.5 w-3.5" />
                    {t('workspace.exportZip')}
                  </a>
                  {name !== 'source' && snapshot.id !== project.source?.id && project.management === 'rbd' && (
                    <Button icon={RotateCcw} disabled={busy !== null || !writable} onClick={() => restore(name)}>
                      {t('workspace.restore')}
                    </Button>
                  )}
                  {(name === 'good' || name === 'previous_good' || (name === 'source' && latestIsGood)) && snapshot.id !== project.baseline?.id && (
                    <Button
                      icon={Bookmark}
                      disabled={busy !== null || !canAuthor}
                      onClick={() => setBaseline(name === 'source' ? 'good' : name)}
                    >
                      {t('workspace.useAsBaseline')}
                    </Button>
                  )}
                  {name === 'baseline' && (
                    <Button
                      icon={Trash2}
                      disabled={busy !== null || !canAuthor}
                      onClick={() => void run('baseline', async () => onProject(await clearProjectBaseline(project.id)), { onError: onConflict })}
                    >
                      {t('workspace.clearBaseline')}
                    </Button>
                  )}
                </div>
              )}
            </li>
          ))}
          {project.published && (
            <li className="flex flex-wrap items-center justify-between gap-3 p-3 text-xs">
              <div className="space-y-1">
                <p className="font-bold text-slate-200">{t('workspace.snapshot.published')}</p>
                <p className="text-slate-400">
                  <span className="font-mono">{project.published.version.versionTag}</span> ·{' '}
                  {formatDateTime(project.published.version.createdAt, locale)}
                </p>
                {project.published.version.hotfix && (
                  <div className="text-amber-100">
                    <p className="font-semibold">{t('hotfix.live')}</p>
                    <HotfixSummary hotfix={project.published.version.hotfix} />
                  </div>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {project.owner.kind === 'org' && <OpenLivePage orgSlug={project.owner.orgSlug} rulesetSlug={project.slug} />}
                {project.management === 'rbd' && (
                  <Button icon={RotateCcw} disabled={busy !== null || !writable} onClick={() => restore('published')}>
                    {t('workspace.restore')}
                  </Button>
                )}
                <Button icon={Bookmark} disabled={busy !== null || !canAuthor} onClick={() => setBaseline('published')}>
                  {t('workspace.useAsBaseline')}
                </Button>
              </div>
            </li>
          )}
        </ul>
        {project.source && <Diagnostics items={project.source.diagnostics} locale={gameLocale} />}
      </Panel>

      <ProjectHistoryPanel
        project={project}
        busy={busy !== null}
        canAuthor={canAuthor}
        compared={isSnapshotId(shownComparison?.base) ? shownComparison.base : null}
        onCompare={compare}
        onRestore={restore}
        onBaseline={setBaseline}
        onDelete={deleteVersion}
      />

      <div ref={comparePanel} className="scroll-mt-20">
        <Panel title={t('workspace.compare.heading')} icon={GitCompare}>
          {bases.length === 0 || !project.good ? (
            <p className="text-xs text-slate-400">{t('workspace.compare.none')}</p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {bases.map((base) => (
                <Button
                  key={base}
                  tone={shownComparison?.base === base ? 'info' : 'plain'}
                  aria-pressed={shownComparison?.base === base}
                  disabled={busy !== null}
                  onClick={() => compare(base)}
                >
                  {t(`workspace.snapshot.${base}`)}
                </Button>
              ))}
            </div>
          )}
          {shownComparison && (
            <div className="space-y-3">
              <PublicationReviewPanel
                review={shownComparison.data.review}
                locale={gameLocale}
                title={t('workspace.compare.title', { base: shownComparison.baseName })}
                description={t('workspace.compare.note', { revision: shownComparison.data.snapshot.revision })}
              />
              <RulesetDiffView diff={shownComparison.data.diff} locale={gameLocale} />
            </div>
          )}
        </Panel>
      </div>
    </div>
  );
}

export function SharePanel({ project, canAuthor, onReload }: Pick<PanelProps, 'project' | 'canAuthor' | 'onReload'>): React.JSX.Element {
  const { t, locale } = useI18n();
  const { showToast, auth } = useApp();
  const { busy, run } = useAction();
  // What the page already reports for the whole project is not repeated here.
  const unmet = canAuthor ? unmetForSharing(project, auth) : null;
  // The address is known only right after issuing it: the server keeps a hash.
  const [url, setUrl] = useState<string | null>(null);
  const share = project.share;

  const copy = (value: string) =>
    navigator.clipboard.writeText(value).then(
      () => showToast(t('explorer.share.copied'), 'success'),
      () => undefined,
    );

  return (
    <Panel title={t('workspace.share.heading')} icon={Link2} description={t('workspace.share.description')}>
      {share && (
        <p className="text-xs text-slate-300">
          {t('workspace.share.active', {
            date: formatDateTime(share.expiresAt, locale),
          })}
        </p>
      )}
      {unmet && (
        <Notice tone="warning" title={t('workspace.share.requirements')}>
          <EligibilityReasons eligibility={unmet} />
          <p>{t('workspace.share.requirementsHelp')}</p>
          <ReconfirmButton />
        </Notice>
      )}
      {share && url && (
        <Notice tone="warning" title={t('workspace.share.once')}>
          <div className="flex flex-wrap items-center gap-2">
            <input readOnly value={url} aria-label={t('workspace.share.heading')} onFocus={(e) => e.target.select()} className={`min-w-0 flex-1 font-mono ${inputClass}`} />
            <Button icon={Copy} onClick={() => void copy(url)}>
              {t('common.copy')}
            </Button>
          </div>
        </Notice>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          tone="info"
          icon={Link2}
          busy={busy === 'share'}
          disabled={busy !== null || !canAuthor || unmet !== null || !project.good}
          onClick={() => {
            if (share && !window.confirm(t('workspace.share.reissueConfirm'))) return;
            void run('share', async () => {
              const created = await createShareLink(project.id);
              const next = `${window.location.origin}${created.path}`;
              setUrl(next);
              void copy(next);
              await onReload();
            });
          }}
        >
          {t(share ? 'workspace.share.reissue' : 'workspace.share.create')}
        </Button>
        {share && (
          <Button
            tone="danger"
            icon={Trash2}
            busy={busy === 'revoke'}
            disabled={busy !== null}
            onClick={() =>
              void run(
                'revoke',
                async () => {
                  await revokeShareLink(project.id);
                  setUrl(null);
                  await onReload();
                },
                { success: t('workspace.share.revoked') },
              )
            }
          >
            {t('workspace.share.revoke')}
          </Button>
        )}
      </div>
    </Panel>
  );
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

function EventsTab({
  project,
  canAuthor,
  onProject,
  onReload,
  onPublish,
}: PanelProps & { onPublish: (target: PublishTarget) => void }): React.JSX.Element {
  const { t, locale } = useI18n();
  const { auth } = useApp();
  const { busy, run } = useAction();
  const [maxDurationDays, setMaxDurationDays] = useState(30);
  useEffect(() => {
    listMyEphemeralEvents().then(
      ({ limits }) => setMaxDurationDays(limits.maxDurationDays),
      () => undefined,
    );
  }, []);
  // An event outlives an inactive project: its own actions need only the event requirements.
  const canWriteEvents = auth.eligibility?.temporaryEvent.eligible ?? true;

  return (
    <Panel
      title={t('workspace.events.heading')}
      icon={CalendarClock}
      description={t('workspace.events.description')}
      actions={
        <Button tone="primary" icon={Send} disabled={!canAuthor} onClick={() => onPublish({ kind: 'new_event' })}>
          {t('workspace.publish.newEvent')}
        </Button>
      }
    >
      {project.events.length === 0 && <p className="text-xs text-slate-400">{t('workspace.events.empty')}</p>}
      {project.events.map((event) => {
        const active = event.effectiveStatus === 'active' && event.moderationStatus !== 'hidden';
        const waiting = event.nextUpdateAt !== null && event.nextUpdateAt > Date.now();
        return (
          <TemporaryEventCard
            key={event.id}
            event={event}
            maxDurationDays={maxDurationDays}
            canWrite={canWriteEvents}
            onChanged={onReload}
          >
            {active && (
              <Button tone="info" icon={Send} disabled={!canAuthor} onClick={() => onPublish({ kind: 'event', eventId: event.id })}>
                {t('workspace.events.review')}
              </Button>
            )}
            <Button
              icon={Bookmark}
              disabled={busy !== null || !canAuthor}
              onClick={() =>
                void run(
                  'baseline',
                  async () => onProject(await setProjectBaseline(project.id, { from: 'event', eventId: event.id })),
                  {
                    success: t('workspace.baselineSet'),
                    onError: (error) => {
                      if (isUnanswered(error)) void onReload();
                    },
                  },
                )
              }
            >
              {t('workspace.useAsBaseline')}
            </Button>
            {event.projectRevision != null && (
              <span className="text-xs text-slate-400">
                {t('workspace.events.from', { revision: event.projectRevision })}
              </span>
            )}
            {active && event.hasUnpublishedChanges && <UnpublishedBadge onlyFiles={event.onlyFilesChanged} />}
            {active && waiting && (
              <span className="text-xs text-slate-400">
                {t('workspace.publish.wait', { time: new Date(event.nextUpdateAt!).toLocaleTimeString(locale) })}
              </span>
            )}
          </TemporaryEventCard>
        );
      })}
    </Panel>
  );
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

function SettingsTab({ project, canAuthor, onProject, live }: PanelProps & { live: LiveSettings }): React.JSX.Element {
  const { t, locale } = useI18n();
  const { auth } = useApp();
  const navigate = useNavigate();
  const returnTo = useReturnTo();
  const { busy, run } = useAction();
  const userId = auth.user?.id ?? '';
  const [restored] = useState(() => loadSettingsDraft(userId, project.id));
  // Only what was typed is kept, so that a name saved elsewhere shows up.
  const [typedName, setName] = useState(restored?.name ?? null);
  const name = typedName ?? project.name;
  const isRenaming = name !== project.name;
  const canDelete = project.owner.kind === 'personal' || project.owner.role !== 'editor';
  const copyTargets = auth.memberships.filter((org) => !org.suspendedAt);
  const [chosenOrg, setCopyOrg] = useState(restored?.copyOrg ?? '');
  const copyOrg = (copyTargets.find((org) => org.orgSlug === chosenOrg) ?? copyTargets[0])?.orgSlug ?? '';
  const [copySlug, setCopySlug] = useState(restored?.copySlug ?? '');
  const hasInput = isRenaming || chosenOrg !== '' || copySlug !== '';
  useKeptInput(userId, settingsTarget(project.id), hasInput ? { name: isRenaming ? name : null, copyOrg: chosenOrg, copySlug } : null);
  const discard = () => {
    setName(null);
    setCopyOrg('');
    setCopySlug('');
  };

  return (
    <div className="space-y-4">
      {restored && hasInput && (
        <Notice>
          <p>{t('common.unsaved.restored')}</p>
          <Button disabled={busy !== null} onClick={discard}>
            {t('common.unsaved.discard')}
          </Button>
        </Notice>
      )}
      <Panel title={t('workspace.name')} icon={Pencil}>
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void run(
              'rename',
              async () => {
                onProject(await renameProject(project.id, name.trim()));
                // Whatever was typed meanwhile stays.
                setName((typed) => (typed === name ? null : typed));
              },
              { success: t('workspace.renamed') },
            );
          }}
        >
          <input
            required
            maxLength={100}
            value={name}
            aria-label={t('workspace.name')}
            onChange={(e) => setName(e.target.value)}
            className={`min-w-0 flex-1 sm:max-w-md ${inputClass}`}
          />
          <Button
            type="submit"
            tone="primary"
            busy={busy === 'rename'}
            disabled={busy !== null || !canAuthor || !name.trim() || name.trim() === project.name}
          >
            {t('common.save')}
          </Button>
        </form>
        {project.inactivity && !project.inactivity.inactive && (
          <p className="text-xs text-slate-400">
            {t('workspace.inactive.schedule', {
              inactive: formatDate(project.inactivity.inactiveAt, locale),
              deleted: formatDate(project.inactivity.deletedAt, locale),
            })}
          </p>
        )}
      </Panel>

      <ProjectVisibilityPanel project={project} live={live} />

      {project.owner.kind === 'personal' && (
        <Panel title={t('workspace.copy.heading')} icon={Copy} description={t('workspace.copy.description')}>
          {copyTargets.length === 0 ? (
            <p className="text-xs text-slate-400">{t('workspace.copy.noOrgs')}</p>
          ) : (
            <form
              className="grid gap-3 sm:grid-cols-2"
              onSubmit={(e) => {
                e.preventDefault();
                void run(
                  'copy',
                  async () => {
                    const copy = await copyProject(project.id, { orgSlug: copyOrg, slug: copySlug });
                    storeFormDraft(userId, settingsTarget(project.id), isRenaming ? { name, copyOrg: '', copySlug: '' } : null);
                    await navigate({ to: '/workspace/$projectId', params: { projectId: copy.id } });
                  },
                  { success: t('workspace.copy.done') },
                );
              }}
            >
              <label className="text-xs font-semibold text-slate-400">
                {t('workspace.copy.org')}
                <select value={copyOrg} onChange={(e) => setCopyOrg(e.target.value)} className={`mt-1 ${inputClass}`}>
                  {copyTargets.map((org) => (
                    <option key={org.orgSlug} value={org.orgSlug}>
                      {org.orgName}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-xs font-semibold text-slate-400">
                {t('organizer.publish.rulesetSlug')}
                <input
                  required
                  maxLength={64}
                  value={copySlug}
                  placeholder="season-1"
                  onChange={(e) => setCopySlug(e.target.value.toLowerCase())}
                  className={`mt-1 font-mono ${inputClass}`}
                />
              </label>
              <div className="sm:col-span-2">
                <Button
                  type="submit"
                  tone="info"
                  icon={Copy}
                  busy={busy === 'copy'}
                  disabled={busy !== null || !canAuthor || !copyOrg || !PROJECT_SLUG.test(copySlug)}
                >
                  {t('workspace.copy.button')}
                </Button>
              </div>
            </form>
          )}
        </Panel>
      )}

      <Panel
        title={t('workspace.delete.heading')}
        icon={Trash2}
        description={t(canDelete ? 'workspace.delete.description' : 'workspace.delete.managersOnly')}
      >
        <Button
          tone="danger"
          icon={Trash2}
          busy={busy === 'delete'}
          disabled={busy !== null || !canDelete}
          onClick={() => {
            if (!window.confirm(t('workspace.delete.confirm', { name: project.name }))) return;
            void run(
              'delete',
              async () => {
                await deleteProject(project.id);
                storeProjectDraft(userId, project.id, null);
                clearProjectFormDrafts(userId, project.id);
                returnTo({ to: '/workspace' });
              },
              { success: t('workspace.delete.done') },
            );
          }}
        >
          {t('workspace.delete.button')}
        </Button>
      </Panel>
    </div>
  );
}
