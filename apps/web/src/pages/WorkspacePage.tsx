import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { resolveLocalizedText } from '@rbd/catalog';
import { type BalancingFileMap, unpackBundleZip, type ValidationDiagnostic } from '@rbd/core';
import { Link, useNavigate } from '@tanstack/react-router';
import { ArrowRight, Building2, FolderKanban, GitBranch, Plus, RefreshCw, Upload, UserRound, Users } from 'lucide-react';
import { Diagnostics } from '../components/Diagnostics';
import { EligibilityReasons } from '../components/DiscordEligibilityPanel';
import { GitHubAccessBar, GitHubSourceFields } from '../components/GitHubSourceFields';
import { LoginPrompt } from '../components/LoginPrompt';
import { useGitHubRedirectNotice } from '../components/ProjectGitHubPanel';
import { publicRulesetValue, RulesetPicker, rulesetOfValue } from '../components/RulesetPicker';
import { Badge, Button, inputClass, Loading, Notice, Panel, ZipButton } from '../components/ui';
import { useI18n } from '../i18n';
import {
  ApiClientError,
  createProject,
  getGitHubCreationAccess,
  githubCreateConnectUrl,
  listProjects,
} from '../lib/api';
import { useApp } from '../lib/context';
import { formatDate, useErrorMessage } from '../lib/eligibility';
import { type CreateDraft, createTarget, loadCreateDraft, storeFormDraft, useKeptInput } from '../lib/formDraft';
import { currentGitHubSource, type GitHubSource, isSourceGone, sourcePayload, sourceRepository } from '../lib/githubSource';
import { PROJECT_SLUG, projectState, slugFromName } from '../lib/projects';
import type { GitHubAccess, GitHubCreation, ProjectListResponse, ProjectSummary, PublicRulesetListItem } from '../lib/types';
import { effectiveTemplate, sampleStarterFiles, starterTemplates, type StarterTemplate } from '../lib/starters';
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

/** Every project the person can open: their own, those shared with them, and those of their organizations. */
export function WorkspacePage(): React.JSX.Element {
  const { t } = useI18n();
  const { auth, showToast } = useApp();
  const errorMessage = useErrorMessage();
  const [list, setList] = useState<ProjectListResponse | null>(null);
  const [failed, setFailed] = useState(false);
  // Read while rendering: the notice takes the result out of the address.
  const [fromGitHub] = useState(() => new URLSearchParams(window.location.search).has('github'));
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
            <CreateProjectForm
              key={auth.user?.id}
              organizations={list.organizations}
              hasGitHub={list.github.configured}
              gitHub={list.personal}
              fromGitHub={fromGitHub}
              disabled={unmet !== null || list.personal.projects.length >= list.personal.limit}
            />
          </Panel>

          {list.shared.length > 0 && (
            <Panel title={t('workspace.shared')} icon={Users} description={t('workspace.sharedNote')}>
              <ul className="space-y-2">
                {list.shared.map((project) => (
                  <ProjectListItem key={project.id} project={project} />
                ))}
              </ul>
            </Panel>
          )}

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
              <CreateProjectForm
                key={auth.user?.id}
                organizations={list.organizations}
                orgSlug={org.slug}
                hasGitHub={list.github.configured}
                gitHub={org}
                fromGitHub={fromGitHub}
                disabled={org.suspended}
              />
            </Panel>
          ))}
        </>
      )}
    </div>
  );
}

type Organizations = ProjectListResponse['organizations'];

/** Chooses the published ruleset that a new project starts from. */
function BaseRulesetField({
  organizations,
  value,
  onChange,
}: {
  organizations: Organizations;
  value: string;
  onChange: (value: string) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale, publicRulesets, publicRulesetsLoading } = useApp();
  const own = useMemo(
    () =>
      organizations.flatMap((org) =>
        org.rulesets
          .filter((ruleset) => ruleset.usableAsBase)
          .map((ruleset) => ({
            value: publicRulesetValue(org.slug, ruleset.slug),
            label: `${org.name} — ${resolveLocalizedText(ruleset.name, gameLocale) || ruleset.slug} (${ruleset.latestVersionTag})`,
            hasHotfix: ruleset.hasHotfix,
          })),
      ),
    [organizations, gameLocale],
  );
  const disabledReasonOf = useCallback(
    (ruleset: PublicRulesetListItem) => (ruleset.allowDataDownload ? undefined : t('workspace.base.notShared')),
    [t],
  );
  const mine = own.find((option) => option.value === value);
  const listed = publicRulesets.find((ruleset) => publicRulesetValue(ruleset.org.slug, ruleset.slug) === value);
  const label =
    mine?.label ??
    (listed
      ? `${listed.org.name} — ${resolveLocalizedText(listed.name, gameLocale) || listed.slug} (${listed.latestVersionTag})`
      : t('workspace.base.choose'));

  if (own.length + publicRulesets.length === 0) {
    return <p className="text-xs text-slate-400">{t(publicRulesetsLoading ? 'common.loading' : 'workspace.base.none')}</p>;
  }
  return (
    <div className="space-y-1.5">
      {/* The list opens under the nearest positioned element. Enter in its search must not send the form. */}
      <div
        className="relative flex"
        onKeyDown={(e) => {
          if (e.key === 'Enter' && e.target instanceof HTMLInputElement) e.preventDefault();
        }}
      >
        <RulesetPicker
          value={value}
          label={label}
          leading={own}
          leadingHeading={t('workspace.base.own')}
          disabledReasonOf={disabledReasonOf}
          recentRulesets={[]}
          recentEvents={[]}
          onChange={onChange}
        />
      </div>
      <p className="text-xs leading-relaxed text-slate-400">{t('workspace.base.note')}</p>
      {(mine ?? listed)?.hasHotfix && <Notice>{t('workspace.base.hotfix')}</Notice>}
    </div>
  );
}

/** Why an owner cannot start projects from GitHub, in the person's language. */
function useGitHubBlockerText(blocker: GitHubCreation['gitHubBlocker']): string | null {
  const { t } = useI18n();
  const errorMessage = useErrorMessage();
  if (!blocker) return null;
  if (blocker.error === 'forbidden') return t('organizer.github.redirect.forbidden');
  const { error, message, ...details } = blocker;
  return errorMessage(new ApiClientError(403, error, message, details), message);
}

/** Loads what the person can reach on GitHub once they choose to start from a repository. */
function useGitHubCreationAccess(wanted: boolean, orgSlug: string | undefined) {
  const [access, setAccess] = useState<GitHubAccess | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    setFailed(false);
    try {
      setAccess(await getGitHubCreationAccess(orgSlug));
    } catch {
      setFailed(true);
    }
  }, [orgSlug]);
  useEffect(() => {
    if (wanted) void load();
  }, [wanted, load]);
  return { access, failed, load };
}

interface CreationFailure {
  message: string;
  diagnostics: ValidationDiagnostic[];
}

interface CreateProjectProps {
  organizations: Organizations;
  /** Left out for a personal project. */
  orgSlug?: string;
  /** This server can connect to GitHub. */
  hasGitHub: boolean;
  /** Whether the person may do that for this owner. */
  gitHub: GitHubCreation;
  /** The browser has just come back from GitHub. */
  fromGitHub: boolean;
  disabled: boolean;
}

/** A button that opens the form. Input that was kept opens it at once; cancelling discards the input. */
export function CreateProjectForm(props: CreateProjectProps): React.JSX.Element {
  const { t } = useI18n();
  const { auth } = useApp();
  const userId = auth.user?.id ?? '';
  const [open, setOpen] = useState(() => loadCreateDraft(userId, props.orgSlug) !== null);
  if (!open) {
    return (
      <Button tone="primary" icon={Plus} disabled={props.disabled} onClick={() => setOpen(true)}>
        {t('workspace.create')}
      </Button>
    );
  }
  return (
    <CreateProjectFields
      {...props}
      userId={userId}
      onCancel={() => {
        storeFormDraft(userId, createTarget(props.orgSlug), null);
        setOpen(false);
      }}
    />
  );
}

function CreateProjectFields({
  organizations,
  orgSlug,
  hasGitHub,
  gitHub,
  fromGitHub,
  disabled,
  userId,
  onCancel,
}: CreateProjectProps & { userId: string; onCancel: () => void }): React.JSX.Element {
  const { t } = useI18n();
  const errorMessage = useErrorMessage();
  const gitHubBlocker = useGitHubBlockerText(gitHub.gitHubBlocker);
  const navigate = useNavigate();
  const { busy, run } = useAction();
  const radioName = useId();
  const [restored] = useState(() => loadCreateDraft(userId, orgSlug));
  const [name, setName] = useState(restored?.name ?? '');
  const [slugInput, setSlug] = useState<string | null>(restored?.slug ?? null);
  const [chosen, setTemplate] = useState<StarterTemplate | null>(restored?.template ?? null);
  const [chosenSource, setSource] = useState<GitHubSource | null>(restored?.source ?? null);
  const [failure, setFailure] = useState<CreationFailure | null>(null);
  const [baseValue, setBaseValue] = useState(restored?.base ?? '');
  const [upload, setUpload] = useState<{ files: BalancingFileMap; name: string } | null>(null);
  const slug = slugInput ?? slugFromName(name);
  const isLive =
    orgSlug !== undefined &&
    organizations.some((org) => org.slug === orgSlug && org.rulesets.some((ruleset) => ruleset.slug === slug));
  const template = effectiveTemplate(chosen, isLive, hasGitHub && gitHub.canConnectGitHub);
  const base = rulesetOfValue(baseValue);
  const { access, failed: accessFailed, load: loadAccess } = useGitHubCreationAccess(template === 'github', orgSlug);
  const repositories = access?.grant?.repositories ?? [];
  const source = currentGitHubSource(repositories, chosenSource);
  const repository = sourceRepository(repositories, source);
  const formRef = useRef<HTMLFormElement>(null);
  const draft: CreateDraft = { name, slug: slugInput, template: chosen, base: baseValue, source: chosenSource };
  const hasInput = name !== '' || slugInput !== null || chosen !== null || baseValue !== '' || chosenSource !== null;
  useKeptInput(userId, createTarget(orgSlug), hasInput ? draft : null);
  // The page may have many projects above the form that the person was filling in.
  const isReturn = fromGitHub && restored?.left === true;
  useEffect(() => {
    if (isReturn) formRef.current?.scrollIntoView({ block: 'center' });
  }, [isReturn]);

  return (
    <form
      ref={formRef}
      onSubmit={(e) => {
        e.preventDefault();
        setFailure(null);
        const create = async () => {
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
            ...((template === 'live' || template === 'empty') && { base: template }),
            ...(template === 'published' && { base: base! }),
            ...(template === 'github' && { github: sourcePayload(repository!, source) }),
          });
          storeFormDraft(userId, createTarget(orgSlug), null);
          if (template === 'github') {
            await navigate({ to: '/workspace/$projectId', params: { projectId: project.id }, search: { tab: 'github' } });
            return;
          }
          // Somebody who starts from a template wants to change it; an upload is looked over first.
          if (template !== 'zip' && project.good) {
            await navigate({ to: '/workspace/$projectId/preview', params: { projectId: project.id }, search: { edit: 1 } });
          } else {
            await navigate({ to: '/workspace/$projectId', params: { projectId: project.id } });
          }
        };
        void run('create', create, {
          // What is wrong with a repository takes reading, so it stays in the form.
          onError: (error) => {
            if (template !== 'github') return false;
            const invalid = error instanceof ApiClientError && error.code === 'invalid_ruleset';
            setFailure({
              message: invalid ? t('workspace.github.invalid') : errorMessage(error, t('workspace.actionFailed')),
              diagnostics: error instanceof ApiClientError ? (error.details?.diagnostics ?? []) : [],
            });
            // The authorization ran out: show the button for a new one.
            if (error instanceof ApiClientError && error.code === 'github_access_unproven') void loadAccess();
            return true;
          },
        });
      }}
      className="space-y-3 rounded-xl border border-slate-800 bg-[#0b0f19] p-4"
    >
      {restored && <Notice>{t('common.unsaved.restored')}</Notice>}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-xs font-semibold text-slate-400">
          {t('workspace.name')}
          <input
            required
            maxLength={100}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setFailure(null);
            }}
            className={`mt-1 ${inputClass}`}
          />
        </label>
        {orgSlug !== undefined && (
          <label className="text-xs font-semibold text-slate-400">
            {t('organizer.publish.rulesetSlug')}
            <input
              required
              maxLength={64}
              value={slug}
              placeholder="season-1"
              onChange={(e) => {
                setSlug(e.target.value.toLowerCase());
                setFailure(null);
              }}
              className={`mt-1 font-mono ${inputClass}`}
            />
          </label>
        )}
      </div>
      <fieldset className="space-y-2">
        <legend className="text-xs font-semibold text-slate-400">{t('workspace.template.label')}</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {starterTemplates(isLive, hasGitHub).map((option) => {
            const unavailable = option === 'github' && !gitHub.canConnectGitHub;
            return (
              <label
                key={option}
                className={`flex items-start gap-2 rounded-xl border p-3 text-xs transition focus-within:ring-2 focus-within:ring-sky-500/60 ${
                  option === template
                    ? 'cursor-pointer border-sky-500 bg-sky-950/40'
                    : unavailable
                      ? 'cursor-not-allowed border-slate-800'
                      : 'cursor-pointer border-slate-800 hover:border-slate-600'
                }`}
              >
                <input
                  type="radio"
                  name={`${radioName}-template`}
                  value={option}
                  checked={option === template}
                  disabled={unavailable}
                  onChange={() => {
                    setTemplate(option);
                    setFailure(null);
                  }}
                  className="mt-0.5"
                />
                <span className="min-w-0 space-y-1">
                  <span className={`block font-bold ${unavailable ? 'text-slate-400' : 'text-slate-100'}`}>
                    {t(`workspace.template.${option}`)}
                  </span>
                  <span className="block leading-relaxed text-slate-400">
                    {t(`workspace.template.${option}Note`)}
                  </span>
                  {unavailable && gitHubBlocker && (
                    <span className="block leading-relaxed text-amber-200">{gitHubBlocker}</span>
                  )}
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>
      {template === 'published' && <BaseRulesetField organizations={organizations} value={baseValue} onChange={setBaseValue} />}
      {template === 'github' && (
        <div className="space-y-3 rounded-xl border border-slate-800 p-3">
          {access ? (
            <>
              <GitHubAccessBar
                access={access}
                allowed={access.canManage}
                connectUrl={(install) => githubCreateConnectUrl(orgSlug, install)}
                onLeave={() => storeFormDraft(userId, createTarget(orgSlug), { ...draft, left: true })}
              />
              {repository ? (
                <div className="grid gap-2.5 md:grid-cols-3">
                  <GitHubSourceFields
                    repositories={repositories}
                    source={source}
                    isGone={isSourceGone(repositories, chosenSource)}
                    onChange={(next) => {
                      setSource(next);
                      setFailure(null);
                    }}
                  />
                </div>
              ) : (
                // Without any repository, the bar above says what to do.
                !access.grant && (
                  <p className="text-xs leading-relaxed text-slate-400">{t('workspace.github.authorizeFirst')}</p>
                )
              )}
            </>
          ) : accessFailed ? (
            <Notice tone="error">
              <p>{t('organizer.github.loadFailed')}</p>
              <Button icon={RefreshCw} onClick={() => void loadAccess()}>
                {t('common.refresh')}
              </Button>
            </Notice>
          ) : (
            <Loading label={t('common.loading')} />
          )}
          <p className="text-xs leading-relaxed text-slate-400">{t('workspace.github.modesNote')}</p>
        </div>
      )}
      {failure && (
        <Notice tone="error" title={t('workspace.github.notCreated')}>
          <p>{failure.message}</p>
          <Diagnostics items={failure.diagnostics} />
        </Notice>
      )}
      {isLive && template !== 'live' && <Notice tone="warning">{t('workspace.template.replacesLive', { slug })}</Notice>}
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
          disabled={disabled || busy !== null || !name.trim() || (template === 'zip' && !upload) || (template === 'published' && !base) || (template === 'github' && (!repository || !source.branch.trim())) || (orgSlug !== undefined && !PROJECT_SLUG.test(slug))}
        >
          {t('workspace.create')}
        </Button>
        <Button disabled={busy === 'create'} onClick={onCancel}>
          {t('common.cancel')}
        </Button>
      </div>
    </form>
  );
}
