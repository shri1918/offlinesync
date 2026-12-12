import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import type { OfflineSync, Schema, StorageAdapter, SyncEventMap } from '@offline-sync/core';
import { indexedDBAdapter } from '@offline-sync/web';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sqliteAdapter } from '@offline-sync/sqlite';
import { nodeSqliteDriver } from '@offline-sync/sqlite/node';
import {
  createMemoryDatabase,
  createOfflineSync,
  defineSchema,
  entity,
  httpTransport,
  memoryAdapter,
} from '@offline-sync/core';
import type {
  CrashingAdapter,
  Fault,
  FaultRequest,
  ManualClock,
  MemoryServer,
  TestPlatform,
} from '@offline-sync/testing';
import { crashingAdapter, faultyFetch, manualClock, testPlatform } from '@offline-sync/testing';

export interface Task {
  title: string;
  status: 'open' | 'done';
  projectId?: string | null;
  rank?: number;
  notes?: string;
}
export interface Project {
  name: string;
}

export const schema = defineSchema({
  version: 1,
  entities: {
    tasks: entity<Task>({ indexes: ['status', 'projectId', 'rank'] }),
    projects: entity<Project>(),
  },
});

export type TestSchema = typeof schema;

/** Persistent storage of one simulated device; `create()` opens it again after a restart. */
export interface StorageHandle {
  kind: 'memory' | 'indexeddb' | 'sqlite';
  create(): StorageAdapter;
}

export function memoryStorage(): StorageHandle {
  const database = createMemoryDatabase();
  return { kind: 'memory', create: () => memoryAdapter({ database }) };
}

let idbCounter = 0;
export function indexedDBStorage(): StorageHandle {
  const factory = new IDBFactory();
  const name = `device-${idbCounter++}`;
  return {
    kind: 'indexeddb',
    create: () => indexedDBAdapter({ name, indexedDB: factory, keyRange: IDBKeyRange }),
  };
}

let sqliteDir: string | null = null;
let sqliteCounter = 0;
/** A SQLite file per simulated device (node:sqlite); restarts reopen the same file. */
export function sqliteStorage(): StorageHandle {
  sqliteDir ??= mkdtempSync(join(tmpdir(), 'offlinesync-engine-'));
  const path = join(sqliteDir, `device-${sqliteCounter++}.db`);
  return { kind: 'sqlite', create: () => sqliteAdapter({ driver: nodeSqliteDriver(path) }) };
}

/**
 * Storage used by the engine tests. OFFLINESYNC_TEST_STORAGE=indexeddb or =sqlite runs every engine test,
 * scenario and property test on the IndexedDB adapter (fake-indexeddb) or the SQLite adapter (node:sqlite
 * files) instead of the in-memory adapter.
 */
export function defaultStorage(): StorageHandle {
  const kind = process.env['OFFLINESYNC_TEST_STORAGE'];
  return kind === 'indexeddb' ? indexedDBStorage() : kind === 'sqlite' ? sqliteStorage() : memoryStorage();
}

export interface Device<S extends Schema = TestSchema> {
  name: string;
  sync: OfflineSync<S>;
  storage: StorageHandle;
  adapter: CrashingAdapter;
  platform: TestPlatform;
  clock: ManualClock;
  /** Set to inject faults into this device's requests. */
  fault: (req: FaultRequest) => Fault | null;
  token: string | null;
  events: { [K in keyof SyncEventMap]?: SyncEventMap[K][] };
  /** Simulates killing the app and starting it again over the same persisted data. */
  restart(options?: { schema?: Schema }): Promise<Device<S>>;
  stop(): Promise<void>;
}

export interface DeviceOptions<S extends Schema> {
  schema?: S;
  scopes?: string[];
  storage?: StorageHandle;
  token?: string | null;
  refreshAuth?: () => void | Promise<void>;
  seed?: number;
  exclusive?: boolean;
  clockOffsetMs?: number;
  pushBatchSize?: number;
  pullPageSize?: number;
  fault?: (req: FaultRequest) => Fault | null;
  requestTimeoutMs?: number;
}

const EVENTS: (keyof SyncEventMap)[] = [
  'change',
  'conflict',
  'operationFailed',
  'syncError',
  'syncStalled',
  'authRequired',
  'upgradeRequired',
  'resyncRequired',
  'scopeAccessLost',
];

let seedCounter = 1;

export async function makeDevice<S extends Schema = TestSchema>(
  server: MemoryServer,
  name: string,
  opts: DeviceOptions<S> = {},
): Promise<Device<S>> {
  const storage = opts.storage ?? defaultStorage();
  const adapter = crashingAdapter(storage.create());
  const clock = manualClock(Date.UTC(2026, 0, 1) + (opts.clockOffsetMs ?? 0));
  const platform = testPlatform({
    clock,
    seed: opts.seed ?? seedCounter++,
    exclusive: opts.exclusive ?? true,
  });
  const device = {
    name,
    storage,
    adapter,
    platform,
    clock,
    fault: opts.fault ?? (() => null),
    token: opts.token === undefined ? name : opts.token,
    events: {},
  } as Device<S>;
  const fetch = faultyFetch(server.fetch, (req) => device.fault(req));
  const sync = createOfflineSync({
    schema: (opts.schema ?? schema) as S,
    storage: adapter,
    platform,
    transport: httpTransport({
      url: 'https://sync.example.test/sync',
      project: server.project,
      fetch,
      getAuthToken: () => device.token,
      ...(opts.requestTimeoutMs ? { timeoutMs: opts.requestTimeoutMs } : {}),
      ...(opts.refreshAuth ? { refreshAuth: opts.refreshAuth } : {}),
    }),
    scopes: opts.scopes ?? ['ws:1'],
    options: {
      debounceMs: 10,
      intervalMs: 0,
      ...(opts.pushBatchSize ? { pushBatchSize: opts.pushBatchSize } : {}),
      ...(opts.pullPageSize ? { pullPageSize: opts.pullPageSize } : {}),
      ...(opts.requestTimeoutMs ? { requestTimeoutMs: opts.requestTimeoutMs } : {}),
    },
    onListenerError: (e) => {
      throw e;
    },
  });
  for (const ev of EVENTS) {
    sync.on(ev, (payload) => {
      ((device.events[ev] ??= []) as unknown[]).push(payload);
    });
  }
  device.sync = sync;
  device.stop = async () => {
    try {
      await sync.stop();
    } catch {
      // a crashed adapter cannot close cleanly; the data that matters is already committed
    }
  };
  device.restart = async (r = {}) => {
    await device.stop();
    return makeDevice<S>(server, name, {
      ...opts,
      storage,
      // A restarted process gets fresh randomness (a reused seed would regenerate the same ids).
      seed: (opts.seed ?? 0) * 7919 + seedCounter++,
      fault: device.fault,
      token: device.token,
      ...(r.schema ? { schema: r.schema as S } : {}),
    });
  };
  await sync.start();
  return device;
}

/** Runs sync cycles on the given devices, in order, `rounds` times. */
export async function syncAll(devices: Device<Schema>[], rounds = 2): Promise<void> {
  for (let i = 0; i < rounds; i++) for (const d of devices) await d.sync.syncNow();
}
