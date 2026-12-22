import { CONTACT_URL } from './site';

export type LegalDocument = 'privacy' | 'terms';

const FILES = import.meta.glob<string>('../legal/*.md', { query: '?raw', import: 'default', eager: true });

/** The document in the reader's language, or in English while it has no translation. */
export function legalDocument(name: LegalDocument, locale: string): { text: string; lang: string } {
  const translated = FILES[`../legal/${name}.${locale}.md`];
  const text = translated ?? FILES[`../legal/${name}.en.md`]!;
  return { text: text.replaceAll('{{contact}}', CONTACT_URL), lang: translated ? locale : 'en' };
}
