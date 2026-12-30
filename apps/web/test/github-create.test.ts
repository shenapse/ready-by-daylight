import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GitHubAccessBar, GitHubSourceFields } from '../src/components/GitHubSourceFields.js';
import { formatMessage, I18nProvider } from '../src/i18n/index.js';
import { githubConnectUrl, githubCreateConnectUrl } from '../src/lib/api.js';
import {
  CREATE_PROJECT_RETURN_KEY,
  CREATE_PROJECT_RETURN_TTL_MS,
  type CreateProjectReturn,
  returnedFor,
  storeCreateProjectReturn,
  takeCreateProjectReturn,
} from '../src/lib/createProjectReturn.js';
import { initialGitHubSource, sourcePayload, sourceRepository } from '../src/lib/githubSource.js';
import type { GitHubCreation, GitHubGrantRepository } from '../src/lib/types.js';
import { CreateProjectForm } from '../src/pages/WorkspacePage.js';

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
  const returned: CreateProjectReturn = { orgSlug: null, name: 'Friday Cup', slug: null };
  const form = (props: Partial<Parameters<typeof CreateProjectForm>[0]> = {}) =>
    render(createElement(CreateProjectForm, { organizations: [], hasGitHub: true, gitHub: allowed, returned, disabled: false, ...props }));
  const gitHubRadio = (html: string) => html.match(/<input[^>]*value="github"[^>]*>/)?.[0];

  it('stays closed until somebody opens it or returns from GitHub', () => {
    expect(form({ returned: null })).not.toContain('<form');
    const html = form();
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

describe('the input kept during an authorization', () => {
  const items = new Map<string, string>();
  const value: CreateProjectReturn = { orgSlug: 'night-league', name: 'Season 2', slug: 'season-2' };
  beforeEach(() => {
    items.clear();
    vi.stubGlobal('window', {
      sessionStorage: {
        getItem: (key: string) => items.get(key) ?? null,
        setItem: (key: string, text: string) => void items.set(key, text),
        removeItem: (key: string) => void items.delete(key),
      },
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('comes back once, to the same account', () => {
    storeCreateProjectReturn('u1', value);
    expect(takeCreateProjectReturn('u1', true)).toEqual(value);
    expect(takeCreateProjectReturn('u1', true)).toBeNull();
    storeCreateProjectReturn('u1', { orgSlug: null, name: '', slug: null });
    expect(takeCreateProjectReturn('u1', true)).toEqual({ orgSlug: null, name: '', slug: null });
    storeCreateProjectReturn('u1', value);
    expect(takeCreateProjectReturn('u2', true)).toBeNull();
    expect(items.size).toBe(0);
  });

  it('is dropped when it is old', () => {
    vi.useFakeTimers({ now: 1_000_000 });
    storeCreateProjectReturn('u1', value);
    vi.setSystemTime(1_000_000 + CREATE_PROJECT_RETURN_TTL_MS);
    expect(takeCreateProjectReturn('u1', true)).toEqual(value);
    storeCreateProjectReturn('u1', value);
    vi.setSystemTime(1_000_001 + 2 * CREATE_PROJECT_RETURN_TTL_MS);
    expect(takeCreateProjectReturn('u1', true)).toBeNull();
    expect(items.size).toBe(0);
  });

  it('is dropped by a visit that does not come back from GitHub', () => {
    storeCreateProjectReturn('u1', value);
    expect(takeCreateProjectReturn('u1', false)).toBeNull();
    expect(items.size).toBe(0);
    expect(takeCreateProjectReturn('u1', true)).toBeNull();
  });

  it('goes to the form of its owner only', () => {
    const personal = { ...value, orgSlug: null };
    expect(returnedFor(value, 'night-league')).toBe(value);
    expect(returnedFor(value, 'other')).toBeNull();
    expect(returnedFor(value, undefined)).toBeNull();
    expect(returnedFor(personal, undefined)).toBe(personal);
    expect(returnedFor(personal, 'night-league')).toBeNull();
    expect(returnedFor(null, undefined)).toBeNull();
  });

  it('ignores broken and refused storage', () => {
    items.set(CREATE_PROJECT_RETURN_KEY, '{');
    expect(takeCreateProjectReturn('u1', true)).toBeNull();
    vi.stubGlobal('window', {});
    expect(() => storeCreateProjectReturn('u1', value)).not.toThrow();
    expect(takeCreateProjectReturn('u1', true)).toBeNull();
  });
});
