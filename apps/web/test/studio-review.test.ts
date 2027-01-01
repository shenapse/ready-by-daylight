import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { diffCompiledRulesets } from '@rbd/core';
import { RulesetDiffView } from '../src/components/RulesetDiffView.js';
import { ComboSection, PoolSection } from '../src/components/RuleReviewSections.js';
import { formatMessage, I18nProvider } from '../src/i18n/index.js';
import { comboEntries } from '../src/lib/comboRules.js';
import { withoutAnswer } from '../src/lib/context.js';
import { normalizeSandboxState } from '../src/lib/api.js';
import { parseStudioSearch } from '../src/lib/studio.js';
import { SandboxStudioPage } from '../src/pages/SandboxStudioPage.js';
import { sampleSandboxState } from './sample-review.js';

const { useApp, useSearch } = vi.hoisted(() => ({ useApp: vi.fn(), useSearch: vi.fn((): Record<string, unknown> => ({})) }));
vi.mock('../src/lib/context', async (original) => ({ ...(await original<typeof import('../src/lib/context.js')>()), useApp }));
vi.mock('@tanstack/react-router', () => ({ Link: () => null, Navigate: ({ to, search }: { to: string; search: object }) => `${to} ${JSON.stringify(search)}`, useNavigate: () => () => undefined, useParams: () => ({}), useRouter: () => null, useSearch }));

const state = sampleSandboxState();
const ruleset = state.ruleset!;
const render = (element: React.ReactElement) => renderToStaticMarkup(createElement(I18nProvider, null, element));
const escape = (text: string) => text.replaceAll('&', '&amp;');
const en = (key: string, params?: Record<string, string>) => escape(formatMessage('en', key, params));

describe('Studio page', () => {
  const page = (status: Partial<{ active: boolean; loading: boolean; state: unknown }> = {}, search: Record<string, unknown> = {}) => {
    useSearch.mockReturnValue(search);
    useApp.mockReset().mockReturnValue({ gameLocale: 'en', sandbox: { active: true, loading: false, wsConnected: true, state, ...status } });
    return render(createElement(SandboxStudioPage));
  };

  it('reviews the folder of a local server without editing or publishing it, and points to MCP', () => {
    const html = page();
    for (const key of [
      'sandbox.view.review',
      'sandbox.view.files',
      'sandbox.tab.provenance',
      'sandbox.tab.mcp',
      'sandbox.exportMarkdown',
      'sandbox.liveConnected',
      'common.refresh',
    ]) {
      expect(html, key).toContain(en(key));
    }
    expect(html).not.toMatch(/<textarea|\.zip|Publish Temporary|Validate &amp; Apply|Rule Manager/);
  });

  it('has the review tools of the Web Editor, but nothing to edit with', () => {
    const overview = page();
    for (const place of ['overview', 'general', 'killers', 'groups', 'equipment', 'pool', 'health', 'changes', 'build', 'compare']) {
      expect(overview, place).toContain(en(`studio.place.${place}`));
    }
    for (const key of ['studio.mode.player', 'studio.display.open']) expect(overview, key).toContain(en(key));
    expect(overview).not.toContain(`<span>${en('studio.edit.start')}</span>`);
    for (const key of ['studio.overview.readOnly', 'preview.back']) expect(overview, key).not.toContain(en(key));
    expect(page({}, { mode: 'player' })).toContain(en('studio.player.note'));
    expect(page({}, { tab: 'compare' })).toContain(en('studio.compare.heading'));
  });

  it('measures changes from the baseline, which can be reset there', () => {
    const html = page({}, { tab: 'changes' });
    for (const key of ['sandbox.resetBaseline', 'sandbox.effectNote', 'studio.changes.effective']) expect(html, key).toContain(en(key));
    expect(html).toContain('Iron Will');
    expect(html).not.toContain(en('studio.base'));
    expect(html).toContain('when rbd serve first read');
    expect(page({ state: { ...state, baselineChosen: true } }, { tab: 'changes' })).toContain('Changes since the baseline set at');
  });

  it('shows the last valid version and the errors of the newest files', () => {
    const error = { severity: 'error', code: 'yaml_syntax', message: 'Broken', file: 'general.yaml', line: 3 };
    const broken = { ...state, ok: false, diagnostics: [error], lastGoodDiagnostics: [] };
    expect(page({ state: broken })).toContain(en('sandbox.invalidNote', { count: '1' }));
    // The rail says so in every place, for players too.
    for (const search of [{ tab: 'killers' }, { tab: 'changes' }, { mode: 'player' }]) expect(page({ state: broken }, search)).toContain(en('sandbox.stale'));
    expect(page()).not.toContain(en('sandbox.stale'));
    expect(page({ state: broken }, { tab: 'changes' })).toContain(en('sandbox.resetBlocked'));
    const health = page({ state: broken }, { tab: 'health' });
    // The server exports nothing while there are errors.
    expect(health).toContain(en('sandbox.exportBlocked'));
    expect(health).not.toContain('/export/markdown');
    expect(health).toContain('general.yaml:3');
    expect(health).toContain(en('studio.health.shownHeading'));
    // Never valid: there is nothing to review yet, only what to fix.
    const none = page({ state: { ...broken, ruleset: null, baseline: null, diff: null, review: null } });
    expect(none).toContain(en('studio.noGood'));
    expect(none).toContain('general.yaml');
    expect(none).toContain(en('sandbox.neverValid'));
    expect(page({ state: { ...broken, ruleset: null } }, { view: 'provenance' })).toContain(en('sandbox.neverValid'));
  });

  it('keeps its own tools, and finds them from old links', () => {
    expect(page({}, { view: 'files' })).toContain(en('sandbox.review.inspectorHeading'));
    expect(page({}, { view: 'provenance', killer: 'the_nurse' })).toContain('The Nurse');
    expect(page({}, { view: 'mcp' })).toContain('claude mcp add');
    const places = { diagnostics: { tab: 'health' }, rules: { tab: 'killers' }, diff: { tab: 'changes' }, provenance: { view: 'provenance' }, mcp: { view: 'mcp' } };
    for (const [tab, place] of Object.entries(places)) {
      const parsed = parseStudioSearch({ tab });
      expect(parsed, tab).toMatchObject(place);
      expect(parseStudioSearch({ ...parsed }), tab).toEqual(parsed);
    }
    expect(parseStudioSearch({ snapshot: 'good', base: 'published', edit: 1, view: 'x' })).not.toHaveProperty('edit');
  });

  it('opens a file at the line of a finding', () => {
    const found = { severity: 'warning', code: 'redundant_ban', message: 'Twice', file: 'general.yaml', line: 3 };
    const html = page({ state: { ...state, diagnostics: [found] } }, { view: 'files', file: 'general.yaml', line: 3 });
    expect(html).toMatch(/data-line="3" aria-current="true"/);
    expect(html).toContain('general.yaml (1)');
    // A file that is gone by now.
    const gone = page({}, { view: 'files', file: 'gone.yaml', line: 3 });
    expect(gone).not.toContain('aria-current="true"');
    expect(gone).toContain(en('sandbox.files.gone', { file: 'gone.yaml' }));
    expect(parseStudioSearch({ view: 'files', file: 'general.yaml', line: '3' })).toMatchObject({ file: 'general.yaml', line: 3 });
    expect(parseStudioSearch({ line: 3 }).line).toBeUndefined();
  });

  it('reads the baseline and the findings of the last valid version from the server', () => {
    const read = normalizeSandboxState({ ...state, revision: 4, lastGoodDiagnostics: [] });
    expect(read).toMatchObject({ revision: 4, lastGoodDiagnostics: [], baseline: { slug: ruleset.slug } });
  });

  it('keeps what a server sent that stops answering, and goes on trying to reach it', () => {
    const live = { active: true, loading: false, wsConnected: false, state, error: null };
    expect(withoutAnswer(live)).toMatchObject({ active: true, state });
    // Nothing ever answered on the public site.
    expect(withoutAnswer({ ...live, loading: true, state: null })).toMatchObject({ active: false, loading: false });
  });

  it('leads old links on the public site to the Web Editor with its guide, once it is known that there is no server', () => {
    const none = { active: false, state: null };
    expect(page({ ...none, loading: true })).toContain(en('common.loading'));
    expect(page({ ...none, loading: true })).not.toContain('/editor');
    expect(page(none)).toBe('/editor {&quot;guide&quot;:1}');
  });
});

describe('rule views', () => {
  const killer = Object.values(ruleset.killers).find((entry) => entry.status === 'allowed')!;
  const names = { killerName: (slug: string) => slug, groupName: (slug: string) => slug };

  it('shows group additions, removals and edits even without membership changes', () => {
    const base = { ...ruleset.groups[0]!, killerSlugs: [] };
    const before = { ...base, slug: 'stealth', name: { en: 'Stealth', ja: '隠密' }, color: '#112233', notes: 'Old note' };
    const after = { ...before, name: { en: 'Stealth', ja: '隠密系' }, color: '#445566', notes: undefined };
    const diff = diffCompiledRulesets(
      { ...ruleset, groups: [before, { ...base, slug: 'retired' }] },
      { ...ruleset, groups: [after, { ...base, slug: 'new-group' }] },
    );
    expect(diff.groupChanges).toEqual([]);
    const html = render(createElement(RulesetDiffView, { diff, locale: 'en' }));
    for (const value of ['new-group', 'retired', 'stealth', '隠密系', '#112233', '#445566', 'Old note']) {
      expect(html).toContain(value);
    }
  });

  it('shows the limit a perk falls back to, and "no limit" only for item caps', () => {
    const withLimits = (limits: Partial<typeof ruleset.baseline.teamConstraints>) => ({
      ...ruleset,
      baseline: {
        ...ruleset.baseline,
        teamConstraints: { maxPerkRepetition: 1, perkRepetitionOverrides: {}, itemTypeCaps: {}, ...limits },
      },
    });
    const diff = diffCompiledRulesets(
      withLimits({ perkRepetitionOverrides: { borrowed_time: 2 }, itemTypeCaps: { med_kit: 1 } }),
      withLimits({}),
    );
    const text = render(createElement(RulesetDiffView, { diff, locale: 'en' })).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    expect(text).toContain('Copies of Borrowed Time per team: 2 1');
    expect(text).toContain('Med-Kit per team: 1 no limit');
  });

  it('shows combination bans and the pool without controls', () => {
    const combos = render(createElement(ComboSection, { ruleset, locale: 'en', killer: ruleset.killers.the_nurse!, ...names }));
    expect(combos).toContain('groups/tier-1.yaml');
    expect(combos).not.toMatch(/<(button|input|select)/);

    const pool = render(createElement(PoolSection, { ruleset, locale: 'en' }));
    expect(pool).toContain(en('manage.pool.cutoffTitle'));
    expect(pool).not.toMatch(/<(button|input)/);
    // The category filter stays.
    expect(pool.match(/<select/g)).toHaveLength(1);
  });

  it('lists the combination bans of a matchup, with the file that sets them', () => {
    const nurse = comboEntries(ruleset, ruleset.killers.the_nurse!).filter((entry) => entry.kind === 'killer');
    expect(nurse).toHaveLength(1);
    expect(nurse[0]).toMatchObject({ kind: 'killer', file: 'groups/tier-1.yaml', perks: ['eruption', 'pop_goes_the_weasel'] });
    expect(nurse[0]!.exemptBy).toBeUndefined();
    expect(comboEntries(ruleset, ruleset.killers.the_wraith!).filter((entry) => entry.kind === 'killer')).toEqual([]);
  });
});
