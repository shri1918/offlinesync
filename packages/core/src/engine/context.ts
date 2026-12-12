import type { Emitter, SyncEventMap } from '../events.js';
import type { Platform } from '../platform.js';
import type { RetryOptions } from '../retry.js';
import type { Schema } from '../schema.js';
import type { StatusStore } from '../status.js';
import type { StorageAdapter } from '../storage/types.js';
import type { Transport } from '../transport/types.js';

export interface EngineOptions {
  pushBatchSize: number;
  pullPageSize: number;
  /** Delay before pushing after a local write, to batch bursts of writes. */
  debounceMs: number;
  /** Periodic sync while running and in the foreground; 0 disables. */
  intervalMs: number;
  requestTimeoutMs: number;
  retry: RetryOptions;
  /** Attempts after which `syncStalled` is emitted (ops are never dropped). */
  stallWarningAttempts: number;
  /** How long acknowledged ops are kept for diagnostics. */
  acknowledgedRetentionMs: number;
  acknowledgedRetentionMax: number;
  /** Send pending/failed/conflict counts with push requests (shown in the dashboard). */
  telemetry: boolean;
}

export const DEFAULT_OPTIONS: EngineOptions = {
  pushBatchSize: 100,
  pullPageSize: 500,
  debounceMs: 250,
  intervalMs: 60_000,
  requestTimeoutMs: 30_000,
  retry: { baseDelayMs: 1_000, maxDelayMs: 300_000 },
  stallWarningAttempts: 10,
  acknowledgedRetentionMs: 24 * 60 * 60 * 1000,
  acknowledgedRetentionMax: 1_000,
  telemetry: true,
};

export interface EngineContext {
  readonly storage: StorageAdapter;
  readonly schema: Schema;
  readonly platform: Platform;
  readonly transport: Transport;
  readonly options: EngineOptions;
  /** Identifies this running instance (lease owner). Different from the persistent device id. */
  readonly instanceId: string;
  readonly emitter: Emitter<SyncEventMap>;
  readonly status: StatusStore;
  deviceId: string;
  scopes: string[];
  readonly uuid: () => string;
  readonly now: () => number;
  readonly random: () => number;
  readonly indexedFields: (entity: string) => readonly string[];
}

export const META = {
  deviceId: 'deviceId',
  schemaVersion: 'schemaVersion',
  nextLocalSeq: 'nextLocalSeq',
  lastSyncedAt: 'lastSyncedAt',
  resyncGeneration: 'resyncGeneration',
} as const;
