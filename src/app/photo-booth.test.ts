import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PHOTO_BOOTH_PREFERENCES,
  MemorySnapshotStore,
  PHOTO_BOOTH_LIMIT,
  PHOTO_BOOTH_PREFERENCES_KEY,
  downscaleSize,
  keepNewest,
  loadPreferences,
  parsePreferences,
  savePreferences,
  snapshotFileName,
  snapshotId,
  uniqueNames,
  zipFileName,
  type Snapshot,
} from './photo-booth';

const snapshot = (takenAt: number, id = `s${takenAt}`): Snapshot => ({
  id,
  takenAt,
  width: 300,
  height: 200,
  image: new Blob(['image']),
  thumbnail: new Blob(['thumb']),
});

describe('keepNewest (#169)', () => {
  it('keeps the newest ten, newest first, and returns the rest', () => {
    const items = Array.from({ length: 12 }, (_, i) => snapshot(i));
    const { kept, dropped } = keepNewest(items);
    expect(kept.map((s) => s.takenAt)).toEqual([11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
    expect(dropped.map((s) => s.takenAt)).toEqual([1, 0]);
  });

  it('orders snapshots taken in the same millisecond by id', () => {
    const { kept } = keepNewest([snapshot(5, 'a'), snapshot(5, 'b')]);
    expect(kept.map((s) => s.id)).toEqual(['b', 'a']);
  });
});

describe('MemorySnapshotStore', () => {
  it('adds, lists newest first, and drops the oldest past the limit', async () => {
    const store = new MemorySnapshotStore();
    expect(store.persistent).toBe(false);
    for (let i = 0; i <= PHOTO_BOOTH_LIMIT; i++) await store.add(snapshot(i));
    const list = await store.list();
    expect(list).toHaveLength(PHOTO_BOOTH_LIMIT);
    expect(list[0]!.takenAt).toBe(PHOTO_BOOTH_LIMIT);
    expect(list.some((s) => s.takenAt === 0)).toBe(false);
  });

  it('deletes one and clears all', async () => {
    const store = new MemorySnapshotStore();
    await store.add(snapshot(1));
    await store.add(snapshot(2));
    await store.delete('s1');
    expect((await store.list()).map((s) => s.id)).toEqual(['s2']);
    await store.clear();
    expect(await store.list()).toEqual([]);
  });
});

describe('snapshotId', () => {
  it('starts with the time so ids sort like snapshots', () => {
    expect(snapshotId(1000, () => 0.5)).toMatch(/^rs-/);
    expect(snapshotId(1000, () => 0)).not.toBe(snapshotId(1000, () => 0.99));
  });
});

describe('downscaleSize', () => {
  it('fits the long edge, keeping the aspect', () => {
    expect(downscaleSize(3000, 1500, 1200)).toEqual({ width: 1200, height: 600 });
    expect(downscaleSize(1000, 3000, 1200)).toEqual({ width: 400, height: 1200 });
  });

  it('never scales up, and keeps the full size without a long edge', () => {
    expect(downscaleSize(800, 600, 1200)).toEqual({ width: 800, height: 600 });
    expect(downscaleSize(3000, 2000, undefined)).toEqual({ width: 3000, height: 2000 });
  });

  it('keeps at least one pixel on a thin image', () => {
    expect(downscaleSize(3000, 1, 1200).height).toBe(1);
  });
});

describe('file names', () => {
  const time = new Date(2026, 11, 6, 9, 5, 7).getTime();

  it('names a download by local time, quality and format', () => {
    expect(snapshotFileName(time, 'web', 'png')).toBe('stick-bomb-2026-12-06-090507-web.png');
    expect(snapshotFileName(time, 'print', 'jpeg')).toBe('stick-bomb-2026-12-06-090507-print.jpg');
    expect(zipFileName(time)).toBe('stick-bombs-2026-12-06-090507.zip');
  });

  it('makes repeated names unique', () => {
    expect(uniqueNames(['a.png', 'b.png', 'a.png', 'a.png', 'c'])).toEqual([
      'a.png',
      'b.png',
      'a-2.png',
      'a-3.png',
      'c',
    ]);
  });
});

describe('preferences', () => {
  it('parses stored choices and falls back per field', () => {
    expect(parsePreferences('{"format":"jpeg","quality":"print"}')).toEqual({
      format: 'jpeg',
      quality: 'print',
    });
    expect(parsePreferences('{"format":"gif","quality":"print"}')).toEqual({
      format: 'png',
      quality: 'print',
    });
    expect(parsePreferences('{"format":"toString"}')).toEqual(DEFAULT_PHOTO_BOOTH_PREFERENCES);
    expect(parsePreferences('not json')).toEqual(DEFAULT_PHOTO_BOOTH_PREFERENCES);
    expect(parsePreferences(null)).toEqual(DEFAULT_PHOTO_BOOTH_PREFERENCES);
    expect(parsePreferences('[]')).toEqual(DEFAULT_PHOTO_BOOTH_PREFERENCES);
  });

  it('round-trips through storage and survives storage that throws', () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => void map.set(key, value),
    };
    savePreferences(storage, { format: 'webp', quality: 'print' });
    expect(map.has(PHOTO_BOOTH_PREFERENCES_KEY)).toBe(true);
    expect(loadPreferences(storage)).toEqual({ format: 'webp', quality: 'print' });

    const broken = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    expect(() => savePreferences(broken, DEFAULT_PHOTO_BOOTH_PREFERENCES)).not.toThrow();
    expect(loadPreferences(broken)).toEqual(DEFAULT_PHOTO_BOOTH_PREFERENCES);
    expect(loadPreferences(undefined)).toEqual(DEFAULT_PHOTO_BOOTH_PREFERENCES);
  });
});
