/**
 * Writes the machine-readable files next to the built site: llms.txt, llms-full.txt, a Markdown copy of
 * every page and the JSON Schemas. Runs after `astro build`. Fails on a broken link between pages.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BASE, LOCALES, SIDEBAR, TITLE } from '../site.config.ts';
import { toJsonSchema, YAML_SCHEMAS } from './json-schemas.ts';
import { type DocPage, mapLinks, parsePage, renderPage } from './llm-markdown.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONTENT = path.join(ROOT, 'src/content/docs');
const DIST = path.join(ROOT, 'dist');

const pageUrl = (slug: string): string => `${BASE}/${slug && `${slug}/`}`;
const markdownUrl = (slug: string): string => `${BASE}/${slug || 'index'}.md`;

/** The English pages in sidebar order. Throws if the sidebar and the files do not match. */
export function loadPages(): DocPage[] {
  const files = new Map(
    fs
      .readdirSync(CONTENT, { recursive: true, encoding: 'utf8' })
      .map((file) => file.split(path.sep).join('/'))
      .filter((file) => /\.mdx?$/.test(file) && !(file.split('/')[0]! in LOCALES))
      .map((file) => [file.replace(/\.mdx?$/, ''), file]),
  );
  const pages = ['index', ...SIDEBAR.flatMap((group) => group.items)].map((id) => {
    const file = files.get(id);
    if (!file) throw new Error(`site.config.ts lists ${id}, which is not in src/content/docs`);
    files.delete(id);
    const source = fs.readFileSync(path.join(CONTENT, file), 'utf8');
    return parsePage(id === 'index' ? '' : id, source, file.endsWith('.mdx'));
  });
  if (files.size > 0) throw new Error(`Not in the sidebar of site.config.ts: ${[...files.keys()].join(', ')}`);
  return pages;
}

/** Points links between pages at their Markdown copies, so that an LLM can follow them. */
export function resolveLinks(page: DocPage, slugs: ReadonlySet<string>, isFile: (file: string) => boolean): DocPage {
  const body = mapLinks(page.body, (href) => {
    if (/^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(href)) return href;
    const { pathname, hash } = new URL(href, `https://docs.invalid/${page.slug && `${page.slug}/`}`);
    const target = pathname.slice(1);
    const slug = target.replace(/\/$/, '');
    if (slugs.has(slug)) return markdownUrl(slug) + hash;
    if (isFile(target)) return `${BASE}/${target}${hash}`;
    throw new Error(`${page.slug || 'index'}: broken link ${href}`);
  });
  return { ...page, body };
}

function renderIndex(pages: DocPage[]): string {
  const bySlug = new Map(pages.map((page) => [page.slug, page]));
  const entry = (slug: string): string => {
    const page = bySlug.get(slug)!;
    return `- [${page.title}](${pageUrl(slug)}): ${page.description} ([Markdown](${markdownUrl(slug)}))`;
  };
  const home = bySlug.get('')!;
  return [
    `# ${TITLE}`,
    `> ${home.description}`,
    `The whole documentation in one file: [llms-full.txt](${BASE}/llms-full.txt)`,
    `## Overview\n\n${entry('')}`,
    ...SIDEBAR.map(({ label, items }) => `## ${label}\n\n${items.map(entry).join('\n')}`),
    `## JSON Schemas\n\n${YAML_SCHEMAS.map(
      ({ name, file }) => `- [${name}.schema.json](${BASE}/schemas/${name}.schema.json): The shape of \`${file}\``,
    ).join('\n')}`,
  ].join('\n\n') + '\n';
}

function main(): void {
  if (!fs.existsSync(path.join(DIST, 'index.html'))) throw new Error('No build in dist. Run `astro build` first.');
  const write = (file: string, content: string): void => {
    const target = path.join(DIST, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  };

  for (const entry of YAML_SCHEMAS) {
    write(`schemas/${entry.name}.schema.json`, `${JSON.stringify(toJsonSchema(entry), null, 2)}\n`);
  }

  const sources = loadPages();
  const slugs = new Set(sources.map((page) => page.slug));
  const generated = new Set(['llms.txt', 'llms-full.txt', 'index.md', ...[...slugs].map((slug) => `${slug}.md`)]);
  const isFile = (file: string): boolean =>
    generated.has(file) || fs.statSync(path.join(DIST, file), { throwIfNoEntry: false })?.isFile() === true;
  const pages = sources.map((page) => resolveLinks(page, slugs, isFile));

  for (const page of pages) write(`${page.slug || 'index'}.md`, renderPage(page));
  write('llms.txt', renderIndex(pages));
  write(
    'llms-full.txt',
    pages
      .map((page) => renderPage(page).replace('\n\n', `\n\nSource: ${pageUrl(page.slug)}\n\n`))
      .join('\n---\n\n'),
  );
  console.log(`✓ LLM files: ${pages.length} pages and ${YAML_SCHEMAS.length} JSON Schemas.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
