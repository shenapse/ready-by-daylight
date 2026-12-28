/** Settings shared by the Astro site and the generated LLM files. */

export const TITLE = 'Ready by Daylight Docs';

/** Where the site is served, without a trailing slash. Use '' to serve it from the root of its own domain. */
export const BASE: string = '/docs';

/**
 * English is served from the root; Japanese is served under `/ja/`.
 * Pages without a translation fall back to English.
 */
export const LOCALES: { root: Locale } & Record<string, Locale> = {
  root: { label: 'English', lang: 'en' },
  ja: { label: '日本語', lang: 'ja' },
};

/** Every page except the landing page, in reading order. Labels are the titles of the pages. */
export const SIDEBAR: SidebarGroup[] = [
  {
    label: 'Core Concepts',
    translations: { ja: '基本概念' },
    items: ['concepts/mental-model', 'concepts/adjustment-matrix'],
  },
  {
    label: 'YAML Schema (v3)',
    translations: { ja: 'YAML スキーマ (v3)' },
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
    translations: { ja: 'リファレンス' },
    items: ['reference/diagnostics'],
  },
  {
    label: 'Guides',
    translations: { ja: 'ガイド' },
    items: ['guides/cookbook', 'guides/workflows', 'guides/build-gallery', 'guides/visibility', 'guides/llm-authoring'],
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
