import type { Key, KeyRange } from './keys.js';
import type { StoreName, StoreRows } from './rows.js';

export interface IndexDef {
  name: string;
  keyPath: string | readonly string[];
}

export interface StoreDef {
  name: StoreName;
  keyPath: string | readonly string[];
  indexes: readonly IndexDef[];
}

export interface StorageLayout {
  /** Version of the core's storage layout (stores and their fixed indexes). */
  version: number;
  /** Changes whenever any store or index changes, including schema-declared indexes. */
  fingerprint: string;
  stores: readonly StoreDef[];
}

export interface StorageQuery {
  /** Index name; omit to scan the primary key. */
  index?: string;
  /** For compound keys: rows whose key starts with these components. Mutually exclusive with `range`. */
  prefix?: readonly Key[];
  range?: KeyRange;
  direction?: 'asc' | 'desc';
  limit?: number;
}

export interface StorageTx {
  get<S extends StoreName>(store: S, key: Key): Promise<StoreRows[S] | undefined>;
  put<S extends StoreName>(store: S, row: StoreRows[S]): Promise<void>;
  delete(store: StoreName, key: Key): Promise<void>;
  query<S extends StoreName>(store: S, query?: StorageQuery): Promise<StoreRows[S][]>;
  count(store: StoreName, query?: Omit<StorageQuery, 'limit' | 'direction'>): Promise<number>;
}

export interface StorageCapabilities {
  /** Commit is flushed to durable storage before `transaction()` resolves. */
  durableCommit: boolean;
  /** Several contexts (tabs, processes) may open the same storage concurrently. */
  sharedAcrossContexts: boolean;
}

/**
 * Persistence used by the sync core. Contract (verified by the conformance suite in @offline-sync/testing):
 *
 * 1. `fn` may only await `tx` methods (IndexedDB commits as soon as no request is pending).
 * 2. If `fn` throws or rejects, nothing it wrote is visible to anyone.
 * 3. `transaction()` resolves only after the commit completed (durably, if `durableCommit`).
 * 4. Readwrite transactions touching the same stores are serialized; readers see committed state only.
 * 5. Rows returned are copies: mutating them does not change stored data.
 * 6. Rows whose index key path is missing or not a valid key are absent from that index.
 */
export interface StorageAdapter {
  readonly name: string;
  /**
   * Identifies the underlying database when it can be shared between contexts (tabs, workers), e.g.
   * "indexeddb:my-app-alice". Contexts with the same id coordinate (one syncs, all get change
   * notifications); contexts with different ids never do. Adapters whose data is private to one context
   * leave it undefined.
   */
  readonly id?: string;
  readonly capabilities: StorageCapabilities;
  open(layout: StorageLayout): Promise<void>;
  transaction<T>(
    mode: 'readonly' | 'readwrite',
    stores: readonly StoreName[],
    fn: (tx: StorageTx) => Promise<T>,
  ): Promise<T>;
  close(): Promise<void>;
  /** Deletes all stored data. The adapter must be opened again before use. */
  destroy(): Promise<void>;
}
