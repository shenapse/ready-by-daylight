import type { BrandImages } from '@rbd/sheet';
import { loadImage } from './images';

/** The brand's marks from `public/`, for the Build Sheet. */
export async function loadBrandImages(): Promise<BrandImages> {
  const [logo, favicon] = await Promise.all(
    ['logo.svg', 'favicon.svg'].map((file) => loadImage(`${import.meta.env.BASE_URL}${file}`)),
  );
  return { logo, favicon };
}
