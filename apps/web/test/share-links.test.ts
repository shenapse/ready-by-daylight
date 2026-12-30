import { createMemoryHistory } from '@tanstack/react-router';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { router } from '../src/App.js';
import { ShareLinkButton, ShareLinkDialog } from '../src/components/ShareLinkButton.js';
import { formatMessage, I18nProvider, UI_LOCALES } from '../src/i18n/index.js';
import { copyToClipboard, parseVersionParam, shareTargetOf, shareUrl } from '../src/lib/shareLinks.js';
import type { BalancingSelection } from '../src/lib/types.js';

vi.mock('../src/lib/context', async (original) => ({
  ...(await original<object>()),
  useApp: () => ({ showToast: vi.fn() }),
}));

const ORIGIN = 'https://rbd.test';
const ruleset = { kind: 'public', orgSlug: 'alpha', rulesetSlug: 'season-1' } as const;
const event = { kind: 'event', eventId: 'ev_1' } as const;

const published = (isOutdated: boolean): BalancingSelection => ({
  ...ruleset,
  orgName: 'Alpha',
  rulesetName: { en: 'Season 1' },
  versionTag: 'v1.0.0',
  latestVersionTag: isOutdated ? 'v2.0.0' : 'v1.0.0',
  isOutdated,
});

describe('shareTargetOf', () => {
  it('has nothing to share for rules that only this browser has', () => {
    for (const kind of ['unrestricted', 'demo', 'sandbox'] as const) expect(shareTargetOf({ kind })).toBeNull();
  });

  it('names the version only if it is an older one', () => {
    expect(shareTargetOf(published(false))).toEqual(ruleset);
    expect(shareTargetOf(published(true))).toEqual({ ...ruleset, versionTag: 'v1.0.0' });
  });

  it('names an event by its id alone', () => {
    const selection: BalancingSelection = {
      ...event,
      eventName: { en: 'Cup' },
      revision: 3,
      endsAt: 1,
      purgeAt: 2,
      effectiveStatus: 'active',
    };
    expect(shareTargetOf(selection)).toEqual(event);
  });
});

describe('shareUrl', () => {
  it('leads to the rules or to the Build Crafter', () => {
    expect(shareUrl(ORIGIN, ruleset, 'rules')).toBe('https://rbd.test/rules/alpha/season-1');
    expect(shareUrl(ORIGIN, ruleset, 'craft')).toBe('https://rbd.test/?ruleset=alpha/season-1');
    expect(shareUrl(ORIGIN, event, 'rules')).toBe('https://rbd.test/e/ev_1');
    expect(shareUrl(ORIGIN, event, 'craft')).toBe('https://rbd.test/e/ev_1/craft');
  });

  it('keeps an older version and the scope of the rules page', () => {
    const old = { ...ruleset, versionTag: 'v1+b' };
    expect(shareUrl(ORIGIN, old, 'craft')).toBe('https://rbd.test/?ruleset=alpha/season-1&v=v1%2Bb');
    expect(shareUrl(ORIGIN, old, 'rules', 'group:tier-1')).toBe('https://rbd.test/rules/alpha/season-1?v=v1%2Bb&scope=group%3Atier-1');
    expect(shareUrl(ORIGIN, event, 'rules', 'general')).toBe('https://rbd.test/e/ev_1?scope=general');
  });

  it('has no scope in the Build Crafter, which knows none', () => {
    expect(shareUrl(ORIGIN, ruleset, 'craft', 'the_nurse')).not.toContain('scope');
    expect(shareUrl(ORIGIN, event, 'craft', 'the_nurse')).not.toContain('scope');
  });

  it('keeps version tags that look like numbers through the router', async () => {
    for (const versionTag of ['v1.0.0', '1.0', '2026.10', '2', '1.0.0', '1e5']) {
      for (const destination of ['rules', 'craft'] as const) {
        const address = shareUrl('', { ...ruleset, versionTag }, destination);
        router.update({ ...router.options, history: createMemoryHistory({ initialEntries: [address] }) });
        await router.load();
        const params = new URLSearchParams(router.state.location.searchStr);
        expect(parseVersionParam(params.get('v')), address).toBe(versionTag);
        if (destination === 'craft') expect(params.get('ruleset')).toBe('alpha/season-1');
      }
    }
    expect(parseVersionParam(null)).toBeUndefined();
    expect(parseVersionParam(' ')).toBeUndefined();
  });
});

describe('copyToClipboard', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('says whether the browser allowed it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    expect(await copyToClipboard('x')).toBe(true);
    expect(writeText).toHaveBeenCalledWith('x');
    writeText.mockRejectedValue(new Error('denied'));
    expect(await copyToClipboard('x')).toBe(false);
    // Without HTTPS there is no clipboard.
    vi.stubGlobal('navigator', {});
    expect(await copyToClipboard('x')).toBe(false);
  });
});

describe('ShareLinkButton', () => {
  const render = (element: React.ReactElement) => renderToStaticMarkup(createElement(I18nProvider, null, element));

  it('names where its link leads, in every language', () => {
    for (const destination of ['rules', 'craft'] as const) {
      expect(render(createElement(ShareLinkButton, { target: ruleset, destination }))).toContain(formatMessage('en', `share.copy.${destination}`));
    }
    for (const { code } of UI_LOCALES) {
      for (const part of ['copy', 'copied'] as const) {
        expect(formatMessage(code, `share.${part}.rules`)).not.toBe(formatMessage(code, `share.${part}.craft`));
      }
    }
  });

  it('shows the link to copy by hand where the browser refused', () => {
    const html = render(createElement(ShareLinkDialog, { url: 'https://rbd.test/e/ev_1', destination: 'rules', onClose: () => undefined }));
    expect(html).toContain('role="dialog"');
    expect(html).toContain('value="https://rbd.test/e/ev_1"');
    expect(html).toContain(formatMessage('en', 'share.copyFailed'));
  });
});
