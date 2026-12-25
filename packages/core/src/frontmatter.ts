export interface FrontmatterFile {
  /** The line that opens the frontmatter, with its line break. */
  open: string;
  yaml: string;
  /** The line that closes it, with its line break if it has one. */
  close: string;
  body: string;
}

/** Splits a Markdown file into its YAML frontmatter and its body, or `undefined` when it has none. */
export function splitFrontmatter(text: string): FrontmatterFile | undefined {
  const match = /^(\uFEFF?---[ \t]*\r?\n)([\s\S]*?)(?<=\n)(---[ \t]*(?:\r?\n|$))/.exec(text);
  if (!match) return undefined;
  return { open: match[1]!, yaml: match[2]!, close: match[3]!, body: text.slice(match[0].length) };
}
