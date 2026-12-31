import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BRAND_FILES } from './audit.js';

export const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const repoRoot = path.resolve(packageDir, '../..');

/** The brand's marks as they are in the repository. */
export const readBrandFiles = (): Map<string, Uint8Array> =>
  new Map(BRAND_FILES.map((file) => [file, fs.readFileSync(path.join(repoRoot, 'apps/web/public', file))]));
