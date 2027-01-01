import { compileRuleset, createStarterWorkspace, projectPublicRuleset } from '@rbd/core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { RulesetExplorerView, useExplorerState } from '../src/components/RulesetExplorerView.js';
import { I18nProvider } from '../src/i18n/index.js';

vi.mock('../src/lib/context', () => ({ useApp: () => ({ gameLocale: 'en' }) }));

describe('a long list of rules', () => {
  it('ends in a bar as wide as the list that shows the rest', () => {
    const ruleset = projectPublicRuleset(compileRuleset(createStarterWorkspace({ slug: 'plain' })).ruleset!, { showGeneralRules: true, showGroups: true });
    for (const entityView of ['detailed', 'icons'] as const) {
      const View = () => {
        const state = useExplorerState({ scope: { kind: 'general' }, ruleView: 'survivor', showListMode: 'allowed' });
        return createElement(RulesetExplorerView, { state: { ...state, entityView }, ruleset, changelog: [] });
      };
      const html = renderToStaticMarkup(createElement(I18nProvider, null, createElement(View)));
      const [, entries, button] = html.match(/<ul class="rule-(?:icon-)?grid">((?:(?!<\/ul>).)*)<\/ul>(<button(?:(?!<\/button>).)*Show \d+ more<\/button>)/s)!;
      expect(entries!.match(/<li/g)).toHaveLength(24);
      expect(button).toMatch(/class="[^"]*\bw-full\b/);
      expect(button).toContain('lucide-chevron-down');
    }
  });
});
