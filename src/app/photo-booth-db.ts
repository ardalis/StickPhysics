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

/** A newer version of the page in another tab upgraded the database: reload to use it. */
export class SnapshotStoreClosedError extends Error {
  constructor() {
    super('The Photo Booth storage was upgraded by another tab');
    this.name = 'SnapshotStoreClosedError';
  }
}

class IndexedDbSnapshotStore implements SnapshotStore {
  readonly persistent = true;

  /** Set once another tab (a newer version of the page) upgrades the database. */
  private closed = false;

  constructor(private readonly db: IDBDatabase) {
    // Let the upgrade happen; this page's store then refuses with a reason it can show.
    db.onversionchange = () => {
      this.closed = true;
      db.close();
    };
  }

  private transaction(mode: IDBTransactionMode): IDBTransaction {
    if (this.closed) throw new SnapshotStoreClosedError();
    return this.db.transaction(STORE, mode);
  }

  async list(): Promise<Snapshot[]> {
    const tx = this.transaction('readonly');
    const all = await request(tx.objectStore(STORE).getAll());
    return keepNewest(all.filter(isSnapshot), Infinity).kept;
  }

  async add(snapshot: Snapshot): Promise<Snapshot[]> {
    const tx = this.transaction('readwrite');
    const store = tx.objectStore(STORE);
    store.put(snapshot);
    const all = (await request(store.getAll())).filter(isSnapshot);
    const { kept, dropped } = keepNewest(all);
    for (const old of dropped) store.delete(old.id);
    await done(tx);
    return kept;
  }

  async delete(id: string): Promise<void> {
    const tx = this.transaction('readwrite');
    tx.objectStore(STORE).delete(id);
    await done(tx);
  }

  async clear(): Promise<void> {
    const tx = this.transaction('readwrite');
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
