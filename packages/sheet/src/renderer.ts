import type { ItemType, Rarity } from '@rbd/catalog';
import {
  type BuildSheetLayout,
  type BuildSheetLayoutOptions,
  type LoadoutRowLayout,
  type Rect,
  type SlotVisualLayout,
  computeBuildSheetLayout,
} from './layout.js';
import type { BuildSheetMetadataPayload } from './png-codec.js';

export interface CanvasGradientLike {
  addColorStop(offset: number, color: string): void;
}

export type CanvasStyleLike = string | CanvasGradientLike | object;

/**
 * Runtime-isomorphic image source type compatible with browser `HTMLImageElement`,
 * `ImageBitmap`, `HTMLCanvasElement`, and `OffscreenCanvas`.
 */
export type CanvasImageSourceLike =
  | HTMLImageElement
  | ImageBitmap
  | HTMLCanvasElement
  | OffscreenCanvas;

/**
 * Minimal structural subset of HTML5 `CanvasRenderingContext2D` / `OffscreenCanvasRenderingContext2D`.
 * Works with real browser canvases and lightweight recording mocks in Node tests.
 */
export interface Canvas2DContextLike {
  fillStyle: CanvasStyleLike;
  strokeStyle: CanvasStyleLike;
  lineWidth: number;
  globalAlpha: number;
  font: string;
  textAlign: CanvasTextAlign | string;
  textBaseline: CanvasTextBaseline | string;
  lineJoin?: CanvasLineJoin | string;
  lineCap?: CanvasLineCap | string;
  shadowColor?: string;
  shadowBlur?: number;
  shadowOffsetX?: number;
  shadowOffsetY?: number;

  save(): void;
  restore(): void;
  scale(x: number, y: number): void;
  translate(x: number, y: number): void;
  rotate(angle: number): void;

  beginPath(): void;
  closePath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  arc(
    x: number,
    y: number,
    radius: number,
    startAngle: number,
    endAngle: number,
    counterclockwise?: boolean,
  ): void;
  quadraticCurveTo?(cpx: number, cpy: number, x: number, y: number): void;
  clip?(): void;
  fill(): void;
  stroke(): void;

  fillRect(x: number, y: number, w: number, h: number): void;
  strokeRect(x: number, y: number, w: number, h: number): void;
  clearRect?(x: number, y: number, w: number, h: number): void;

  fillText(text: string, x: number, y: number, maxWidth?: number): void;
  measureText(text: string): { readonly width: number };

  createLinearGradient?(x0: number, y0: number, x1: number, y1: number): CanvasGradientLike;
  setLineDash?(segments: number[]): void;
  drawImage?(
    image: CanvasImageSourceLike,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
  ): void;
}

export interface RenderBuildSheetContextOptions extends BuildSheetLayoutOptions {
  /** Preloaded raster/vector images keyed by entity `slug` or `iconKey`. */
  icons?: Record<string, CanvasImageSourceLike>;
  /** Whether to apply `ctx.scale(pixelRatio, pixelRatio)`. Defaults to `true`. */
  applyPixelRatioScale?: boolean;
}

const FONT_FAMILY =
  'ui-sans-serif, system-ui, -apple-system, "Segoe UI", "Hiragino Sans", "Noto Sans JP", sans-serif';

interface RarityPalette {
  primary: string;
  accent: string;
  dark: string;
  text: string;
}

const RARITY_PALETTES: Record<Rarity, RarityPalette> = {
  common: { primary: '#785233', accent: '#b8865b', dark: '#24170d', text: '#f5e6d8' },
  uncommon: { primary: '#ca8a04', accent: '#facc15', dark: '#271b05', text: '#fef9c3' },
  rare: { primary: '#16a34a', accent: '#4ade80', dark: '#0a2314', text: '#dcfce7' },
  very_rare: { primary: '#9333ea', accent: '#c084fc', dark: '#1e0b33', text: '#f3e8ff' },
  ultra_rare: { primary: '#e11d48', accent: '#fb7185', dark: '#300a16', text: '#ffe4e6' },
  event: { primary: '#f59e0b', accent: '#fcd34d', dark: '#2b1b05', text: '#fef3c7' },
};

function makeFont(weight: number | string, sizePx: number): string {
  return `${weight} ${sizePx}px ${FONT_FAMILY}`;
}

function hashSlug(slug: string): number {
  let hash = 2166136261;
  for (let i = 0; i < slug.length; i += 1) {
    hash ^= slug.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function makeVerticalGradient(
  ctx: Canvas2DContextLike,
  x: number,
  y0: number,
  y1: number,
  topColor: string,
  bottomColor: string,
): CanvasStyleLike {
  if (!ctx.createLinearGradient) return topColor;
  const grad = ctx.createLinearGradient(x, y0, x, y1);
  grad.addColorStop(0, topColor);
  grad.addColorStop(1, bottomColor);
  return grad;
}

function makeDiagonalGradient(
  ctx: Canvas2DContextLike,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  startColor: string,
  endColor: string,
): CanvasStyleLike {
  if (!ctx.createLinearGradient) return startColor;
  const grad = ctx.createLinearGradient(x0, y0, x1, y1);
  grad.addColorStop(0, startColor);
  grad.addColorStop(1, endColor);
  return grad;
}

function traceRoundedRect(
  ctx: Canvas2DContextLike,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  if (ctx.quadraticCurveTo) {
    ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  } else {
    ctx.lineTo(x + width, y + r);
  }
  ctx.lineTo(x + width, y + height - r);
  if (ctx.quadraticCurveTo) {
    ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  } else {
    ctx.lineTo(x + width - r, y + height);
  }
  ctx.lineTo(x + r, y + height);
  if (ctx.quadraticCurveTo) {
    ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  } else {
    ctx.lineTo(x, y + height - r);
  }
  ctx.lineTo(x, y + r);
  if (ctx.quadraticCurveTo) {
    ctx.quadraticCurveTo(x, y, x + r, y);
  } else {
    ctx.lineTo(x + r, y);
  }
  ctx.closePath();
}

function traceBevelSquare(
  ctx: Canvas2DContextLike,
  cx: number,
  cy: number,
  size: number,
  chamferRatio = 0.16,
): void {
  const half = size / 2;
  const c = size * chamferRatio;
  ctx.beginPath();
  ctx.moveTo(cx - half + c, cy - half);
  ctx.lineTo(cx + half - c, cy - half);
  ctx.lineTo(cx + half, cy - half + c);
  ctx.lineTo(cx + half, cy + half - c);
  ctx.lineTo(cx + half - c, cy + half);
  ctx.lineTo(cx - half + c, cy + half);
  ctx.lineTo(cx - half, cy + half - c);
  ctx.lineTo(cx - half, cy - half + c);
  ctx.closePath();
}

function traceHexagon(ctx: Canvas2DContextLike, cx: number, cy: number, radius: number): void {
  ctx.beginPath();
  for (let i = 0; i < 6; i += 1) {
    const angle = (Math.PI / 3) * i - Math.PI / 2;
    const x = cx + radius * Math.cos(angle);
    const y = cy + radius * Math.sin(angle);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

function traceShield(ctx: Canvas2DContextLike, cx: number, cy: number, size: number): void {
  const half = size / 2;
  const topY = cy - half;
  const shoulderY = cy - half * 0.72;
  const midY = cy + half * 0.14;
  const botY = cy + half;
  const sideX = half * 0.86;

  ctx.beginPath();
  ctx.moveTo(cx, topY);
  ctx.lineTo(cx + sideX, shoulderY);
  ctx.lineTo(cx + sideX, midY);
  if (ctx.quadraticCurveTo) {
    ctx.quadraticCurveTo(cx + sideX * 0.85, cy + half * 0.74, cx, botY);
    ctx.quadraticCurveTo(cx - sideX * 0.85, cy + half * 0.74, cx - sideX, midY);
  } else {
    ctx.lineTo(cx, botY);
    ctx.lineTo(cx - sideX, midY);
  }
  ctx.lineTo(cx - sideX, shoulderY);
  ctx.closePath();
}

function truncateText(ctx: Canvas2DContextLike, text: string, maxWidth: number): string {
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
function wrapText(
  ctx: Canvas2DContextLike,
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

// ---------------------------------------------------------------------------
// Background & Frame
// ---------------------------------------------------------------------------

function drawBackground(ctx: Canvas2DContextLike, layout: BuildSheetLayout): void {
  const { width, height } = layout;

  // Obsidian gradient base
  ctx.fillStyle = makeVerticalGradient(ctx, 0, 0, height, '#070a12', '#0d1322');
  ctx.fillRect(0, 0, width, height);

  // Subtle tactical grid
  ctx.save();
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.045)';
  ctx.lineWidth = 1;
  const gridStep = 40;
  for (let x = gridStep; x < width; x += gridStep) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
  }
  for (let y = gridStep; y < height; y += gridStep) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }
  ctx.restore();

  // Top accent bar colored by compliance
  ctx.save();
  ctx.fillStyle = makeDiagonalGradient(ctx, 0, 0, width, 0, layout.accentColor, '#1e293b');
  ctx.fillRect(0, 0, width, 5);
  ctx.restore();

  // Outer tactical hairline frame
  ctx.save();
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
  ctx.lineWidth = 1;
  ctx.strokeRect(12, 12, width - 24, height - 24);
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Header
// ---------------------------------------------------------------------------

function drawChip(
  ctx: Canvas2DContextLike,
  x: number,
  y: number,
  label: string,
  colors: { color: string; bgColor: string; borderColor: string },
  fontSize = 12,
): number {
  ctx.save();
  ctx.font = makeFont(700, fontSize);
  const textWidth = ctx.measureText(label).width;
  const padX = 12;
  const height = 26;
  const width = Math.ceil(textWidth + padX * 2);

  traceRoundedRect(ctx, x, y, width, height, 6);
  ctx.fillStyle = colors.bgColor;
  ctx.fill();
  ctx.strokeStyle = colors.borderColor;
  ctx.lineWidth = 1.25;
  ctx.stroke();

  ctx.fillStyle = colors.color;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, x + padX, y + height / 2 + 0.5);
  ctx.restore();
  return width;
}

function drawHeader(ctx: Canvas2DContextLike, layout: BuildSheetLayout): void {
  const { header } = layout;
  const { bounds } = header;
  const leftMaxWidth = header.compliancePill.bounds.x - bounds.x - 24;

  // Eyebrow
  ctx.save();
  ctx.font = makeFont(700, 11);
  ctx.fillStyle = '#94a3b8';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(header.eyebrow, bounds.x, bounds.y + 4);

  // Main Build Title
  ctx.font = makeFont(800, 28);
  ctx.fillStyle = '#f8fafc';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  const renderedTitle = truncateText(ctx, header.title, leftMaxWidth);
  ctx.fillText(renderedTitle, bounds.x, bounds.y + 24);
  ctx.restore();

  // Chips row: Mode chip + Balancing Context chip + optional VS Killer chip
  let chipX = bounds.x;
  const chipY = bounds.y + 66;
  const modeW = drawChip(ctx, chipX, chipY, header.modeChip.label, header.modeChip);
  chipX += modeW + 10;

  const balancingColors = header.balancingChip.isUnrestricted
    ? {
        color: '#cbd5e1',
        bgColor: 'rgba(100, 116, 139, 0.16)',
        borderColor: 'rgba(148, 163, 184, 0.35)',
      }
    : {
        color: '#e2e8f0',
        bgColor: 'rgba(99, 102, 241, 0.16)',
        borderColor: 'rgba(129, 140, 248, 0.45)',
      };
  ctx.font = makeFont(700, 12);
  // Keep room for the opponent, which a long ruleset name would otherwise push out.
  const againstKillerWidth = header.againstKillerChip
    ? ctx.measureText(header.againstKillerChip.label).width + 34
    : 0;
  const balMaxLabel = truncateText(
    ctx,
    header.balancingChip.label,
    Math.max(160, leftMaxWidth - (chipX - bounds.x) - 36 - againstKillerWidth),
  );
  const balW = drawChip(ctx, chipX, chipY, balMaxLabel, balancingColors);
  chipX += balW + 10;

  if (header.againstKillerChip) {
    drawChip(ctx, chipX, chipY, header.againstKillerChip.label, {
      color: '#fecaca',
      bgColor: 'rgba(239, 68, 68, 0.12)',
      borderColor: 'rgba(239, 68, 68, 0.38)',
    });
  }

  // Compliance Status Pill (top-right)
  const pill = header.compliancePill;
  ctx.save();
  traceRoundedRect(ctx, pill.bounds.x, pill.bounds.y, pill.bounds.width, pill.bounds.height, 22);
  ctx.fillStyle = pill.bgColor;
  ctx.fill();
  ctx.strokeStyle = pill.borderColor;
  ctx.lineWidth = 2;
  ctx.stroke();

  // Status dot inside pill
  const dotX = pill.bounds.x + 22;
  const dotY = pill.bounds.y + pill.bounds.height / 2;
  ctx.beginPath();
  ctx.arc(dotX, dotY, 5.5, 0, Math.PI * 2);
  ctx.fillStyle = pill.color;
  ctx.fill();

  // Status text
  ctx.font = makeFont(800, 15);
  ctx.fillStyle = pill.color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(
    pill.label,
    pill.bounds.x + pill.bounds.width / 2 + 8,
    pill.bounds.y + pill.bounds.height / 2 + 0.5,
    pill.bounds.width - 42,
  );

  // Subtle right metadata under pill
  ctx.font = makeFont(600, 11);
  ctx.fillStyle = '#64748b';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'top';
  ctx.fillText(header.metaRight, pill.bounds.x + pill.bounds.width, pill.bounds.y + pill.bounds.height + 10);
  ctx.restore();

  // Header divider line
  ctx.save();
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(bounds.x, bounds.y + bounds.height);
  ctx.lineTo(bounds.x + bounds.width, bounds.y + bounds.height);
  ctx.stroke();
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Slots (Diamond Perks, Bevelled Items/Add-ons, Hex Offerings, Portrait Shields)
// ---------------------------------------------------------------------------

function lookupSlotIcon(
  slot: SlotVisualLayout,
  icons?: Record<string, CanvasImageSourceLike>,
): CanvasImageSourceLike | undefined {
  if (!icons) return undefined;
  if (slot.slug && icons[slot.slug]) return icons[slot.slug];
  if (slot.iconKey && icons[slot.iconKey]) return icons[slot.iconKey];
  return undefined;
}

function drawViolationBadge(ctx: Canvas2DContextLike, x: number, y: number, radius = 10): void {
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fillStyle = '#dc2626';
  ctx.fill();
  ctx.strokeStyle = '#fecaca';
  ctx.lineWidth = 1.75;
  ctx.stroke();

  ctx.font = makeFont(900, Math.round(radius * 1.35));
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('!', x, y + 0.5);
  ctx.restore();
}

function drawPerkMotif(
  ctx: Canvas2DContextLike,
  cx: number,
  cy: number,
  size: number,
  accent: string,
  slug: string,
): void {
  const variant = hashSlug(slug) % 4;
  const r = size * 0.28;
  ctx.save();
  ctx.strokeStyle = accent;
  ctx.globalAlpha = 0.22;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  if (variant === 0) {
    ctx.moveTo(cx, cy - r);
    ctx.lineTo(cx + r, cy);
    ctx.lineTo(cx, cy + r);
    ctx.lineTo(cx - r, cy);
    ctx.closePath();
  } else if (variant === 1) {
    ctx.arc(cx, cy, r * 0.85, 0, Math.PI * 2);
  } else if (variant === 2) {
    ctx.moveTo(cx - r * 0.7, cy - r * 0.7);
    ctx.lineTo(cx + r * 0.7, cy + r * 0.7);
    ctx.moveTo(cx + r * 0.7, cy - r * 0.7);
    ctx.lineTo(cx - r * 0.7, cy + r * 0.7);
  } else {
    ctx.moveTo(cx, cy - r * 0.85);
    ctx.lineTo(cx + r * 0.85, cy + r * 0.7);
    ctx.lineTo(cx - r * 0.85, cy + r * 0.7);
    ctx.closePath();
  }
  ctx.stroke();
  ctx.restore();
}

function drawItemSilhouette(
  ctx: Canvas2DContextLike,
  cx: number,
  cy: number,
  size: number,
  itemType: ItemType | undefined,
  accent: string,
): void {
  const r = size * 0.24;
  ctx.save();
  ctx.strokeStyle = accent;
  ctx.fillStyle = accent;
  ctx.globalAlpha = 0.2;
  ctx.lineWidth = 2;

  if (itemType === 'med_kit') {
    const barW = r * 0.55;
    const barL = r * 1.55;
    ctx.fillRect(cx - barW / 2, cy - barL / 2, barW, barL);
    ctx.fillRect(cx - barL / 2, cy - barW / 2, barL, barW);
  } else if (itemType === 'toolbox') {
    ctx.strokeRect(cx - r * 0.9, cy - r * 0.5, r * 1.8, r * 1.1);
    ctx.strokeRect(cx - r * 0.45, cy - r * 0.85, r * 0.9, r * 0.35);
  } else if (itemType === 'flashlight') {
    ctx.beginPath();
    ctx.moveTo(cx - r * 0.9, cy - r * 0.35);
    ctx.lineTo(cx + r * 0.35, cy - r * 0.35);
    ctx.lineTo(cx + r * 0.9, cy - r * 0.75);
    ctx.lineTo(cx + r * 0.9, cy + r * 0.75);
    ctx.lineTo(cx + r * 0.35, cy + r * 0.35);
    ctx.lineTo(cx - r * 0.9, cy + r * 0.35);
    ctx.closePath();
    ctx.stroke();
  } else if (itemType === 'key') {
    ctx.beginPath();
    ctx.arc(cx - r * 0.45, cy, r * 0.4, 0, Math.PI * 2);
    ctx.moveTo(cx - r * 0.05, cy);
    ctx.lineTo(cx + r * 0.9, cy);
    ctx.lineTo(cx + r * 0.9, cy + r * 0.35);
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.75, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

function drawDiamondPerkSlot(
  ctx: Canvas2DContextLike,
  slot: SlotVisualLayout,
  icon?: CanvasImageSourceLike,
): void {
  const { centerX: cx, centerY: cy, size, isEmpty, role, hasViolation } = slot;
  const half = size / 2;

  const isKiller = role === 'killer';
  const fillTop = isEmpty ? '#0b1120' : isKiller ? '#2d121a' : '#12261e';
  const fillBot = isEmpty ? '#090d16' : '#0f0c18';
  const borderColor = hasViolation
    ? '#ef4444'
    : isEmpty
      ? '#334155'
      : isKiller
        ? '#dc2626'
        : '#16a34a';
  const accentColor = hasViolation ? '#fca5a5' : isKiller ? '#f87171' : '#4ade80';

  // Rotated 45° DbD diamond frame
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(Math.PI / 4);

  traceRoundedRect(ctx, -half, -half, size, size, 5);
  ctx.fillStyle = makeDiagonalGradient(ctx, -half, -half, half, half, fillTop, fillBot);
  ctx.fill();

  if (isEmpty && !hasViolation && ctx.setLineDash) {
    ctx.setLineDash([4, 4]);
  }
  ctx.strokeStyle = borderColor;
  ctx.lineWidth = hasViolation ? 3 : 2.25;
  ctx.stroke();

  if (!isEmpty) {
    if (ctx.setLineDash) ctx.setLineDash([]);
    traceRoundedRect(ctx, -half + 4, -half + 4, size - 8, size - 8, 3);
    ctx.strokeStyle = accentColor;
    ctx.globalAlpha = 0.42;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  // Optional preloaded image clipped inside diamond
  if (icon && ctx.drawImage && !isEmpty) {
    ctx.save();
    traceRoundedRect(ctx, -half + 3, -half + 3, size - 6, size - 6, 3);
    if (ctx.clip) ctx.clip();
    ctx.rotate(-Math.PI / 4);
    const drawDim = size * 1.15;
    ctx.drawImage(icon, -drawDim / 2, -drawDim / 2, drawDim, drawDim);
    ctx.restore();
  }
  ctx.restore();

  // Vector motif & crisp monogram when no external raster icon is drawn
  if (!isEmpty && !(icon && ctx.drawImage)) {
    drawPerkMotif(ctx, cx, cy, size, accentColor, slot.slug ?? slot.displayName);

    const monoSize = slot.monogram.length >= 3 ? Math.round(size * 0.24) : Math.round(size * 0.29);
    ctx.save();
    ctx.font = makeFont(800, Math.max(11, monoSize));
    ctx.fillStyle = '#f8fafc';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(slot.monogram, cx, cy + 1);
    ctx.restore();
  } else if (isEmpty) {
    ctx.save();
    ctx.font = makeFont(700, 14);
    ctx.fillStyle = '#475569';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('—', cx, cy + 1);
    ctx.restore();
  }

  if (hasViolation) {
    const diagHalf = (size * Math.SQRT2) / 2;
    drawViolationBadge(ctx, cx + diagHalf * 0.56, cy - diagHalf * 0.56, size >= 56 ? 10 : 8.5);
  }
}

function drawBevelSquareSlot(
  ctx: Canvas2DContextLike,
  slot: SlotVisualLayout,
  icon?: CanvasImageSourceLike,
): void {
  const { centerX: cx, centerY: cy, size, isEmpty, hasViolation } = slot;
  const palette = RARITY_PALETTES[slot.rarity ?? 'common'];

  ctx.save();
  traceBevelSquare(ctx, cx, cy, size);
  ctx.fillStyle = isEmpty
    ? '#0b1120'
    : makeVerticalGradient(ctx, cx, cy - size / 2, cy + size / 2, palette.primary, palette.dark);
  ctx.fill();

  if (isEmpty && !hasViolation && ctx.setLineDash) {
    ctx.setLineDash([4, 4]);
  }
  ctx.strokeStyle = hasViolation ? '#ef4444' : isEmpty ? '#334155' : palette.primary;
  ctx.lineWidth = hasViolation ? 3 : 2.25;
  ctx.stroke();

  if (!isEmpty) {
    if (ctx.setLineDash) ctx.setLineDash([]);
    traceBevelSquare(ctx, cx, cy, size - 7);
    ctx.strokeStyle = hasViolation ? '#fca5a5' : palette.accent;
    ctx.globalAlpha = 0.45;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  if (icon && ctx.drawImage && !isEmpty) {
    ctx.save();
    traceBevelSquare(ctx, cx, cy, size - 6);
    if (ctx.clip) ctx.clip();
    ctx.drawImage(icon, cx - (size - 8) / 2, cy - (size - 8) / 2, size - 8, size - 8);
    ctx.restore();
  }
  ctx.restore();

  if (!isEmpty && !(icon && ctx.drawImage)) {
    drawItemSilhouette(ctx, cx, cy, size, slot.itemType, palette.accent);

    const monoSize = slot.monogram.length >= 3 ? Math.round(size * 0.24) : Math.round(size * 0.28);
    ctx.save();
    ctx.font = makeFont(800, Math.max(11, monoSize));
    ctx.fillStyle = palette.text;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(slot.monogram, cx, cy + 1);
    ctx.restore();
  } else if (isEmpty) {
    ctx.save();
    ctx.font = makeFont(700, 14);
    ctx.fillStyle = '#475569';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('—', cx, cy + 1);
    ctx.restore();
  }

  if (hasViolation) {
    drawViolationBadge(ctx, cx + size * 0.44, cy - size * 0.44, size >= 60 ? 10 : 8.5);
  }
}

function drawHexagonOfferingSlot(
  ctx: Canvas2DContextLike,
  slot: SlotVisualLayout,
  icon?: CanvasImageSourceLike,
): void {
  const { centerX: cx, centerY: cy, size, isEmpty, hasViolation } = slot;
  const radius = size / 2;
  const palette = RARITY_PALETTES[slot.rarity ?? 'uncommon'];

  ctx.save();
  traceHexagon(ctx, cx, cy, radius);
  ctx.fillStyle = isEmpty
    ? '#0b1120'
    : makeDiagonalGradient(ctx, cx - radius, cy - radius, cx + radius, cy + radius, palette.primary, palette.dark);
  ctx.fill();

  if (isEmpty && !hasViolation && ctx.setLineDash) {
    ctx.setLineDash([4, 4]);
  }
  ctx.strokeStyle = hasViolation ? '#ef4444' : isEmpty ? '#334155' : palette.primary;
  ctx.lineWidth = hasViolation ? 3 : 2.25;
  ctx.stroke();

  if (!isEmpty) {
    if (ctx.setLineDash) ctx.setLineDash([]);
    traceHexagon(ctx, cx, cy, radius - 4);
    ctx.strokeStyle = hasViolation ? '#fca5a5' : palette.accent;
    ctx.globalAlpha = 0.45;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  if (icon && ctx.drawImage && !isEmpty) {
    ctx.save();
    traceHexagon(ctx, cx, cy, radius - 3);
    if (ctx.clip) ctx.clip();
    const imgSize = size * 0.84;
    ctx.drawImage(icon, cx - imgSize / 2, cy - imgSize / 2, imgSize, imgSize);
    ctx.restore();
  }
  ctx.restore();

  if (!isEmpty && !(icon && ctx.drawImage)) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radius * 0.56, 0, Math.PI * 2);
    ctx.strokeStyle = palette.accent;
    ctx.globalAlpha = 0.24;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();

    const monoSize = slot.monogram.length >= 3 ? Math.round(size * 0.22) : Math.round(size * 0.27);
    ctx.save();
    ctx.font = makeFont(800, Math.max(11, monoSize));
    ctx.fillStyle = palette.text;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(slot.monogram, cx, cy + 1);
    ctx.restore();
  } else if (isEmpty) {
    ctx.save();
    ctx.font = makeFont(700, 14);
    ctx.fillStyle = '#475569';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('—', cx, cy + 1);
    ctx.restore();
  }

  if (hasViolation) {
    drawViolationBadge(ctx, cx + radius * 0.72, cy - radius * 0.62, size >= 64 ? 10 : 8.5);
  }
}

function drawPortraitShieldSlot(
  ctx: Canvas2DContextLike,
  slot: SlotVisualLayout,
  icon?: CanvasImageSourceLike,
): void {
  const { centerX: cx, centerY: cy, size, role, hasViolation } = slot;
  const isKiller = role === 'killer';
  const topColor = isKiller ? '#3b0d15' : '#0c2738';
  const botColor = '#0f172a';
  const borderColor = hasViolation ? '#ef4444' : isKiller ? '#ef4444' : '#38bdf8';
  const accentColor = isKiller ? '#fca5a5' : '#bae6fd';

  ctx.save();
  traceShield(ctx, cx, cy, size);
  ctx.fillStyle = makeVerticalGradient(ctx, cx, cy - size / 2, cy + size / 2, topColor, botColor);
  ctx.fill();
  ctx.strokeStyle = borderColor;
  ctx.lineWidth = hasViolation ? 3 : 2.5;
  ctx.stroke();

  traceShield(ctx, cx, cy, size - 8);
  ctx.strokeStyle = accentColor;
  ctx.globalAlpha = 0.35;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.globalAlpha = 1;

  if (icon && ctx.drawImage && !slot.isEmpty) {
    ctx.save();
    traceShield(ctx, cx, cy, size - 6);
    if (ctx.clip) ctx.clip();
    ctx.drawImage(icon, cx - size / 2, cy - size / 2, size, size);
    ctx.restore();
  }
  ctx.restore();

  if (!(icon && ctx.drawImage && !slot.isEmpty)) {
    const monoSize = slot.monogram.length >= 3 ? Math.round(size * 0.24) : Math.round(size * 0.3);
    ctx.save();
    ctx.font = makeFont(800, Math.max(13, monoSize));
    ctx.fillStyle = '#f8fafc';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(slot.monogram, cx, cy);
    ctx.restore();
  }

  if (hasViolation) {
    drawViolationBadge(ctx, cx + size * 0.38, cy - size * 0.38, size >= 80 ? 11 : 9);
  }
}

function drawSlotLabel(ctx: Canvas2DContextLike, slot: SlotVisualLayout): void {
  ctx.save();
  ctx.font = makeFont(slot.isEmpty ? 500 : 600, 11.5);
  ctx.fillStyle = slot.hasViolation
    ? '#fca5a5'
    : slot.isEmpty
      ? '#475569'
      : '#e2e8f0';
  ctx.textAlign = slot.labelAlign;
  ctx.textBaseline = 'top';

  const lines = wrapText(ctx, slot.displayName, slot.labelMaxWidth, 2);
  const lineHeight = 14.5;
  for (let i = 0; i < lines.length; i += 1) {
    ctx.fillText(lines[i]!, slot.labelX, slot.labelY + i * lineHeight);
  }
  ctx.restore();
}

function drawSlot(
  ctx: Canvas2DContextLike,
  slot: SlotVisualLayout,
  icons?: Record<string, CanvasImageSourceLike>,
): void {
  const icon = lookupSlotIcon(slot, icons);
  switch (slot.shape) {
    case 'diamond':
      drawDiamondPerkSlot(ctx, slot, icon);
      drawSlotLabel(ctx, slot);
      break;
    case 'bevel_square':
      drawBevelSquareSlot(ctx, slot, icon);
      drawSlotLabel(ctx, slot);
      break;
    case 'hexagon':
      drawHexagonOfferingSlot(ctx, slot, icon);
      drawSlotLabel(ctx, slot);
      break;
    case 'shield':
      drawPortraitShieldSlot(ctx, slot, icon);
      break;
  }
}

// ---------------------------------------------------------------------------
// Loadout Row
// ---------------------------------------------------------------------------

function drawLoadoutRow(
  ctx: Canvas2DContextLike,
  row: LoadoutRowLayout,
  icons?: Record<string, CanvasImageSourceLike>,
): void {
  const { bounds } = row;
  const isKiller = row.role === 'killer';
  const stripeColor = isKiller ? '#ef4444' : '#38bdf8';

  // Panel background
  ctx.save();
  traceRoundedRect(ctx, bounds.x, bounds.y, bounds.width, bounds.height, 12);
  ctx.fillStyle = makeVerticalGradient(
    ctx,
    bounds.x,
    bounds.y,
    bounds.y + bounds.height,
    '#111827',
    '#0b1120',
  );
  ctx.fill();
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
  ctx.lineWidth = 1.25;
  ctx.stroke();

  // Left role accent bar
  traceRoundedRect(ctx, bounds.x, bounds.y, 5, bounds.height, 3);
  ctx.fillStyle = stripeColor;
  ctx.fill();
  ctx.restore();

  // Section label strip (top-left inside panel)
  ctx.save();
  ctx.font = makeFont(700, 11);
  ctx.fillStyle = isKiller ? '#fca5a5' : '#7dd3fc';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(row.sectionLabel, bounds.x + 20, bounds.y + 14);

  // Perks & equipment mini-headers
  ctx.font = makeFont(700, 10.5);
  ctx.fillStyle = '#64748b';
  ctx.fillText(row.perksHeaderPos.label, row.perksHeaderPos.x, row.perksHeaderPos.y);
  for (const eqHeader of row.equipmentHeaders) {
    ctx.fillText(eqHeader.label, eqHeader.x, eqHeader.y);
  }

  // Subtle vertical divider between character & perks, and between perks & equipment
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(row.dividerX, bounds.y + 22);
  ctx.lineTo(row.dividerX, bounds.y + bounds.height - 20);
  ctx.stroke();
  ctx.restore();

  // Character portrait shield & title/subtitle
  drawSlot(ctx, row.characterSlot, icons);

  ctx.save();
  ctx.font = makeFont(800, row.characterTextBounds.align === 'center' ? 17 : 15.5);
  ctx.fillStyle = row.characterSlot.hasViolation ? '#fca5a5' : '#f8fafc';
  ctx.textAlign = row.characterTextBounds.align;
  ctx.textBaseline = 'top';
  const charLines = wrapText(ctx, row.characterTitle, row.characterTextBounds.maxWidth, 2);
  const titleLineHeight = row.characterTextBounds.align === 'center' ? 21 : 19;
  for (let i = 0; i < charLines.length; i += 1) {
    ctx.fillText(
      charLines[i]!,
      row.characterTextBounds.x,
      row.characterTextBounds.y + i * titleLineHeight,
    );
  }

  if (row.characterSubtitle) {
    ctx.font = makeFont(600, 12);
    ctx.fillStyle = '#94a3b8';
    const subY = row.characterTextBounds.y + charLines.length * titleLineHeight + 4;
    ctx.fillText(
      truncateText(ctx, row.characterSubtitle, row.characterTextBounds.maxWidth),
      row.characterTextBounds.x,
      subY,
    );
  }
  ctx.restore();

  // 4 Perk Diamonds
  for (const perk of row.perkSlots) {
    drawSlot(ctx, perk, icons);
  }

  // Optional Item (Survivor)
  if (row.itemSlot) {
    drawSlot(ctx, row.itemSlot, icons);
  }

  // 2 Add-ons
  for (const addon of row.addonSlots) {
    drawSlot(ctx, addon, icons);
  }

  // 1 Hexagonal Offering
  drawSlot(ctx, row.offeringSlot, icons);
}

// ---------------------------------------------------------------------------
// Survivors Section Header (Full Squad) & Footer
// ---------------------------------------------------------------------------

function drawSurvivorsSectionHeader(
  ctx: Canvas2DContextLike,
  section: NonNullable<BuildSheetLayout['survivorsSectionHeader']>,
): void {
  ctx.save();
  ctx.font = makeFont(700, 11.5);
  ctx.fillStyle = '#7dd3fc';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(section.label, section.x, section.y + 10);

  const labelW = ctx.measureText(section.label).width;
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.22)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(section.x + labelW + 14, section.y + 10);
  ctx.lineTo(section.x + section.width, section.y + 10);
  ctx.stroke();
  ctx.restore();
}

function drawFooter(ctx: Canvas2DContextLike, layout: BuildSheetLayout): void {
  const { footer } = layout;
  const { bounds } = footer;

  if (footer.violationMessages.length > 0) {
    const boxRect: Rect = {
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: 68,
    };
    ctx.save();
    traceRoundedRect(ctx, boxRect.x, boxRect.y, boxRect.width, boxRect.height, 8);
    ctx.fillStyle = 'rgba(239, 68, 68, 0.1)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(239, 68, 68, 0.38)';
    ctx.lineWidth = 1.25;
    ctx.stroke();

    ctx.font = makeFont(800, 10.5);
    ctx.fillStyle = '#f87171';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(footer.violationsTitle, boxRect.x + 14, boxRect.y + 8);

    // Render up to 4 violation messages in a clean 2x2 grid
    ctx.font = makeFont(500, 11.5);
    ctx.fillStyle = '#fecaca';
    const colGap = 24;
    const colWidth = (boxRect.width - 28 - colGap) / 2;
    for (let i = 0; i < footer.violationMessages.length; i += 1) {
      const col = i % 2;
      const row = Math.floor(i / 2);
      const x = boxRect.x + 14 + col * (colWidth + colGap);
      const y = boxRect.y + 25 + row * 18;
      const text = truncateText(ctx, `• ${footer.violationMessages[i]!}`, colWidth);
      ctx.fillText(text, x, y);
    }
    ctx.restore();
  } else {
    // Subtle footer hairline when there is no violation alert box
    ctx.save();
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(bounds.x, bounds.y + 66);
    ctx.lineTo(bounds.x + bounds.width, bounds.y + 66);
    ctx.stroke();
    ctx.restore();
  }

  // Bottom bar: timestamp (left) + localized import hint (right)
  const barY = bounds.y + 84;
  ctx.save();
  ctx.font = makeFont(600, 11.5);
  ctx.fillStyle = '#64748b';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(footer.timestampText, bounds.x, barY);

  ctx.font = makeFont(600, 12);
  ctx.fillStyle = '#94a3b8';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillText(footer.importHint, bounds.x + bounds.width, barY);
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Public Renderer Entry Point
// ---------------------------------------------------------------------------

/**
 * Renders a complete Dead by Daylight tactical build sheet infographic onto any
 * Canvas 2D compatible rendering context (browser `<canvas>`, `OffscreenCanvas`,
 * or a lightweight mock recording context in tests).
 */
export function renderBuildSheetToContext(
  ctx: Canvas2DContextLike,
  payload: BuildSheetMetadataPayload,
  options: RenderBuildSheetContextOptions = {},
): BuildSheetLayout {
  const layout = computeBuildSheetLayout(payload, options);
  const applyScale = options.applyPixelRatioScale ?? true;

  ctx.save();
  if (applyScale && layout.pixelRatio !== 1) {
    ctx.scale(layout.pixelRatio, layout.pixelRatio);
  }

  drawBackground(ctx, layout);
  drawHeader(ctx, layout);

  if (layout.mode === 'full_squad') {
    const killerRow = layout.rows[0];
    if (killerRow) {
      drawLoadoutRow(ctx, killerRow, options.icons);
    }
    if (layout.survivorsSectionHeader) {
      drawSurvivorsSectionHeader(ctx, layout.survivorsSectionHeader);
    }
    for (let i = 1; i < layout.rows.length; i += 1) {
      drawLoadoutRow(ctx, layout.rows[i]!, options.icons);
    }
  } else {
    for (const row of layout.rows) {
      drawLoadoutRow(ctx, row, options.icons);
    }
  }

  drawFooter(ctx, layout);
  ctx.restore();

  return layout;
}
