/**
 * The Photo Booth (#169), the parts without a DOM: what a snapshot is, the store interface (with
 * an in-memory store for browsers without IndexedDB, and for tests), keeping the newest ten, the
 * download formats and sizes, file names, and the remembered download choice.
 *
 * A snapshot keeps one high resolution master (a transparent PNG) and a small thumbnail; downloads
 * are scaled down and converted from the master (`ui/photo-booth.ts`).
 */

export interface Snapshot {
  readonly id: string;
  /** When it was taken, ms since the epoch. */
  readonly takenAt: number;
  /** The master image's size, px. */
  readonly width: number;
  readonly height: number;
  /** The master: a transparent PNG. */
  readonly image: Blob;
  /** A small PNG for the Photo Booth's grid. */
  readonly thumbnail: Blob;
}

/** Where snapshots are kept. Every list is newest first. */
export interface SnapshotStore {
  /** False when snapshots last only until the page is closed (no IndexedDB). */
  readonly persistent: boolean;
  list(): Promise<Snapshot[]>;
  /** Adds `snapshot`, drops the oldest beyond {@link PHOTO_BOOTH_LIMIT}, and returns the list. */
  add(snapshot: Snapshot): Promise<Snapshot[]>;
  delete(id: string): Promise<void>;
  clear(): Promise<void>;
}

/** The Photo Booth keeps this many snapshots, newest first. */
export const PHOTO_BOOTH_LIMIT = 10;

/** Splits `items` into the newest `limit` (newest first) and the rest. */
export function keepNewest<T extends Pick<Snapshot, 'id' | 'takenAt'>>(
  items: readonly T[],
  limit = PHOTO_BOOTH_LIMIT,
): { kept: T[]; dropped: T[] } {
  const sorted = [...items].sort((a, b) => b.takenAt - a.takenAt || (a.id < b.id ? 1 : -1));
  return { kept: sorted.slice(0, limit), dropped: sorted.slice(limit) };
}

/** Snapshots for this page only. */
export class MemorySnapshotStore implements SnapshotStore {
  readonly persistent = false;
  private items: Snapshot[] = [];

  list(): Promise<Snapshot[]> {
    return Promise.resolve([...this.items]);
  }

  add(snapshot: Snapshot): Promise<Snapshot[]> {
    this.items = keepNewest([...this.items.filter((s) => s.id !== snapshot.id), snapshot]).kept;
    return this.list();
  }

  delete(id: string): Promise<void> {
    this.items = this.items.filter((s) => s.id !== id);
    return Promise.resolve();
  }

  clear(): Promise<void> {
    this.items = [];
    return Promise.resolve();
  }
}

/** A new snapshot id: time first, so ids sort like the snapshots. */
export function snapshotId(takenAt: number, random: () => number = Math.random): string {
  const suffix = Math.floor(random() * 0x100000000)
    .toString(36)
    .padStart(7, '0');
  return `${takenAt.toString(36)}-${suffix}`;
}

export type ImageFormat = 'png' | 'webp' | 'jpeg';
export type ImageQuality = 'web' | 'print';

export interface ImageFormatInfo {
  readonly label: string;
  readonly mime: string;
  readonly extension: string;
  /** Keeps the transparent background; JPEG gets white instead. */
  readonly transparent: boolean;
  /** Encoder quality for lossy formats (`canvas.toBlob`'s third argument). */
  readonly encoderQuality: number | undefined;
}

export const IMAGE_FORMATS: Readonly<Record<ImageFormat, ImageFormatInfo>> = {
  png: {
    label: 'PNG (transparent)',
    mime: 'image/png',
    extension: 'png',
    transparent: true,
    encoderQuality: undefined,
  },
  webp: {
    label: 'WebP (transparent, smaller)',
    mime: 'image/webp',
    extension: 'webp',
    transparent: true,
    encoderQuality: 0.92,
  },
  jpeg: {
    label: 'JPEG (white background)',
    mime: 'image/jpeg',
    extension: 'jpg',
    transparent: false,
    encoderQuality: 0.92,
  },
};

export interface ImageQualityInfo {
  readonly label: string;
  /** The download's longest edge, px; undefined: the master's full size. */
  readonly longEdge: number | undefined;
}

/** Long edge of the stored master, px: 10 inches at 300 dpi. */
export const MASTER_LONG_EDGE = 3000;
/** Long edge of a Web download, px. */
export const WEB_LONG_EDGE = 1200;
/** Long edge of the stored thumbnail, px. */
export const THUMBNAIL_LONG_EDGE = 320;

export const IMAGE_QUALITIES: Readonly<Record<ImageQuality, ImageQualityInfo>> = {
  web: { label: `Web (${WEB_LONG_EDGE} px)`, longEdge: WEB_LONG_EDGE },
  print: { label: `Print (full size, up to ${MASTER_LONG_EDGE} px)`, longEdge: undefined },
};

/** `width × height` scaled so the long edge is at most `longEdge`; never scaled up. */
export function downscaleSize(
  width: number,
  height: number,
  longEdge: number | undefined,
): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longEdge === undefined || longest <= longEdge) return { width, height };
  const scale = longEdge / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

const pad = (n: number) => String(n).padStart(2, '0');
/** Local `YYYY-MM-DD-HHMMSS`. */
function stamp(time: number): string {
  const d = new Date(time);
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-` +
    `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  );
}

/** A download's file name, e.g. `stick-bomb-2026-12-06-134531-web.png`. */
export function snapshotFileName(
  takenAt: number,
  quality: ImageQuality,
  format: ImageFormat,
): string {
  return `stick-bomb-${stamp(takenAt)}-${quality}.${IMAGE_FORMATS[format].extension}`;
}

/** Names unique within one zip: a repeat gets `-2`, `-3`… before its extension. */
export function uniqueNames(names: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return names.map((name) => {
    const count = (seen.get(name) ?? 0) + 1;
    seen.set(name, count);
    if (count === 1) return name;
    const dot = name.lastIndexOf('.');
    return dot < 0 ? `${name}-${count}` : `${name.slice(0, dot)}-${count}${name.slice(dot)}`;
  });
}

/** The zip of several downloads. */
export function zipFileName(now: number): string {
  return `stick-bombs-${stamp(now)}.zip`;
}

/** The download choice the Photo Booth remembers. */
export interface PhotoBoothPreferences {
  readonly format: ImageFormat;
  readonly quality: ImageQuality;
}

export const DEFAULT_PHOTO_BOOTH_PREFERENCES: PhotoBoothPreferences = {
  format: 'png',
  quality: 'web',
};

/** `localStorage` key for {@link PhotoBoothPreferences}. */
export const PHOTO_BOOTH_PREFERENCES_KEY = 'stickphysics.photo-booth';

const isFormat = (value: unknown): value is ImageFormat =>
  typeof value === 'string' && Object.hasOwn(IMAGE_FORMATS, value);
const isQuality = (value: unknown): value is ImageQuality =>
  typeof value === 'string' && Object.hasOwn(IMAGE_QUALITIES, value);

/** Reads stored preferences; anything missing or unknown falls back to the default. */
export function parsePreferences(text: string | null | undefined): PhotoBoothPreferences {
  let value: unknown;
  try {
    value = text ? JSON.parse(text) : undefined;
  } catch {
    value = undefined;
  }
  const record =
    typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  return {
    format: isFormat(record.format) ? record.format : DEFAULT_PHOTO_BOOTH_PREFERENCES.format,
    quality: isQuality(record.quality) ? record.quality : DEFAULT_PHOTO_BOOTH_PREFERENCES.quality,
  };
}

export type PreferenceStorage = Pick<Storage, 'getItem' | 'setItem'>;

export function loadPreferences(storage: PreferenceStorage | undefined): PhotoBoothPreferences {
  try {
    return parsePreferences(storage?.getItem(PHOTO_BOOTH_PREFERENCES_KEY));
  } catch {
    return DEFAULT_PHOTO_BOOTH_PREFERENCES;
  }
}

/** Remembers `preferences`; does nothing where storage fails. */
export function savePreferences(
  storage: PreferenceStorage | undefined,
  preferences: PhotoBoothPreferences,
): void {
  try {
    storage?.setItem(PHOTO_BOOTH_PREFERENCES_KEY, JSON.stringify(preferences));
  } catch {
    // Blocked site data: the choice lasts for this page only.
  }
}
