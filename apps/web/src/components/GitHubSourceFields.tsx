import React from 'react';
import { ExternalLink } from 'lucide-react';
import { useI18n } from '../i18n';
import { type GitHubSource, repositoryKey, sourceRepository } from '../lib/githubSource';
import type { GitHubAccess, GitHubGrantRepository } from '../lib/types';
import { Button, buttonClass, inputClass } from './ui';

/** Authorizing with GitHub or installing the App, and which repositories that gives access to. */
export function GitHubAccessBar({
  access,
  allowed,
  connectUrl,
  onLeave,
}: {
  access: Pick<GitHubAccess, 'canInstall' | 'grant'>;
  allowed: boolean;
  connectUrl: (install: boolean) => string;
  /** Called before the browser leaves for GitHub. */
  onLeave?: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const { grant } = access;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {allowed ? (
          <a href={connectUrl(false)} onClick={onLeave} className={buttonClass('info')}>
            <ExternalLink className="h-3.5 w-3.5" />
            {t(grant ? 'organizer.github.reauthorize' : 'organizer.github.authorize')}
          </a>
        ) : (
          <Button tone="info" icon={ExternalLink} disabled>
            {t('organizer.github.authorize')}
          </Button>
        )}
        {access.canInstall && allowed && (
          <a href={connectUrl(true)} onClick={onLeave} className={buttonClass()}>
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
      {grant && grant.repositories.length === 0 && (
        <p className="text-xs text-amber-200">{t('organizer.github.noRepositories')}</p>
      )}
    </>
  );
}

/** Repository, branch and folder. Part of a form with at least one repository to choose from. */
export function GitHubSourceFields({
  repositories,
  source,
  isGone = false,
  onChange,
}: {
  repositories: readonly GitHubGrantRepository[];
  source: GitHubSource;
  /** The repository that was chosen before is no longer listed, so `source` is another one. */
  isGone?: boolean;
  onChange: (source: GitHubSource) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const repository = sourceRepository(repositories, source);
  return (
    <>
      <label className="space-y-1 text-xs text-slate-400">
        <span>{t('organizer.github.field.repository')}</span>
        <select
          value={repository ? repositoryKey(repository) : ''}
          onChange={(e) => {
            const next = repositories.find((repo) => repositoryKey(repo) === e.target.value);
            onChange({ ...source, repository: e.target.value, branch: next?.defaultBranch ?? source.branch });
          }}
          className={inputClass}
        >
          {repositories.map((repo) => (
            <option key={repositoryKey(repo)} value={repositoryKey(repo)}>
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
          value={source.branch}
          onChange={(e) => onChange({ ...source, branch: e.target.value })}
          className={`font-mono ${inputClass}`}
        />
      </label>
      <label className="space-y-1 text-xs text-slate-400">
        <span>{t('organizer.github.field.directory')}</span>
        <input
          value={source.directory}
          onChange={(e) => onChange({ ...source, directory: e.target.value })}
          placeholder={t('organizer.github.field.directoryPlaceholder')}
          className={`font-mono ${inputClass}`}
        />
      </label>
      {isGone && (
        <p role="status" className="text-xs text-amber-200 md:col-span-3">
          {t('organizer.github.repositoryGone')}
        </p>
      )}
    </>
  );
}
