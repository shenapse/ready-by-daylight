import { Parser, jaModel } from 'budoux';

/** The part of a canvas context that text layout needs. */
export interface TextMeasurer {
  font: string;
  measureText(text: string): { readonly width: number };
}

const FONT_FAMILY =
  'ui-sans-serif, system-ui, -apple-system, "Segoe UI", "Hiragino Sans", "Noto Sans JP", sans-serif';

export function makeFont(weight: number | string, sizePx: number): string {
  return `${weight} ${sizePx}px ${FONT_FAMILY}`;
}

export function truncateText(ctx: TextMeasurer, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  const ellipsis = '…';
  let end = text.length;
  while (end > 1 && ctx.measureText(text.slice(0, end) + ellipsis).width > maxWidth) {
    end -= 1;
  }
  return text.slice(0, Math.max(1, end)).trimEnd() + ellipsis;
}

/** What a line break costs at a position, next to `LINE_COST` and the unused width of each line. */
const BREAK_COST = {
  /** After a colon, as in "Scourge Hook: Pain Resonance". */
  colon: 0,
  /** At a space, or between Japanese phrases. */
  phrase: 0.15,
  /** Between words that belong together, where the script has no spaces, or after a hyphen. */
  word: 0.45,
  /** Between loanwords, as in カッティング|ワイヤー. Dictionaries also cut single ones, as in ディス|トーション. */
  loanword: 0.5,
  /** Before a particle or an ending, which belongs to the word before it. */
  particle: 1,
  /** Inside a word. */
  character: 10,
} as const;
/** For a line that ends with "of" or "&". */
const DANGLING_COST = 0.3;
const LINE_COST = 0.4;
/** How much the unused width counts for a line that ends with a colon: "Hex:" may stand alone. */
const COLON_SLACK = 0.4;

/** Scripts without spaces between words. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}ー々]/u;
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const KATAKANA_END = /[\p{Script=Katakana}ー]{3}$/u;
const KATAKANA_START = /^[\p{Script=Katakana}ー]{3}/u;
const KATAKANA_PAIR = /^[\p{Script=Katakana}ー]{2}$/u;
const NO_LINE_START =
  /^[\p{Pe}\p{Pf}!%,.:;?…、。，．・：；！？™®©ー々ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ]/u;
const NO_LINE_END = /[\p{Ps}\p{Pi}¿¡]$/u;
/** Short words in lower case, and signs such as "&", lead to the word after them. */
const DANGLING_END = /(?:^|\s)(?:\p{Ll}{1,3}|[^\p{L}\p{N}\s:]+)$/u;
const PARTICLE_START = /^[\p{Script=Hiragana}的之]/u;

// Not `loadDefaultJapaneseParser`: it comes with HTML support, which the site's bundle leaves out.
let japaneseParser: Parser | undefined;

/** Where the pieces of a text start, except for the first. */
function pieceStarts(pieces: Iterable<string>): number[] {
  const starts: number[] = [];
  let end = 0;
  for (const piece of pieces) {
    if (end > 0) starts.push(end);
    end += piece.length;
  }
  return starts;
}

function segment(text: string, granularity: 'grapheme' | 'word'): number[] {
  // Older browsers lack it. They still get the breaks at spaces, colons and Japanese phrases.
  if (typeof Intl.Segmenter !== 'function') return granularity === 'word' ? [] : pieceStarts(text);
  return pieceStarts(Array.from(new Intl.Segmenter(undefined, { granularity }).segment(text), (s) => s.segment));
}

/** The cost of each position where a line may start, in order. */
function findBreaks(text: string): Map<number, number> {
  const words = new Set(segment(text, 'word'));
  const phrases = new Set(
    KANA.test(text) ? pieceStarts((japaneseParser ??= new Parser(jaModel)).parse(text)) : [],
  );
  const breaks = new Map<number, number>();
  for (const at of segment(text, 'grapheme')) {
    const before = text.slice(0, at);
    const after = text.slice(at);
    // The spaces at a break stay on the line before it.
    if (/^\s/.test(after) || NO_LINE_START.test(after) || NO_LINE_END.test(before.trimEnd())) continue;
    breaks.set(at, breakCost(before, after, phrases.has(at), words.has(at)));
  }
  return breaks;
}

function breakCost(before: string, after: string, isPhrase: boolean, isWord: boolean): number {
  if (/：$|:\s+$/.test(before)) return BREAK_COST.colon;
  if (/\s$/.test(before)) return BREAK_COST.phrase + (DANGLING_END.test(before.trimEnd()) ? DANGLING_COST : 0);
  if (/・$/.test(before)) return BREAK_COST.phrase;
  const last = Array.from(before.slice(-2)).at(-1)!;
  const first = String.fromCodePoint(after.codePointAt(0)!);
  if (!UNSPACED.test(last) && !UNSPACED.test(first)) {
    return /[\p{L}\p{N}][-‐–/]$/u.test(before) ? BREAK_COST.word : BREAK_COST.character;
  }
  if (isPhrase) return BREAK_COST.phrase;
  if (!isWord) return BREAK_COST.character;
  // Dictionaries cut unknown loanwords into bits, such as ステ|ルス.
  if (KATAKANA_PAIR.test(last + first)) {
    return KATAKANA_END.test(before) && KATAKANA_START.test(after) ? BREAK_COST.loanword : BREAK_COST.character;
  }
  return PARTICLE_START.test(after) ? BREAK_COST.particle : BREAK_COST.word;
}

interface WrappedText {
  lines: string[];
  /** The cost of the worst line break, infinite if the text is cut off. */
  worstBreak: number;
}

function findBestWrap(ctx: TextMeasurer, text: string, maxWidth: number, maxLines: number): WrappedText {
  const trimmed = text.trim().replace(/\s+/g, ' ');
  if (!trimmed) return { lines: [], worstBreak: 0 };
  if (ctx.measureText(trimmed).width <= maxWidth) return { lines: [trimmed], worstBreak: 0 };
  if (maxLines <= 1) return { lines: [truncateText(ctx, trimmed, maxWidth)], worstBreak: Infinity };

  const breaks = findBreaks(trimmed);
  const ends = [...breaks.keys(), trimmed.length];

  interface Wrap extends WrappedText {
    cost: number;
  }
  /** The best ways to fill the lines so far, by where the next line starts. */
  let wraps = new Map<number, Wrap>([[0, { cost: 0, lines: [], worstBreak: 0 }]]);
  let best: Wrap | undefined;
  let beforeLastLine = wraps;
  for (let count = 1; count <= maxLines; count += 1) {
    const next = new Map<number, Wrap>();
    for (const [start, wrap] of wraps) {
      for (const end of ends) {
        if (end <= start) continue;
        const line = trimmed.slice(start, end).trimEnd();
        const { width } = ctx.measureText(line);
        if (width > maxWidth) break;
        const breakAt = breaks.get(end) ?? 0;
        const slack = (1 - width / maxWidth) ** 2 * (/[:：]$/.test(line) ? COLON_SLACK : 1);
        const cost = wrap.cost + LINE_COST + breakAt + slack;
        const candidate: Wrap = {
          cost,
          lines: [...wrap.lines, line],
          worstBreak: Math.max(wrap.worstBreak, breakAt),
        };
        if (end === trimmed.length) {
          if (!best || cost < best.cost) best = candidate;
        } else if (cost < (next.get(end)?.cost ?? Infinity)) {
          next.set(end, candidate);
        }
      }
    }
    beforeLastLine = wraps;
    wraps = next;
  }
  if (best) return best;

  // Too long: the last line is cut off. Of the ways to get there, prefer those that show more.
  let rest = { start: 0, score: Infinity, lines: [] as string[] };
  for (const [start, wrap] of beforeLastLine) {
    const hidden = ctx.measureText(trimmed.slice(start)).width / maxWidth;
    const score = wrap.cost + hidden * 2;
    if (score < rest.score) rest = { start, score, lines: wrap.lines };
  }
  return { lines: [...rest.lines, truncateText(ctx, trimmed.slice(rest.start), maxWidth)], worstBreak: Infinity };
}

/**
 * Wraps text across up to `maxLines` lines of similar width. Lines end between words or phrases,
 * also in scripts without spaces, and words are split only if there is no other way.
 */
export function wrapText(ctx: TextMeasurer, text: string, maxWidth: number, maxLines: number): string[] {
  return findBestWrap(ctx, text, maxWidth, maxLines).lines;
}

/** The smallest that `fitText` makes a text to keep words whole, relative to the size asked for. */
const MIN_FIT_SCALE = 0.7;
/** The same where a break between loanwords would do, but might be wrong. */
const MIN_LOANWORD_FIT_SCALE = 0.85;

/**
 * Wraps text like `wrapText`, in a smaller font if that avoids splitting words or cutting the text
 * off. If no smaller size helps, the text keeps its size.
 */
export function fitText(
  ctx: TextMeasurer,
  text: string,
  options: { weight: number | string; fontSize: number; maxWidth: number; maxLines: number },
): { lines: string[]; fontSize: number } {
  const wrapAt = (fontSize: number): WrappedText => {
    ctx.font = makeFont(options.weight, fontSize);
    return findBestWrap(ctx, text, options.maxWidth, options.maxLines);
  };
  let best = { ...wrapAt(options.fontSize), fontSize: options.fontSize };
  const minScale = best.worstBreak === BREAK_COST.loanword ? MIN_LOANWORD_FIT_SCALE : MIN_FIT_SCALE;
  for (
    let fontSize = options.fontSize - 1;
    best.worstBreak >= BREAK_COST.loanword && fontSize >= options.fontSize * minScale;
    fontSize -= 1
  ) {
    const smaller = wrapAt(fontSize);
    if (smaller.worstBreak < best.worstBreak) best = { ...smaller, fontSize };
  }
  return { lines: best.lines, fontSize: best.fontSize };
}

/** Approximates text widths where no canvas is available. */
export function createTextEstimator(): TextMeasurer {
  return {
    font: '',
    measureText(text) {
      const fontSize = Number(/([\d.]+)px/.exec(this.font)?.[1] ?? 12);
      let em = 0;
      for (const char of text) em += /[^\x00-\x7f]/.test(char) ? 1 : 0.58;
      return { width: em * fontSize };
    },
  };
}
