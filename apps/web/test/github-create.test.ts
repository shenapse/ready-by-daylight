import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GitHubAccessBar, GitHubSourceFields } from '../src/components/GitHubSourceFields.js';
import { formatMessage, I18nProvider } from '../src/i18n/index.js';
import { githubConnectUrl, githubCreateConnectUrl } from '../src/lib/api.js';
import { createTarget, type CreateDraft, storeFormDraft } from '../src/lib/formDraft.js';
import { currentGitHubSource, initialGitHubSource, isSourceGone, sourcePayload, sourceRepository } from '../src/lib/githubSource.js';
import type { GitHubCreation, GitHubGrantRepository } from '../src/lib/types.js';
import { CreateProjectForm } from '../src/pages/WorkspacePage.js';
import { memoryStorage } from './memory-storage.js';

const { useApp } = vi.hoisted(() => ({ useApp: vi.fn() }));
vi.mock('../src/lib/context', () => ({ useApp }));
vi.mock('@tanstack/react-router', () => ({
  Link: () => null,
  useNavigate: () => () => undefined,
  useParams: () => ({}),
  useSearch: () => ({}),
}));

const render = (element: React.ReactElement) => renderToStaticMarkup(createElement(I18nProvider, null, element));
const text = (key: string, params?: Record<string, string>) =>
  formatMessage('en', key, params).replaceAll('&', '&amp;').replaceAll("'", '&#x27;');
const noop = () => undefined;

const repo = (repositoryId: number, defaultBranch = 'main'): GitHubGrantRepository => ({
  installationId: 7,
  repositoryId,
  fullName: `night/rules-${repositoryId}`,
  defaultBranch,
  private: repositoryId === 1,
});
const allowed: GitHubCreation = { canConnectGitHub: true, gitHubBlocker: null };

beforeEach(() => useApp.mockReturnValue({ showToast: noop, auth: { user: { id: 'u1' } }, gameLocale: 'en', publicRulesets: [] }));

describe('the form for a new project', () => {
  const draft: CreateDraft = { name: 'Friday Cup', slug: null, template: 'github', base: '', source: null };
  beforeEach(() => {
    vi.stubGlobal('window', { localStorage: memoryStorage() });
    storeFormDraft('u1', createTarget(undefined), draft);
  });
  afterEach(() => vi.unstubAllGlobals());
  const form = (props: Partial<Parameters<typeof CreateProjectForm>[0]> = {}) =>
    render(createElement(CreateProjectForm, { organizations: [], hasGitHub: true, gitHub: allowed, fromGitHub: true, disabled: false, ...props }));
  const gitHubRadio = (html: string) => html.match(/<input[^>]*value="github"[^>]*>/)?.[0];

  it('stays closed until somebody opens it or has input in it', () => {
    // Input belongs to one account and one owner.
    expect(form({ orgSlug: 'night-league' })).not.toContain('<form');
    useApp.mockReturnValue({ auth: { user: { id: 'u2' } } });
    expect(form()).not.toContain('<form');
    useApp.mockReturnValue({ showToast: noop, auth: { user: { id: 'u1' } }, gameLocale: 'en', publicRulesets: [] });
    const html = form({ fromGitHub: false });
    expect(html).toContain(text('common.unsaved.restored'));
    expect(html).toContain('value="Friday Cup"');
    expect(gitHubRadio(html)).toContain('checked=""');
    expect(html).toContain(text('workspace.github.modesNote'));
  });

  it('leaves GitHub out where it is not set up', () => {
    const html = form({ hasGitHub: false });
    expect(gitHubRadio(html)).toBeUndefined();
    expect(html).not.toContain(text('workspace.github.modesNote'));
  });

  it('explains why somebody may not use it', () => {
    const editor = form({ gitHub: { canConnectGitHub: false, gitHubBlocker: { error: 'forbidden', message: 'Requires' } } });
    expect(gitHubRadio(editor)).toContain('disabled=""');
    expect(gitHubRadio(editor)).not.toContain('checked');
    expect(editor).toContain(text('organizer.github.redirect.forbidden'));

    const eligibility = { unmet: [{ code: 'mfa_required' }] } as never;
    const withoutMfa = form({
      gitHub: { canConnectGitHub: false, gitHubBlocker: { error: 'eligibility_unmet', message: 'x', eligibility } },
    });
    expect(withoutMfa).toContain(text('eligibility.reason.mfa_required'));
  });
});

describe('choosing a repository', () => {
  it('starts with the linked source, else the first repository and its default branch', () => {
    const repositories = [repo(1, 'trunk'), repo(2)];
    expect(initialGitHubSource(repositories)).toEqual({ repository: '7:1', branch: 'trunk', directory: '' });
    const linked = { installationId: 7, repositoryId: 2, branch: 'next', directory: 'balancing' };
    expect(initialGitHubSource(repositories, linked)).toEqual({ repository: '7:2', branch: 'next', directory: 'balancing' });
    expect(initialGitHubSource([])).toEqual({ repository: '', branch: 'main', directory: '' });
    expect(sourceRepository([], initialGitHubSource([]))).toBeUndefined();
    // Access to the chosen one ended.
    expect(sourceRepository([repo(1)], { repository: '7:2', branch: 'main', directory: '' })).toEqual(repo(1));
    expect(sourcePayload(repo(2), { repository: '7:2', branch: ' next ', directory: ' a/b ' })).toEqual({
      installationId: 7,
      repositoryId: 2,
      branch: 'next',
      directory: 'a/b',
    });
  });

  it('keeps the choice only while GitHub lists the repository', () => {
    const chosen = { repository: '7:2', branch: 'next', directory: 'balancing' };
    expect(currentGitHubSource([repo(1), repo(2)], chosen)).toEqual(chosen);
    expect(currentGitHubSource([repo(1, 'trunk'), repo(2)], null)).toEqual({ repository: '7:1', branch: 'trunk', directory: '' });
    // The authorization ran out: that says nothing about the repository.
    expect(currentGitHubSource([], chosen)).toEqual(chosen);
    expect(isSourceGone([], chosen)).toBe(false);
    // The branch of one repository is never used for another.
    expect(currentGitHubSource([repo(1, 'trunk')], chosen)).toEqual({ repository: '7:1', branch: 'trunk', directory: 'balancing' });
    expect(isSourceGone([repo(1)], chosen)).toBe(true);
    const html = render(createElement(GitHubSourceFields, { repositories: [repo(1)], source: initialGitHubSource([repo(1)]), isGone: true, onChange: noop }));
    expect(html).toContain(text('organizer.github.repositoryGone'));
  });

  it('shows the fields and marks private repositories', () => {
    const source = { repository: '7:2', branch: 'next', directory: 'balancing' };
    const html = render(createElement(GitHubSourceFields, { repositories: [repo(1), repo(2)], source, onChange: noop }));
    expect(html).toContain(`night/rules-1 (${text('organizer.github.private')})`);
    expect(html).toMatch(/<option value="7:2" selected="">/);
    expect(html).toContain('value="next"');
  });

  it('asks for the authorization of the right owner', () => {
    expect(githubConnectUrl('p1', true)).toBe('/api/github/connect?project=p1&install=1');
    expect(githubCreateConnectUrl(undefined)).toBe('/api/github/connect?new=1');
    expect(githubCreateConnectUrl('night-league', true)).toBe('/api/github/connect?new=1&org=night-league&install=1');
    const bar = (repositories: GitHubGrantRepository[] | null, canInstall = true) =>
      render(
        createElement(GitHubAccessBar, {
          access: { canInstall, grant: repositories && { githubLogin: 'octo', expiresAt: 1, repositories } },
          allowed: true,
          connectUrl: (install) => githubCreateConnectUrl(undefined, install),
        }),
      );
    expect(bar(null)).toContain(text('organizer.github.authorize'));
    expect(bar(null)).toContain('href="/api/github/connect?new=1&amp;install=1"');
    expect(bar(null, false)).not.toContain('install=1');
    expect(bar([])).toContain(text('organizer.github.noRepositories'));
    expect(bar([repo(1)])).not.toContain(text('organizer.github.noRepositories'));
  });
});
