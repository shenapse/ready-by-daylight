/** Turns the source of a documentation page into plain Markdown for the generated LLM files. */
import { parse } from 'yaml';

export interface DocPage {
  /** The path of the page below the site's base, such as `schema/pool`. '' is the landing page. */
  slug: string;
  title: string;
  description: string;
  /** The body without frontmatter, MDX imports or components. */
  body: string;
}

export function parsePage(slug: string, source: string, mdx: boolean): DocPage {
  const match = /^---\r?\n(.*?)\r?\n---\r?\n(.*)$/s.exec(source);
  if (!match) throw new Error(`${slug || 'index'}: missing frontmatter`);
  const { title, description } = parse(match[1]!) as { title?: unknown; description?: unknown };
  if (typeof title !== 'string' || typeof description !== 'string') {
    throw new Error(`${slug || 'index'}: the frontmatter needs a title and a description`);
  }
  const body = mapProse(match[2]!, (text) => plainImages(plainAsides(mdx ? plainMdx(text) : text)));
  return { slug, title, description, body: body.replace(/\n{3,}/g, '\n\n').trim() };
}

/** Rewrites the target of every Markdown link and link definition outside code. */
export const mapLinks = (body: string, map: (href: string) => string): string =>
  mapProse(body, (text) =>
    text
      .replace(/(\]\()([^\s)]+)/g, (_, open: string, href: string) => open + map(href))
      .replace(/^(\s{0,3}\[[^\]]+\]:\s+)(\S+)/gm, (_, open: string, href: string) => open + map(href)),
  );

export const renderPage = ({ title, description, body }: DocPage): string =>
  `# ${title}\n\n> ${description}\n\n${body}\n`;

/** Applies `map` to everything except fenced code blocks and inline code. */
function mapProse(source: string, map: (text: string) => string): string {
  const code = /^([ \t]*(?:>[ \t]*)*)(`{3,}|~{3,})[^\n]*\n(?:[\s\S]*?\n)??[ \t>]*\2[`~]*[ \t]*$|(?<!`)(`+)(?!`)[^\n]*?(?<!`)\3(?!`)/gm;
  const blocks: string[] = [];
  // Placeholders keep a construct that contains inline code, such as a link, in one piece.
  const prose = source.replace(code, (block) => `\u0000${blocks.push(block) - 1}\u0000`);
  return map(prose).replace(/\u0000(\d+)\u0000/g, (_, index: string) => blocks[Number(index)]!);
}

/** A plain-text reader cannot see an image, so its alternative text stands in for it. */
const plainImages = (text: string): string => text.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');

/** `:::note[Title]` ... `:::` becomes a bold title followed by the text. */
const plainAsides = (text: string): string =>
  text
    .replace(/^[ \t]*:::(note|tip|caution|danger)(?:\[(.*)\])?.*$/gm, (_, kind: string, title?: string) => {
      const label = kind[0]!.toUpperCase() + kind.slice(1);
      return `**${title ? `${label}: ${title}` : label}**\n`;
    })
    .replace(/^[ \t]*:::[ \t]*$/gm, '');

/** Drops imports and component tags, but keeps their titles, labels, links and content. */
const plainMdx = (text: string): string =>
  text
    .replace(/^import\s[^;]*?from\s+['"][^'"]+['"];?[ \t]*$/gm, '')
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/[ \t]*<\/?([A-Z][\w.]*)((?:\s+[\w:-]+(?:=(?:"[^"]*"|'[^']*'|\{[^}]*\}))?)*)\s*\/?>/g, (_, _name, attributes: string) => {
      const read = (name: string) => new RegExp(`\\s${name}=["']([^"']*)["']`).exec(attributes)?.[1];
      const title = read('title') ?? read('label');
      const href = read('href');
      const description = read('description');
      if (!title) return '';
      if (href) return `- [${title}](${href})${description ? `: ${description}` : ''}`;
      return `**${title}**\n`;
    });
