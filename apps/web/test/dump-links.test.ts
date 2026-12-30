import { DEFAULT_VISIBILITY, exportFlags } from '@rbd/core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DumpLinks } from '../src/components/DumpLinks.js';
import { I18nProvider } from '../src/i18n/index.js';
import { eventDumpUrl, orgDumpUrl } from '../src/lib/api.js';
import { zipExportOf } from '../src/lib/rulesetExport.js';

const hrefs = (href: React.ComponentProps<typeof DumpLinks>['href']) => {
  const html = renderToStaticMarkup(
    createElement(I18nProvider, { initialLocale: 'en', children: createElement(DumpLinks, { href }) }),
  );
  return [...html.matchAll(/href="([^"]+)"/g)].map((match) => match[1]!.replaceAll('&amp;', '&'));
};

describe('DumpLinks', () => {
  it('offers every format from the management API, not the public one', () => {
    const formats = ['markdown', 'text', 'json', 'zip'];
    expect(hrefs((format) => eventDumpUrl('ev_1', format, 'ja'))).toEqual(
      formats.map((format) => `/api/events/ev_1/dump?format=${format}&locale=ja`),
    );
    expect(hrefs((format) => orgDumpUrl('alpha', 'main', format, 'en', 'v1'))).toEqual(
      formats.map((format) => `/api/orgs/alpha/rulesets/main/dump?format=${format}&locale=en&version=v1`),
    );
  });

  it('stays separate from the public page, which offers no files when viewing only', () => {
    const { allowDataDownload } = { ...DEFAULT_VISIBILITY, ...exportFlags('view') };
    expect(zipExportOf({ kind: 'event', eventId: 'ev_1' }, allowDataDownload, 'en')).toEqual({ status: 'disabled' });
  });
});
