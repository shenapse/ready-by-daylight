import { compileRuleset, createStarterWorkspace, DEFAULT_VISIBILITY, EXPORT_POLICIES, exportFlags, type VisibilityPolicy } from '@rbd/core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PublicationSettings } from '../src/components/PublicationSettings.js';
import { formatMessage, I18nProvider, UI_LOCALES } from '../src/i18n/index.js';
import { changedVisibility, newEventVisibility, offersTextExport } from '../src/lib/rulesetSettings.js';

const text = (key: string) => formatMessage('en', key);
const render = (value: Partial<VisibilityPolicy>, listed?: boolean) =>
  renderToStaticMarkup(createElement(I18nProvider, null, createElement(PublicationSettings, { value, onChange: () => undefined, listed })));
const inputs = (html: string, type: string) => [...html.matchAll(/<input[^>]*>/g)].map(([tag]) => tag).filter((tag) => tag.includes(`type="${type}"`));
const policy = (flags: Partial<VisibilityPolicy>): VisibilityPolicy => ({ ...DEFAULT_VISIBILITY, ...flags });

describe('the publication settings', () => {
  it('group the listing, what players see and the export policy', () => {
    const html = render(DEFAULT_VISIBILITY, true);
    const legends = [...html.matchAll(/<legend[^>]*>([^<]*)/g)].map(([, title]) => title);
    expect(legends).toEqual([text('publication.listing.heading'), text('publication.visibility.heading'), text('publication.export.heading')]);
    expect(inputs(html, 'checkbox')).toHaveLength(5);
  });

  it.each(EXPORT_POLICIES)('selects exactly the level "%s"', (level) => {
    const radios = inputs(render(policy(exportFlags(level))), 'radio');
    expect(radios).toHaveLength(3);
    expect(radios.filter((tag) => tag.includes('checked'))).toEqual([expect.stringContaining(`value="${level}"`)]);
  });

  it('offers a new event only the layers it asks about, and no listing', () => {
    const html = render(newEventVisibility(undefined, { showGroups: false, exportPolicy: null }));
    expect(inputs(html, 'checkbox')).toHaveLength(1);
    expect(html).toContain(text('publication.listing.event'));
  });

  it.each(UI_LOCALES.map(({ code }) => code))('explains itself in %s', (code) => {
    for (const key of ['note', ...EXPORT_POLICIES.flatMap((level) => [level, `${level}Note`])]) {
      expect(formatMessage(code, `publication.export.${key}`)).not.toContain('publication.');
    }
  });
});

describe('what is saved', () => {
  const step = (from: Partial<VisibilityPolicy>, to: Partial<VisibilityPolicy>) => changedVisibility(policy(from), policy(to));

  it('is only what changed, so that tightening sends nothing but withdrawals', () => {
    expect(step({}, {})).toEqual({});
    expect(step(exportFlags('data'), exportFlags('text'))).toEqual({ allowDataDownload: false });
    expect(step(exportFlags('data'), exportFlags('view'))).toEqual({ allowTextExport: false, allowDataDownload: false });
    expect(step(exportFlags('view'), exportFlags('data'))).toEqual({ allowTextExport: true, allowDataDownload: true });
    expect(step({}, { showGroups: true })).toEqual({ showGroups: true });
  });

  it('does not take a missing flag of an older answer for a change', () => {
    const { allowTextExport: _, ...older } = DEFAULT_VISIBILITY;
    expect(changedVisibility(older as VisibilityPolicy, DEFAULT_VISIBILITY)).toEqual({});
  });
});

describe('the start of a new event', () => {
  const none = { showGroups: false, exportPolicy: null };

  it('shares neither groups nor source data unasked, and keeps files closed that allow viewing only', () => {
    expect(newEventVisibility(undefined, none)).toEqual({ showGroups: false, ...exportFlags('text') });
    expect(newEventVisibility(policy({ showGroups: true, ...exportFlags('data') }), none)).toEqual({ showGroups: false, ...exportFlags('text') });
    expect(newEventVisibility(policy(exportFlags('view')), none)).toMatchObject(exportFlags('view'));
  });

  it('follows the choice made in the form', () => {
    expect(newEventVisibility(policy(exportFlags('view')), { showGroups: true, exportPolicy: 'data' })).toEqual({ showGroups: true, ...exportFlags('data') });
  });
});

describe('the text export of the rules page', () => {
  const ruleset = compileRuleset(createStarterWorkspace()).ruleset!;
  const closed = { ...ruleset, visibility: policy(exportFlags('view')) };

  it('is missing on every public page that allows viewing only', () => {
    for (const source of ['public:org/main', 'event:e1', 'preview']) {
      expect(offersTextExport(source, closed)).toBe(false);
      expect(offersTextExport(source, ruleset)).toBe(true);
    }
  });

  it('is not offered before it is known to be allowed', () => {
    for (const source of ['public:org/main', 'event:e1', 'preview']) expect(offersTextExport(source, null)).toBe(false);
  });

  it('stays for authors', () => {
    for (const source of ['sandbox', 'demo']) {
      expect(offersTextExport(source, closed)).toBe(true);
      expect(offersTextExport(source, null)).toBe(true);
    }
  });
});
