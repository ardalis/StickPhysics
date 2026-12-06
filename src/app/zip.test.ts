import { describe, expect, it } from 'vitest';
import { crc32, createZip, dosDateTime } from './zip';

const bytes = (text: string) => new TextEncoder().encode(text);

/** Reads a stored zip through its central directory, as an unzip tool would. */
function readZip(zip: Uint8Array) {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const end = zip.length - 22;
  expect(view.getUint32(end, true)).toBe(0x06054b50);
  const count = view.getUint16(end + 10, true);
  const centralSize = view.getUint32(end + 12, true);
  let at = view.getUint32(end + 16, true);
  expect(at + centralSize).toBe(end);
  const decoder = new TextDecoder();
  const entries: { name: string; data: Uint8Array; crc: number; method: number }[] = [];
  for (let i = 0; i < count; i++) {
    expect(view.getUint32(at, true)).toBe(0x02014b50);
    const method = view.getUint16(at + 10, true);
    const crc = view.getUint32(at + 16, true);
    const size = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const offset = view.getUint32(at + 42, true);
    const name = decoder.decode(zip.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength;
    // The local header repeats the name and sizes, then the data follows.
    expect(view.getUint32(offset, true)).toBe(0x04034b50);
    expect(view.getUint32(offset + 18, true)).toBe(size);
    const localName = view.getUint16(offset + 26, true);
    const start = offset + 30 + localName;
    entries.push({ name, data: zip.slice(start, start + size), crc, method });
  }
  return entries;
}

describe('crc32 (#169)', () => {
  it('matches known values', () => {
    expect(crc32(new Uint8Array())).toBe(0);
    expect(crc32(bytes('123456789'))).toBe(0xcbf43926);
    expect(crc32(bytes('The quick brown fox jumps over the lazy dog'))).toBe(0x414fa339);
  });
});

describe('dosDateTime', () => {
  it('packs local date and time with 2 s resolution', () => {
    const { date, time } = dosDateTime(new Date(2026, 11, 6, 13, 45, 31));
    expect(date).toBe(((2026 - 1980) << 9) | (12 << 5) | 6);
    expect(time).toBe((13 << 11) | (45 << 5) | 15);
  });

  it('clamps years before 1980', () => {
    expect(dosDateTime(new Date(1970, 0, 1)).date >> 9).toBe(0);
  });
});

describe('createZip (#169)', () => {
  it('stores every entry so it reads back unchanged', () => {
    const a = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 255]);
    const b = bytes('second file');
    const zip = createZip([
      { name: 'one.png', data: a },
      { name: 'two.txt', data: b },
    ]);
    const entries = readZip(zip);
    expect(entries.map((e) => e.name)).toEqual(['one.png', 'two.txt']);
    expect([...entries[0]!.data]).toEqual([...a]);
    expect(new TextDecoder().decode(entries[1]!.data)).toBe('second file');
    expect(entries.map((e) => e.method)).toEqual([0, 0]);
    expect(entries[1]!.crc).toBe(crc32(b));
  });

  it('writes an empty archive as just the end record', () => {
    const zip = createZip([]);
    expect(zip.length).toBe(22);
    expect(readZip(zip)).toEqual([]);
  });
});
