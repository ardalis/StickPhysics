import { describe, expect, it } from 'vitest';
import { setJpegDpi, setPngDpi } from './image-density';
import { crc32 } from './zip';

const ascii = (text: string) => new TextEncoder().encode(text);

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(ascii(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function png(...chunks: Uint8Array[]): Uint8Array {
  const parts = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), ...chunks];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Chunk types in order, checking every CRC. */
function chunks(file: Uint8Array) {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const found: { type: string; data: Uint8Array }[] = [];
  for (let at = 8; at < file.length;) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(...file.subarray(at + 4, at + 8));
    expect(view.getUint32(at + 8 + length)).toBe(crc32(file.subarray(at + 4, at + 8 + length)));
    found.push({ type, data: file.subarray(at + 8, at + 8 + length) });
    at += 12 + length;
  }
  return found;
}

const ihdr = chunk('IHDR', new Uint8Array(13));
const idat = chunk('IDAT', new Uint8Array([1, 2, 3]));
const iend = chunk('IEND', new Uint8Array());

describe('setPngDpi (#169)', () => {
  it('adds a pHYs chunk after IHDR saying 300 dpi', () => {
    const out = chunks(setPngDpi(png(ihdr, idat, iend)));
    expect(out.map((c) => c.type)).toEqual(['IHDR', 'pHYs', 'IDAT', 'IEND']);
    const phys = new DataView(out[1]!.data.buffer, out[1]!.data.byteOffset, 9);
    expect(phys.getUint32(0)).toBe(11811); // 300 / 0.0254
    expect(phys.getUint32(4)).toBe(11811);
    expect(phys.getUint8(8)).toBe(1);
  });

  it('replaces an existing pHYs', () => {
    const old = chunk('pHYs', new Uint8Array(9));
    const out = chunks(setPngDpi(png(ihdr, old, idat, iend), 150));
    expect(out.map((c) => c.type)).toEqual(['IHDR', 'pHYs', 'IDAT', 'IEND']);
    expect(new DataView(out[1]!.data.buffer, out[1]!.data.byteOffset).getUint32(0)).toBe(5906);
  });

  it('leaves anything else alone', () => {
    const notPng = new Uint8Array([1, 2, 3]);
    expect(setPngDpi(notPng)).toBe(notPng);
  });
});

describe('setJpegDpi (#169)', () => {
  it('sets the density of an existing JFIF header', () => {
    const jfif = new Uint8Array([
      0xff,
      0xd8,
      0xff,
      0xe0,
      0,
      16,
      ...ascii('JFIF\0'),
      1,
      1,
      0,
      0,
      1,
      0,
      1,
      0,
      0,
      0xff,
      0xd9,
    ]);
    const out = setJpegDpi(jfif);
    expect(out.length).toBe(jfif.length);
    expect(out[13]).toBe(1);
    expect((out[14]! << 8) | out[15]!).toBe(300);
    expect((out[16]! << 8) | out[17]!).toBe(300);
    expect(jfif[13]).toBe(0); // the input is not changed
  });

  it('adds a JFIF header when there is none', () => {
    const bare = new Uint8Array([0xff, 0xd8, 0xff, 0xdb, 0, 2, 0xff, 0xd9]);
    const out = setJpegDpi(bare);
    expect([...out.subarray(0, 4)]).toEqual([0xff, 0xd8, 0xff, 0xe0]);
    expect(String.fromCharCode(...out.subarray(6, 11))).toBe('JFIF\0');
    expect(out[13]).toBe(1);
    expect((out[14]! << 8) | out[15]!).toBe(300);
    expect([...out.subarray(20)]).toEqual([...bare.subarray(2)]);
  });

  it('leaves anything else alone', () => {
    const notJpeg = new Uint8Array([0, 1, 2, 3]);
    expect(setJpegDpi(notJpeg)).toBe(notJpeg);
  });
});
