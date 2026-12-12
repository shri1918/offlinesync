/**
 * IndexedDB storage adapter (ADR-0016: native IndexedDB rather than a wrapper library).
 *
 * - Read-write transactions request `durability: 'strict'`, so a resolved local write has been flushed to
 *   disk where the browser supports it.
 * - The database version is managed automatically: when the store/index layout needed by this app version
 *   differs from what is on disk, the database is upgraded to the next version (other tabs running an
 *   older app version are told via `versionchange`, close their connection and call `onVersionChange`).
 * - Prefix and range queries map directly to `IDBKeyRange`, so key ordering and "rows with an invalid key
 *   are not in the index" are IndexedDB's own semantics (the in-memory adapter mirrors them).
 */
import type {
  Key,
  StorageAdapter,
  StorageLayout,
  StorageQuery,
  StorageTx,
  StoreDef,
  StoreName,
  StoreRows,
} from '@offline-sync/core';
import { StorageError } from '@offline-sync/core';

export interface IndexedDBAdapterOptions {
  /** Database name; use one per app (and per user if several users share a browser profile). */
  name: string;
  /** Injected for tests (e.g. fake-indexeddb); defaults to the browser's globals. */
  indexedDB?: IDBFactory;
  keyRange?: typeof IDBKeyRange;
  /**
   * Called when another tab upgrades the database for a newer app version. This connection is closed
   * first; the usual reaction is to reload the page. Without it, local operations in this tab fail with
   * STORAGE_UNAVAILABLE until reload.
   */
  onVersionChange?: () => void;
}

function request<T>(r: IDBRequest<T>): Promise<T> {
  const p = new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('IndexedDB request failed'));
  });
  // A failed request aborts its transaction, and the transaction's own promise reports that. When a
  // transaction is aborted, requests the caller no longer awaits reject too; that is not a separate
  // error, so keep it from surfacing as an unhandled rejection. Awaiting callers still get it.
  p.catch(() => undefined);
  return p;
}

function storageError(error: unknown, fallback: string): StorageError {
  const name = error instanceof DOMException || error instanceof Error ? error.name : '';
  if (name === 'QuotaExceededError') {
    return new StorageError('QUOTA_EXCEEDED', 'The browser storage quota is exhausted', undefined, {
      cause: error,
    });
  }
  return new StorageError(fallback, error instanceof Error ? error.message : String(error), undefined, {
    cause: error,
  });
}

const sameKeyPath = (a: string | readonly string[] | null, b: string | readonly string[]): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

export function indexedDBAdapter(options: IndexedDBAdapterOptions): StorageAdapter {
  const factory = options.indexedDB ?? (globalThis as { indexedDB?: IDBFactory }).indexedDB;
  const KeyRange = options.keyRange ?? (globalThis as { IDBKeyRange?: typeof IDBKeyRange }).IDBKeyRange;
  let db: IDBDatabase | null = null;
  let versionChanged = false;

  const requireDb = (): IDBDatabase => {
    if (versionChanged) {
      throw new StorageError(
        'STORAGE_UNAVAILABLE',
        'The local database was upgraded by a newer version of this app in another tab; reload the page',
      );
    }
    if (!db) throw new StorageError('STORAGE_UNAVAILABLE', 'Storage is not open');
    return db;
  };

  function openDb(version?: number, layout?: StorageLayout): Promise<IDBDatabase> {
    if (!factory || !KeyRange) {
      return Promise.reject(new StorageError('STORAGE_UNAVAILABLE', 'IndexedDB is not available here'));
    }
    return new Promise((resolve, reject) => {
      const req = version === undefined ? factory.open(options.name) : factory.open(options.name, version);
      req.onupgradeneeded = () => {
        if (!layout || !req.transaction) return;
        try {
          upgrade(req.result, req.transaction, layout.stores);
        } catch (error) {
          req.transaction.abort();
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(storageError(req.error, 'STORAGE_UNAVAILABLE'));
      req.onblocked = () => {
        // Another connection has not closed yet; it receives `versionchange` and closes, then we proceed.
      };
    });
  }

  function upgrade(database: IDBDatabase, tx: IDBTransaction, stores: readonly StoreDef[]): void {
    for (const def of stores) {
      let store: IDBObjectStore;
      if (database.objectStoreNames.contains(def.name)) {
        store = tx.objectStore(def.name);
        if (!sameKeyPath(store.keyPath, def.keyPath)) {
          throw new StorageError(
            'STORAGE_UNAVAILABLE',
            `Store ${def.name} has key path ${JSON.stringify(store.keyPath)}; refusing to drop its data`,
          );
        }
      } else {
        store = database.createObjectStore(def.name, { keyPath: def.keyPath as string | string[] });
      }
      const wanted = new Map(def.indexes.map((i) => [i.name, i.keyPath]));
      for (const existing of Array.from(store.indexNames)) {
        const kp = wanted.get(existing);
        if (kp === undefined || !sameKeyPath(store.index(existing).keyPath, kp)) store.deleteIndex(existing);
      }
      for (const [name, keyPath] of wanted) {
        if (!store.indexNames.contains(name)) store.createIndex(name, keyPath as string | string[]);
      }
    }
  }

  function matches(database: IDBDatabase, stores: readonly StoreDef[]): boolean {
    if (!stores.every((s) => database.objectStoreNames.contains(s.name))) return false;
    const tx = database.transaction(
      stores.map((s) => s.name),
      'readonly',
    );
    try {
      return stores.every((def) => {
        const store = tx.objectStore(def.name);
        if (!sameKeyPath(store.keyPath, def.keyPath)) return false;
        if (store.indexNames.length !== def.indexes.length) return false;
        return def.indexes.every(
          (i) => store.indexNames.contains(i.name) && sameKeyPath(store.index(i.name).keyPath, i.keyPath),
        );
      });
    } finally {
      tx.abort();
    }
  }

  function watch(database: IDBDatabase): IDBDatabase {
    database.onversionchange = () => {
      database.close();
      if (db === database) {
        db = null;
        versionChanged = true;
        options.onVersionChange?.();
      }
    };
    return database;
  }

  function toRange(q: StorageQuery): IDBKeyRange | undefined {
    if (q.prefix) return KeyRange!.bound([...q.prefix], [...q.prefix, []]);
    const r = q.range;
    if (!r) return undefined;
    if (r.lower !== undefined && r.upper !== undefined) {
      return KeyRange!.bound(r.lower, r.upper, r.lowerOpen ?? false, r.upperOpen ?? false);
    }
    if (r.lower !== undefined) return KeyRange!.lowerBound(r.lower, r.lowerOpen ?? false);
    if (r.upper !== undefined) return KeyRange!.upperBound(r.upper, r.upperOpen ?? false);
    return undefined;
  }

  function wrap(t: IDBTransaction, mode: 'readonly' | 'readwrite'): StorageTx {
    const source = (store: StoreName, index?: string): IDBObjectStore | IDBIndex => {
      const os = t.objectStore(store);
      return index ? os.index(index) : os;
    };
    const writable = (): void => {
      if (mode === 'readonly') throw new StorageError('TRANSACTION_FAILED', 'Readonly transaction');
    };
    return {
      get: <S extends StoreName>(store: S, key: Key) =>
        request(t.objectStore(store).get(key as IDBValidKey)) as Promise<StoreRows[S] | undefined>,
      put: async (store, row) => {
        writable();
        await request(t.objectStore(store).put(row));
      },
      delete: async (store, key) => {
        writable();
        await request(t.objectStore(store).delete(key as IDBValidKey));
      },
      query: async <S extends StoreName>(store: S, q: StorageQuery = {}) => {
        const src = source(store, q.index);
        const range = toRange(q);
        if (q.direction !== 'desc') {
          return (await request(src.getAll(range, q.limit))) as StoreRows[S][];
        }
        const out: StoreRows[S][] = [];
        await new Promise<void>((resolve, reject) => {
          const cur = src.openCursor(range, 'prev');
          cur.onerror = () => reject(cur.error ?? new Error('cursor failed'));
          cur.onsuccess = () => {
            const c = cur.result;
            if (!c || (q.limit !== undefined && out.length >= q.limit)) return resolve();
            out.push(c.value as StoreRows[S]);
            c.continue();
          };
        });
        return out;
      },
      count: (store, q = {}) => request(source(store, q.index).count(toRange(q))),
    };
  }

  return {
    name: 'indexeddb',
    id: `indexeddb:${options.name}`,
    capabilities: { durableCommit: true, sharedAcrossContexts: true },

    async open(layout) {
      if (db) return;
      versionChanged = false;
      // Open at the current version; upgrade only if this app's layout is not there yet. Retry if another
      // tab upgraded concurrently to a different layout.
      for (let attempt = 0; attempt < 5; attempt++) {
        const current = await openDb();
        if (matches(current, layout.stores)) {
          db = watch(current);
          return;
        }
        const next = current.version + 1;
        current.close();
        try {
          const upgraded = await openDb(next, layout);
          if (matches(upgraded, layout.stores)) {
            db = watch(upgraded);
            return;
          }
          upgraded.close();
        } catch (error) {
          if (error instanceof DOMException && error.name === 'VersionError') continue; // someone went first
          throw error instanceof StorageError ? error : storageError(error, 'STORAGE_UNAVAILABLE');
        }
      }
      throw new StorageError('STORAGE_UNAVAILABLE', 'Could not upgrade the local database');
    },

    async transaction(mode, stores, fn) {
      const database = requireDb();
      let t: IDBTransaction;
      try {
        t =
          mode === 'readwrite'
            ? database.transaction(stores as StoreName[], mode, { durability: 'strict' })
            : database.transaction(stores as StoreName[], mode);
      } catch (error) {
        throw storageError(error, 'STORAGE_UNAVAILABLE');
      }
      const done = new Promise<void>((resolve, reject) => {
        t.oncomplete = () => resolve();
        t.onabort = () =>
          reject(storageError(t.error ?? new Error('Transaction aborted'), 'TRANSACTION_FAILED'));
      });
      let result: Awaited<ReturnType<typeof fn>>;
      try {
        result = await fn(wrap(t, mode));
      } catch (error) {
        done.catch(() => undefined);
        try {
          t.abort();
        } catch {
          // already aborting because a request failed
        }
        throw error;
      }
      try {
        t.commit?.();
      } catch {
        // commit() is optional; the transaction auto-commits when idle
      }
      await done;
      return result;
    },

    close() {
      db?.close();
      db = null;
      return Promise.resolve();
    },

    async destroy() {
      db?.close();
      db = null;
      if (!factory) return;
      await new Promise<void>((resolve, reject) => {
        const req = factory.deleteDatabase(options.name);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(storageError(req.error, 'STORAGE_UNAVAILABLE'));
      });
    },
  };
}
