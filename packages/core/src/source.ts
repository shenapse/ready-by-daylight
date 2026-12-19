import {
  type Document,
  isAlias,
  isMap,
  isNode,
  isScalar,
  isSeq,
  LineCounter,
  type Node,
  parseDocument,
} from 'yaml';
import type { ValidationDiagnostic } from './types.js';

export type YamlPath = readonly (string | number)[];

const keyOf = (key: unknown): unknown => (isScalar(key) ? key.value : key);

/** A parsed YAML document that can map data paths back to source positions and comments. */
export class YamlSource {
  readonly doc: Document.Parsed;
  readonly #lines = new LineCounter();

  constructor(
    readonly file: string,
    text: string,
    /** Lines preceding the YAML inside the file (used for Markdown frontmatter). */
    private readonly lineOffset = 0,
  ) {
    this.doc = parseDocument(text, { lineCounter: this.#lines, prettyErrors: false });
  }

  syntaxDiagnostics(): ValidationDiagnostic[] {
    return [
      ...this.doc.errors.map((issue) => ({ issue, severity: 'error' as const })),
      ...this.doc.warnings.map((issue) => ({ issue, severity: 'warning' as const })),
    ].map(({ issue, severity }) => ({
      severity,
      code: 'yaml_syntax_error',
      file: this.file,
      ...this.#position(issue.pos[0]),
      message: `Invalid YAML: ${issue.message}`,
    }));
  }

  /** Position of the value at `path`, or of its closest existing ancestor. */
  locate(path: YamlPath): { line: number; column: number } {
    let node = this.#resolve(this.doc.contents);
    let offset = node?.range?.[0] ?? 0;
    for (const segment of path) {
      const child = this.#child(node, segment);
      if (!child) break;
      offset = child.value?.range?.[0] ?? child.key?.range?.[0] ?? offset;
      node = this.#resolve(child.value);
    }
    return this.#position(offset);
  }

  /** Position of the key `key` inside the map at `path`. */
  locateKey(path: YamlPath, key: string): { line: number; column: number } {
    const offset = this.#child(this.#nodeAt(path), key)?.key?.range?.[0];
    return offset === undefined ? this.locate(path) : this.#position(offset);
  }

  /** The comment written on the same line as the value at `path`. */
  commentAt(path: YamlPath): string | undefined {
    let node = this.#resolve(this.doc.contents);
    let raw: Node | null | undefined = node;
    for (const segment of path) {
      raw = this.#child(node, segment)?.value;
      node = this.#resolve(raw);
    }
    const comment = raw?.comment
      ?.split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .join(' ');
    return comment || undefined;
  }

  #nodeAt(path: YamlPath): Node | null {
    let node = this.#resolve(this.doc.contents);
    for (const segment of path) node = this.#resolve(this.#child(node, segment)?.value);
    return node;
  }

  #resolve(node: Node | null | undefined): Node | null {
    if (!node) return null;
    return isAlias(node) ? (node.resolve(this.doc) ?? null) : node;
  }

  #child(
    node: Node | null,
    segment: string | number,
  ): { key?: Node; value: Node | null } | undefined {
    if (isMap(node)) {
      const pair = node.items.find((item) => String(keyOf(item.key)) === String(segment));
      if (!pair) return undefined;
      return {
        key: isNode(pair.key) ? pair.key : undefined,
        value: isNode(pair.value) ? pair.value : null,
      };
    }
    if (isSeq(node)) {
      const item = node.items[Number(segment)];
      return isNode(item) ? { value: item } : undefined;
    }
    return undefined;
  }

  #position(offset: number): { line: number; column: number } {
    const { line, col } = this.#lines.linePos(offset);
    return { line: Math.max(line, 1) + this.lineOffset, column: Math.max(col, 1) };
  }
}
