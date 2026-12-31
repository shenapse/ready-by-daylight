import { createElement, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { diffCompiledRulesets } from '@rbd/core';
import { RuleReview } from '../src/components/RuleReview.js';
import { RulesetDiffView } from '../src/components/RulesetDiffView.js';
import { ComboSection, PoolSection } from '../src/components/RuleReviewSections.js';
import { formatMessage, I18nProvider } from '../src/i18n/index.js';
import { comboEntries } from '../src/lib/comboRules.js';
import { SandboxStudioPage } from '../src/pages/SandboxStudioPage.js';
import { sampleSandboxState } from './sample-review.js';

const { useApp } = vi.hoisted(() => ({ useApp: vi.fn() }));
vi.mock('../src/lib/context', () => ({ useApp }));
vi.mock('@tanstack/react-router', () => ({ Link: () => null, Navigate: ({ to, search }: { to: string; search: object }) => `${to} ${JSON.stringify(search)}`, useNavigate: () => () => undefined, useSearch: () => ({}) }));

const state = sampleSandboxState();
const ruleset = state.ruleset!;
const render = (element: React.ReactElement) => renderToStaticMarkup(createElement(I18nProvider, null, element));
const escape = (text: string) => text.replaceAll('&', '&amp;');
const en = (key: string, params?: Record<string, string>) => escape(formatMessage('en', key, params));

describe('Studio page', () => {
  const page = (status: { active?: boolean; loading?: boolean } = {}) => {
    useApp.mockReset().mockReturnValue({ gameLocale: 'en', sandbox: { active: true, loading: false, wsConnected: true, state, ...status } });
    return render(createElement(SandboxStudioPage));
  };

  it('reviews the folder of a local server without editing or publishing it, and points to MCP', () => {
    const html = page();
    for (const key of [
      'sandbox.tab.diagnostics',
      'sandbox.tab.rules',
      'sandbox.tab.provenance',
      'sandbox.tab.diff',
      'sandbox.tab.mcp',
      'sandbox.exportMarkdown',
      'explorer.export.craftWithThis',
      'sandbox.review.title',
      'sandbox.review.body',
      'sandbox.liveConnected',
      'common.refresh',
    ]) {
      expect(html, key).toContain(en(key));
    }
    expect(html).not.toMatch(/<textarea|\.zip|Publish Temporary|Validate &amp; Apply|Rule Manager/);
  });

  it('stays when the local server stops answering, rather than leading away from the review', () => {
    const live = { active: true, loading: false, wsConnected: true, state };
    const gone = { active: false, loading: false, wsConnected: false, state: null };
    // The page asks once while the server is there, and again after it has gone.
    useApp.mockImplementation(() => {
      const [asked, setAsked] = useState(false);
      if (!asked) setAsked(true);
      return { gameLocale: 'en', sandbox: asked ? gone : live };
    });
    const html = render(createElement(SandboxStudioPage));
    expect(html).not.toContain('/editor');
    expect(html).toContain(en('sandbox.liveDisconnected'));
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

  it('shows entity restrictions without editing controls', () => {
    const html = render(createElement(RuleReview, { ruleset, locale: 'en' }));
    expect(html).toContain('general.yaml');
    expect(html).toContain(en('manage.review.intro'));
    // Only the three section tabs and nothing else to press.
    expect(html.match(/<button/g)).toHaveLength(3);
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
