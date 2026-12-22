import { describe, expect, it } from 'vitest';
import { CLOUDFLARE_TEST_SITE_KEY } from '../src/lib/api';
import { humanGateMode } from '../src/lib/humanGate';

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
