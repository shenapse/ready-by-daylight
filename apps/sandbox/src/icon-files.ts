import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';

/* Reading image files that somebody else may have made. */

const MAX_ICON_BYTES = 16 * 1024 * 1024;
/** The most a WebP image can have on one side. */
const MAX_ICON_SIDE = 16383;
const CONCURRENCY = 8;

export const hasCode = (error: unknown, ...codes: string[]): boolean =>
  codes.includes((error as NodeJS.ErrnoException | undefined)?.code ?? '');

const ascii = (bytes: Uint8Array, start: number, end: number): string =>
  Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1', start, end);

export type ImageType = 'png' | 'webp';

/** By the first bytes, whatever the file is called. 16 are enough. */
export function imageType(bytes: Uint8Array): ImageType | null {
  if (bytes.length > 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return 'webp';
  if (bytes.length > 8 && ascii(bytes, 0, 8) === '\x89PNG\r\n\x1a\n') return 'png';
  return null;
}

export const isWebp = (bytes: Uint8Array): boolean => imageType(bytes) === 'webp';

/** Reads up to `limit` bytes of a regular file. Never follows a link or waits on a pipe. */
export async function readRegularFile(path: string, limit = MAX_ICON_BYTES): Promise<Uint8Array<ArrayBuffer> | null> {
  try {
    // Opening a pipe can hang, so its type is checked first; the handle is checked again below.
    if (!(await lstat(path)).isFile()) return null;
    // Neither flag exists on Windows.
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > MAX_ICON_BYTES) return null;
      const bytes = new Uint8Array(Math.min(info.size, limit));
      let length = 0;
      while (length < bytes.length) {
        const { bytesRead } = await file.read(bytes, length, bytes.length - length, length);
        if (bytesRead === 0) break;
        length += bytesRead;
      }
      return bytes.subarray(0, length);
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
}

/**
 * Why `bytes` cannot be imported from a file with this extension, or null. Finds cut off and
 * mislabeled files. Only decoding finds the rest, which for WebP is left to the browser.
 */
export function imageProblem(bytes: Uint8Array | null, extension: string): string | null {
  if (!bytes) return 'cannot be read or is too large';
  const type = imageType(bytes);
  if (!type) return 'is not a PNG or WebP image';
  if (`.${type}` !== extension.toLowerCase()) return `is a ${type === 'png' ? 'PNG' : 'WebP'} image with the wrong extension`;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (type === 'webp') {
    const whole = view.getUint32(4, true) + 8 <= bytes.length && /^VP8[ LX]$/.test(ascii(bytes, 12, 16));
    return whole ? null : 'is a damaged WebP image';
  }
  if (bytes.length < 33 || ascii(bytes, 12, 16) !== 'IHDR') return 'is a damaged PNG image';
  const sides = [view.getUint32(16), view.getUint32(20)];
  if (sides.some((side) => side === 0)) return 'is a damaged PNG image';
  return sides.some((side) => side > MAX_ICON_SIDE) ? 'has too many pixels' : null;
}

export async function inBatches<T, R>(items: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let i = 0; i < items.length; i += CONCURRENCY) {
    results.push(...(await Promise.all(items.slice(i, i + CONCURRENCY).map(work))));
  }
  return results;
}
