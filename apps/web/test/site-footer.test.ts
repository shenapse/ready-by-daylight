import { RBD_VERSION } from '@rbd/core';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { SiteFooter } from '../src/components/SiteFooter';
import { I18nProvider } from '../src/i18n';
import { RELEASE_NOTES_URL } from '../src/lib/site';

vi.mock('@tanstack/react-router', () => ({ Link: ({ children }: { children: ReactNode }) => createElement('a', null, children) }));

it('shows the version and links to the release notes', () => {
  const html = renderToStaticMarkup(createElement(I18nProvider, null, createElement(SiteFooter)));
  const link = html.slice(html.indexOf(`href="${RELEASE_NOTES_URL}"`));
  expect(link.slice(0, link.indexOf('</a>'))).toContain(RBD_VERSION);
});
