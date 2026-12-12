import type { ErrorInfo } from '@offline-sync/protocol';
import type { Unsubscribe } from './platform.js';

export interface SyncErrorInfo {
  code: string;
  message: string;
  retryable: boolean;
  /** Where the error happened. */
  during: 'push' | 'pull' | 'status' | 'local' | 'listener';
  status?: number;
  at: number;
}

export interface ChangeEvent {
  entity: string;
  ids: string[];
  origin: 'local' | 'remote' | 'otherTab';
}

export interface ConflictView {
  id: string;
  entity: string;
  recordId: string;
  scope: string;
  kind: 'update_update' | 'delete_update' | 'update_delete';
  fields: string[];
  base: Record<string, unknown> | null;
  local: Record<string, unknown> | null;
  remote: Record<string, unknown> | null;
  remoteVersion: number;
  opId: string;
  detectedAt: number;
}

export interface SyncEventMap {
  change: ChangeEvent;
  conflict: ConflictView;
  operationFailed: { opId: string; entity: string; recordId: string; error: ErrorInfo };
  syncError: SyncErrorInfo;
  syncStalled: { oldestPendingAgeMs: number; attempts: number };
  authRequired: Record<string, never>;
  upgradeRequired: { reason: 'protocol' | 'schema'; message: string };
  storageWarning: { kind: 'notPersistent' | 'quotaLow' | 'evictionRisk'; details: Record<string, unknown> };
  resyncRequired: { scope: string };
  scopeAccessLost: { scope: string; removedRecords: number };
}

export type Listener<T> = (payload: T) => void;

export class Emitter<M extends object> {
  private readonly listeners = new Map<keyof M, Set<Listener<never>>>();

  /** `onListenerError` receives exceptions thrown by listeners; they are never swallowed. */
  constructor(private readonly onListenerError: (error: unknown, event: keyof M) => void) {}

  on<K extends keyof M>(event: K, listener: Listener<M[K]>): Unsubscribe {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener);
    return () => {
      set.delete(listener);
    };
  }

  emit<K extends keyof M>(event: K, payload: M[K]): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const l of [...set]) {
      try {
        (l as Listener<M[K]>)(payload);
      } catch (error) {
        this.onListenerError(error, event);
      }
    }
  }

  listenerCount(event: keyof M): number {
    return this.listeners.get(event)?.size ?? 0;
  }
}
