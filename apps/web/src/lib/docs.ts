import { chooseLanguage } from './changelog';

/** Languages of the documentation site: `LOCALES` in apps/docs/site.config.ts. English is at its root. */
export const DOCS_LOCALES: readonly string[] = ['en', 'ja'];

/** A page of the documentation (apps/docs) in the reader's language, else in English. */
export function docsUrl(locale = 'en', page = ''): string {
  const language = chooseLanguage(DOCS_LOCALES, [locale]) ?? 'en';
  return `/docs/${language === 'en' ? '' : `${language}/`}${page}`;
}
