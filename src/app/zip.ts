/**
 * A minimal zip writer (#169): several Photo Booth images download as one file instead of one
 * browser download prompt per image. Entries are stored, not deflated (PNG, WebP and JPEG are
 * already compressed). No zip64: each entry and the whole archive must stay under 4 GiB, far above
 * ten 3000 px images.
 */

export interface ZipEntry {
  /** Path inside the archive; plain ASCII file names here. */
  readonly name: string;
  readonly data: Uint8Array;
  /** Modification time written to the entry (local time, as zip readers expect). */
  readonly modified?: Date;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** CRC-32 (IEEE 802.3), as zip uses it. */
export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** MS-DOS date and time fields (2 s resolution, 1980–2107). */
export function dosDateTime(date: Date): { time: number; date: number } {
  const year = Math.min(Math.max(date.getFullYear(), 1980), 2107);
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

const LOCAL_HEADER = 30;
const CENTRAL_HEADER = 46;
const END_RECORD = 22;
/** "Version needed to extract": 2.0. */
const VERSION = 20;
/** General purpose flag bit 11: names are UTF-8. */
const UTF8_FLAG = 0x0800;

/** Builds a zip archive holding `entries`, stored. */
export function createZip(entries: readonly ZipEntry[]): Uint8Array {
  const encoder = new TextEncoder();
  const prepared = entries.map((entry) => ({
    name: encoder.encode(entry.name),
    data: entry.data,
    crc: crc32(entry.data),
    stamp: dosDateTime(entry.modified ?? new Date()),
    offset: 0,
  }));

  let size = END_RECORD;
  for (const p of prepared)
    size += LOCAL_HEADER + CENTRAL_HEADER + 2 * p.name.length + p.data.length;
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  let at = 0;

  const writeCommon = (p: (typeof prepared)[number]) => {
    view.setUint16(at, VERSION, true);
    view.setUint16(at + 2, UTF8_FLAG, true);
    view.setUint16(at + 4, 0, true); // method: stored
    view.setUint16(at + 6, p.stamp.time, true);
    view.setUint16(at + 8, p.stamp.date, true);
    view.setUint32(at + 10, p.crc, true);
    view.setUint32(at + 14, p.data.length, true); // compressed size
    view.setUint32(at + 18, p.data.length, true); // uncompressed size
    view.setUint16(at + 22, p.name.length, true);
    view.setUint16(at + 24, 0, true); // extra field length
    at += 26;
  };

  for (const p of prepared) {
    p.offset = at;
    view.setUint32(at, 0x04034b50, true);
    at += 4;
    writeCommon(p);
    out.set(p.name, at);
    at += p.name.length;
    out.set(p.data, at);
    at += p.data.length;
  }

  const centralStart = at;
  for (const p of prepared) {
    view.setUint32(at, 0x02014b50, true);
    view.setUint16(at + 4, VERSION, true); // version made by
    at += 6;
    writeCommon(p);
    view.setUint16(at, 0, true); // comment length
    view.setUint16(at + 2, 0, true); // disk number start
    view.setUint16(at + 4, 0, true); // internal attributes
    view.setUint32(at + 6, 0, true); // external attributes
    view.setUint32(at + 10, p.offset, true);
    at += 14;
    out.set(p.name, at);
    at += p.name.length;
  }
  const centralSize = at - centralStart;

  view.setUint32(at, 0x06054b50, true);
  view.setUint16(at + 4, 0, true); // this disk
  view.setUint16(at + 6, 0, true); // disk with the central directory
  view.setUint16(at + 8, prepared.length, true);
  view.setUint16(at + 10, prepared.length, true);
  view.setUint32(at + 12, centralSize, true);
  view.setUint32(at + 16, centralStart, true);
  view.setUint16(at + 20, 0, true); // comment length
  return out;
}
