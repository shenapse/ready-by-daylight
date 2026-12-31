import type { GameCatalog } from '@rbd/catalog';
import type { BuildLoadout, BuildValidationResult, RuntimeEnvironment } from '@rbd/core';
import {
  type BuildSheetDisplayOptions,
  type BuildSheetLayout,
  DEFAULT_PIXEL_RATIO,
  computeBuildSheetLayout,
  getSheetLoreIconKey,
} from './layout.js';
import {
  type BuildSheetBalancingContext,
  type BuildSheetComplianceSummary,
  type BuildSheetMetadataPayload,
  embedBuildMetadataInPng,
  extractBuildMetadataFromPng,
} from './png-codec.js';
import {
  type BrandImages,
  type Canvas2DContextLike,
  type CanvasImageSourceLike,
  renderBuildSheetToContext,
} from './renderer.js';

export interface CanvasLike {
  width: number;
  height: number;
  getContext(contextId: '2d'): Canvas2DContextLike | null;
  toBlob?: (callback: (blob: Blob | null) => void, type?: string, quality?: number) => void;
  convertToBlob?: (options?: { type?: string; quality?: number }) => Promise<Blob>;
}

export interface RenderBuildSheetOptions {
  build: BuildLoadout;
  title?: string;
  locale?: string;
  createdAt?: string;
  balancing?: BuildSheetBalancingContext | null;
  validation?: BuildValidationResult | null;
  compliance?: BuildSheetComplianceSummary;
  /** What judged the build. Leave it out when the result came from elsewhere, such as the server. */
  environment?: RuntimeEnvironment;
  catalog?: GameCatalog;
  pixelRatio?: number;
  /** Omitted settings use `DEFAULT_SHEET_DISPLAY`. */
  display?: Partial<BuildSheetDisplayOptions>;
  /**
   * Loads the image of an `iconKey`. Entities without one get a generated emblem. The Killer's
   * portrait is requested too, and without it the sheet has no portrait column.
   */
  loadIcon?: (iconKey: string) => Promise<CanvasImageSourceLike | undefined>;
  /** Loads the brand's marks. The sheet leaves out what is missing. */
  loadBrandImages?: () => Promise<BrandImages>;
  /** Optional canvas factory for custom environments (`OffscreenCanvas`, tests, etc.). */
  createCanvas?: (width: number, height: number) => CanvasLike;
}

export interface RenderBuildSheetResult {
  blob: Blob;
  bytes: Uint8Array;
  filename: string;
  metadata: BuildSheetMetadataPayload;
}

function deriveCompliance(
  options: Pick<RenderBuildSheetOptions, 'compliance' | 'validation' | 'balancing'>,
): BuildSheetComplianceSummary {
  if (options.compliance) {
    return options.compliance;
  }
  const violations = options.validation?.violations ?? [];
  if (violations.length > 0) {
    return {
      status: 'violations',
      violationCount: violations.length,
      summaryMessages: violations.map((v) => v.message),
    };
  }
  if (options.balancing) {
    return {
      status: 'compliant',
      violationCount: 0,
    };
  }
  return {
    status: 'unrestricted',
    violationCount: 0,
  };
}

export function createBuildSheetMetadataPayload(
  options: Pick<
    RenderBuildSheetOptions,
    'build' | 'title' | 'locale' | 'createdAt' | 'balancing' | 'validation' | 'compliance' | 'environment'
  >,
): BuildSheetMetadataPayload {
  const payload: BuildSheetMetadataPayload = {
    schemaVersion: 1,
    createdAt: options.createdAt ?? new Date().toISOString(),
    locale: options.locale ?? 'en',
    build: options.build,
    balancing: options.balancing ?? null,
    compliance: deriveCompliance(options),
  };
  if (options.title && options.title.trim().length > 0) {
    payload.title = options.title.trim();
  }
  if (options.environment && payload.compliance.status !== 'unrestricted') payload.environment = options.environment;
  return payload;
}

function sanitizeFilenameSegment(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

export function suggestBuildSheetFilename(metadata: BuildSheetMetadataPayload): string {
  const datePart = metadata.createdAt.slice(0, 10).replace(/[^0-9]/g, '');
  const parts: string[] = ['rbd'];

  if (metadata.title) {
    const cleanTitle = sanitizeFilenameSegment(metadata.title);
    if (cleanTitle) parts.push(cleanTitle);
  }

  if (parts.length === 1) {
    if (metadata.build.mode === 'solo_killer') {
      const killer = sanitizeFilenameSegment(metadata.build.killer.killerSlug);
      if (killer) parts.push(killer);
      parts.push('killer');
    } else if (metadata.build.mode === 'solo_survivor') {
      parts.push('survivor');
    } else {
      const opponent = sanitizeFilenameSegment(metadata.build.againstKillerSlug ?? '');
      parts.push('survivor-squad');
      if (opponent) parts.push('vs', opponent);
    }
  }

  if (datePart.length === 8) {
    parts.push(datePart);
  }

  return `${parts.join('-')}.png`;
}

function createDefaultCanvas(width: number, height: number): CanvasLike {
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas as unknown as CanvasLike;
  }
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(width, height) as unknown as CanvasLike;
  }
  throw new Error(
    'No Canvas implementation available in this runtime. Pass a custom `createCanvas` factory or use `renderBuildSheetToContext` directly.',
  );
}

async function canvasToPngBytes(canvas: CanvasLike): Promise<Uint8Array> {
  if (typeof canvas.convertToBlob === 'function') {
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    return new Uint8Array(await blob.arrayBuffer());
  }
  if (typeof canvas.toBlob === 'function') {
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob!((result) => {
        if (result) resolve(result);
        else reject(new Error('Failed to encode canvas to PNG Blob.'));
      }, 'image/png');
    });
    return new Uint8Array(await blob.arrayBuffer());
  }
  throw new Error('Canvas object implements neither `toBlob` nor `convertToBlob`.');
}

async function loadSheetIcons(
  layout: BuildSheetLayout,
  loadIcon: NonNullable<RenderBuildSheetOptions['loadIcon']>,
  loreKey: string | null,
): Promise<Record<string, CanvasImageSourceLike>> {
  const iconKeys = new Set(
    layout.rows
      .flatMap((row) => [
        row.characterSlot,
        ...row.perkSlots,
        row.itemSlot,
        ...row.addonSlots,
        row.offeringSlot,
      ])
      .flatMap((slot) => slot?.iconKey ?? [])
      .concat(loreKey ?? []),
  );
  const icons: Record<string, CanvasImageSourceLike> = {};
  await Promise.all(
    [...iconKeys].map(async (iconKey) => {
      const icon = await loadIcon(iconKey);
      if (icon) icons[iconKey] = icon;
    }),
  );
  return icons;
}

/**
 * Renders a build sheet to an HTML5 `<canvas>` (or `OffscreenCanvas`), encodes it as PNG,
 * and embeds the lossless `rbd:build.v1` `iTXt` metadata chunk before returning the
 * metadata-enriched `Blob`, `Uint8Array`, and suggested `.png` filename.
 */
export async function renderBuildSheetPng(
  options: RenderBuildSheetOptions,
): Promise<RenderBuildSheetResult> {
  const metadata = createBuildSheetMetadataPayload(options);
  const pixelRatio = options.pixelRatio ?? DEFAULT_PIXEL_RATIO;
  const layoutOptions = {
    catalog: options.catalog,
    locale: metadata.locale,
    pixelRatio,
    validation: options.validation,
    display: options.display,
  };

  // The sheet's height depends on how its text wraps, so the canvas gets its size after measuring.
  const canvas = (options.createCanvas ?? createDefaultCanvas)(1, 1);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to acquire 2D rendering context from canvas.');
  }
  const loreKey = getSheetLoreIconKey(metadata.build, options.catalog);
  // Which icons a sheet needs does not depend on the portrait, but its size does.
  const plainLayout = computeBuildSheetLayout(metadata, { ...layoutOptions, measurer: ctx });
  const [icons, brandImages] = await Promise.all([
    options.loadIcon && loadSheetIcons(plainLayout, options.loadIcon, loreKey),
    options.loadBrandImages?.(),
  ]);
  const layout = computeBuildSheetLayout(metadata, {
    ...layoutOptions,
    measurer: ctx,
    showLore: Boolean(loreKey && icons?.[loreKey]),
  });
  canvas.width = layout.physicalWidth;
  canvas.height = layout.physicalHeight;

  renderBuildSheetToContext(ctx, metadata, { ...layoutOptions, icons, brandImages });

  const rawPngBytes = await canvasToPngBytes(canvas);
  const bytes = embedBuildMetadataInPng(rawPngBytes, metadata);
  const blobBytes = new Uint8Array(bytes.byteLength);
  blobBytes.set(bytes);
  const blob = new Blob([blobBytes], { type: 'image/png' });
  const filename = suggestBuildSheetFilename(metadata);

  return {
    blob,
    bytes,
    filename,
    metadata,
  };
}

/**
 * Extracts `BuildSheetMetadataPayload` from a dropped/selected PNG `File`, `Blob`,
 * `ArrayBuffer`, or `Uint8Array`. Returns `null` if the input is not a PNG or has no
 * embedded `rbd:build.v1` chunk.
 */
export async function readBuildSheetFromBlob(
  fileOrBlob: Blob | ArrayBuffer | Uint8Array,
): Promise<BuildSheetMetadataPayload | null> {
  if (fileOrBlob instanceof Uint8Array) {
    return extractBuildMetadataFromPng(fileOrBlob);
  }
  if (fileOrBlob instanceof ArrayBuffer) {
    return extractBuildMetadataFromPng(new Uint8Array(fileOrBlob));
  }
  const buffer = await fileOrBlob.arrayBuffer();
  return extractBuildMetadataFromPng(new Uint8Array(buffer));
}
