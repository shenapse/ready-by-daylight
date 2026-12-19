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

/**
 * Wraps text across up to `maxLines` lines, supporting both space-delimited Latin
 * text and non-space-delimited CJK/Japanese strings.
 */
export function wrapText(
  ctx: TextMeasurer,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (ctx.measureText(trimmed).width <= maxWidth) return [trimmed];

  const hasSpaces = /\s/.test(trimmed);
  const tokens = hasSpaces ? trimmed.split(/\s+/) : Array.from(trimmed);
  const joiner = hasSpaces ? ' ' : '';

  const lines: string[] = [];
  let current = '';

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    const candidate = current ? `${current}${joiner}${token}` : token;

    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
      continue;
    }

    if (current) {
      lines.push(current);
      if (lines.length === maxLines - 1) {
        const rest = tokens.slice(i).join(joiner);
        lines.push(truncateText(ctx, rest, maxWidth));
        return lines;
      }
      current = token;
      // Handle a single token wider than maxWidth
      if (ctx.measureText(current).width > maxWidth) {
        if (lines.length === maxLines - 1) {
          lines.push(truncateText(ctx, current, maxWidth));
          return lines;
        }
        // Split long word by characters
        const chars = Array.from(current);
        let chunk = '';
        let charIdx = 0;
        while (charIdx < chars.length && ctx.measureText(chunk + chars[charIdx]!).width <= maxWidth) {
          chunk += chars[charIdx]!;
          charIdx += 1;
        }
        lines.push(chunk || chars[0]!);
        const remainder = chars.slice(Math.max(1, charIdx)).join('') + (i + 1 < tokens.length ? joiner + tokens.slice(i + 1).join(joiner) : '');
        if (lines.length === maxLines - 1) {
          lines.push(truncateText(ctx, remainder, maxWidth));
          return lines;
        }
        current = remainder;
        break;
      }
    } else {
      // First token itself exceeds maxWidth
      if (maxLines <= 1) {
        return [truncateText(ctx, trimmed, maxWidth)];
      }
      const chars = Array.from(trimmed);
      let chunk = '';
      let charIdx = 0;
      while (charIdx < chars.length && ctx.measureText(chunk + chars[charIdx]!).width <= maxWidth) {
        chunk += chars[charIdx]!;
        charIdx += 1;
      }
      lines.push(chunk || chars[0]!);
      const rest = chars.slice(Math.max(1, charIdx)).join('');
      lines.push(truncateText(ctx, rest, maxWidth));
      return lines;
    }
  }

  if (current) {
    lines.push(truncateText(ctx, current, maxWidth));
  }

  return lines.slice(0, maxLines);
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
