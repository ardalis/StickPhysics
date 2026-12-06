import { crc32 } from './zip';

/**
 * Print resolution in downloaded images (#169). Canvas-encoded PNG and JPEG files carry no (or a
 * 96 dpi) resolution, so document editors would place a 3000 px "print" image about 31 inches
 * wide. These patch the files to say 300 dpi: a PNG `pHYs` chunk, a JPEG JFIF density. WebP has
 * no standard density field and is left as it is.
 */

export const PRINT_DPI = 300;
const INCHES_PER_METRE = 1 / 0.0254;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const ascii = (text: string) => new TextEncoder().encode(text);

/** `png` with its resolution set to `dpi` (an existing `pHYs` is replaced). Not a PNG: unchanged. */
export function setPngDpi(png: Uint8Array, dpi = PRINT_DPI): Uint8Array {
  if (png.length < 33 || PNG_SIGNATURE.some((b, i) => png[i] !== b)) return png;
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  // Drop any pHYs; insert ours right after IHDR (the first chunk, 8 + 25 bytes in).
  const parts: Uint8Array[] = [png.subarray(0, 33)];
  let at = 33;
  while (at + 12 <= png.length) {
    const length = view.getUint32(at);
    const end = at + 12 + length;
    if (end > png.length) return png; // malformed: leave it
    const type = String.fromCharCode(...png.subarray(at + 4, at + 8));
    if (type !== 'pHYs') parts.push(png.subarray(at, end));
    at = end;
  }
  const chunk = new Uint8Array(21);
  const c = new DataView(chunk.buffer);
  const perMetre = Math.round(dpi * INCHES_PER_METRE);
  c.setUint32(0, 9);
  chunk.set(ascii('pHYs'), 4);
  c.setUint32(8, perMetre);
  c.setUint32(12, perMetre);
  chunk[16] = 1; // unit: metre
  c.setUint32(17, crc32(chunk.subarray(4, 17)));
  parts.splice(1, 0, chunk);
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** `jpeg` with its JFIF density set to `dpi` (a JFIF header is added if missing). */
export function setJpegDpi(jpeg: Uint8Array, dpi = PRINT_DPI): Uint8Array {
  if (jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return jpeg;
  const density = Math.min(Math.round(dpi), 0xffff);
  const isJfif =
    jpeg.length >= 18 &&
    jpeg[2] === 0xff &&
    jpeg[3] === 0xe0 &&
    String.fromCharCode(...jpeg.subarray(6, 11)) === 'JFIF\0';
  if (isJfif) {
    const out = jpeg.slice();
    const view = new DataView(out.buffer);
    out[13] = 1; // units: dots per inch
    view.setUint16(14, density);
    view.setUint16(16, density);
    return out;
  }
  const app0 = new Uint8Array(18);
  const view = new DataView(app0.buffer);
  app0.set([0xff, 0xe0, 0x00, 0x10]);
  app0.set(ascii('JFIF\0'), 4);
  app0.set([1, 1, 1], 9); // version 1.01, units: dots per inch
  view.setUint16(12, density);
  view.setUint16(14, density);
  // Thumbnail width and height: 0.
  const out = new Uint8Array(jpeg.length + app0.length);
  out.set(jpeg.subarray(0, 2));
  out.set(app0, 2);
  out.set(jpeg.subarray(2), 2 + app0.length);
  return out;
}
