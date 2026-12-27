import React, { useCallback, useEffect, useId, useState } from 'react';
import { type BalancingFileMap, unpackBundleZip } from '@rbd/core';
import { Link, useNavigate } from '@tanstack/react-router';
import { ArrowRight, Building2, FolderKanban, GitBranch, Plus, RefreshCw, Upload, UserRound } from 'lucide-react';
import { EligibilityReasons } from '../components/DiscordEligibilityPanel';
import { LoginPrompt } from '../components/LoginPrompt';
import { useGitHubRedirectNotice } from '../components/ProjectGitHubPanel';
import { Badge, Button, inputClass, Loading, Notice, Panel, ZipButton } from '../components/ui';
import { useI18n } from '../i18n';
import { createProject, listProjects } from '../lib/api';
import { useApp } from '../lib/context';
import { formatDate, useErrorMessage } from '../lib/eligibility';
import { PROJECT_SLUG, projectState, slugFromName } from '../lib/projects';
import type { ProjectListResponse, ProjectSummary } from '../lib/types';
import { sampleStarterFiles, STARTER_TEMPLATES, type StarterTemplate } from '../lib/starters';
import { useAction } from '../lib/useAction';

const MIB = 1024 * 1024;

/** One project in a list, with what needs attention. */
export function ProjectListItem({
  project,
  isPublished,
}: {
  project: ProjectSummary;
  isPublished?: boolean;
}): React.JSX.Element {
  const { t, locale } = useI18n();
  const state = projectState(project);
  return (
    <li>
      <Link
        to="/workspace/$projectId"
        params={{ projectId: project.id }}
        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-[#0b0f19] px-4 py-3 transition hover:border-sky-500/60"
      >
        <span className="min-w-0">
          <span className="block truncate text-sm font-bold text-slate-100">{project.name}</span>
          <span className="block text-xs text-slate-400">
            <span className="font-mono">{project.slug}</span> ·{' '}
            {t('workspace.revision', { revision: project.revision })} ·{' '}
            {t('workspace.updatedAt', { date: formatDate(project.updatedAt, locale) })}
          </span>
        </span>
        <span className="flex flex-wrap gap-1.5">
          <Badge tone={project.management === 'github' ? 'info' : 'neutral'}>
            {project.management === 'github' && <GitBranch className="h-3 w-3" />}
            {t(`workspace.management.${project.management}`)}
          </Badge>
          {isPublished !== undefined && (
            <Badge tone={isPublished ? 'good' : 'neutral'}>
              {t(isPublished ? 'workspace.published' : 'workspace.unpublished')}
            </Badge>
          )}
          {state !== 'ready' && (
            <Badge tone={state === 'inactive' ? 'warning' : 'bad'}>{t(`workspace.state.${state}`)}</Badge>
          )}
        </span>
      </Link>
    </li>
  );
}

/** Every project the person can open: their own, and those of their organizations. */
export function WorkspacePage(): React.JSX.Element {
  const { t } = useI18n();
  const { auth, showToast } = useApp();
  const errorMessage = useErrorMessage();
  const [list, setList] = useState<ProjectListResponse | null>(null);
  const [failed, setFailed] = useState(false);
  useGitHubRedirectNotice();

  const load = useCallback(async () => {
    setFailed(false);
    try {
      setList(await listProjects());
    } catch (err) {
      setFailed(true);
      showToast(errorMessage(err, t('workspace.loadFailed')), 'error');
    }
  }, [showToast, errorMessage, t]);

  useEffect(() => {
    if (auth.authenticated) void load();
  }, [auth.authenticated, load]);

  if (auth.loading) return <Loading label={t('common.loading')} />;
  if (!auth.authenticated) {
    return (
      <Panel title={t('workspace.heading')} icon={FolderKanban} description={t('workspace.description')}>
        <LoginPrompt message={t('workspace.loginFirst')} />
      </Panel>
    );
  }

  const unmet = auth.eligibility && !auth.eligibility.personalProject.eligible ? auth.eligibility.personalProject : null;
  return (
    <div className="space-y-5">
      <Panel
        title={t('workspace.heading')}
        icon={FolderKanban}
        description={t('workspace.description')}
        actions={
          <Button icon={RefreshCw} onClick={() => void load()}>
            {t('common.refresh')}
          </Button>
        }
      >
        <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-slate-400">
          {t('workspace.withoutProject')}
          <ArrowRight className="h-3 w-3 shrink-0" aria-hidden="true" />
          <Link to="/editor" className="font-semibold text-sky-300 underline decoration-dotted underline-offset-2 transition hover:text-white">
            {t('nav.editor')}
          </Link>
        </p>
      </Panel>
      {!list && (failed ? <Notice tone="error">{t('workspace.loadFailed')}</Notice> : <Loading label={t('common.loading')} />)}
      {list && (
        <>
          <Panel
            title={t('workspace.personal')}
            icon={UserRound}
            description={t('workspace.personalNote', {
              count: list.personal.projects.length,
              limit: list.personal.limit,
              size: list.personal.maxBytes / MIB,
            })}
          >
            {unmet && (
              <Notice tone="warning" title={t('workspace.notEligible')}>
                <EligibilityReasons eligibility={unmet} />
              </Notice>
            )}
            {list.personal.projects.length === 0 ? (
              <p className="text-xs text-slate-400">{t('workspace.empty')}</p>
            ) : (
              <ul className="space-y-2">
                {list.personal.projects.map((project) => (
                  <ProjectListItem key={project.id} project={project} />
                ))}
              </ul>
            )}
            <CreateProjectForm disabled={unmet !== null || list.personal.projects.length >= list.personal.limit} />
          </Panel>

          {list.organizations.map((org) => (
            <Panel
              key={org.slug}
              title={org.name}
              icon={Building2}
              description={t('workspace.orgNote', {
                count: org.unpublishedCount,
                limit: org.unpublishedLimit,
                size: org.maxBytes / MIB,
              })}
            >
              {org.suspended && <Notice tone="error">{t('organizer.moderation.suspendedBody')}</Notice>}
              {org.projects.length === 0 ? (
                <p className="text-xs text-slate-400">{t('workspace.empty')}</p>
              ) : (
                <ul className="space-y-2">
                  {org.projects.map((project) => (
                    <ProjectListItem key={project.id} project={project} isPublished={project.isPublished} />
                  ))}
                </ul>
              )}
              <CreateProjectForm orgSlug={org.slug} disabled={org.suspended} />
            </Panel>
          ))}
        </>
      )}
    </div>
  );
}

function CreateProjectForm({ orgSlug, disabled }: { orgSlug?: string; disabled: boolean }): React.JSX.Element {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { busy, run } = useAction();
  const radioName = useId();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [slugInput, setSlug] = useState<string | null>(null);
  const [template, setTemplate] = useState<StarterTemplate>('blank');
  const [upload, setUpload] = useState<{ files: BalancingFileMap; name: string } | null>(null);
  const slug = slugInput ?? slugFromName(name);

  if (!open) {
    return (
      <Button tone="primary" icon={Plus} disabled={disabled} onClick={() => setOpen(true)}>
        {t('workspace.create')}
      </Button>
    );
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void run('create', async () => {
          const files =
            template === 'zip'
              ? upload!.files
              : template === 'sample'
                ? await sampleStarterFiles(name.trim(), orgSlug === undefined ? undefined : slug)
                : undefined;
          const project = await createProject({
            name: name.trim(),
            ...(orgSlug !== undefined && { orgSlug, slug }),
            ...(files && { files }),
          });
          // Somebody who starts from a template wants to change it; an upload is looked over first.
          if (template !== 'zip' && project.good) {
            await navigate({ to: '/workspace/$projectId/preview', params: { projectId: project.id }, search: { edit: 1 } });
          } else {
            await navigate({ to: '/workspace/$projectId', params: { projectId: project.id } });
          }
        });
      }}
      className="space-y-3 rounded-xl border border-slate-800 bg-[#0b0f19] p-4"
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-xs font-semibold text-slate-400">
          {t('workspace.name')}
          <input required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} className={`mt-1 ${inputClass}`} />
        </label>
        {orgSlug !== undefined && (
          <label className="text-xs font-semibold text-slate-400">
            {t('organizer.publish.rulesetSlug')}
            <input
              required
              maxLength={64}
              value={slug}
              placeholder="season-1"
              onChange={(e) => setSlug(e.target.value.toLowerCase())}
              className={`mt-1 font-mono ${inputClass}`}
            />
          </label>
        )}
      </div>
      <fieldset className="space-y-2">
        <legend className="text-xs font-semibold text-slate-400">{t('workspace.template.label')}</legend>
        <div className="grid gap-2 sm:grid-cols-3">
          {STARTER_TEMPLATES.map((option) => (
            <label
              key={option}
              className={`flex cursor-pointer items-start gap-2 rounded-xl border p-3 text-xs transition focus-within:ring-2 focus-within:ring-sky-500/60 ${
                option === template ? 'border-sky-500 bg-sky-950/40' : 'border-slate-800 hover:border-slate-600'
              }`}
            >
              <input type="radio" name={`${radioName}-template`} checked={option === template} onChange={() => setTemplate(option)} className="mt-0.5" />
              <span className="min-w-0 space-y-1">
                <span className="block font-bold text-slate-100">{t(`workspace.template.${option}`)}</span>
                <span className="block leading-relaxed text-slate-400">
                  {t(option === 'blank' && orgSlug !== undefined ? 'workspace.template.blankOrgNote' : `workspace.template.${option}Note`)}
                </span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      {template === 'zip' && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
          <ZipButton
            label={t('workspace.chooseZip')}
            icon={Upload}
            busy={busy === 'unpack'}
            onFile={(file) =>
              void run('unpack', async () => {
                setUpload(null);
                setUpload({ files: unpackBundleZip(new Uint8Array(await file.arrayBuffer())), name: file.name });
              })
            }
          />
          <span>{upload ? upload.name : t('workspace.template.noZip')}</span>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          tone="primary"
          icon={Plus}
          busy={busy === 'create'}
          disabled={disabled || busy !== null || !name.trim() || (template === 'zip' && !upload) || (orgSlug !== undefined && !PROJECT_SLUG.test(slug))}
        >
          {t('workspace.create')}
        </Button>
        <Button onClick={() => setOpen(false)}>{t('common.cancel')}</Button>
      </div>
    </form>
  );
}
