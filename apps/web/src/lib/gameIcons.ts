import { buildIconManifest, type EntityCategory } from '@rbd/catalog';
import { loadImage } from './images';

/**
 * Game icons synced into `public/game-icons/` by `pnpm assets:sync`. They are not part of the
 * repository, so any of them can be missing.
 */
const ICON_PATHS: Partial<Record<EntityCategory, Record<string, string>>> =
  buildIconManifest().byCategory;

/** URLs that failed to load, so that they are not requested again. */
const missing = new Set<string>();

const toUrl = (iconPath: string): string => `${import.meta.env.BASE_URL}game-icons/${iconPath}`;

/** Undefined for unknown entities and for images known to be missing. */
export function getGameIconUrl(category: EntityCategory, slug: string): string | undefined {
  const paths = ICON_PATHS[category];
  if (!paths || !Object.hasOwn(paths, slug)) return undefined;
  const url = toUrl(paths[slug]!);
  return missing.has(url) ? undefined : url;
}

export function markGameIconMissing(url: string): void {
  missing.add(url);
}

/** Loads an icon for drawing on a canvas. Resolves to undefined if it is missing. */
export function loadGameIcon(iconPath: string): Promise<HTMLImageElement | undefined> {
  return loadImage(toUrl(iconPath));
}
