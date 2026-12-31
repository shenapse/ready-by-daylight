import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DOCS_LOCALES } from '../src/lib/docs';

// Links from the app into the documentation, and between its pages. The build of the Docs knows only its own pages, and no headings.

const SRC = new URL('../src/', import.meta.url);
const DOCS = new URL('../../docs/src/content/docs/', import.meta.url);

const files = (root: URL, wanted: RegExp) =>
  fs.readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((file) => wanted.test(file)).map((file) => ({ file, text: fs.readFileSync(new URL(file, root), 'utf8') }));

const PAGES = new Map(files(DOCS, /\.mdx?$/).map(({ file, text }) => [file.replace(/(^|\/)index\.mdx$|\.mdx?$/, ''), text]));

/** The addresses of the headings, as the Docs derive them. */
const headings = (text: string) =>
  [...text.replace(/^```[\s\S]*?^```/gm, '').matchAll(/^#{2,6} (.+)$/gm)].map(([, heading]) =>
    heading!
      .replace(/<[^>]+>|\[([^\]]+)\]\([^)]*\)/g, '$1')
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '')
      .replaceAll(' ', '-'),
  );

function broken(link: string): boolean {
  const [path = '', hash] = link.split('#');
  const page = PAGES.get(path.replace(/^\/|\/$/g, ''));
  return page === undefined || (!!hash && !headings(page).includes(decodeURIComponent(hash)));
}

describe('links to the documentation', () => {
  it('from the app lead to a page in every language', () => {
    const links = files(SRC, /\.tsx?$/).flatMap(({ text }) => [...text.matchAll(/^(?! *\*).*?'((?:guides|concepts|schema|reference)\/[^'$]*)'/gm)].map(([, link]) => link!));
    expect(links).toContain('guides/author-tutorial/');
    for (const locale of DOCS_LOCALES) {
      const root = locale === 'en' ? '' : `${locale}/`;
      expect(links.filter((link) => broken(root + link.split('#')[0]))).toEqual([]);
    }
    // A heading is translated, so its address is that of one language.
    expect(links.filter((link) => link.includes('#') && DOCS_LOCALES.every((locale) => broken((locale === 'en' ? '' : `${locale}/`) + link)))).toEqual([]);
  });

  it.each(['', 'ja/'])('between the pages about authoring lead to a page and a heading (%s)', (root) => {
    for (const name of ['', 'guides/author-tutorial', 'guides/workflows', 'concepts/mental-model']) {
      const page = PAGES.get((root + name).replace(/\/$/, ''))!;
      const links = [...page.matchAll(/\]\((\/[^)]*)\)/g)].map(([, link]) => link!);
      expect(links.length, name).toBeGreaterThan(0);
      expect(links.filter((link) => broken(link) || !link.startsWith(`/${root}`)), root + name).toEqual([]);
    }
  });
});
