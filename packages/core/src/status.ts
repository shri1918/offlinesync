import type { SyncErrorInfo } from './events.js';
import type { Unsubscribe } from './platform.js';
import { deepEqual } from './util/json.js';

export interface SyncStatus {
  connection: 'online' | 'offline' | 'unknown';
  phase: 'stopped' | 'idle' | 'pushing' | 'pulling' | 'backoff' | 'paused';
  /** Operations not yet acknowledged by the server and not in conflict/failed (pending, in_flight, retry). */
  pendingCount: number;
  failedCount: number;
  conflictCount: number;
  /** Time of the last cycle in which push and pull both completed. */
  lastSyncedAt: number | null;
  lastError: SyncErrorInfo | null;
  blockedReason: null | 'authRequired' | 'forbidden' | 'upgradeRequired' | 'storageUnavailable';
  /** Whether this context runs synchronization (one leader per storage when the platform supports it). */
  isLeader: boolean;
}

export const INITIAL_STATUS: SyncStatus = {
  connection: 'unknown',
  phase: 'stopped',
  pendingCount: 0,
  failedCount: 0,
  conflictCount: 0,
  lastSyncedAt: null,
  lastError: null,
  blockedReason: null,
  isLeader: false,
};

/** Observable status; snapshots are immutable so they work with React's useSyncExternalStore. */
export class StatusStore {
  private value: SyncStatus = INITIAL_STATUS;
  private readonly subscribers = new Set<(s: SyncStatus) => void>();

  constructor(private readonly onListenerError: (error: unknown) => void) {}

  get = (): SyncStatus => this.value;

  subscribe = (cb: (s: SyncStatus) => void): Unsubscribe => {
    this.subscribers.add(cb);
    return () => {
      this.subscribers.delete(cb);
    };
  };

  update(patch: Partial<SyncStatus>): void {
    const next = { ...this.value, ...patch };
    if (deepEqual(next, this.value)) return;
    this.value = Object.freeze(next);
    for (const cb of [...this.subscribers]) {
      try {
        cb(this.value);
      } catch (error) {
        this.onListenerError(error);
      }
    }
  }
}
