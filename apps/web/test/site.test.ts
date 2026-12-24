import { describe, expect, it } from 'vitest';
import { UI_LOCALES } from '../src/i18n';
import { CLOUDFLARE_TEST_SITE_KEY } from '../src/lib/api';
import { humanGateMode } from '../src/lib/humanGate';
import { legalDocument } from '../src/lib/legal';
import { CONTACT_URL, OPERATOR_DISCORD, OPERATOR_NAME, SECURITY_URL } from '../src/lib/site';

describe('humanGateMode', () => {
  const real = { loading: false, siteKey: '0x4AAAAAAA' };

  it('offers the one-click button only with the official test key', () => {
    expect(humanGateMode({ loading: false, siteKey: CLOUDFLARE_TEST_SITE_KEY }, null)).toBe('test');
    expect(humanGateMode(real, null)).toBe('widget');
    expect(humanGateMode(real, 'blocked')).toBe('blocked');
    expect(humanGateMode(real, 'rejected')).toBe('rejected');
  });

  it('waits for the site key, and says so when the server has none', () => {
    expect(humanGateMode({ loading: true, siteKey: '' }, null)).toBe('loading');
    expect(humanGateMode({ loading: false, siteKey: '' }, null)).toBe('unavailable');
  });
});

describe('legalDocument', () => {
  const headings = (text: string) => text.match(/^## \d+/gm);

  it('has both documents in every UI language, with the same sections', () => {
    for (const name of ['privacy', 'terms'] as const) {
      const english = legalDocument(name, 'en').text;
      for (const { code } of UI_LOCALES) {
        const { text, lang } = legalDocument(name, code);
        expect(lang).toBe(code);
        expect(headings(text)).toEqual(headings(english));
        expect(text).toContain(CONTACT_URL);
        expect(text).toContain(OPERATOR_NAME);
        expect(text).toContain(OPERATOR_DISCORD);
        if (name === 'terms') expect(text).toContain(SECURITY_URL);
        expect(text).not.toContain('{{');
      }
    }
  });

  it('falls back to English', () => {
    expect(legalDocument('terms', 'fr')).toEqual(legalDocument('terms', 'en'));
  });
});
