import React, { useEffect, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { BookOpen, Bookmark, Download, GitCompare, History, RotateCcw, Trash2 } from 'lucide-react';
import { useI18n } from '../i18n';
import { listProjectHistory, projectExportUrl } from '../lib/api';
import { formatDateTime, useErrorMessage } from '../lib/eligibility';
import { managesHistory } from '../lib/projects';
import type { HistorySnapshot, ProjectDetail, ProjectHistoryResponse, ProjectSnapshot, SnapshotId } from '../lib/types';
import { Badge, Button, buttonClass, Loading, Notice, Panel } from './ui';

/** More are shown on request. */
const SHOWN = 10;

/** What a version came from, when, and its findings. */
export function SnapshotLine({ snapshot, author }: { snapshot: Omit<ProjectSnapshot, 'diagnostics'>; author?: string | null }): React.JSX.Element {
  const { t, locale } = useI18n();
  const webEdit = snapshot.via === 'upload' && snapshot.label === 'web_edit';
  const via = webEdit ? 'web_edit' : snapshot.via === 'copy' && snapshot.label ? 'copy_published' : snapshot.via;
  const label = webEdit
    ? null
    : snapshot.via === 'github'
      ? snapshot.label?.slice(0, 7)
      : snapshot.via === 'restore'
        ? // Names of references mean something else by now; a revision (`#12`) does not.
          snapshot.label?.startsWith('#') && snapshot.label
        : snapshot.label;
  return (
    <p className="text-slate-400">
      {t('workspace.revision', { revision: snapshot.revision })} · {t(`workspace.via.${via}`)}
      {label && <span className="font-mono"> {label}</span>} · {formatDateTime(snapshot.createdAt, locale)} ·{' '}
      {author && <>{author} · </>}
      <span className={snapshot.valid ? 'text-emerald-300' : 'text-rose-300'}>
        {t('workspace.diagnostics', { errors: snapshot.errorCount, warnings: snapshot.warningCount })}
      </span>
    </p>
  );
}

interface HistoryActions {
  /** Something is being saved or loaded. */
  busy: boolean;
  /** The person may change the project; the server has the last word. */
  canAuthor: boolean;
  /** The version whose comparison is on display. */
  compared: SnapshotId | null;
  onCompare: (id: SnapshotId) => void;
  onRestore: (id: SnapshotId) => void;
  onBaseline: (id: SnapshotId) => void;
  /** Resolves to whether it was deleted. */
  onDelete: (id: SnapshotId) => Promise<boolean>;
}

/** The versions that the project keeps, loaded again whenever the project's own change. */
export function ProjectHistoryPanel({ project, ...actions }: HistoryActions & { project: ProjectDetail }): React.JSX.Element {
  const { t } = useI18n();
  const errorMessage = useErrorMessage();
  const [history, setHistory] = useState<ProjectHistoryResponse | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const { id, revision } = project;
  const baselineId = project.baseline?.id;
  useEffect(() => {
    let current = true;
    listProjectHistory(id).then(
      (next) => {
        if (!current) return;
        setHistory(next);
        setFailure(null);
      },
      (error: unknown) => current && setFailure(errorMessage(error, t('workspace.loadFailed'))),
    );
    return () => {
      current = false;
    };
  }, [id, revision, baselineId, attempt, errorMessage, t]);

  const reload = () => setAttempt((count) => count + 1);
  return (
    <Panel
      title={t('workspace.history.heading')}
      icon={History}
      description={history ? t('workspace.history.note', { limit: history.limit }) : undefined}
    >
      {failure && (
        <Notice tone="error">
          <p>{failure}</p>
          <Button onClick={reload}>{t('common.refresh')}</Button>
        </Notice>
      )}
      {history ? (
        <ProjectHistoryList
          project={project}
          snapshots={history.snapshots}
          {...actions}
          onDelete={async (snapshotId) => {
            const deleted = await actions.onDelete(snapshotId);
            // Also after a refusal: the version may be gone, or in use by now.
            reload();
            return deleted;
          }}
        />
      ) : (
        !failure && <Loading label={t('common.loading')} />
      )}
    </Panel>
  );
}

export function ProjectHistoryList({
  project,
  snapshots,
  busy,
  canAuthor,
  compared,
  onCompare,
  onRestore,
  onBaseline,
  onDelete,
}: HistoryActions & { project: ProjectDetail; snapshots: readonly HistorySnapshot[] }): React.JSX.Element {
  const { t } = useI18n();
  const [all, setAll] = useState(false);
  if (snapshots.length === 0) return <p className="text-xs text-slate-400">{t('common.none')}</p>;
  const rbd = project.management === 'rbd';
  const names = (id: string) => [
    ...(project.source?.id === id ? ['source'] : project.good?.id === id ? ['good'] : []),
    ...(project.previousGood?.id === id ? ['previous_good'] : []),
    ...(project.baseline?.id === id ? ['baseline'] : []),
  ];
  return (
    <>
      <ul className="divide-y divide-slate-800 rounded-xl border border-slate-800 bg-[#0b0f19]">
        {(all ? snapshots : snapshots.slice(0, SHOWN)).map((snapshot) => {
          const used = names(snapshot.id);
          const author = snapshot.createdBy && (snapshot.createdBy.displayName ?? snapshot.createdBy.username);
          return (
            <li key={snapshot.id} className="flex flex-wrap items-center justify-between gap-3 p-3 text-xs">
              <div className="min-w-0 space-y-1">
                <SnapshotLine snapshot={snapshot} author={author} />
                {used.length > 0 && (
                  <p className="flex flex-wrap gap-1">
                    {used.map((name) => (
                      <Badge key={name} tone="info">
                        {t(`workspace.snapshot.${name}`)}
                      </Badge>
                    ))}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                <Link
                  to="/workspace/$projectId/preview"
                  params={{ projectId: project.id }}
                  search={{ snapshot: snapshot.id }}
                  className={buttonClass()}
                >
                  <BookOpen className="h-3.5 w-3.5" />
                  {t('workspace.viewVersion')}
                </Link>
                {/* The newest version without errors is what the others are compared with. */}
                {snapshot.id !== project.good?.id && (
                  <Button
                    icon={GitCompare}
                    tone={compared === snapshot.id ? 'info' : 'plain'}
                    aria-pressed={compared === snapshot.id}
                    disabled={busy}
                    onClick={() => onCompare(snapshot.id)}
                  >
                    {t('workspace.compare.heading')}
                  </Button>
                )}
                <a href={projectExportUrl(project.id, snapshot.id)} download className={buttonClass()}>
                  <Download className="h-3.5 w-3.5" />
                  {t('workspace.exportZip')}
                </a>
                {rbd && snapshot.id !== project.source?.id && (
                  <Button icon={RotateCcw} disabled={busy || !canAuthor} onClick={() => onRestore(snapshot.id)}>
                    {t('workspace.restore')}
                  </Button>
                )}
                {snapshot.id !== project.baseline?.id && (
                  <Button icon={Bookmark} disabled={busy || !canAuthor} onClick={() => onBaseline(snapshot.id)}>
                    {t('workspace.useAsBaseline')}
                  </Button>
                )}
                {rbd && managesHistory(project) && used.length === 0 && (
                  <Button
                    icon={Trash2}
                    tone="danger"
                    disabled={busy || !canAuthor}
                    onClick={() => {
                      if (window.confirm(t('workspace.history.deleteConfirm', { revision: snapshot.revision }))) void onDelete(snapshot.id);
                    }}
                  >
                    {t('workspace.history.delete')}
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {snapshots.length > SHOWN && (
        <Button onClick={() => setAll(!all)}>{all ? t('review.showLess') : t('review.showAll', { count: snapshots.length })}</Button>
      )}
    </>
  );
}
