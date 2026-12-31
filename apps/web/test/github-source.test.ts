import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AutoPublishStep } from '../src/components/ProjectGitHubPanel.js';
import { formatMessage, I18nProvider, UI_LOCALES } from '../src/i18n/index.js';
import type { ProjectDetail } from '../src/lib/types.js';
import { SharePanel } from '../src/pages/ProjectPage.js';

const { useApp } = vi.hoisted(() => ({ useApp: vi.fn() }));
vi.mock('../src/lib/context', () => ({ useApp }));
vi.mock('@tanstack/react-router', () => ({ Link: () => null, useNavigate: () => () => undefined, useParams: () => ({}) }));

const render = (element: React.ReactElement) => renderToStaticMarkup(createElement(I18nProvider, null, element));
const text = (key: string, params?: Record<string, string>) => formatMessage('en', key, params).replaceAll('&', '&amp;');
/** The opening tag of the button with this label. */
const button = (html: string, label: string) => {
  const end = html.indexOf(`<span>${label}</span>`);
  expect(end, label).toBeGreaterThan(-1);
  return html.slice(html.lastIndexOf('<button', end), end).split('>')[0]!;
};
const noop = () => undefined;

beforeEach(() => useApp.mockReturnValue({ showToast: noop, auth: { eligibility: null } }));

describe('the separate decision about automatic publication', () => {
  const step = (props: Partial<Parameters<typeof AutoPublishStep>[0]> = {}) =>
    render(
      createElement(AutoPublishStep, {
        autoPublish: { linkId: 'l1', publishMode: 'push' },
        source: 'night/rules@next/balancing',
        syncMode: 'push',
        decision: null,
        busy: null,
        onDecide: noop,
        onConfirm: noop,
        onBack: noop,
        onCancel: noop,
        ...props,
      }),
    );
  const radio = (html: string, value: string) => html.match(/<input[^>]*>/g)!.find((tag) => tag.includes(`value="${value}"`))!;

  it('offers both answers, chooses neither, and applies nothing until one is chosen', () => {
    const html = step();
    expect(html).toContain('night/rules@next/balancing');
    for (const value of ['manual', 'continue']) {
      expect(radio(html, value)).not.toMatch(/checked|disabled/);
    }
    expect(html).toContain(text('organizer.github.autoPublish.manual'));
    expect(button(html, text('organizer.github.applySource'))).toContain('disabled=""');
    expect(button(html, text('common.cancel'))).not.toContain('disabled=""');
    const chosen = step({ decision: 'manual' });
    expect(radio(chosen, 'manual')).toContain('checked');
    expect(button(chosen, text('organizer.github.applySource'))).not.toContain('disabled=""');
  });

  it('cannot go on publishing pushes that are not synced', () => {
    const html = step({ syncMode: 'manual' });
    expect(radio(html, 'continue')).toContain('disabled');
    expect(radio(html, 'manual')).not.toContain('disabled');
    expect(radio(step({ syncMode: 'manual', autoPublish: { linkId: 'l1', publishMode: 'release' } }), 'continue')).not.toContain('disabled');
  });

  it.each(UI_LOCALES.map((locale) => [locale.code, locale.messages] as const))('warns about ended links and MCP access in %s', (_code, messages) => {
    for (const key of ['confirmSwitch', 'confirmChange', 'returnDescription', 'returnConfirm']) {
      expect(messages[`organizer.github.${key}`], key).toMatch(/preview link|プレビューリンク/);
      expect(messages[`organizer.github.${key}`], key).toContain('MCP');
    }
    expect(messages['organizer.github.syncRelease']).toBeUndefined();
  });
});

describe('the preview link of an organization editor without MFA', () => {
  beforeEach(() => vi.stubGlobal('window', { location: { pathname: '/workspace/p1', search: '?tab=files' } }));
  afterEach(() => vi.unstubAllGlobals());

  const project = {
    id: 'p1',
    owner: { kind: 'org', orgSlug: 'league', orgName: 'League', role: 'editor', suspended: false },
    management: 'rbd',
    good: {},
    share: { expiresAt: 1, createdAt: 0 },
  } as unknown as ProjectDetail;
  const panel = (mfa: boolean) => {
    const met = { eligible: true, unmet: [] };
    useApp.mockReturnValue({
      showToast: noop,
      auth: {
        eligibility: {
          orgCollaborator: met,
          orgCollaboratorPublishing: mfa ? met : { eligible: false, unmet: [{ code: 'mfa_required' }] },
        },
      },
    });
    return render(createElement(SharePanel, { project, canAuthor: true, onReload: async () => undefined }));
  };

  it('cannot be replaced, says why and what to do, and can still be revoked', () => {
    const html = panel(false);
    expect(html).toContain(text('workspace.share.requirementsHelp'));
    expect(html).toContain('/api/auth/discord?purpose=reconfirm&amp;returnTo=%2Fworkspace%2Fp1%3Ftab%3Dfiles');
    expect(button(html, text('workspace.share.reissue'))).toContain('disabled=""');
    expect(button(html, text('workspace.share.revoke'))).not.toContain('disabled=""');
    const allowed = panel(true);
    expect(allowed).not.toContain(text('workspace.share.requirements'));
    expect(button(allowed, text('workspace.share.reissue'))).not.toContain('disabled=""');
  });
});
