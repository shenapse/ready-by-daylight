import { exportFlags, projectPublicRuleset } from '@rbd/core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ExportMenu, ExportPanel, type TextFormat } from '../src/components/ExportMenu.js';
import { formatMessage, I18nProvider, UI_LOCALES } from '../src/i18n/index.js';
import { getDemoRuleset } from '../src/lib/buildState.js';
import { type ZipExport, zipExportOf } from '../src/lib/rulesetExport.js';
import { offersTextExport } from '../src/lib/rulesetSettings.js';

vi.mock('../src/lib/context', async (original) => ({
  ...(await original<object>()),
  useApp: () => ({ showToast: vi.fn(), gameLocale: 'en' }),
}));

const available: ZipExport = { status: 'available', href: '/files.zip' };

const render = (element: React.ReactElement, locale = 'en') =>
  renderToStaticMarkup(createElement(I18nProvider, { initialLocale: locale, children: element }));

const panel = (zip: ZipExport | null, { copied = null, locale = 'en' }: { copied?: TextFormat | null; locale?: string } = {}) =>
  render(
    createElement(ExportPanel, { id: 'panel', zip, copied, onCopy: vi.fn(), onDownload: vi.fn(), onZipDownload: vi.fn() }),
    locale,
  );

const names = (html: string) => [...html.matchAll(/<(?:button|a)[^>]*aria-label="([^"]+)"/g)].map((match) => match[1]);

describe('zipExportOf', () => {
  const ruleset = { kind: 'public', orgSlug: 'alpha', rulesetSlug: 'main', versionTag: 'v1.0.0' } as const;
  const event = { kind: 'event', eventId: 'ev_1' } as const;

  it('links to the files of the version or event on display', () => {
    expect(zipExportOf(ruleset, true, 'ja')).toEqual({
      status: 'available',
      href: '/api/public/rulesets/alpha/main/versions/v1.0.0/export?format=zip&locale=ja',
    });
    expect(zipExportOf(event, true, 'en')).toEqual({
      status: 'available',
      href: '/api/public/events/ev_1/export?format=zip&locale=en',
    });
  });

  it('is disabled where the organization does not share the files', () => {
    for (const source of [ruleset, event]) expect(zipExportOf(source, false, 'en')).toEqual({ status: 'disabled' });
  });

  it('is absent for rules that are not published', () => {
    for (const allowed of [true, false]) expect(zipExportOf(null, allowed, 'en')).toBeNull();
  });
});

describe('ExportPanel', () => {
  it.each(UI_LOCALES)('names every action with its format, without mentioning Discord (%s)', (locale) => {
    const t = (key: string, params?: Record<string, string>) => formatMessage(locale, key as never, params);
    const [markdown, text, zip] = ['markdown', 'text', 'zip'].map((key) => ({ format: t(`explorer.export.${key}`) }));
    const html = panel(available, { locale });
    expect(names(html)).toEqual([
      t('explorer.export.copyFormat', markdown),
      t('explorer.export.downloadFormat', markdown),
      t('explorer.export.copyFormat', text),
      t('explorer.export.downloadFormat', text),
      t('explorer.export.downloadFormat', zip),
    ]);
    // Voice control finds a button by the text on it.
    expect(t('explorer.export.copyFormat', markdown)).toContain(t('common.copy'));
    expect(t('explorer.export.downloadFormat', markdown)).toContain(t('explorer.export.download'));
    expect(html).not.toMatch(/discord/i);
  });

  it('downloads the YAML files by link', () => {
    expect(panel(available)).toMatch(/<a href="\/files\.zip" download=""/);
  });

  it('shows why the YAML files cannot be downloaded', () => {
    const html = panel({ status: 'disabled' });
    expect(html).toContain('>The publisher does not share the source data</p>');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*aria-label="Download YAML files \(\.zip\)"/);
    expect(html).not.toContain('<a ');
  });

  it('leaves the YAML files out where there are none', () => {
    const html = panel(null);
    expect(html).not.toContain('YAML');
    expect(names(html)).toHaveLength(4);
  });

  it('checks only the format that was copied', () => {
    expect(panel(available)).not.toContain('text-emerald-400');
    expect(panel(available, { copied: 'text' }).split('text-emerald-400')).toHaveLength(2);
    expect(panel(available, { copied: 'text' }).indexOf('text-emerald-400')).toBeGreaterThan(
      panel(available, { copied: 'text' }).indexOf('Plain text (.txt)'),
    );
  });
});

describe('the export policy', () => {
  const sources = [
    ['public:alpha/main', { kind: 'public', orgSlug: 'alpha', rulesetSlug: 'main', versionTag: 'v1.0.0' }],
    ['event:ev_1', { kind: 'event', eventId: 'ev_1' }],
  ] as const;

  it.each(sources)('decides what the menu offers for %s', (sourceKey, source) => {
    const offered = (policy: 'view' | 'text' | 'data') => {
      const ruleset = projectPublicRuleset(getDemoRuleset(), exportFlags(policy));
      if (!offersTextExport(sourceKey, ruleset)) return null;
      const html = panel(zipExportOf(source, ruleset.visibility.allowDataDownload, 'en'));
      return { texts: names(html).filter((name) => !name!.includes('YAML')).length, files: html.includes('<a ') };
    };
    expect(offered('view')).toBeNull();
    expect(offered('text')).toEqual({ texts: 4, files: false });
    expect(offered('data')).toEqual({ texts: 4, files: true });
  });
});

describe('ExportMenu', () => {
  const menu = (ruleset: React.ComponentProps<typeof ExportMenu>['ruleset']) =>
    render(createElement(ExportMenu, { ruleset, zip: null, className: '' }));

  it('starts closed, and waits for the rules', () => {
    const html = menu(projectPublicRuleset(getDemoRuleset()));
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('disabled=""');
    expect(html).not.toContain('role="group"');
    expect(menu(null)).toContain('disabled=""');
  });
});
