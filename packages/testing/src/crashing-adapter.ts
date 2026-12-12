import type { StorageAdapter, StorageTx } from '@offline-sync/core';

/** Thrown when a simulated process death happens. Everything not yet committed is lost. */
export class SimulatedCrash extends Error {
  constructor() {
    super('Simulated crash');
    this.name = 'SimulatedCrash';
  }
}

export interface CrashingAdapter extends StorageAdapter {
  /** Number of storage calls made so far (tx methods). */
  readonly calls: number;
  readonly crashed: boolean;
  /** Crash at the n-th storage call from now (1 = the next call). The open transaction is rolled back. */
  crashAtCall(n: number): void;
  /** Crash right after the n-th transaction from now commits, before the caller learns about it. */
  crashAfterCommit(n: number): void;
}

/**
 * Wraps a StorageAdapter to simulate the app being killed at an exact point. After a crash every call
 * fails; create a new adapter over the same underlying database to simulate the restart.
 */
export function crashingAdapter(inner: StorageAdapter): CrashingAdapter {
  let calls = 0;
  let crashed = false;
  let crashCall: number | null = null;
  let commitsUntilCrash: number | null = null;

  const check = (): void => {
    if (crashed) throw new SimulatedCrash();
    calls++;
    if (crashCall !== null && calls >= crashCall) {
      crashed = true;
      throw new SimulatedCrash();
    }
  };

  const wrapTx = (tx: StorageTx): StorageTx => ({
    get: (store, key) => {
      check();
      return tx.get(store, key);
    },
    put: (store, row) => {
      check();
      return tx.put(store, row);
    },
    delete: (store, key) => {
      check();
      return tx.delete(store, key);
    },
    query: (store, q) => {
      check();
      return tx.query(store, q);
    },
    count: (store, q) => {
      check();
      return tx.count(store, q);
    },
  });

  return {
    name: inner.name,
    ...(inner.id !== undefined ? { id: inner.id } : {}),
    capabilities: inner.capabilities,
    get calls() {
      return calls;
    },
    get crashed() {
      return crashed;
    },
    crashAtCall(n) {
      crashCall = calls + n;
    },
    crashAfterCommit(n) {
      commitsUntilCrash = n;
    },
    open: (layout) => (crashed ? Promise.reject(new SimulatedCrash()) : inner.open(layout)),
    async transaction(mode, stores, fn) {
      if (crashed) throw new SimulatedCrash();
      const result = await inner.transaction(mode, stores, (tx) => fn(wrapTx(tx)));
      if (mode === 'readwrite' && commitsUntilCrash !== null && --commitsUntilCrash <= 0) {
        crashed = true;
        commitsUntilCrash = null;
        throw new SimulatedCrash();
      }
      if (crashed) throw new SimulatedCrash();
      return result;
    },
    close: () => inner.close(),
    destroy: () => inner.destroy(),
  };
}
