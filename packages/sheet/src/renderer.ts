import type { ItemType, Rarity } from '@rbd/catalog';
import {
  type BuildSheetLayout,
  type BuildSheetLayoutOptions,
  type LoadoutRowLayout,
  type SheetLoreLayout,
  type SlotShape,
  type SlotVisualLayout,
  computeBuildSheetLayout,
  getSheetLoreIconKey,
} from './layout.js';
import type { BuildSheetMetadataPayload } from './png-codec.js';
import { makeFont, truncateText, wrapText } from './text.js';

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
  globalCompositeOperation?: GlobalCompositeOperation | string;
  /** Missing where the browser does not support filters on a canvas. */
  filter?: string;
  imageSmoothingQuality?: ImageSmoothingQuality;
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

export interface RenderBuildSheetContextOptions
  extends Omit<BuildSheetLayoutOptions, 'measurer' | 'showLore'> {
  /**
   * Preloaded raster/vector images keyed by `iconKey`. With the Killer's portrait among them
   * (see `getSheetLoreIconKey`), the sheet shows it left of the rows.
   */
  icons?: Record<string, CanvasImageSourceLike>;
  /** Whether to apply `ctx.scale(pixelRatio, pixelRatio)`. Defaults to `true`. */
  applyPixelRatioScale?: boolean;
}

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
}

function drawFrame(ctx: Canvas2DContextLike, layout: BuildSheetLayout): void {
  const { width, height } = layout;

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
// Killer Portrait
// ---------------------------------------------------------------------------

function imageSize(image: CanvasImageSourceLike): { width: number; height: number } {
  const { width, height } = image as { width: number; height: number };
  return { width: Number(width) || 1, height: Number(height) || 1 };
}

/**
 * Draws the portrait onto the still empty canvas, so that its fades only take away from the
 * portrait. The background goes behind it afterwards.
 */
function drawLorePortrait(
  ctx: Canvas2DContextLike,
  lore: SheetLoreLayout,
  portrait: CanvasImageSourceLike,
): void {
  const { clip, image } = lore;
  const size = imageSize(portrait);
  const right = clip.x + clip.width;
  const bottom = clip.y + clip.height;

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(clip.x, clip.y);
  ctx.lineTo(right, clip.y);
  ctx.lineTo(right, bottom);
  ctx.lineTo(clip.x, bottom);
  ctx.closePath();
  ctx.clip?.();

  // A faced Killer is drawn duller than one played.
  const dull = lore.relation === 'opponent';
  const canFilter = dull && 'filter' in ctx;
  if (canFilter) ctx.filter = 'saturate(45%) brightness(82%)';
  ctx.imageSmoothingQuality = 'high';
  ctx.globalAlpha = 0.92;
  ctx.drawImage!(portrait, image.x, image.y, image.width, (image.width * size.height) / size.width);
  ctx.globalAlpha = 1;
  if (canFilter) ctx.filter = 'none';
  if (dull && !canFilter) {
    ctx.globalCompositeOperation = 'source-atop';
    ctx.fillStyle = 'rgba(15, 23, 42, 0.4)';
    ctx.fillRect(clip.x, clip.y, clip.width, clip.height);
  }

  // Fade out to the right and to the bottom.
  if (ctx.createLinearGradient) {
    ctx.globalCompositeOperation = 'destination-in';
    const fades: Array<[number, number, number, number]> = [
      [lore.fadeStartX, 0, right, 0],
      [0, lore.fadeStartY, 0, bottom],
    ];
    for (const [x0, y0, x1, y1] of fades) {
      const fade = ctx.createLinearGradient(x0, y0, x1, y1);
      fade.addColorStop(0, 'rgba(0, 0, 0, 1)');
      fade.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = fade;
      ctx.fillRect(clip.x, clip.y, clip.width, clip.height);
    }
  }
  ctx.restore();
}

function drawLoreNameplate(ctx: Canvas2DContextLike, lore: SheetLoreLayout): void {
  const { x, bottom, maxWidth, tagFontSize, nameFontSize, minNameFontSize } = lore.nameplate;
  ctx.save();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  if (ctx.shadowColor !== undefined) {
    ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
    ctx.shadowBlur = 8;
    ctx.shadowOffsetY = 2;
  }

  let fontSize = nameFontSize;
  ctx.font = makeFont(800, fontSize);
  while (fontSize > minNameFontSize && ctx.measureText(lore.killerName).width > maxWidth) {
    fontSize -= 1;
    ctx.font = makeFont(800, fontSize);
  }
  const name = truncateText(ctx, lore.killerName, maxWidth);
  ctx.fillStyle = lore.hasViolation ? '#fca5a5' : '#f8fafc';
  ctx.fillText(name, x, bottom);
  const nameWidth = ctx.measureText(name).width;

  const tagY = bottom - fontSize - 6;
  ctx.font = makeFont(800, tagFontSize);
  ctx.fillStyle = lore.hasViolation ? '#ef4444' : lore.relation === 'player' ? '#f87171' : '#94a3b8';
  ctx.fillText(lore.tag, x, tagY);
  ctx.restore();

  if (lore.hasViolation) {
    const radius = violationBadgeRadius(fontSize * 1.6);
    drawViolationBadge(ctx, x + Math.min(nameWidth, maxWidth) + radius + 6, bottom - fontSize * 0.36, radius);
  }
}

// ---------------------------------------------------------------------------
// Header
// ---------------------------------------------------------------------------

const LOGO_SIZE = 36;
const LOGO_GAP = 10;

/** The brand's mark, as `LogoMark` in apps/web/src/components/Logo.tsx draws it in a box of 32. */
function drawLogoMark(ctx: Canvas2DContextLike, x: number, y: number, size: number): void {
  const unit = size / 32;
  const center = 16 * unit;
  const radius = 12.25 * unit;
  ctx.save();
  ctx.lineCap = 'butt';
  ctx.beginPath();
  ctx.arc(x + center, y + center, radius, 0, Math.PI * 2);
  ctx.strokeStyle = '#0d4a73';
  ctx.lineWidth = 2.5 * unit;
  ctx.stroke();

  // The zone sits at the upper right, 14° short of either axis.
  const inset = (14 * Math.PI) / 180;
  ctx.beginPath();
  ctx.arc(x + center, y + center, radius, -Math.PI / 2 + inset, -inset);
  ctx.strokeStyle = '#ffd447';
  ctx.lineWidth = 5.5 * unit;
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(x + 9.6 * unit, y + 16.4 * unit);
  ctx.lineTo(x + 14.1 * unit, y + 20.9 * unit);
  ctx.lineTo(x + 22.1 * unit, y + 11.2 * unit);
  ctx.strokeStyle = '#f8fafc';
  ctx.lineWidth = 3 * unit;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.restore();
}

function drawHeader(ctx: Canvas2DContextLike, layout: BuildSheetLayout): void {
  const { bounds, serviceName, title, checkLabel, balancingLabel } = layout.header;
  const textY = bounds.y + bounds.height / 2;

  ctx.save();
  ctx.textBaseline = 'middle';

  ctx.font = makeFont(800, 28);
  ctx.fillStyle = '#f8fafc';
  ctx.textAlign = 'left';
  // The mark and the name are centered together.
  const brandWidth = LOGO_SIZE + LOGO_GAP + ctx.measureText(serviceName).width;
  const brandX = bounds.x + (bounds.width - brandWidth) / 2;
  ctx.fillText(serviceName, brandX + LOGO_SIZE + LOGO_GAP, textY);
  drawLogoMark(ctx, brandX, textY - LOGO_SIZE / 2, LOGO_SIZE);
  const sideWidth = (bounds.width - brandWidth) / 2 - 32;

  ctx.fillStyle = '#cbd5e1';
  if (title) {
    ctx.font = makeFont(700, 22);
    ctx.textAlign = 'left';
    ctx.fillText(truncateText(ctx, title, sideWidth), bounds.x, checkLabel ? textY - 10 : textY);
  }
  if (checkLabel) {
    ctx.font = makeFont(600, 15);
    ctx.fillStyle = '#7dd3fc';
    ctx.textAlign = 'left';
    ctx.fillText(truncateText(ctx, checkLabel, sideWidth), bounds.x, title ? textY + 14 : textY);
    ctx.fillStyle = '#cbd5e1';
  }

  // A second line keeps the version at the end of long names visible.
  ctx.font = makeFont(700, 18);
  ctx.textAlign = 'right';
  const lines = wrapText(ctx, balancingLabel, sideWidth, 2);
  lines.forEach((line, i) => {
    ctx.fillText(line, bounds.x + bounds.width, textY + (i - (lines.length - 1) / 2) * 22);
  });
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Slots (Diamond Perks, Bevelled Items/Add-ons, Hex Offerings, Killer Portrait Shields)
// ---------------------------------------------------------------------------

function lookupSlotIcon(
  slot: SlotVisualLayout,
  icons?: Record<string, CanvasImageSourceLike>,
): CanvasImageSourceLike | undefined {
  return slot.iconKey ? icons?.[slot.iconKey] : undefined;
}

function violationBadgeRadius(size: number): number {
  return Math.max(9, size * 0.14);
}

function drawViolationBadge(ctx: Canvas2DContextLike, x: number, y: number, radius: number): void {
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

function drawDiamondPerkSlot(ctx: Canvas2DContextLike, slot: SlotVisualLayout): void {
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
  ctx.restore();

  if (!isEmpty) {
    drawPerkMotif(ctx, cx, cy, size, accentColor, slot.slug ?? slot.displayName);

    const monoSize = slot.monogram.length >= 3 ? Math.round(size * 0.32) : Math.round(size * 0.38);
    ctx.save();
    ctx.font = makeFont(800, Math.max(11, monoSize));
    ctx.fillStyle = '#f8fafc';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(slot.monogram, cx, cy + 1);
    ctx.restore();
  }
}

function drawBevelSquareSlot(ctx: Canvas2DContextLike, slot: SlotVisualLayout): void {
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
  ctx.restore();

  if (!isEmpty) {
    drawItemSilhouette(ctx, cx, cy, size, slot.itemType, palette.accent);

    const monoSize = slot.monogram.length >= 3 ? Math.round(size * 0.3) : Math.round(size * 0.36);
    ctx.save();
    ctx.font = makeFont(800, Math.max(11, monoSize));
    ctx.fillStyle = palette.text;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(slot.monogram, cx, cy + 1);
    ctx.restore();
  }
}

function drawHexagonOfferingSlot(ctx: Canvas2DContextLike, slot: SlotVisualLayout): void {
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
  ctx.restore();

  if (!isEmpty) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radius * 0.56, 0, Math.PI * 2);
    ctx.strokeStyle = palette.accent;
    ctx.globalAlpha = 0.24;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();

    const monoSize = slot.monogram.length >= 3 ? Math.round(size * 0.26) : Math.round(size * 0.32);
    ctx.save();
    ctx.font = makeFont(800, Math.max(11, monoSize));
    ctx.fillStyle = palette.text;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(slot.monogram, cx, cy + 1);
    ctx.restore();
  }
}

function drawPortraitShieldSlot(ctx: Canvas2DContextLike, slot: SlotVisualLayout): void {
  const { centerX: cx, centerY: cy, size, role, isEmpty, hasViolation } = slot;
  const isKiller = role === 'killer';
  const topColor = isEmpty ? '#0b1120' : isKiller ? '#3b0d15' : '#0c2738';
  const botColor = isEmpty ? '#0b1120' : '#0f172a';
  const borderColor =
    hasViolation || (isKiller && !isEmpty) ? '#ef4444' : isEmpty ? '#334155' : '#38bdf8';
  const accentColor = isKiller ? '#fca5a5' : '#bae6fd';

  ctx.save();
  traceShield(ctx, cx, cy, size);
  ctx.fillStyle = makeVerticalGradient(ctx, cx, cy - size / 2, cy + size / 2, topColor, botColor);
  ctx.fill();
  if (isEmpty && !hasViolation && ctx.setLineDash) {
    ctx.setLineDash([4, 4]);
  }
  ctx.strokeStyle = borderColor;
  ctx.lineWidth = hasViolation ? 3 : 2.5;
  ctx.stroke();

  if (!isEmpty) {
    if (ctx.setLineDash) ctx.setLineDash([]);
    traceShield(ctx, cx, cy, size - 8);
    ctx.strokeStyle = accentColor;
    ctx.globalAlpha = 0.35;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  ctx.restore();

  if (!isEmpty) {
    const monoSize = slot.monogram.length >= 3 ? Math.round(size * 0.24) : Math.round(size * 0.3);
    ctx.save();
    ctx.font = makeFont(800, Math.max(13, monoSize));
    ctx.fillStyle = '#f8fafc';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(slot.monogram, cx, cy);
    ctx.restore();
  }
}

/** The game's icons come with their own frame, so they replace the whole emblem. */
function drawImageSlot(
  ctx: Canvas2DContextLike,
  slot: SlotVisualLayout,
  icon: CanvasImageSourceLike,
): void {
  const { centerX: cx, centerY: cy, size, shape, hasViolation } = slot;
  const imageSize = shape === 'diamond' ? size * Math.SQRT2 : size;

  ctx.save();
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage!(icon, cx - imageSize / 2, cy - imageSize / 2, imageSize, imageSize);

  if (hasViolation) {
    if (shape === 'diamond') {
      ctx.translate(cx, cy);
      ctx.rotate(Math.PI / 4);
      traceRoundedRect(ctx, -size / 2, -size / 2, size, size, 5);
    } else if (shape === 'hexagon') {
      traceHexagon(ctx, cx, cy, size / 2);
    } else {
      traceRoundedRect(ctx, cx - size / 2, cy - size / 2, size, size, 5);
    }
    ctx.strokeStyle = '#ef4444';
    ctx.lineWidth = 3;
    ctx.stroke();
  }
  ctx.restore();
}

/** Right and up from the center, relative to the slot's size. */
const VIOLATION_BADGE_OFFSETS: Record<SlotShape, readonly [number, number]> = {
  diamond: [0.4, 0.4],
  bevel_square: [0.44, 0.44],
  hexagon: [0.36, 0.31],
  shield: [0.38, 0.38],
};

function drawSlotLabel(ctx: Canvas2DContextLike, slot: SlotVisualLayout): void {
  if (!slot.label) return;
  const { lines, x, y, fontSize, lineHeight } = slot.label;
  ctx.save();
  ctx.font = makeFont(600, fontSize);
  ctx.fillStyle = slot.hasViolation ? '#fca5a5' : '#e2e8f0';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  lines.forEach((line, i) => ctx.fillText(line, x, y + i * lineHeight));
  ctx.restore();
}

function drawSlot(
  ctx: Canvas2DContextLike,
  slot: SlotVisualLayout,
  icons?: Record<string, CanvasImageSourceLike>,
): void {
  const icon = lookupSlotIcon(slot, icons);
  if (icon && ctx.drawImage) {
    drawImageSlot(ctx, slot, icon);
  } else {
    switch (slot.shape) {
      case 'diamond':
        drawDiamondPerkSlot(ctx, slot);
        break;
      case 'bevel_square':
        drawBevelSquareSlot(ctx, slot);
        break;
      case 'hexagon':
        drawHexagonOfferingSlot(ctx, slot);
        break;
      case 'shield':
        drawPortraitShieldSlot(ctx, slot);
        break;
    }
  }
  if (slot.hasViolation) {
    const [dx, dy] = VIOLATION_BADGE_OFFSETS[slot.shape];
    drawViolationBadge(
      ctx,
      slot.centerX + slot.size * dx,
      slot.centerY - slot.size * dy,
      violationBadgeRadius(slot.size),
    );
  }
  drawSlotLabel(ctx, slot);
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
  ctx.strokeStyle = row.hasViolation ? '#ef4444' : 'rgba(148, 163, 184, 0.16)';
  ctx.lineWidth = row.hasViolation ? 2.5 : 1.25;
  ctx.stroke();

  // Left role accent bar
  traceRoundedRect(ctx, bounds.x, bounds.y, 5, bounds.height, 3);
  ctx.fillStyle = stripeColor;
  ctx.fill();
  ctx.restore();

  // Subtle vertical divider between perks & equipment
  ctx.save();
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(row.dividerX, bounds.y + 20);
  ctx.lineTo(row.dividerX, bounds.y + bounds.height - 20);
  ctx.stroke();
  ctx.restore();

  if (row.characterSlot) {
    drawSlot(ctx, row.characterSlot, icons);
  }
  if (row.nickname) {
    const { lines, x, y, fontSize } = row.nickname;
    ctx.save();
    ctx.font = makeFont(600, fontSize);
    ctx.fillStyle = '#e2e8f0';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(lines[0]!, x, y);
    ctx.restore();
  }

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
// Footer
// ---------------------------------------------------------------------------

function drawFooter(ctx: Canvas2DContextLike, layout: BuildSheetLayout): void {
  const { bounds, violationsBox: boxRect, ...footer } = layout.footer;

  if (boxRect) {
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
  }

  // Bottom bar: timestamp (left), import hint and the site's address (right)
  const barY = bounds.y + bounds.height - 8;
  ctx.save();
  ctx.font = makeFont(600, 11.5);
  ctx.fillStyle = '#64748b';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(footer.timestampText, bounds.x, barY);

  const timestampWidth = ctx.measureText(footer.timestampText).width;

  const right = bounds.x + bounds.width;
  ctx.font = makeFont(700, 15);
  ctx.fillStyle = '#e2e8f0';
  ctx.textAlign = 'right';
  ctx.fillText(footer.serviceHost, right, barY);
  const hostWidth = ctx.measureText(footer.serviceHost).width;

  // The hint gets what the address leaves over.
  if (footer.importHint) {
    ctx.font = makeFont(600, 12);
    ctx.fillStyle = '#94a3b8';
    const hintWidth = bounds.width - timestampWidth - hostWidth - 48;
    ctx.fillText(truncateText(ctx, footer.importHint, hintWidth), right - hostWidth - 16, barY);
  }
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Public Renderer Entry Point
// ---------------------------------------------------------------------------

/**
 * Renders a complete Dead by Daylight build sheet infographic onto any
 * Canvas 2D compatible rendering context (browser `<canvas>`, `OffscreenCanvas`,
 * or a lightweight mock recording context in tests).
 */
export function renderBuildSheetToContext(
  ctx: Canvas2DContextLike,
  payload: BuildSheetMetadataPayload,
  options: RenderBuildSheetContextOptions = {},
): BuildSheetLayout {
  const loreKey = getSheetLoreIconKey(payload.build, options.catalog);
  const portrait = loreKey ? options.icons?.[loreKey] : undefined;
  const layout = computeBuildSheetLayout(payload, {
    ...options,
    measurer: ctx,
    showLore: Boolean(portrait && ctx.drawImage),
  });
  const applyScale = options.applyPixelRatioScale ?? true;

  ctx.save();
  if (applyScale && layout.pixelRatio !== 1) {
    ctx.scale(layout.pixelRatio, layout.pixelRatio);
  }

  if (layout.lore && portrait) {
    ctx.clearRect?.(0, 0, layout.width, layout.height);
    drawLorePortrait(ctx, layout.lore, portrait);
    ctx.save();
    ctx.globalCompositeOperation = 'destination-over';
    drawBackground(ctx, layout);
    ctx.restore();
  } else {
    drawBackground(ctx, layout);
  }
  drawFrame(ctx, layout);
  drawHeader(ctx, layout);
  if (layout.lore) drawLoreNameplate(ctx, layout.lore);

  for (const row of layout.rows) {
    drawLoadoutRow(ctx, row, options.icons);
  }
  drawFooter(ctx, layout);
  ctx.restore();

  return layout;
}
