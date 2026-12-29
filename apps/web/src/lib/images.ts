const images = new Map<string, Promise<HTMLImageElement | undefined>>();

/** Loads an image for drawing on a canvas, once per URL. Resolves to undefined if it is missing. */
export function loadImage(url: string): Promise<HTMLImageElement | undefined> {
  let image = images.get(url);
  if (!image) {
    image = new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => {
        // May have been a network error, so the next sheet tries again.
        images.delete(url);
        resolve(undefined);
      };
      img.src = url;
    });
    images.set(url, image);
  }
  return image;
}
