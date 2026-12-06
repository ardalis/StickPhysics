/**
 * Scaling and encoding images with a 2D canvas (#169): thumbnails at capture, and Photo Booth
 * downloads at a smaller size or in another format.
 */

/** Anything a 2D canvas can draw that knows its size (a canvas or an `ImageBitmap`). */
export type SizedImage = CanvasImageSource & { readonly width: number; readonly height: number };

/**
 * Draws `source` at `width × height` on a new canvas. A large reduction halves the image in steps
 * first, so a 3000 px master scales down smoothly instead of skipping pixels. `background` fills
 * behind it (JPEG has no transparency).
 */
export function scaleImage(
  source: SizedImage,
  width: number,
  height: number,
  background?: string,
): HTMLCanvasElement {
  let current: SizedImage = source;
  while (current.width / 2 >= width && current.height / 2 >= height) {
    const half = document.createElement('canvas');
    half.width = Math.max(1, Math.floor(current.width / 2));
    half.height = Math.max(1, Math.floor(current.height / 2));
    const ctx = context(half);
    ctx.drawImage(current, 0, 0, half.width, half.height);
    if (current !== source) releaseCanvas(current as HTMLCanvasElement);
    current = half;
  }
  const out = document.createElement('canvas');
  out.width = width;
  out.height = height;
  const ctx = context(out);
  if (background) {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, width, height);
  }
  ctx.drawImage(current, 0, 0, width, height);
  if (current !== source) releaseCanvas(current as HTMLCanvasElement);
  return out;
}

/**
 * Frees a canvas's pixels now. Safari caps the memory all canvases may hold and frees a dropped
 * one only when garbage is collected, so a run of large exports could otherwise fail.
 */
export function releaseCanvas(canvas: HTMLCanvasElement): void {
  canvas.width = 0;
  canvas.height = 0;
}

function context(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('StickPhysics: 2D canvas unavailable');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  return ctx;
}

/**
 * Encodes `canvas`. A browser that cannot encode `type` (WebP in some Safari versions) returns
 * PNG; the blob's `type` says which it is.
 */
export function canvasToBlob(
  canvas: HTMLCanvasElement,
  type = 'image/png',
  quality?: number,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('StickPhysics: image encoding failed'))),
      type,
      quality,
    );
  });
}
