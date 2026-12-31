import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DiscordEligibilityPanel } from '../src/components/DiscordEligibilityPanel.js';
import { formatMessage, I18nProvider } from '../src/i18n/index.js';
import { ProjectInvitePage } from '../src/pages/ProjectInvitePage.js';
import { ProjectPage } from '../src/pages/ProjectPage.js';
import { WatchInvitePage } from '../src/pages/WatchInvitePage.js';

// A Discord re-confirmation leaves the site and comes back to the page it was started from.
// The effects run once, as on the first display.

const { useApp } = vi.hoisted(() => ({ useApp: vi.fn() }));
vi.mock('react', async (original) => ({ ...(await original<object>()), useEffect: (run: () => void) => void run() }));
vi.mock('../src/lib/context', () => ({ useApp }));
vi.mock('../src/lib/api', async (original) => ({ ...(await original<object>()), getWatchInvite: () => new Promise(() => undefined), getProjectInvite: () => new Promise(() => undefined) }));
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<object>()),
  Link: () => null,
  useNavigate: () => () => undefined,
  useParams: () => ({ token: 'abc_DEF-1', projectId: 'p1' }),
}));

const showToast = vi.fn();
const refreshAuth = vi.fn(async () => undefined);
const replaceState = vi.fn();

/** Shows a page at this address to someone whose Discord check has lapsed. */
function show(page: () => React.JSX.Element | null, address: string, auth: object = {}): string {
  const lapsed = { eligible: false, unmet: [{ code: 'discord_reconfirm_expired' }] };
  const eligibility = new Proxy({}, { get: () => lapsed });
  useApp.mockReturnValue({
    showToast,
    refreshAuth,
    auth: { loading: false, authenticated: true, memberships: [], user: { discordId: '1' }, discord: { verifiedAt: 1, reconfirmBy: 2 }, eligibility, ...auth },
  });
  const { href, pathname, search } = new URL(address, 'https://rbd.test');
  vi.stubGlobal('document', { documentElement: {} });
  vi.stubGlobal('window', { location: { href, pathname, search }, history: { replaceState } });
  return renderToStaticMarkup(createElement(I18nProvider, null, createElement(page)));
}
/** Where the button on the page asks to return to. */
function returnTo(html: string): string | null {
  const [, query] = /href="\/api\/auth\/discord\?([^"]*)"/.exec(html)!;
  const params = new URLSearchParams(query!.replaceAll('&amp;', '&'));
  expect(params.get('purpose')).toBe('reconfirm');
  return params.get('returnTo');
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

describe('the button to re-confirm with Discord', () => {
  it('returns to the invite it is shown on', () => {
    expect(returnTo(show(WatchInvitePage, '/watch/invite/abc_DEF-1'))).toBe('/watch/invite/abc_DEF-1');
  });

  it('keeps the invite, view and tab of the organizer page', () => {
    expect(returnTo(show(DiscordEligibilityPanel, '/organizer?invite=abc&view=night&tab=publish'))).toBe('/organizer?invite=abc&view=night&tab=publish');
  });

  it('names no page that the API does not accept', () => {
    expect(returnTo(show(DiscordEligibilityPanel, '/unknown'))).toBeNull();
  });
});

describe('the login on the page of an invite', () => {
  it.each([
    [WatchInvitePage, '/watch/invite/abc_DEF-1'],
    [ProjectInvitePage, '/workspace/invite/abc_DEF-1'],
  ])('says that it joins, and asks the server to', (page, address) => {
    const html = show(page, address, { authenticated: false });
    expect(html).toContain(formatMessage('en', 'invite.loginAndJoin'));
    const query = /href="\/api\/auth\/discord\?([^"]*)"/.exec(html)![1]!.replaceAll('&amp;', '&');
    expect(Object.fromEntries(new URLSearchParams(query))).toEqual({ returnTo: address, join: '1' });
  });

  it('is a plain login elsewhere', () => {
    const html = show(ProjectPage, '/workspace/p1', { authenticated: false });
    expect(html).toContain(formatMessage('en', 'oauth.loginDiscord'));
    expect(html).not.toContain('join=1');
  });

  it.each([
    [WatchInvitePage, '/watch/invite/abc_DEF-1', 'watch.invite.join'],
    [ProjectInvitePage, '/workspace/invite/abc_DEF-1', 'workspace.invite.join'],
  ])('asks somebody logged in to confirm', (page, address, join) => {
    const met = new Proxy({}, { get: () => ({ eligible: true, unmet: [] }) });
    const html = show(page, address, { eligibility: met });
    expect(html).toContain(formatMessage('en', join));
    expect(html).not.toContain('/api/auth/discord');
  });
});

describe('the result of the re-confirmation', () => {
  it.each([
    ['reconfirmed', 'success'],
    ['cancelled', 'error'],
    ['account_mismatch', 'error'],
  ])('is shown on the invite: %s', (result, tone) => {
    show(WatchInvitePage, `/watch/invite/abc_DEF-1?discord=${result}`);
    expect(showToast.mock.calls).toEqual([[formatMessage('en', `eligibility.redirect.${result}`), tone]]);
    expect(replaceState).toHaveBeenCalledWith(null, '', '/watch/invite/abc_DEF-1');
    expect(refreshAuth).toHaveBeenCalledOnce();
  });

  it('is also shown on a project to someone logged out meanwhile, and leaves the open tab', () => {
    show(ProjectPage, '/workspace/p1?tab=files&discord=session_mismatch', { authenticated: false });
    expect(showToast).toHaveBeenCalledWith(formatMessage('en', 'eligibility.redirect.session_mismatch'), 'error');
    expect(replaceState).toHaveBeenCalledWith(null, '', '/workspace/p1?tab=files');
  });

  it('is nothing on an ordinary visit', () => {
    show(WatchInvitePage, '/watch/invite/abc_DEF-1');
    expect([showToast, replaceState, refreshAuth].flatMap((mock) => mock.mock.calls)).toEqual([]);
  });
});
