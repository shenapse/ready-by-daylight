import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { RuleManager, type RuleManagerEditing } from '../src/components/RuleManager.js';
import { ComboSection, PoolSection } from '../src/components/RuleManagerSections.js';
import { formatMessage, I18nProvider } from '../src/i18n/index.js';
import { createDemoWorkspace, demoSandboxState, loadSampleLeague } from '../src/lib/demoSandbox.js';
import { SandboxStudioPage } from '../src/pages/SandboxStudioPage.js';

const { useApp } = vi.hoisted(() => ({ useApp: vi.fn() }));
vi.mock('../src/lib/context', () => ({ useApp }));
vi.mock('@tanstack/react-router', () => ({ Link: () => null, useNavigate: () => () => undefined }));

const sample = await loadSampleLeague();
const workspace = createDemoWorkspace(sample);
const state = demoSandboxState(workspace);
const ruleset = state.ruleset!;
const render = (element: React.ReactElement) => renderToStaticMarkup(createElement(I18nProvider, null, element));
const en = (key: string) => formatMessage('en', key).replaceAll('&', '&amp;');

describe('Studio page', () => {
  const page = (mode: 'live' | 'demo') => {
    useApp.mockReturnValue({
      gameLocale: 'en',
      auth: { authenticated: false },
      sandbox: { active: mode === 'live', mode, loading: false, wsConnected: true, state },
      demoSandbox: mode === 'demo' ? { files: workspace.files, draftPaths: [], editedPaths: [], compiling: false } : null,
      getDemoDraft: () => undefined,
    });
    return render(createElement(SandboxStudioPage));
  };

  it('only reviews a local workspace and points to MCP for edits', () => {
    const html = page('live');
    for (const key of ['sandbox.review.title', 'sandbox.review.body', 'sandbox.tab.rules', 'sandbox.exportMarkdown', 'explorer.export.craftWithThis']) {
      expect(html, key).toContain(en(key));
    }
    for (const key of ['sandbox.exportZip', 'sandbox.demo.publishTempEvent', 'sandbox.demo.apply', 'sandbox.tab.manage']) {
      expect(html, key).not.toContain(en(key));
    }
    expect(html).not.toContain('<textarea');
    expect(html).not.toContain('/export/zip');
  });

  it('keeps editing and export in the browser demo', () => {
    const html = page('demo');
    for (const key of ['sandbox.exportZip', 'sandbox.demo.publishTempEvent', 'sandbox.demo.apply', 'sandbox.tab.manage']) {
      expect(html, key).toContain(en(key));
    }
    expect(html).toContain('<textarea');
    expect(html).not.toContain(en('sandbox.review.title'));
  });
});

describe('rule views', () => {
  const editing: RuleManagerEditing = { files: workspace.files, canCreateFile: () => true, onApply: async () => true };
  const killer = Object.values(ruleset.killers).find((entry) => entry.status === 'allowed')!;
  const shared = { ruleset, locale: 'en', editable: true };
  const names = { killerName: (slug: string) => slug, tierName: (slug: string) => slug };
  const onRequest = () => undefined;

  it('shows entity restrictions, with actions only when editing', () => {
    const view = (props: { editing?: RuleManagerEditing }) =>
      render(createElement(RuleManager, { ruleset, diagnostics: [], locale: 'en', ...props }));
    expect(view({})).toContain('general.yaml');
    expect(view({})).toContain(en('manage.review.intro'));
    expect(view({})).not.toContain(en('manage.col.actions'));
    expect(view({ editing })).toContain(en('manage.col.actions'));
    // Only the three section tabs and nothing else to press.
    expect(view({}).match(/<button/g)).toHaveLength(3);
    expect(view({ editing }).match(/<button/g)!.length).toBeGreaterThan(3);
  });

  it('shows combination bans and the pool without controls in review', () => {
    const combos = (props: object) => render(createElement(ComboSection, { ...shared, ...names, killer, ...props }));
    expect(combos({})).toContain('general.yaml');
    expect(combos({})).not.toMatch(/<(button|input|select)/);
    expect(combos({ onRequest })).toContain(en('manage.comboForm.title'));

    const pool = (props: object) => render(createElement(PoolSection, { ...shared, ...props }));
    expect(pool({})).toContain(en('manage.pool.cutoffTitle'));
    expect(pool({})).not.toMatch(/<(button|input)/);
    // The category filter stays.
    expect(pool({}).match(/<select/g)).toHaveLength(1);
    expect(pool({ onRequest })).toContain(en('manage.pool.include'));
  });
});
