import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getCatalog } from '@rbd/catalog';
import { createTestBuild } from '../src/components/preview/BuildTester.js';
import { playerStatus } from '../src/components/preview/EditorRail.js';
import { createPendingInputs } from '../src/components/preview/edit/pending.js';
import { TrialBar } from '../src/components/try/TrialBar.js';
import { formatMessage, I18nProvider } from '../src/i18n/index.js';
import { applyEdit, undoEdit } from '../src/lib/projectDraft.js';
import { GENERAL_ONLY, type PreviewSearch } from '../src/lib/projectPreview.js';
import { sampleTrial, TRIAL_PROJECT, trialPreview } from '../src/lib/trial.js';
import { LoadedPreview, type LoadedPreviewProps } from '../src/pages/ProjectPreviewPage.js';

const { useApp } = vi.hoisted(() => ({ useApp: vi.fn() }));
vi.mock('../src/lib/context', () => ({ useApp }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children?: unknown }) => children ?? null,
  useBlocker: () => undefined,
  useNavigate: () => () => undefined,
  useParams: () => ({}),
  useRouter: () => null,
  useSearch: () => ({}),
}));

const nothing = () => undefined;
const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll("'", '&#x27;').replaceAll('"', '&quot;');
const text = (key: string, params?: Record<string, string | number>) => escape(formatMessage('en', key, params));

beforeEach(() => {
  useApp.mockReturnValue({ gameLocale: 'en', showToast: nothing, auth: { authenticated: false }, human: { backendAvailable: true } });
});

/** The editor of a trial, or of a project that is only being looked at. */
async function editor(search: PreviewSearch, { trial = true, editing = true } = {}): Promise<string> {
  const { draft } = await sampleTrial('My League');
  const go = { tab: nothing, killer: nothing, group: nothing, entity: nothing, compareFrom: nothing, open: nothing, select: nothing };
  const props: LoadedPreviewProps = {
    input: {
      project: TRIAL_PROJECT,
      preview: trialPreview(draft)!,
      search,
      base: null,
      comparison: null,
      comparisonError: null,
      gameLocale: 'en',
      go,
      editing: editing
        ? { catalog: getCatalog(), apply: () => true, compile: () => null, reasons: new Map() as never, pending: createPendingInputs(), changes: [], takeBack: async () => undefined }
        : null,
      trial,
    },
    loading: false,
    onRefresh: nothing,
    selection: { base: GENERAL_ONLY, targets: [] },
    onSelection: nothing,
    build: createTestBuild(),
    onBuild: nothing,
  };
  return renderToStaticMarkup(createElement(I18nProvider, null, createElement(LoadedPreview, props)));
}

/** The part of the page from the rail on, and before it. */
const split = (html: string): [string, string] => {
  const at = html.indexOf(`aria-label="${text('studio.rail')}"`);
  expect(at).toBeGreaterThan(0);
  return [html.slice(0, at), html.slice(at)];
};
const buttonNamed = (html: string, name: string) => html.match(/<button[^>]*>/g)!.find((tag) => tag.includes(`aria-label="${name}"`));

describe('the rail of the editor', () => {
  it('holds the menu, the display settings and the way to the player view, and names where the author is', async () => {
    const [head, rest] = split(await editor({ tab: 'killers', killer: 'the_nurse', section: 'maps' }));
    const trail = [text('studio.place.killers'), 'The Nurse', text('studio.section.maps')].join(' › ');
    expect(buttonNamed(rest, text('studio.place.open', { trail }))).toContain('aria-haspopup="dialog"');
    expect(buttonNamed(rest, text('studio.display.open'))).toContain('aria-expanded="false"');
    expect(buttonNamed(rest, text('studio.mode.player'))).toContain('aria-pressed="false"');
    // The head scrolls away: nothing in it may be needed on the way.
    expect(head).not.toContain('sticky');
    expect(head).not.toContain('aria-pressed');
    // Closed, the settings take no room on any page.
    expect(rest).not.toContain(text('studio.display.style'));
  });

  it('names both views and marks the open one', async () => {
    const [, edited] = split(await editor({ tab: 'general', mode: 'player' }));
    expect(buttonNamed(edited, text('studio.mode.player'))).toContain('aria-pressed="true"');
    expect(buttonNamed(edited, text('studio.mode.edit'))).toContain('aria-pressed="false"');
    const [, viewed] = split(await editor({ tab: 'general', mode: 'player' }, { trial: false, editing: false }));
    expect(buttonNamed(viewed, text('studio.mode.player'))).toContain('aria-pressed="true"');
    expect(buttonNamed(viewed, text('studio.mode.author'))).toContain('aria-pressed="false"');
    expect(buttonNamed(viewed, text('studio.mode.edit'))).toBeUndefined();
    // On a phone only the open view has its name in sight.
    expect(edited).toContain(`<span>${text('studio.mode.short.player')}</span>`);
    expect(edited).toContain(`<span class="hidden sm:inline">${text('studio.mode.short.edit')}</span>`);
    // What belongs to the author view is gone with it.
    expect(edited).not.toContain(text('studio.place.open', { trail: '' }).slice(0, -1));
    expect(buttonNamed(edited, text('studio.display.open'))).toBeUndefined();
  });

  it('says what the player view shows instead of its name again', async () => {
    const [, trial] = split(await editor({ mode: 'player' }));
    expect(trial).toContain(text('studio.mode.status.trial'));
    const [, project] = split(await editor({ mode: 'player' }, { trial: false, editing: false }));
    expect(project).toContain(text('studio.mode.status.unpublished'));

    const files = (hasUnpublishedChanges: boolean) => ({ hasUnpublishedChanges });
    const status = (input: { published?: object; liveEvents?: object[]; isLatest?: boolean; steps?: unknown[]; local?: boolean }) =>
      playerStatus({
        project: { published: input.published ?? null, liveEvents: input.liveEvents ?? [] },
        preview: { isLatest: input.isLatest ?? true },
        editing: input.steps ? { steps: input.steps } : null,
        trial: false,
        local: input.local ?? false,
      } as unknown as Parameters<typeof playerStatus>[0]);
    expect(status({ published: files(false) })).toBe('published');
    expect(status({ published: files(true) })).toBe('unpublished');
    expect(status({ liveEvents: [files(true), files(false)] })).toBe('published');
    expect(status({ published: files(false), isLatest: false })).toBe('older');
    expect(status({ published: files(false), steps: [{}] })).toBe('unsaved');
    expect(status({ published: files(false), steps: [] })).toBe('published');
    expect(status({ local: true, isLatest: false })).toBe('local');
  });

  it('keeps refreshing and editing a project in the head', async () => {
    const [head] = split(await editor({}, { trial: false, editing: false }));
    for (const key of ['common.refresh', 'studio.edit.start']) expect(head).toContain(text(key));
    expect(split(await editor({}))[0]).not.toContain(text('common.refresh'));
  });
});

describe('the draft bar on a phone', () => {
  it('names every button that shows only an icon, and never hides that nothing is kept', async () => {
    const { draft } = await sampleTrial('My League');
    const twice = ['first', 'second'].reduce((now, label) => applyEdit(now, { label, mutate: (files) => ({ ...files, [`changelog/${label}.md`]: label }) }), draft);
    const bar = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(TrialBar, { draft: undoEdit(twice), dirty: true, stored: false, onErrors: nothing, onUndo: nothing, onReset: nothing, onDownload: nothing, onSave: nothing }),
      ),
    );
    for (const [key, title] of [
      ['studio.edit.undo', `${text('studio.edit.undo')} – first`],
      ['studio.edit.redo', `${text('studio.edit.redo')} – second`],
      ['editor.reset', `${text('editor.reset')}…`],
      ['editor.download', text('editor.download')],
    ] as const) {
      expect(bar).toContain(`title="${title}"`);
      expect(bar).toMatch(new RegExp(`<span class="max-sm:sr-only short:sr-only">${text(key).replace(/[.()]/g, '\\$&')}`));
    }
    const warning = bar.match(new RegExp(`<p class="([^"]*)">${text('editor.notStored').replace(/[.()]/g, '\\$&')}`))!;
    expect(warning[1]).not.toContain('hidden');
  });
});
