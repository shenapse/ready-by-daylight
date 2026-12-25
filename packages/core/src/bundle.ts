import { strToU8, unzipSync, type Zippable, zipSync } from 'fflate';
import { MANIFEST_PATH, normalizeWorkspacePath } from './paths.js';
import type { BalancingFileMap } from './types.js';
import { compareStrings } from './util.js';

export const BUNDLE_LIMITS = {
  maxFiles: 500,
  maxFileBytes: 512 * 1024,
  maxTotalBytes: 8 * 1024 * 1024,
} as const;

export type BundleErrorCode =
  | 'invalid_zip'
  | 'unsafe_path'
  | 'duplicate_path'
  | 'too_many_files'
  | 'file_too_large'
  | 'bundle_too_large'
  | 'invalid_encoding'
  | 'missing_manifest';

export class BundleError extends Error {
  override readonly name = 'BundleError';

  constructor(
    readonly code: BundleErrorCode,
    message: string,
    /** The offending path, exactly as stored in the archive. */
    readonly path?: string,
  ) {
    super(message);
  }
}

/** Enforces path safety, uniqueness and size limits while files are added one by one. */
class BundleGuard {
  readonly #paths = new Set<string>();
  #totalBytes = 0;

  admit(path: string, bytes: number): string {
    const normalized = normalizeWorkspacePath(path);
    if (!normalized) {
      throw new BundleError('unsafe_path', `Unsafe path in bundle: ${JSON.stringify(path)}`, path);
    }
    if (this.#paths.has(normalized)) {
      throw new BundleError('duplicate_path', `Bundle contains ${normalized} more than once`, path);
    }
    this.#paths.add(normalized);
    if (this.#paths.size > BUNDLE_LIMITS.maxFiles) {
      throw new BundleError('too_many_files', `Bundle has more than ${BUNDLE_LIMITS.maxFiles} files`);
    }
    if (bytes > BUNDLE_LIMITS.maxFileBytes) {
      throw new BundleError('file_too_large', `${normalized} exceeds ${BUNDLE_LIMITS.maxFileBytes} bytes`, path);
    }
    this.#totalBytes += bytes;
    if (this.#totalBytes > BUNDLE_LIMITS.maxTotalBytes) {
      throw new BundleError('bundle_too_large', `Bundle exceeds ${BUNDLE_LIMITS.maxTotalBytes} bytes uncompressed`);
    }
    return normalized;
  }
}

/** Throws a {@link BundleError} when the files could not be packed: an unsafe path, or too many or too large files. */
export function requireBundleLimits(files: BalancingFileMap): void {
  const guard = new BundleGuard();
  for (const [path, text] of Object.entries(files)) guard.admit(path, strToU8(text).length);
}

/** Zips a workspace. The same files always produce the same bytes. */
export function packBundleZip(files: BalancingFileMap): Uint8Array {
  const guard = new BundleGuard();
  const entries: Zippable = {};
  for (const path of Object.keys(files).sort(compareStrings)) {
    const bytes = strToU8(files[path]!);
    entries[guard.admit(path, bytes.length)] = bytes;
  }
  if (!Object.hasOwn(entries, MANIFEST_PATH)) throw missingManifest();
  return zipSync(entries, { level: 9, mtime: new Date(1980, 0, 1) });
}

/**
 * Unzips an untrusted bundle. Limits are checked against the declared sizes before anything is
 * inflated, and fflate never writes past the declared size, so a zip bomb cannot exhaust memory.
 */
export function unpackBundleZip(zipBytes: Uint8Array): BalancingFileMap {
  const guard = new BundleGuard();
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(zipBytes, {
      filter: ({ name, size, originalSize }) => {
        if (name.endsWith('/')) {
          if (!normalizeWorkspacePath(name)) guard.admit(name, 0);
          return false;
        }
        if (isArchiverJunk(name)) return false;
        // Stored entries are copied by their compressed size, whatever the original size claims.
        guard.admit(name, Math.max(size, originalSize));
        return true;
      },
    });
  } catch (error) {
    if (error instanceof BundleError) throw error;
    throw new BundleError('invalid_zip', `Not a readable ZIP file: ${(error as Error).message}`);
  }

  const decoder = new TextDecoder('utf-8', { fatal: true });
  const files: BalancingFileMap = {};
  for (const [name, bytes] of Object.entries(entries)) {
    try {
      files[normalizeWorkspacePath(name)!] = decoder.decode(bytes);
    } catch {
      throw new BundleError('invalid_encoding', `${name} is not valid UTF-8 text`, name);
    }
  }
  return stripWrapperFolder(files);
}

const isArchiverJunk = (name: string): boolean =>
  name.startsWith('__MACOSX/') || /(?:^|\/)(?:\.DS_Store|Thumbs\.db)$/.test(name);

/** Zipping a folder usually nests everything under that folder's name; accept that too. */
function stripWrapperFolder(files: BalancingFileMap): BalancingFileMap {
  if (Object.hasOwn(files, MANIFEST_PATH)) return files;
  const paths = Object.keys(files);
  const prefix = `${paths[0]?.split('/')[0]}/`;
  if (!Object.hasOwn(files, prefix + MANIFEST_PATH) || !paths.every((p) => p.startsWith(prefix))) {
    throw missingManifest();
  }
  return Object.fromEntries(paths.map((path) => [path.slice(prefix.length), files[path]!]));
}

const missingManifest = (): BundleError =>
  new BundleError('missing_manifest', `Bundle has no ${MANIFEST_PATH} at its root`);
