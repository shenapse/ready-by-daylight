import type { ItemType, Rarity } from '@rbd/catalog';
import { BRAND_COLORS, BRAND_WORDMARK } from './brand.js';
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
import type { BuildSheetComplianceStatus, BuildSheetMetadataPayload } from './png-codec.js';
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
  bezierCurveTo?(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): void;
  clip?(): void;
  fill(): void;
  stroke(): void;

  fillRect(x: number, y: number, w: number, h: number): void;
  strokeRect(x: number, y: number, w: number, h: number): void;
  clearRect?(x: number, y: number, w: number, h: number): void;

  fillText(text: string, x: number, y: number, maxWidth?: number): void;
  measureText(text: string): { readonly width: number };

  createLinearGradient?(x0: number, y0: number, x1: number, y1: number): CanvasGradientLike;
  createRadialGradient?(
    x0: number,
    y0: number,
    r0: number,
    x1: number,
    y1: number,
    r1: number,
  ): CanvasGradientLike;
  setLineDash?(segments: number[]): void;
  drawImage?(
    image: CanvasImageSourceLike,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
  ): void;
}

/** The brand's marks, both square. The sheet leaves out one that is missing. */
export interface BrandImages {
  /** The detailed logo, in the header. */
  logo?: CanvasImageSourceLike;
  /** The simplified mark for small sizes, before the site's address. */
  favicon?: CanvasImageSourceLike;
}

export interface RenderBuildSheetContextOptions
  extends Omit<BuildSheetLayoutOptions, 'measurer' | 'showLore'> {
  /**
   * Preloaded raster/vector images keyed by `iconKey`. With the Killer's portrait among them
   * (see `getSheetLoreIconKey`), the sheet shows it left of the rows.
   */
  icons?: Record<string, CanvasImageSourceLike>;
  brandImages?: BrandImages;
  /** Whether to apply `ctx.scale(pixelRatio, pixelRatio)`. Defaults to `true`. */
  applyPixelRatioScale?: boolean;
}

/*
 * The sheet's own colors. The game's icons bring strong colors of their own, so the sheet stays a
 * neutral ink, as dark as the site, and keeps color for meaning: sky and sunlight are the brand,
 * blood red is the Killer, sky the Survivors, and rose marks what breaks a rule, as on the site.
 */
const INK = {
  backgroundTop: '#0c0f16',
  backgroundBottom: '#07080c',
  panelTop: '#151a24',
  panelBottom: '#0e1119',
  hairline: 'rgba(148, 163, 184, 0.15)',
  hairlineFaint: 'rgba(148, 163, 184, 0.1)',
  empty: '#0c0f16',
  emptyBorder: '#3a4557',
  text: '#f8fafc',
  textSoft: '#e2e8f0',
  textMuted: '#a7b2c2',
  textDim: '#6b778a',
} as const;

/** Daylight from above: the site's sky, with sunlight at its core. As `r, g, b`. */
const DAYLIGHT = { sky: '56, 148, 214', sun: '255, 212, 71' } as const;

/** The sides' colors, `rgb` as `r, g, b` for tints. Build Watch and Build Gallery use them too. */
export const ROLE_COLORS = {
  killer: { solid: '#c81e2f', rgb: '200, 30, 47', light: '#f87171' },
  survivor: { solid: '#38bdf8', rgb: '56, 189, 248', light: '#7dd3fc' },
} as const;

const VIOLATION = {
  stroke: '#f43f5e',
  badge: '#e11d48',
  light: '#fda4af',
  pale: '#fecdd3',
  rgb: '244, 63, 94',
} as const;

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

const FRAME_LINE_HEIGHT = 2;

type SheetLayer = (ctx: Canvas2DContextLike, layout: BuildSheetLayout) => void;

/** From the back to the front. */
const BACKGROUND_LAYERS: readonly SheetLayer[] = [
  // Ink
  (ctx, { width, height }) => {
    ctx.fillStyle = makeVerticalGradient(ctx, 0, 0, height, INK.backgroundTop, INK.backgroundBottom);
    ctx.fillRect(0, 0, width, height);
  },
  // Daylight falling in from above the logo: a wide sky, and sunlight at its core.
  (ctx, { width, height, header }) => {
    if (!ctx.createRadialGradient) return;
    const centerX = header.brand.bounds.x + header.brand.bounds.width / 2;
    const lights: Array<[radius: number, rgb: string, alpha: number]> = [
      [width * 0.62, DAYLIGHT.sky, 0.16],
      [300, DAYLIGHT.sun, 0.09],
    ];
    for (const [radius, rgb, alpha] of lights) {
      const light = ctx.createRadialGradient(centerX, -40, 0, centerX, -40, radius);
      light.addColorStop(0, `rgba(${rgb}, ${alpha})`);
      light.addColorStop(1, `rgba(${rgb}, 0)`);
      ctx.fillStyle = light;
      ctx.fillRect(0, 0, width, Math.min(height, radius));
    }
  },
];

/** `behind` draws under what is already on the canvas, such as the Killer's portrait. */
function drawBackground(ctx: Canvas2DContextLike, layout: BuildSheetLayout, behind = false): void {
  ctx.save();
  // Drawing behind puts each layer under the ones before it, so the front one goes first.
  if (behind) ctx.globalCompositeOperation = 'destination-over';
  for (const layer of behind ? [...BACKGROUND_LAYERS].reverse() : BACKGROUND_LAYERS) {
    layer(ctx, layout);
  }
  ctx.restore();
}

/**
 * The frame: a thin line of sky along the top edge, brightest above the logo and gone at the
 * corners, as the edge of the daylight behind it; and a hairline around the sheet.
 */
function drawFrame(ctx: Canvas2DContextLike, layout: BuildSheetLayout): void {
  const { width, height } = layout;

  ctx.save();
  if (ctx.createLinearGradient) {
    const line = ctx.createLinearGradient(0, 0, width, 0);
    line.addColorStop(0, `rgba(${DAYLIGHT.sky}, 0)`);
    line.addColorStop(0.5, `rgba(${DAYLIGHT.sky}, 0.9)`);
    line.addColorStop(1, `rgba(${DAYLIGHT.sky}, 0)`);
    ctx.fillStyle = line;
    ctx.fillRect(0, 0, width, FRAME_LINE_HEIGHT);
  }

  ctx.strokeStyle = INK.hairlineFaint;
  ctx.lineWidth = 1;
  ctx.strokeRect(0.5, 0.5, width - 1, height - 1);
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
  ctx.fillStyle = lore.hasViolation ? VIOLATION.light : INK.text;
  ctx.fillText(name, x, bottom);
  const nameWidth = ctx.measureText(name).width;

  const tagY = bottom - fontSize - 6;
  ctx.font = makeFont(800, tagFontSize);
  ctx.fillStyle = lore.hasViolation
    ? VIOLATION.stroke
    : lore.relation === 'player'
      ? ROLE_COLORS.killer.light
      : INK.textMuted;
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

interface PathCommand {
  type: 'M' | 'L' | 'C';
  values: number[];
}

const parsedPaths = new Map<string, PathCommand[]>();

/** Reads the `d` of an SVG path that has only absolute M, L and C commands. */
function parsePath(d: string): PathCommand[] {
  let commands = parsedPaths.get(d);
  if (!commands) {
    commands = [...d.matchAll(/([MLC])([^MLC]*)/g)].map(([, type, values]) => ({
      type: type as PathCommand['type'],
      values: (values!.match(/-?[\d.]+/g) ?? []).map(Number),
    }));
    parsedPaths.set(d, commands);
  }
  return commands;
}

function fillPath(ctx: Canvas2DContextLike, d: string): void {
  ctx.beginPath();
  for (const { type, values } of parsePath(d)) {
    const [a, b, c, e, f, g] = values as [number, number, number, number, number, number];
    if (type === 'M') ctx.moveTo(a, b);
    else if (type === 'L') ctx.lineTo(a, b);
    else ctx.bezierCurveTo!(a, b, c, e, f, g);
  }
  ctx.fill();
}

/** Draws one of the brand's square images, and tells whether there is one. */
function drawBrandImage(
  ctx: Canvas2DContextLike,
  image: CanvasImageSourceLike | undefined,
  x: number,
  y: number,
  size: number,
): boolean {
  if (!image || !ctx.drawImage) return false;
  ctx.save();
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, x, y, size, size);
  ctx.restore();
  return true;
}

/**
 * The logo: the mark, then the name as outlines, with "by" held back. Without the mark's image, the
 * name is centered alone. Returns where the logo starts.
 */
function drawBrand(
  ctx: Canvas2DContextLike,
  layout: BuildSheetLayout,
  logo: CanvasImageSourceLike | undefined,
): number {
  const { bounds, serviceName, brand } = layout.header;
  const centerX = brand.bounds.x + brand.bounds.width / 2;
  const centerY = brand.bounds.y + brand.bounds.height / 2;
  const markSpace = logo && ctx.drawImage ? brand.wordmark.x - brand.bounds.x : 0;

  ctx.save();
  ctx.font = makeFont(800, 34);
  // Without curves the name is plain text.
  const nameWidth = ctx.bezierCurveTo ? brand.wordmark.width : ctx.measureText(serviceName).width;
  const x = Math.max(bounds.x, centerX - (markSpace + nameWidth) / 2);
  drawBrandImage(ctx, logo, x, brand.bounds.y, brand.markSize);

  ctx.fillStyle = INK.text;
  if (ctx.bezierCurveTo) {
    const { box, ready, by, daylight } = BRAND_WORDMARK;
    const scale = brand.wordmark.width / box.width;
    ctx.translate(x + markSpace - box.x * scale, brand.wordmark.y - box.y * scale);
    ctx.scale(scale, scale);
    fillPath(ctx, ready);
    fillPath(ctx, daylight);
    ctx.fillStyle = BRAND_COLORS.quiet;
    fillPath(ctx, by);
  } else {
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(serviceName, x + markSpace, centerY);
  }
  ctx.restore();
  return x;
}

const STATUS_MARK_RADIUS = 9;
const STATUS_MARK_GAP = 9;

/** Before the balancing's name: a check when the build follows it. */
function drawCompliantMark(ctx: Canvas2DContextLike, x: number, y: number, color: string): void {
  const r = STATUS_MARK_RADIUS;
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(x - r * 0.45, y + r * 0.02);
  ctx.lineTo(x - r * 0.12, y + r * 0.36);
  ctx.lineTo(x + r * 0.46, y - r * 0.32);
  ctx.strokeStyle = INK.backgroundBottom;
  ctx.lineWidth = 2.25;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.restore();
}

function drawHeader(
  ctx: Canvas2DContextLike,
  layout: BuildSheetLayout,
  status: BuildSheetComplianceStatus,
  logo: CanvasImageSourceLike | undefined,
): void {
  const { bounds, title, checkLabel, balancingLabel } = layout.header;
  const textY = bounds.y + bounds.height / 2;
  // The logo is centered, so it leaves as much room at its right.
  const sideWidth = drawBrand(ctx, layout, logo) - bounds.x - 32;

  ctx.save();
  ctx.textBaseline = 'middle';
  if (title) {
    ctx.font = makeFont(700, 22);
    ctx.fillStyle = INK.text;
    ctx.textAlign = 'left';
    ctx.fillText(truncateText(ctx, title, sideWidth), bounds.x, checkLabel ? textY - 10 : textY);
  }
  if (checkLabel) {
    ctx.font = makeFont(600, 15);
    ctx.fillStyle = ROLE_COLORS.survivor.light;
    ctx.textAlign = 'left';
    ctx.fillText(truncateText(ctx, checkLabel, sideWidth), bounds.x, title ? textY + 14 : textY);
  }

  // A second line keeps the version at the end of long names visible.
  const hasMark = balancingLabel !== '' && status !== 'unrestricted';
  const markSpace = hasMark ? STATUS_MARK_RADIUS * 2 + STATUS_MARK_GAP : 0;
  ctx.font = makeFont(600, 17);
  ctx.fillStyle = INK.textMuted;
  ctx.textAlign = 'right';
  const right = bounds.x + bounds.width;
  const lines = wrapText(ctx, balancingLabel, sideWidth - markSpace, 2);
  const lineY = (i: number) => textY + (i - (lines.length - 1) / 2) * 22;
  lines.forEach((line, i) => ctx.fillText(line, right, lineY(i)));
  const firstLineWidth = lines.length > 0 ? ctx.measureText(lines[0]!).width : 0;
  ctx.restore();

  if (hasMark) {
    const markX = right - firstLineWidth - STATUS_MARK_GAP - STATUS_MARK_RADIUS;
    if (status === 'violations') drawViolationBadge(ctx, markX, lineY(0), STATUS_MARK_RADIUS);
    else drawCompliantMark(ctx, markX, lineY(0), layout.accentColor);
  }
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
  ctx.fillStyle = VIOLATION.badge;
  ctx.fill();
  ctx.strokeStyle = VIOLATION.pale;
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
  const fillTop = isEmpty ? INK.empty : isKiller ? '#2d121a' : '#12261e';
  const fillBot = isEmpty ? INK.backgroundBottom : '#0f0c18';
  const borderColor = hasViolation
    ? VIOLATION.stroke
    : isEmpty
      ? INK.emptyBorder
      : isKiller
        ? '#dc2626'
        : '#16a34a';
  const accentColor = hasViolation ? VIOLATION.light : isKiller ? '#f87171' : '#4ade80';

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
    ? INK.empty
    : makeVerticalGradient(ctx, cx, cy - size / 2, cy + size / 2, palette.primary, palette.dark);
  ctx.fill();

  if (isEmpty && !hasViolation && ctx.setLineDash) {
    ctx.setLineDash([4, 4]);
  }
  ctx.strokeStyle = hasViolation ? VIOLATION.stroke : isEmpty ? INK.emptyBorder : palette.primary;
  ctx.lineWidth = hasViolation ? 3 : 2.25;
  ctx.stroke();

  if (!isEmpty) {
    if (ctx.setLineDash) ctx.setLineDash([]);
    traceBevelSquare(ctx, cx, cy, size - 7);
    ctx.strokeStyle = hasViolation ? VIOLATION.light : palette.accent;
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
    ? INK.empty
    : makeDiagonalGradient(ctx, cx - radius, cy - radius, cx + radius, cy + radius, palette.primary, palette.dark);
  ctx.fill();

  if (isEmpty && !hasViolation && ctx.setLineDash) {
    ctx.setLineDash([4, 4]);
  }
  ctx.strokeStyle = hasViolation ? VIOLATION.stroke : isEmpty ? INK.emptyBorder : palette.primary;
  ctx.lineWidth = hasViolation ? 3 : 2.25;
  ctx.stroke();

  if (!isEmpty) {
    if (ctx.setLineDash) ctx.setLineDash([]);
    traceHexagon(ctx, cx, cy, radius - 4);
    ctx.strokeStyle = hasViolation ? VIOLATION.light : palette.accent;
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
  const topColor = isEmpty ? INK.empty : isKiller ? '#3b0d15' : '#0c2738';
  const botColor = isEmpty ? INK.empty : '#0f172a';
  const borderColor =
    hasViolation ? VIOLATION.stroke : isKiller && !isEmpty ? ROLE_COLORS.killer.solid : isEmpty ? INK.emptyBorder : '#38bdf8';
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
    ctx.strokeStyle = VIOLATION.stroke;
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
  ctx.fillStyle = slot.hasViolation ? VIOLATION.light : INK.textSoft;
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

const ROW_RADIUS = 10;
const ROLE_EDGE_WIDTH = 4;
const ROLE_TINT_WIDTH = 300;

function drawLoadoutRow(
  ctx: Canvas2DContextLike,
  row: LoadoutRowLayout,
  icons?: Record<string, CanvasImageSourceLike>,
): void {
  const { bounds } = row;
  const role = ROLE_COLORS[row.role];
  const bottom = bounds.y + bounds.height;

  // Panel
  ctx.save();
  traceRoundedRect(ctx, bounds.x, bounds.y, bounds.width, bounds.height, ROW_RADIUS);
  ctx.fillStyle = makeVerticalGradient(ctx, bounds.x, bounds.y, bottom, INK.panelTop, INK.panelBottom);
  ctx.fill();

  // The side's color: an edge at the left, whose light falls off into the panel.
  ctx.save();
  if (ctx.clip) {
    ctx.clip();
    if (ctx.createLinearGradient) {
      const tint = ctx.createLinearGradient(bounds.x, 0, bounds.x + ROLE_TINT_WIDTH, 0);
      tint.addColorStop(0, `rgba(${role.rgb}, 0.16)`);
      tint.addColorStop(1, `rgba(${role.rgb}, 0)`);
      ctx.fillStyle = tint;
      ctx.fillRect(bounds.x, bounds.y, ROLE_TINT_WIDTH, bounds.height);
    }
    ctx.fillStyle = role.solid;
    ctx.fillRect(bounds.x, bounds.y, ROLE_EDGE_WIDTH, bounds.height);
  } else {
    traceRoundedRect(ctx, bounds.x, bounds.y, ROLE_EDGE_WIDTH, bounds.height, 3);
    ctx.fillStyle = role.solid;
    ctx.fill();
  }
  ctx.restore();

  traceRoundedRect(ctx, bounds.x, bounds.y, bounds.width, bounds.height, ROW_RADIUS);
  ctx.strokeStyle = row.hasViolation ? VIOLATION.stroke : INK.hairline;
  ctx.lineWidth = row.hasViolation ? 2.5 : 1;
  ctx.stroke();
  ctx.restore();

  // Between the perks, the item or power with its add-ons, and the offering
  ctx.save();
  ctx.strokeStyle = INK.hairline;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (const x of [row.dividerX, row.offeringDividerX]) {
    ctx.moveTo(x, bounds.y + 20);
    ctx.lineTo(x, bottom - 20);
  }
  ctx.stroke();
  ctx.restore();

  if (row.characterSlot) {
    drawSlot(ctx, row.characterSlot, icons);
  }
  if (row.nickname) {
    const { lines, x, y, fontSize } = row.nickname;
    ctx.save();
    ctx.font = makeFont(600, fontSize);
    ctx.fillStyle = INK.textSoft;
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

const FOOTER_MARK_GAP = 8;

function drawFooter(
  ctx: Canvas2DContextLike,
  layout: BuildSheetLayout,
  favicon: CanvasImageSourceLike | undefined,
): void {
  const { bounds, violationsBox: boxRect, ...footer } = layout.footer;

  if (boxRect) {
    ctx.save();
    traceRoundedRect(ctx, boxRect.x, boxRect.y, boxRect.width, boxRect.height, 8);
    ctx.fillStyle = `rgba(${VIOLATION.rgb}, 0.1)`;
    ctx.fill();
    ctx.strokeStyle = `rgba(${VIOLATION.rgb}, 0.4)`;
    ctx.lineWidth = 1.25;
    ctx.stroke();

    ctx.font = makeFont(800, 10.5);
    ctx.fillStyle = VIOLATION.light;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(footer.violationsTitle, boxRect.x + 14, boxRect.y + 8);

    // Render up to 4 violation messages in a clean 2x2 grid
    ctx.font = makeFont(500, 11.5);
    ctx.fillStyle = VIOLATION.pale;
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

  // Bottom line: timestamp (left), import hint, small mark and the site's address (right)
  const lineY = bounds.y + bounds.height - footer.lineHeight / 2;
  ctx.save();
  ctx.textBaseline = 'middle';
  ctx.font = makeFont(600, 12);
  ctx.fillStyle = INK.textDim;
  ctx.textAlign = 'left';
  ctx.fillText(footer.timestampText, bounds.x, lineY);
  const timestampWidth = ctx.measureText(footer.timestampText).width;

  const right = bounds.x + bounds.width;
  ctx.font = makeFont(700, 15);
  ctx.fillStyle = INK.textSoft;
  ctx.textAlign = 'right';
  ctx.fillText(footer.serviceHost, right, lineY);
  let addressWidth = ctx.measureText(footer.serviceHost).width;
  const markWidth = footer.markSize + FOOTER_MARK_GAP;
  const markX = right - addressWidth - markWidth;
  if (drawBrandImage(ctx, favicon, markX, lineY - footer.markSize / 2, footer.markSize)) {
    addressWidth += markWidth;
  }

  // The hint gets what the address leaves over.
  if (footer.importHint) {
    ctx.font = makeFont(600, 12);
    ctx.fillStyle = INK.textMuted;
    const hintWidth = bounds.width - timestampWidth - addressWidth - 48;
    ctx.fillText(truncateText(ctx, footer.importHint, hintWidth), right - addressWidth - 16, lineY);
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
    drawBackground(ctx, layout, true);
  } else {
    drawBackground(ctx, layout);
  }
  drawFrame(ctx, layout);
  drawHeader(ctx, layout, payload.compliance.status, options.brandImages?.logo);
  if (layout.lore) drawLoreNameplate(ctx, layout.lore);

  for (const row of layout.rows) {
    drawLoadoutRow(ctx, row, options.icons);
  }
  drawFooter(ctx, layout, options.brandImages?.favicon);
  ctx.restore();

  return layout;
}
