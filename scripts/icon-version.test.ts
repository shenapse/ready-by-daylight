import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { versionedIcon, versionIcons } from './icon-version';

const at = (file: string) => fileURLToPath(new URL(`../apps/${file}`, import.meta.url));
const WEB = at('web/public');

describe('site icons', () => {
  it('all have an address that changes with their contents', () => {
    const html = versionIcons(WEB).transformIndexHtml(readFileSync(at('web/index.html'), 'utf8'));
    const links = [...html.matchAll(/<link rel="[^"]*icon" href="([^"]+)"/g)].map(([, href]) => href);
    expect(links).toEqual(['favicon-32.png', 'favicon.svg', 'apple-touch-icon.png'].map((file) => versionedIcon(WEB, file)));
    for (const link of links) expect(link).toMatch(/^\/[\w.-]+\?v=[0-9a-f]{8}$/);
  });

  it('are the same in the app and the documentation', () => {
    expect(versionedIcon(at('docs/public'), 'favicon.svg')).toBe(versionedIcon(WEB, 'favicon.svg'));
  });
});
