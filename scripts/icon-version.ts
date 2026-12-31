import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * The address of a file in `publicDir` with a hash of its contents. Browsers, above all on phones,
 * keep a site's icon by its address for a long time, whatever the cache headers say. So a new icon
 * needs a new address.
 */
export function versionedIcon(publicDir: string, file: string): string {
  const hash = createHash('sha256').update(readFileSync(path.join(publicDir, file))).digest('hex');
  return `/${file}?v=${hash.slice(0, 8)}`;
}

/** A Vite plugin that versions the icons which index.html links to. A missing file fails the build. */
export const versionIcons = (publicDir: string) => ({
  name: 'rbd-version-icons',
  transformIndexHtml: (html: string): string =>
    html.replace(
      /(<link rel="(?:icon|apple-touch-icon)" href=")\/([^"?]+)"/g,
      (_link, start: string, file: string) => `${start}${versionedIcon(publicDir, file)}"`,
    ),
});
