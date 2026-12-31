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

/**
 * Every page except the landing page, grouped by subject and in reading order. Labels are the titles of the pages.
 * A group is about one thing a reader works on, whatever the kind of page (concept, guide or reference),
 * so the folder of a page in its address need not match its group. Addresses stay as they are.
 */
export const SIDEBAR: SidebarGroup[] = [
  {
    label: 'Getting Started',
    translations: { ja: 'はじめに' },
    items: ['guides/author-tutorial'],
  },
  {
    label: 'Builds',
    translations: { ja: 'ビルド' },
    items: ['concepts/build-validation', 'guides/build-watch', 'guides/build-gallery'],
  },
  {
    label: 'Balancing Rules',
    translations: { ja: 'バランスルール' },
    items: ['concepts/mental-model', 'concepts/adjustment-matrix', 'guides/cookbook'],
  },
  {
    label: 'Projects & Publishing',
    translations: { ja: 'プロジェクトと公開' },
    items: ['guides/workflows', 'guides/visibility'],
  },
  {
    label: 'Integrations',
    translations: { ja: '外部連携' },
    items: ['guides/llm-authoring', 'reference/watch-api'],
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
