import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ReportModal } from '../src/components/ReportModal.js';
import { formatMessage, I18nProvider } from '../src/i18n/index.js';

const { useApp } = vi.hoisted(() => ({ useApp: vi.fn() }));
vi.mock('../src/lib/context', () => ({ useApp }));

const nothing = () => undefined;

function render(human: { verified: boolean; backendAvailable: boolean; loading?: boolean }) {
  useApp.mockReturnValue({ human: { siteKey: 'site-key', loading: false, ...human }, markHumanRequired: nothing });
  const html = renderToStaticMarkup(
    createElement(
      I18nProvider,
      null,
      createElement(ReportModal, {
        targetType: 'ruleset',
        targetId: 'id',
        targetLabel: 'League',
        onClose: nothing,
        onSubmitted: nothing,
      }),
    ),
  );
  return {
    asksForCheck: html.includes(formatMessage('en', 'human.title')),
    canSubmit: !/<button type="submit" disabled/.test(html),
  };
}

describe('ReportModal', () => {
  it('asks visitors for the human check before they can submit', () => {
    expect(render({ verified: false, backendAvailable: true })).toEqual({ asksForCheck: true, canSubmit: false });
    expect(render({ verified: false, backendAvailable: true, loading: true })).toEqual({ asksForCheck: true, canSubmit: false });
  });

  it('shows no check to verified visitors, or where there is none', () => {
    expect(render({ verified: true, backendAvailable: true })).toEqual({ asksForCheck: false, canSubmit: true });
    expect(render({ verified: false, backendAvailable: false })).toEqual({ asksForCheck: false, canSubmit: true });
  });
});
