import { MemorySnapshotStore, keepNewest, type Snapshot, type SnapshotStore } from './photo-booth';

/**
 * The Photo Booth's snapshots in IndexedDB (#169): blobs, so ten 3000 px images fit where
 * `localStorage`'s few megabytes of strings would not. Kept per site, in this browser only.
 */

const DB_NAME = 'stickphysics';
const DB_VERSION = 1;
const STORE = 'snapshots';

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
  });
}

function isSnapshot(value: unknown): value is Snapshot {
  if (typeof value !== 'object' || value === null) return false;
  const s = value as Record<string, unknown>;
  return (
    typeof s.id === 'string' &&
    typeof s.takenAt === 'number' &&
    typeof s.width === 'number' &&
    typeof s.height === 'number' &&
    s.image instanceof Blob &&
    s.thumbnail instanceof Blob
  );
}

class IndexedDbSnapshotStore implements SnapshotStore {
  readonly persistent = true;

  constructor(private readonly db: IDBDatabase) {}

  async list(): Promise<Snapshot[]> {
    const tx = this.db.transaction(STORE, 'readonly');
    const all = await request(tx.objectStore(STORE).getAll());
    return keepNewest(all.filter(isSnapshot), Infinity).kept;
  }

  async add(snapshot: Snapshot): Promise<Snapshot[]> {
    const tx = this.db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    store.put(snapshot);
    const all = (await request(store.getAll())).filter(isSnapshot);
    const { kept, dropped } = keepNewest(all);
    for (const old of dropped) store.delete(old.id);
    await done(tx);
    return kept;
  }

  async delete(id: string): Promise<void> {
    const tx = this.db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(id);
    await done(tx);
  }

  async clear(): Promise<void> {
    const tx = this.db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).clear();
    await done(tx);
  }
}

/**
 * Opens the snapshot store. Where IndexedDB is missing or refuses (blocked site data, some private
 * windows), snapshots last for this page only.
 */
export async function openSnapshotStore(): Promise<SnapshotStore> {
  try {
    const factory = globalThis.indexedDB;
    if (!factory) return new MemorySnapshotStore();
    const open = factory.open(DB_NAME, DB_VERSION);
    open.onupgradeneeded = () => {
      if (!open.result.objectStoreNames.contains(STORE)) {
        open.result.createObjectStore(STORE, { keyPath: 'id' });
      }
    };
    const db = await request(open);
    // Another tab upgrading the database later: let it, and fall back to nothing here.
    db.onversionchange = () => db.close();
    const store = new IndexedDbSnapshotStore(db);
    await store.list(); // fails now, not on the first snapshot, if the store is unusable
    return store;
  } catch (error) {
    console.warn(
      'StickPhysics: Photo Booth storage unavailable; snapshots last for this page',
      error,
    );
    return new MemorySnapshotStore();
  }
}
