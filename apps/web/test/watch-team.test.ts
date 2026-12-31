import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { WatchTeamTab } from '../src/components/watch/WatchTeamTab.js';
import { formatMessage, I18nProvider } from '../src/i18n/index.js';
import type { AuthMeResponse, WatchlistDetails, WatchMember } from '../src/lib/types.js';
import { unmetForWatch } from '../src/lib/watch.js';

const session = { userId: 'boss' };
vi.mock('../src/lib/context', () => ({ useApp: () => ({ auth: { user: { id: session.userId } }, showToast: () => undefined }) }));
vi.mock('../src/components/ConfirmDialog', () => ({ useConfirm: () => async () => false }));
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => createElement('a', { href: to }, children),
}));

const text = (key: string, params?: Record<string, string | number>) => formatMessage('en', key, params);
const person = (id: string, role: WatchMember['role'], isGuest = false): WatchMember => ({
  id, username: id, displayName: null, avatarUrl: null, role, isGuest, joinedAt: 0,
});
const org = { id: 'o', slug: 'league', name: 'Night League', isSuspended: false };
const limits = { members: null, editors: 20 };

function render(userId: string, watchlist: Record<string, unknown>, members: WatchMember[], more: Record<string, unknown> = {}) {
  session.userId = userId;
  const details = { watchlist: { id: 'l', name: 'Finals', org, isGuest: false, ...watchlist }, members, invites: [], limits, ...more };
  return renderToStaticMarkup(
    createElement(
      I18nProvider,
      null,
      createElement(WatchTeamTab, {
        details: details as unknown as WatchlistDetails,
        canManage: Boolean(watchlist.canManage),
        onLeave: () => undefined,
        onReload: async () => undefined,
      }),
    ),
  );
}

describe('the Team tab', () => {
  const PEOPLE = [person('boss', 'manager'), person('staff', 'editor'), person('visitor', 'editor', true)];
  const guests = (count: number) => text('watch.team.guests', { count, limit: 20 });

  it("lets an organization's manager invite to and remove from this list only", () => {
    const html = render('boss', { role: 'manager', canManage: true }, PEOPLE);
    expect(html).toContain(guests(1));
    expect(html).toContain('visitor');
    expect(html).toContain(text('watch.team.inviteGuest', { list: 'Finals' }));
    expect(html).toContain(text('common.remove'));
    // The members are counted, and managed on the organizer page.
    expect(html).toContain(text('watch.team.orgHeading', { org: 'Night League', count: 2 }));
    expect(html).not.toContain('>staff<');
    expect(html).toContain('href="/organizer"');
  });

  it('is read-only for other members of the organization', () => {
    const html = render('staff', { role: 'editor', canManage: false }, PEOPLE);
    expect(html).toContain('visitor');
    expect(html).not.toContain('<button');
    expect(html).not.toContain('href="/organizer"');
  });

  it('tells a guest what they can do, and lets them leave', () => {
    const html = render('visitor', { role: 'editor', canManage: false, isGuest: true }, [PEOPLE[2]!]);
    expect(html).toContain(text('watch.team.guestSelf', { list: 'Finals', org: 'Night League' }));
    expect(html).toContain(text('watch.team.leave'));
    expect(html).not.toContain(text('common.remove'));
    expect(html).not.toContain('href="/organizer"');
  });

  it('stays as it was for a personal watchlist', () => {
    const html = render('boss', { role: 'owner', canManage: true, org: null }, [person('boss', 'owner'), person('mate', 'editor')], {
      limits: { members: 12, editors: 11 },
    });
    expect(html).toContain(text('watch.team.members', { count: 2, limit: 12 }));
    expect(html).toContain(text('watch.team.inviteHeading'));
    expect(html).toContain('mate');
  });
});

it('asks a guest for what an invited editor needs, not for a role in the organization', () => {
  const unmet = { eligible: false };
  const auth = { eligibility: { orgCollaborator: { eligible: true }, watchlistMember: unmet }, memberships: [] } as unknown as AuthMeResponse;
  expect(unmetForWatch(auth, 'edit', 'league')).toBe(unmet);
  const member = { ...auth, memberships: [{ orgSlug: 'league', role: 'editor' }] } as unknown as AuthMeResponse;
  expect(unmetForWatch(member, 'edit', 'league')).toBeNull();
});
