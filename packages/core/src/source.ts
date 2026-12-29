import {
  type Document,
  isAlias,
  isMap,
  isNode,
  isScalar,
  isSeq,
  LineCounter,
  type Node,
  type Pair,
  parseDocument,
  type YAMLMap,
} from 'yaml';
import type { ValidationDiagnostic } from './types.js';

export type YamlPath = readonly (string | number)[];

/** The comment beside a node, as one line. */
export function commentOf(node: Node | null | undefined): string | undefined {
  const comment = node?.comment
    ?.split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join(' ');
  return comment || undefined;
}

const keyOf = (key: unknown): unknown => (isScalar(key) ? key.value : key);

export interface SyntaxDiagnosticsResult {
  diagnostics: ValidationDiagnostic[];
  omittedErrors: number;
  omittedWarnings: number;
  hasErrors: boolean;
}

/** A parsed YAML document that can map data paths back to source positions and comments. */
export class YamlSource {
  readonly doc: Document.Parsed;
  readonly #lines = new LineCounter();
  readonly #mapIndex = new WeakMap<YAMLMap, Map<string, Pair>>();

  constructor(
    readonly file: string,
    text: string,
    /** Lines preceding the YAML inside the file (used for Markdown frontmatter). */
    private readonly lineOffset = 0,
  ) {
    // Disable yaml's O(n^2) uniqueKeys scan; collectSyntaxDiagnostics checks duplicates in O(n).
    this.doc = parseDocument(text, {
      lineCounter: this.#lines,
      prettyErrors: false,
      uniqueKeys: false,
    });
  }

  /** Line and column of a character offset. */
  positionAt(offset: number): { line: number; column: number } {
    return this.#position(offset);
  }

  syntaxDiagnostics(): ValidationDiagnostic[] {
    return this.collectSyntaxDiagnostics().diagnostics;
  }

  collectSyntaxDiagnostics({
    maxErrors = Infinity,
    maxWarnings = Infinity,
  }: { maxErrors?: number; maxWarnings?: number } = {}): SyntaxDiagnosticsResult {
    const diagnostics: ValidationDiagnostic[] = [];
    let errorsEmitted = 0;
    let omittedErrors = 0;
    let warningsEmitted = 0;
    let omittedWarnings = 0;

    const pushError = (offset: number, message: string): void => {
      if (errorsEmitted < maxErrors) {
        diagnostics.push({
          severity: 'error',
          code: 'yaml_syntax_error',
          file: this.file,
          ...this.#position(offset),
          message,
        });
        errorsEmitted += 1;
      } else {
        omittedErrors += 1;
      }
    };

    for (const issue of this.doc.errors) {
      // Most often a perk name such as `slug: Hex: Ruin`.
      const hint = issue.code === 'BLOCK_AS_IMPLICIT_KEY' ? ' Put a name that contains ": " in quotes.' : '';
      pushError(issue.pos[0], `Invalid YAML: ${issue.message}${hint}`);
    }

    // Iterative walk avoids call-stack overflows on deeply nested documents.
    const stack: Node[] = [];
    if (isNode(this.doc.contents) && (isMap(this.doc.contents) || isSeq(this.doc.contents))) {
      stack.push(this.doc.contents);
    }
    while (stack.length > 0) {
      const node = stack.pop()!;
      if (isMap(node)) {
        const seenScalars = new Set<unknown>();
        const seenNodes = new Set<Node>();
        for (const pair of node.items) {
          const { key, value } = pair;
          if (isScalar(key)) {
            if (seenScalars.has(key.value)) {
              pushError(key.range?.[0] ?? 0, 'Invalid YAML: Map keys must be unique');
            } else {
              seenScalars.add(key.value);
            }
          } else if (isNode(key)) {
            if (seenNodes.has(key)) {
              pushError(key.range?.[0] ?? 0, 'Invalid YAML: Map keys must be unique');
            } else {
              seenNodes.add(key);
            }
          }
          if (isNode(value) && (isMap(value) || isSeq(value))) stack.push(value);
          if (isNode(key) && (isMap(key) || isSeq(key))) stack.push(key);
        }
      } else if (isSeq(node)) {
        for (const item of node.items) {
          if (isNode(item) && (isMap(item) || isSeq(item))) stack.push(item);
        }
      }
    }

    for (const issue of this.doc.warnings) {
      if (warningsEmitted < maxWarnings) {
        diagnostics.push({
          severity: 'warning',
          code: 'yaml_syntax_error',
          file: this.file,
          ...this.#position(issue.pos[0]),
          message: `Invalid YAML: ${issue.message}`,
        });
        warningsEmitted += 1;
      } else {
        omittedWarnings += 1;
      }
    }

    return {
      diagnostics,
      omittedErrors,
      omittedWarnings,
      hasErrors: errorsEmitted > 0 || omittedErrors > 0,
    };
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
    return commentOf(raw);
  }

  /** The text of the value at `path` as the file has it, before perk names were replaced by slugs. */
  writtenAt(path: YamlPath): string | undefined {
    const node = this.#nodeAt(path);
    return isScalar(node) ? (node.source ?? String(node.value)) : undefined;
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

  #mapLookup(node: YAMLMap, key: string): Pair | undefined {
    let index = this.#mapIndex.get(node);
    if (!index) {
      index = new Map<string, Pair>();
      for (const item of node.items) {
        const name = String(keyOf(item.key));
        if (!index.has(name)) index.set(name, item);
      }
      this.#mapIndex.set(node, index);
    }
    return index.get(key);
  }

  #child(
    node: Node | null,
    segment: string | number,
  ): { key?: Node; value: Node | null } | undefined {
    if (isMap(node)) {
      const pair = this.#mapLookup(node, String(segment));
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
