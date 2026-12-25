/** Settings shared by the Astro site and the generated LLM files. */

export const TITLE = 'Ready by Daylight Docs';

/** Where the site is served, without a trailing slash. Use '' to serve it from the root of its own domain. */
export const BASE: string = '/docs';

/**
 * English is served from the root. To add Japanese, add `ja: { label: '日本語', lang: 'ja' }` and
 * put the pages in `src/content/docs/ja/`. Pages without a translation fall back to English.
 */
export const LOCALES: { root: Locale } & Record<string, Locale> = {
  root: { label: 'English', lang: 'en' },
};

/** Every page except the landing page, in reading order. Labels are the titles of the pages. */
export const SIDEBAR: SidebarGroup[] = [
  {
    label: 'Core Concepts',
    items: ['concepts/mental-model', 'concepts/adjustment-matrix'],
  },
  {
    label: 'YAML Schema (v3)',
    items: [
      'schema/overview',
      'schema/manifest',
      'schema/pool',
      'schema/general',
      'schema/groups',
      'schema/killers',
      'schema/changelog',
    ],
  },
  {
    label: 'Reference',
    items: ['reference/diagnostics'],
  },
  {
    label: 'Guides',
    items: ['guides/cookbook', 'guides/workflows', 'guides/visibility', 'guides/llm-authoring'],
  },
];

interface Locale {
  label: string;
  lang: string;
}

interface SidebarGroup {
  label: string;
  /** Only needed once there is a second locale, e.g. `{ ja: '基本概念' }`. */
  translations?: Record<string, string>;
  items: string[];
}
