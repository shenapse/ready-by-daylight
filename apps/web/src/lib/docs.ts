import { chooseLanguage } from './changelog';

/** Languages of the documentation site: `LOCALES` in apps/docs/site.config.ts. English is at its root. */
export const DOCS_LOCALES: readonly string[] = ['en', 'ja'];

/** The site with the documentation. Only the Studio in the npm package sets it, as that has no copy of its own. */
const DOCS_ORIGIN: string = import.meta.env.VITE_DOCS_ORIGIN ?? '';

/** A page of the documentation (apps/docs) in the reader's language, else in English. */
export function docsUrl(locale = 'en', page = ''): string {
  const language = chooseLanguage(DOCS_LOCALES, [locale]) ?? 'en';
  return `${DOCS_ORIGIN}/docs/${language === 'en' ? '' : `${language}/`}${page}`;
}
