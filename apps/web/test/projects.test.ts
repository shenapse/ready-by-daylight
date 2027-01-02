import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultPublishTarget, publishBlocker } from '../src/components/ProjectPublishPanel.js';
import { toLocalInput } from '../src/lib/rulesetSettings.js';
import { UI_LOCALES } from '../src/i18n/index.js';
import {
  ApiClientError,
  githubConnectUrl,
  isUnanswered,
  projectExportUrl,
  publishLatestRelease,
  publishProject,
  syncGitHubLink,
  updateEphemeralEventBundle,
} from '../src/lib/api.js';
import { LOCALIZED_ERRORS } from '../src/lib/eligibility.js';
import {
  keepComparisons,
  PROJECT_SLUG,
  projectState,
  slugFromName,
  sourceConfirmation,
  unmetForProject,
  unmetForSharing,
} from '../src/lib/projects.js';
import type {
  Eligibility,
  EligibilitySummary,
  GitHubCandidateResponse,
  GitHubRunStatus,
  ProjectDetail,
  ProjectEvent,
  ProjectSnapshot,
} from '../src/lib/types.js';

const project = (overrides: Partial<ProjectDetail> = {}): ProjectDetail => ({
  id: 'p1',
  slug: 'season-1',
  name: 'Season 1',
  owner: { kind: 'personal' },
  management: 'rbd',
  managementEpoch: 1,
  revision: 3,
  sourceValid: true,
  maxBytes: 2 * 1024 * 1024,
  inactivity: { inactive: false, inactiveAt: 1, deletedAt: 2 },
  createdAt: 0,
  updatedAt: 0,
  source: null,
  good: null,
  previousGood: null,
  baseline: null,
  sourceErrorCode: null,
  share: null,
  published: null,
  events: [],
  liveEvents: [],
  ...overrides,
});

const org = (role: 'owner' | 'admin' | 'editor'): ProjectDetail['owner'] => ({
  kind: 'org',
  orgSlug: 'league',
  orgName: 'League',
  role,
  suspended: false,
});

afterEach(() => vi.unstubAllGlobals());

describe('project helpers', () => {
  it('suggests valid ruleset slugs and leaves names without Latin letters to the person', () => {
    expect(slugFromName('  Séason 1: Finals! ')).toBe('season-1-finals');
    expect(PROJECT_SLUG.test(slugFromName('Summer Cup 2027'))).toBe(true);
    expect(slugFromName(`${'a'.repeat(63)} b`)).toBe('a'.repeat(63));
    expect(slugFromName('夏の大会')).toBe('');
  });

  it('asks for MFA only when a personal project uses GitHub, and for the role in organizations', () => {
    const of = (capability: string, eligible: boolean) => ({ capability, eligible, unmet: [] }) as unknown as Eligibility;
    const eligibility = {
      personalProject: of('personal_project', true),
      personalGithub: of('personal_project', false),
      orgOwner: of('org_owner', false),
      orgManager: of('org_manager', true),
      orgCollaborator: of('org_collaborator', true),
    } as EligibilitySummary;
    expect(unmetForProject(project(), { eligibility })).toBeNull();
    expect(unmetForProject(project({ management: 'github' }), { eligibility })).toBe(eligibility.personalGithub);
    expect(unmetForProject(project({ owner: org('owner') }), { eligibility })).toBe(eligibility.orgOwner);
    expect(unmetForProject(project({ owner: org('editor') }), { eligibility })).toBeNull();
  });

  it('asks organization editors for MFA before sharing, and nobody else for more than before', () => {
    const of = (eligible: boolean) => ({ eligible, unmet: [] }) as unknown as Eligibility;
    const eligibility = {
      personalProject: of(true),
      orgManager: of(true),
      orgCollaborator: of(true),
      orgCollaboratorPublishing: of(false),
    } as EligibilitySummary;
    const editor = project({ owner: org('editor') });
    expect(unmetForProject(editor, { eligibility })).toBeNull();
    expect(unmetForSharing(editor, { eligibility })).toBe(eligibility.orgCollaboratorPublishing);
    expect(unmetForSharing(project({ owner: org('admin') }), { eligibility })).toBeNull();
    expect(unmetForSharing(project(), { eligibility })).toBeNull();
  });

  it('never carries automatic publication over to a new source without a decision', () => {
    const candidate = { id: 'c1' } as GitHubCandidateResponse['candidate'];
    const push = { candidate, autoPublish: { linkId: 'l1', publishMode: 'push' as const } };
    const modes = { syncMode: 'push' as const, publishMode: 'manual' as const };
    expect(sourceConfirmation(push, modes, null)).toBeNull();
    expect(sourceConfirmation(push, modes, 'manual')).toEqual({
      candidateId: 'c1', syncMode: 'push', publishMode: 'manual', autoPublish: { linkId: 'l1', publishMode: 'push', decision: 'manual' },
    });
    expect(sourceConfirmation(push, modes, 'continue')).toMatchObject({ publishMode: 'push', autoPublish: { decision: 'continue' } });
    // Pushes that are not synced cannot be published.
    expect(sourceConfirmation(push, { ...modes, syncMode: 'manual' }, 'continue')).toBeNull();
    expect(sourceConfirmation({ candidate, autoPublish: null }, modes, null)).toEqual({ candidateId: 'c1', ...modes });
  });

  it('blocks manual publication while the newest files or the repository are unusable', () => {
    expect(publishBlocker(project())).toBeNull();
    expect(publishBlocker(project({ sourceValid: false }))).toBe('error');
    // The newest snapshot is fine, but a newer commit could not even be read.
    expect(publishBlocker(project({ management: 'github', sourceErrorCode: 'too_large' }))).toBe('github');
    expect(projectState(project({ sourceErrorCode: 'too_large' }))).toBe('unreadable');
    expect(projectState(project({ sourceValid: false }))).toBe('invalid');
    expect(projectState(project({ inactivity: { inactive: true, inactiveAt: 1, deletedAt: 2 } }))).toBe('inactive');
  });

  it('publishes organization projects to their ruleset and personal ones to an active event', () => {
    const event = (id: string, effectiveStatus: 'active' | 'archived') => ({ id, effectiveStatus }) as ProjectEvent;
    expect(defaultPublishTarget(project({ owner: org('admin') }))).toEqual({ kind: 'ruleset' });
    expect(defaultPublishTarget(project({ events: [event('old', 'archived')] }))).toEqual({ kind: 'new_event' });
    expect(defaultPublishTarget(project({ events: [event('old', 'archived'), event('now', 'active')] }))).toEqual({
      kind: 'event',
      eventId: 'now',
    });
  });

  it('keeps local times unchanged in date fields', () => {
    const at = new Date(2027, 5, 1, 20, 30).getTime();
    expect(toLocalInput(at)).toBe('2027-06-01T20:30');
    expect(new Date(toLocalInput(at)).getTime()).toBe(at);
  });
});

const ID = '3f0c2b1a-1111-4222-8333-444455556666';

describe('project API client', () => {
  const respond = (status: number, body: unknown) => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(body), { status }));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };

  it('sends the pinned versions back when publishing', async () => {
    const fetchMock = respond(200, { project: {} });
    await publishProject('p 1', {
      snapshotId: 's1',
      target: { kind: 'event', eventId: 'e1', expectedRevision: 4 },
    });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/projects/p%201/publish');
    expect(JSON.parse(String(init?.body))).toEqual({
      snapshotId: 's1',
      target: { kind: 'event', eventId: 'e1', expectedRevision: 4 },
    });
  });

  it('publishes a release only through its own confirmed request, never by syncing', async () => {
    const fetchMock = respond(202, { run: {} });
    await syncGitHubLink('p1');
    await publishLatestRelease('p1');
    expect(fetchMock.mock.calls.map(([url, init]) => [url, JSON.parse(String(init?.body))])).toEqual([
      ['/api/projects/p1/github/sync', {}],
      ['/api/projects/p1/github/publish-release', { confirm: true }],
    ]);
  });

  it('tells when an event can be updated again', async () => {
    respond(429, { error: 'update_too_soon', message: '…', nextUpdateAt: 1234 });
    const early = await updateEphemeralEventBundle('e1', { files: {} }).catch((e: unknown) => e);
    expect(early).toMatchObject({ code: 'update_too_soon', details: { nextUpdateAt: 1234 } });
  });

  it('builds the project URLs that the browser opens itself', () => {
    expect(githubConnectUrl('p1', true)).toBe('/api/github/connect?project=p1&install=1');
    expect(projectExportUrl('p1', ID)).toBe(`/api/projects/p1/export?snapshot=${ID}`);
    expect(projectExportUrl('p1', 'previous_good')).toBe('/api/projects/p1/export?snapshot=previous_good');
  });
});

describe('texts for values from the server', () => {
  const vias = ['create', 'upload', 'mcp', 'github', 'restore', 'copy', 'baseline', 'publish'] satisfies ProjectSnapshot['via'][];
  const statuses = [
    'queued', 'running', 'drafted', 'published', 'unchanged', 'awaiting_approval', 'superseded', 'failed', 'rejected', 'cancelled',
  ] satisfies GitHubRunStatus[];
  const keys = [
    ...[...LOCALIZED_ERRORS].map((code) => `error.${code}`),
    ...vias.map((via) => `workspace.via.${via}`),
    ...statuses.map((status) => `organizer.github.status.${status}`),
    ...['source', 'good', 'previous_good', 'baseline', 'published'].map((name) => `workspace.snapshot.${name}`),
    ...['files', 'publish', 'events', 'mcp', 'github', 'settings'].map((tab) => `workspace.tab.${tab}`),
    ...['inactive', 'invalid', 'unreadable'].map((state) => `workspace.state.${state}`),
    ...['push', 'manual'].map((mode) => `organizer.github.syncMode.${mode}`),
    ...['manual', 'push', 'release'].map((mode) => `organizer.github.publishMode.${mode}`),
    ...['draft', 'release'].map((purpose) => `organizer.github.purpose.${purpose}`),
  ];
  it.each(UI_LOCALES.map((locale) => [locale.code, locale.messages] as const))('has them all in %s', (_code, messages) => {
    expect(keys.filter((key) => !messages[key])).toEqual([]);
  });
});

describe('a request that the host ended', () => {
  afterEach(() => vi.unstubAllGlobals());
  const failure = async (response: Response) => {
    vi.stubGlobal('fetch', async () => response);
    return publishProject('p', { snapshotId: 's', target: { kind: 'new_event' } }).catch((error: unknown) => error);
  };

  it('never shows the HTML of an error page', async () => {
    const page = '<!DOCTYPE html><html><body>Error 1102: Worker exceeded resource limits</body></html>';
    const error = await failure(new Response(page, { status: 503, headers: { 'Content-Type': 'text/html' } }));
    expect(error).toBeInstanceOf(ApiClientError);
    expect(error).toMatchObject({ code: 'http_503', message: 'Request failed with status 503' });
    expect(isUnanswered(error)).toBe(true);
  });

  it('is told apart from an error of the API', async () => {
    const error = await failure(Response.json({ error: 'internal_error', message: 'Something went wrong' }, { status: 500 }));
    expect(error).toMatchObject({ code: 'internal_error', message: 'Something went wrong' });
    expect(isUnanswered(error)).toBe(false);
  });
});

describe('keepComparisons', () => {
  const detail = (onlyFilesChanged: boolean | null, source = 's1', version = 'v1') =>
    ({
      id: 'p',
      source: { id: source },
      published: { version: { id: version }, onlyFilesChanged },
      events: [{ id: 'e', onlyFilesChanged }],
      liveEvents: [{ id: 'e', onlyFilesChanged }],
    }) as unknown as ProjectDetail;

  it('fills in what the server did not compare while the files are the same', () => {
    expect(keepComparisons(detail(null), detail(true))).toEqual(detail(true));
    expect(keepComparisons(detail(false), detail(true))).toEqual(detail(false));
    expect(keepComparisons(detail(null, 's2'), detail(true))).toEqual(detail(null, 's2'));
    expect(keepComparisons(detail(null, 's1', 'v2'), detail(true)).published!.onlyFilesChanged).toBeNull();
    expect(keepComparisons(detail(null), null)).toEqual(detail(null));
  });
});
