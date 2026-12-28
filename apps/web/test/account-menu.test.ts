import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AccountMenu } from '../src/components/AccountMenu.js';
import { formatMessage, I18nProvider } from '../src/i18n/index.js';
import { loginReturnTo } from '../src/lib/returnTo.js';

const { useApp } = vi.hoisted(() => ({ useApp: vi.fn() }));
vi.mock('../src/lib/context', () => ({ useApp }));
vi.mock('../src/lib/signOut', async (original) => ({
  ...(await original<object>()),
  useSignOut: () => ({ busy: false, signOut: vi.fn() }),
}));
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<object>()),
  useRouterState: () => '/',
}));

const user = { id: '1', username: 'casey', displayName: 'Casey', avatarUrl: null, platformRole: 'user' };

function render(auth: object): string {
  useApp.mockReturnValue({ auth: { loading: false, user: null, memberships: [], ...auth } });
  return renderToStaticMarkup(createElement(I18nProvider, null, createElement(AccountMenu)));
}

describe('AccountMenu', () => {
  it('shows the avatar, or the initials without one', () => {
    expect(render({ user })).toContain('>CA<');
    expect(render({ user })).toContain(`aria-label="${formatMessage('en', 'account.menu', { name: 'Casey' })}"`);
    expect(render({ user: { ...user, avatarUrl: 'https://cdn.test/a.png' } })).toContain('src="https://cdn.test/a.png"');
  });

  it('offers the login to visitors, but not before it is known who they are', () => {
    const login = `aria-label="${formatMessage('en', 'account.login')}"`;
    expect(render({})).toContain(login);
    expect(render({ loading: true })).not.toContain('<button');
  });
});

describe('loginReturnTo', () => {
  it('returns to the pages that the API accepts, with their search', () => {
    expect(loginReturnTo({ pathname: '/', search: '?ruleset=a%2Fb&watchSave=1' })).toBe('/?ruleset=a%2Fb&watchSave=1');
    expect(loginReturnTo({ pathname: '/watch/abc', search: '' })).toBe('/watch/abc');
    expect(loginReturnTo({ pathname: '/', search: '?ruleset=a/b' })).toBe('/?ruleset=a%2Fb');
  });

  it('leaves out the addresses for which the API would refuse the login', () => {
    expect(loginReturnTo({ pathname: '/unknown', search: '' })).toBeUndefined();
    expect(loginReturnTo({ pathname: '/rules/only-org', search: '' })).toBeUndefined();
    expect(loginReturnTo({ pathname: '//evil.test', search: '' })).toBeUndefined();
    expect(loginReturnTo({ pathname: '/', search: `?x=${'a'.repeat(3000)}` })).toBeUndefined();
  });

  it('knows the same pages as the API', () => {
    const pattern = (path: string) => /const RETURN_TO =\s+(\/.*\/);/.exec(readFileSync(new URL(path, import.meta.url), 'utf8'))?.[1];
    expect(pattern('../src/lib/returnTo.ts')).toBeTruthy();
    expect(pattern('../src/lib/returnTo.ts')).toBe(pattern('../../api/src/routes/auth.ts'));
  });
});
