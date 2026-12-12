import { StorageError } from '../errors.js';
import { cloneJson, stableStringify } from '../util/json.js';
import type { Key } from './keys.js';
import { compareKeys, extractKey, hasPrefix, inRange } from './keys.js';
import type { StoreName, StoreRows } from './rows.js';
import type { StorageAdapter, StorageLayout, StorageQuery, StorageTx, StoreDef } from './types.js';

type Row = Record<string, unknown>;
type Table = Map<string, Row>;

/**
 * The committed contents of an in-memory database. Share one between adapter instances to simulate an app
 * restart: a new adapter over the same database sees exactly what had been committed.
 */
export interface MemoryDatabase {
  tables: Map<StoreName, Table>;
  layout: StorageLayout | null;
}

export function createMemoryDatabase(): MemoryDatabase {
  return { tables: new Map(), layout: null };
}

export interface MemoryAdapterOptions {
  database?: MemoryDatabase;
}

/** In-memory StorageAdapter for tests, Node and SSR. Data is lost when the process exits. */
export function memoryAdapter(options: MemoryAdapterOptions = {}): StorageAdapter {
  const db = options.database ?? createMemoryDatabase();
  let defs: Map<StoreName, StoreDef> | null = null;
  let writeLock: Promise<void> = Promise.resolve();
  let closed = false;

  const requireOpen = (): Map<StoreName, StoreDef> => {
    if (!defs || closed) throw new StorageError('STORAGE_UNAVAILABLE', 'Storage is not open');
    return defs;
  };

  const encode = (k: Key): string => stableStringify(k);

  async function run<T>(
    mode: 'readonly' | 'readwrite',
    stores: readonly StoreName[],
    fn: (tx: StorageTx) => Promise<T>,
  ): Promise<T> {
    const storeDefs = requireOpen();
    const working = new Map<StoreName, Table>(); // copy-on-write tables of this transaction
    // Commits replace tables instead of mutating them, so holding references gives a stable snapshot.
    const snapshot = new Map<StoreName, Table>(stores.map((s) => [s, db.tables.get(s) ?? new Map()]));
    let active = true;

    const table = (store: StoreName, forWrite: boolean): Table => {
      if (!active) throw new StorageError('TRANSACTION_FAILED', 'Transaction is no longer active');
      if (!stores.includes(store)) {
        throw new StorageError('TRANSACTION_FAILED', `Store "${store}" is not part of this transaction`);
      }
      const own = working.get(store);
      if (own) return own;
      const committed = snapshot.get(store) ?? new Map<string, Row>();
      if (!forWrite) return committed;
      const copy = new Map(committed);
      working.set(store, copy);
      return copy;
    };

    const defOf = (store: StoreName): StoreDef => {
      const d = storeDefs.get(store);
      if (!d) throw new StorageError('TRANSACTION_FAILED', `Unknown store "${store}"`);
      return d;
    };

    const select = (store: StoreName, q: StorageQuery = {}): Row[] => {
      const def = defOf(store);
      const keyPath = q.index ? def.indexes.find((i) => i.name === q.index)?.keyPath : def.keyPath;
      if (keyPath === undefined) {
        throw new StorageError('TRANSACTION_FAILED', `Unknown index "${q.index}" on "${store}"`);
      }
      const entries: { key: Key; pk: Key; row: Row }[] = [];
      for (const row of table(store, false).values()) {
        const key = extractKey(row, keyPath);
        if (key === undefined) continue;
        if (q.prefix && !hasPrefix(key, q.prefix)) continue;
        if (q.range && !inRange(key, q.range)) continue;
        entries.push({ key, pk: extractKey(row, def.keyPath) as Key, row });
      }
      entries.sort((a, b) => compareKeys(a.key, b.key) || compareKeys(a.pk, b.pk));
      if (q.direction === 'desc') entries.reverse();
      const limited = q.limit !== undefined ? entries.slice(0, q.limit) : entries;
      return limited.map((e) => e.row);
    };

    const tx: StorageTx = {
      get: <S extends StoreName>(store: S, key: Key) => {
        const row = table(store, false).get(encode(key));
        return Promise.resolve(row ? (cloneJson(row) as unknown as StoreRows[S]) : undefined);
      },
      put: <S extends StoreName>(store: S, row: StoreRows[S]) => {
        if (mode === 'readonly') throw new StorageError('TRANSACTION_FAILED', 'Readonly transaction');
        const key = extractKey(row as unknown as Row, defOf(store).keyPath);
        if (key === undefined)
          throw new StorageError('TRANSACTION_FAILED', `Row has no valid key for "${store}"`);
        table(store, true).set(encode(key), cloneJson(row) as unknown as Row);
        return Promise.resolve();
      },
      delete: (store, key) => {
        if (mode === 'readonly') throw new StorageError('TRANSACTION_FAILED', 'Readonly transaction');
        table(store, true).delete(encode(key));
        return Promise.resolve();
      },
      query: <S extends StoreName>(store: S, q?: StorageQuery) =>
        Promise.resolve(select(store, q).map((r) => cloneJson(r) as unknown as StoreRows[S])),
      count: (store, q) => Promise.resolve(select(store, q).length),
    };

    try {
      const result = await fn(tx);
      active = false;
      for (const [store, t] of working) db.tables.set(store, t); // atomic commit
      return result;
    } finally {
      active = false;
    }
  }

  return {
    name: 'memory',
    capabilities: { durableCommit: false, sharedAcrossContexts: true },
    open(layout) {
      closed = false;
      defs = new Map(layout.stores.map((s) => [s.name, s]));
      // Indexes are computed on read, so a layout change needs no data migration here.
      db.layout = layout;
      return Promise.resolve();
    },
    transaction(mode, stores, fn) {
      if (mode === 'readonly') return run(mode, stores, fn);
      const next = writeLock.then(() => run(mode, stores, fn));
      writeLock = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    },
    close() {
      closed = true;
      return Promise.resolve();
    },
    destroy() {
      db.tables.clear();
      db.layout = null;
      defs = null;
      return Promise.resolve();
    },
  };
}
