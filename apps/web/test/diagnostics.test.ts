import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DiagnosticCodeLink, Diagnostics, diagnosticDocUrl } from '../src/components/Diagnostics';
import { I18nProvider } from '../src/i18n';

describe('diagnosticDocUrl & Diagnostics deep links', () => {
  it('builds the anchor URL under /docs/reference/diagnostics/', () => {
    expect(diagnosticDocUrl('conflicting_rule')).toBe('/docs/reference/diagnostics/#conflicting_rule');
    expect(diagnosticDocUrl('out_of_pool_reference')).toBe('/docs/reference/diagnostics/#out_of_pool_reference');
  });

  it('renders a deep link for every diagnostic item', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(Diagnostics, {
          items: [
            {
              severity: 'error',
              code: 'misplaced_key',
              file: 'general.yaml',
              line: 12,
              message: 'power_addons is not allowed in general.yaml',
            },
            {
              severity: 'warning',
              code: 'overruled_team_limit',
              file: 'groups/s-tier.yaml',
              message: 'Looser limit has no effect',
            },
          ],
        }),
      ),
    );
    expect(html).toContain('href="/docs/reference/diagnostics/#misplaced_key"');
    expect(html).toContain('href="/docs/reference/diagnostics/#overruled_team_limit"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it('renders a standalone DiagnosticCodeLink badge', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(DiagnosticCodeLink, { code: 'exclusive_group_conflict' }),
      ),
    );
    expect(html).toContain('href="/docs/reference/diagnostics/#exclusive_group_conflict"');
    expect(html).toContain('exclusive_group_conflict');
  });
});
