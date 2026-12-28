/** Pages below this path may be shown inside other websites. Keep in step with `public/_headers`. */
const EMBED_ROOT = '/embed/';

export const isEmbedPath = (pathname: string): boolean => pathname.startsWith(EMBED_ROOT);

/** The part of an embed's address that chooses its language. */
export interface EmbedSearch {
  lang?: string;
}

export const parseEmbedSearch = ({ lang }: Record<string, unknown>): EmbedSearch =>
  typeof lang === 'string' && /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(lang) ? { lang } : {};

/** The language that the embedding website asked for. */
export const embedLanguage = (): string | undefined =>
  isEmbedPage() ? parseEmbedSearch(Object.fromEntries(new URLSearchParams(window.location.search))).lang : undefined;

/** Whether this document is an embed. It never becomes another page: its links open new tabs. */
export const isEmbedPage = (): boolean => typeof window !== 'undefined' && isEmbedPath(window.location?.pathname ?? '');
