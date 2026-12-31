import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EditorGuide, GuideButton } from '../src/components/try/EditorGuide.js';
import { I18nProvider } from '../src/i18n/index.js';
import { currentStep, doneCount, type GuideFacts, type GuideProgress, nextProgress, NO_PROGRESS } from '../src/lib/editorGuide.js';
import { parseEditorSearch } from '../src/lib/projectPreview.js';

const ALL: GuideProgress = { edit: true, impact: true, diff: true };
const facts = (some: Partial<GuideFacts>): GuideFacts => ({ edited: false, impactShown: false, diffShown: false, ...some });

describe('progress of the editor guide', () => {
  it('follows the draft and what is on display', () => {
    const edited = nextProgress(NO_PROGRESS, facts({ edited: true }));
    expect(currentStep(edited)).toBe('impact');
    const seen = nextProgress(edited, facts({ edited: true, impactShown: true }));
    expect(currentStep(seen)).toBe('diff');
    const left = nextProgress(seen, facts({ edited: true }));
    expect(left).toBe(seen);
    expect(nextProgress(left, facts({ edited: true, diffShown: true }))).toEqual(ALL);
    expect(currentStep(ALL)).toBeNull();
  });

  it('does not count looking around before the first edit, in any order after it', () => {
    expect(nextProgress(NO_PROGRESS, facts({ impactShown: true, diffShown: true }))).toBe(NO_PROGRESS);
    const diffFirst = nextProgress(NO_PROGRESS, facts({ edited: true, diffShown: true }));
    expect(doneCount(diffFirst)).toBe(2);
    expect(currentStep(diffFirst)).toBe('impact');
  });

  it('starts over once every edit is undone', () => {
    expect(nextProgress(ALL, facts({ impactShown: true }))).toEqual(NO_PROGRESS);
  });
});

describe('editor guide', () => {
  const render = (element: React.ReactElement) => renderToStaticMarkup(createElement(I18nProvider, null, element));
  const guide = (progress: GuideProgress, resumed = false) =>
    render(createElement(EditorGuide, { progress, resumed, onStep: () => undefined, onClose: () => undefined }));

  it('marks one current step and leads to the tutorial', () => {
    const html = guide(NO_PROGRESS);
    expect(html.match(/aria-current="step"/g)).toHaveLength(1);
    expect(html).toContain('role="status"');
    expect(html).toContain('guides/author-tutorial/');
    expect(html).not.toContain('Work you already had is open');
  });

  it('says that earlier work is left alone, and when all is done', () => {
    expect(guide(NO_PROGRESS, true)).toContain('Work you already had is open');
    const html = guide(ALL);
    expect(html).not.toContain('aria-current');
    expect(html).toContain('No login or saving was needed');
  });

  it('tells screen readers the next step as the steps move on, but not on the first display', () => {
    expect(guide({ edit: true, impact: false, diff: false })).toMatch(/role="status"[^>]*>1 of 3 done<span class="sr-only"> Next: See the effect on each killer/);
    expect(guide(NO_PROGRESS)).not.toContain('Next:');
  });

  it('has a button that tells whether it is open', () => {
    const button = (open: boolean) => render(createElement(GuideButton, { open, progress: ALL, onClick: () => undefined }));
    expect(button(false)).toContain('aria-expanded="false"');
    expect(button(false)).toContain('title="Open the quick guide"');
    expect(button(true)).toContain('title="Close the guide"');
    expect(button(true)).toMatch(/aria-expanded="true" aria-controls="editor-guide"/);
  });

  it('is open only when the address says so', () => {
    expect(parseEditorSearch({ guide: 1 }).guide).toBe(1);
    expect(parseEditorSearch({ guide: '1' }).guide).toBe(1);
    expect(parseEditorSearch({ guide: 'x' }).guide).toBeUndefined();
    expect(parseEditorSearch({})).not.toHaveProperty('guide', 1);
  });
});
