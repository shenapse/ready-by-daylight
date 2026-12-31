import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { compileRuleset, createStarterWorkspace, projectPublicRuleset } from '@rbd/core';
import { describe, expect, it } from 'vitest';
import { BuildTester, type BuildTesterProps, createTestBuild } from '../src/components/preview/BuildTester.js';
import { SharedPreview } from '../src/components/preview/SharedPreview.js';
import { useExplorerState } from '../src/components/RulesetExplorerView.js';
import { ConfirmProvider } from '../src/components/ConfirmDialog.js';
import { I18nProvider } from '../src/i18n/index.js';
import { AppProvider } from '../src/lib/context.js';

const { ruleset } = compileRuleset(createStarterWorkspace({ slug: 'draft', name: 'Draft' }));
const projection = projectPublicRuleset(ruleset!);

const render = (element: React.ReactNode): string =>
  renderToStaticMarkup(createElement(I18nProvider, null, createElement(AppProvider, null, createElement(ConfirmProvider, null, element))));

function Page(): React.JSX.Element {
  return createElement(SharedPreview, { ruleset: projection, explorer: useExplorerState() });
}

describe('a preview link', () => {
  it('offers to try a build beside the rules', () => {
    expect(render(createElement(Page))).toContain('Try a build');
  });

  it('gives no Build Sheet, unlike the preview of the project', () => {
    const tester = (props: Partial<BuildTesterProps>) =>
      render(createElement(BuildTester, { ruleset: projection, value: createTestBuild(), onChange: () => undefined, ...props }));
    expect(tester({ sheetOwner: 'Org' })).toContain('PNG');
    expect(tester({})).not.toContain('PNG');
  });
});
