# 04 — SDK API Design

Status: **implemented in Phase 2** for `@offline-sync/core` (React hooks: Phase 4; React Native: Phase 6). This document is kept in step with the code; where they differ, the code's TSDoc is authoritative. Names and signatures may change in review; after the first `0.x` release, changes follow semver.

Design goals:

- The app owns its UI. The SDK gives data, mutations, status and events — no required components.
- Writes resolve only after local durable commit.
- Fully typed from a single schema definition; no code generation.
- Same API on web and React Native; only the storage adapter and platform package differ.
- Zero runtime dependencies in `core`.

## 1. Setup

```ts
import { createOfflineSync, defineSchema, entity, httpTransport } from '@offline-sync/core';
import { indexedDBAdapter, browserPlatform } from '@offline-sync/web';

interface Task {
  title: string;
  status: 'open' | 'done';
  projectId: string;
  dueDate?: string | null;
}
interface Project {
  name: string;
}

const schema = defineSchema({
  version: 2,
  entities: {
    tasks: entity<Task>({
      indexes: ['projectId', 'status'],
      validate: taskSchema, // optional: any Standard Schema (Zod, Valibot, ArkType…)
      readOnlyFields: ['approvedBy'], // mirrors server-authoritative fields; checked locally too
    }),
    projects: entity<Project>(),
  },
  migrations: {
    // runs once when upgrading local data from v1 → v2, inside one storage transaction
    2: ({ records, operations }) => {
      records('tasks').update((t) => ({ ...t, status: t.done ? 'done' : 'open' }));
      operations('tasks').updatePayload((c) =>
        'done' in c ? { ...omit(c, 'done'), status: c.done ? 'done' : 'open' } : c,
      );
    },
  },
});

export const sync = createOfflineSync({
  schema,
  storage: indexedDBAdapter({ name: 'my-app' }),
  platform: browserPlatform(), // online/visibility/locks; omit in Node tests
  transport: httpTransport({
    url: 'https://api.example.com/sync',
    project: 'my-app', // project id configured on the server
    getAuthToken: () => auth.getAccessToken(), // the app's existing auth; called before each request
    refreshAuth: () => auth.refresh(), // optional; called once on 401
    headers: { 'X-App-Version': '1.4.0' },
  }),
  scopes: ['workspace:42'], // can be changed later with sync.setScopes()
  defaultScope: 'workspace:42', // used by create() when only one scope applies
  options: {
    pushBatchSize: 100,
    pullPageSize: 500,
    debounceMs: 250,
    intervalMs: 60_000,
    requestTimeoutMs: 30_000,
    retry: { baseDelayMs: 1_000, maxDelayMs: 300_000 },
    telemetry: true, // send pending/failed counts with requests (for the dashboard)
  },
});

await sync.start(); // opens storage, runs migrations, recovers leases, starts triggers, first sync
```

`createOfflineSync` never makes network requests; `start()` does. Nothing in the config is secret — tokens come from the app at request time (see [07-security.md](07-security.md)).

## 2. Collections

```ts
const tasks = sync.collection('tasks');            // Collection<Task>, typed from the schema

const t = await tasks.create({ title: 'Write docs', status: 'open', projectId: p.id });
//    ^ Doc<Task> = Task & { id: string }. Resolves after the local transaction commits.

await tasks.create({ ... }, { id: myId, scope: 'workspace:7' });  // optional explicit id / scope
await tasks.update(t.id, { status: 'done' });     // patch of top-level fields; returns the new local view
await tasks.delete(t.id);

const one  = await tasks.get(t.id);               // Doc<Task> | undefined (local view, never hits network)
const list = await tasks.find({
  where: { projectId: p.id, status: { in: ['open'] } },   // indexed fields use indexes; others are filtered
  filter: x => x.title.includes('docs'),                  // optional predicate (in memory)
  orderBy: [{ field: 'dueDate', direction: 'asc' }],
  limit: 50,
  offset: 0,
});
const n = await tasks.count({ where: { status: 'open' } });

const unsubscribe = tasks.subscribe({ where: { status: 'open' } }, (docs) => render(docs));

const withMeta = await tasks.getWithMeta(t.id);
// { doc: Doc<Task>, meta: { version: 7 | null, pendingOps: 1, hasConflict: false,
//   failedOps: 0, remoteDeleted: false, scope: 'workspace:42' } }
```

Query model (deliberately small — this is not a query engine):

| Feature                                               | Supported                                             |
| ----------------------------------------------------- | ----------------------------------------------------- |
| Equality and `in` on indexed fields                   | index lookup                                          |
| Range (`gt`, `gte`, `lt`, `lte`) on one indexed field | index range                                           |
| Other fields, predicates                              | in-memory filter after index scan                     |
| `orderBy`                                             | index order when it matches, otherwise in-memory sort |
| Joins, aggregation                                    | No — the app composes queries                         |

Writes to an unknown record id, to a locally deleted record, or with fields failing validation reject with typed errors (§7) and leave nothing queued.

## 3. Sync control and status

```ts
sync.syncNow(): Promise<SyncResult>        // push then pull; resolves when the cycle ends (never rejects for network errors)
sync.pause(); sync.resume();               // stop/start automatic triggers; local reads/writes keep working
sync.setScopes(['workspace:42', 'user:alice']): Promise<void>
sync.stop(): Promise<void>                 // stops triggers, closes storage
sync.resetLocalData(opts?: { discardPending?: boolean }): Promise<void>
// e.g. on logout. Rejects with PENDING_CHANGES_EXIST if unsynced ops exist, unless discardPending: true is passed explicitly.

sync.status.get(): SyncStatus
sync.status.subscribe(cb): Unsubscribe

interface SyncStatus {
  connection: 'online' | 'offline' | 'unknown';
  phase: 'idle' | 'pushing' | 'pulling' | 'backoff' | 'paused';
  pendingCount: number;                    // pending + in_flight + retry
  failedCount: number;
  conflictCount: number;
  lastSyncedAt: number | null;             // last fully successful push+pull
  lastError: SyncErrorInfo | null;
  blockedReason: null | 'authRequired' | 'forbidden' | 'upgradeRequired' | 'storageUnavailable';
  isLeader: boolean;                       // this tab runs sync (web, multi-tab)
}
```

## 4. Conflicts and failed operations

```ts
sync.conflicts.list({ entity?: 'tasks' }): Promise<Conflict[]>
sync.conflicts.subscribe(cb): Unsubscribe
sync.conflicts.resolve(conflictId, { keep: 'local' } | { keep: 'remote' } | { merge: Partial<T> }): Promise<void>

interface Conflict<T = unknown> {
  id: string; entity: string; recordId: string; scope: string;
  kind: 'update_update' | 'delete_update' | 'update_delete';
  fields: string[];                       // overlapping fields
  base: Partial<T> | null;                // values at the op's base version (from the shadow)
  local: Partial<T> | null;               // what this device wanted (null = delete)
  remote: Partial<T> | null;              // current server values (null = deleted on server)
  remoteVersion: number; opId: string; detectedAt: number;
}

sync.operations.list({ state?: OpState | OpState[] }): Promise<OperationInfo[]>
sync.operations.retry(opId): Promise<void>     // failed → pending (optionally after the app edits the record)
sync.operations.discard(opId): Promise<void>   // failed/conflict → removed; local view recomputed without it
```

## 5. Events

```ts
sync.on('change',          (e: { entity; ids; origin: 'local' | 'remote' | 'otherTab' }) => void)
sync.on('conflict',        (c: Conflict) => void)
sync.on('operationFailed', (e: { opId; entity; recordId; error: ProtocolError }) => void)
sync.on('syncError',       (e: SyncErrorInfo) => void)         // transient errors, after classification
sync.on('syncStalled',     (e: { oldestPendingAgeMs; attempts }) => void)
sync.on('authRequired',    () => void)                          // refresh failed; app should re-login
sync.on('upgradeRequired', (e: { reason: 'protocol' | 'schema'; minVersion }) => void)
sync.on('storageWarning',  (e: { kind: 'notPersistent' | 'quotaLow' | 'evictionRisk'; details }) => void)
sync.on('resyncRequired',  (e: { scope }) => void)
sync.on('scopeAccessLost', (e: { scope; removedRecords: number }) => void)   // server returned 403 for a subscribed scope
// returns Unsubscribe
```

Event handlers never receive a promise that the SDK awaits; a throwing handler is caught and reported via `syncError` with `code: 'LISTENER_ERROR'`.

## 6. React (`@offline-sync/react`)

As implemented in Phase 4 (full reference: [guides/react.md](../guides/react.md)).

```tsx
<OfflineSyncProvider client={sync}>{children}</OfflineSyncProvider>; // starts on mount, stops on unmount

// Typed for a schema (or import the untyped hooks directly):
export const { useOfflineQuery, useOfflineRecord, useOfflineMutation, useConflicts } =
  createOfflineSyncHooks<typeof schema>();

const { data, loading, error } = useOfflineQuery('tasks', { where: { status: 'open' } });
const { data: task, meta } = useOfflineRecord('tasks', id);   // meta: pendingOps, failedOps, hasConflict, …
const { create, update, remove } = useOfflineMutation('tasks');
const status = useSyncStatus();                                // SyncStatus, re-renders on change
const ready = useOfflineReady();                               // started and readable
const { data: conflicts, resolve } = useConflicts('tasks');
const { data: failed, retry, discard } = useOperations('failed');
useSyncEvent('storageWarning', (w) => …);
```

- Status uses `useSyncExternalStore` with `INITIAL_STATUS` as the server snapshot. Queries are keyed by a JSON serialization of the query object, so inline query literals do not resubscribe on every render.
- `loading` is `true` only until the first local read completes — never while waiting for the network.
- Hooks wait for `phase !== 'stopped'` before touching storage; on the server they return `loading: true`. In Next.js, the client is created in a client-only component (`next/dynamic` with `ssr: false`).
- No UI components are shipped (Phase 1 considered an unstyled `<SyncStatusBoundary>`; `useSyncStatus` covers it).

## 7. Errors

All SDK errors extend `OfflineSyncError` with a stable `code`:

| Class                 | `code`                                                          | Thrown by                                                                   |
| --------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `ValidationError`     | `VALIDATION_FAILED`                                             | create/update with invalid fields                                           |
| `ReadOnlyFieldError`  | `FIELD_READ_ONLY`                                               | writes to read-only fields                                                  |
| `RecordNotFoundError` | `RECORD_NOT_FOUND`                                              | update/delete of unknown or deleted id                                      |
| `ScopeError`          | `SCOPE_REQUIRED` / `SCOPE_NOT_SUBSCRIBED`                       | create with ambiguous/unknown scope                                         |
| `StorageError`        | `STORAGE_UNAVAILABLE` / `QUOTA_EXCEEDED` / `TRANSACTION_FAILED` | any local operation                                                         |
| `NotStartedError`     | `NOT_STARTED`                                                   | calls before `start()`                                                      |
| `PendingChangesError` | `PENDING_CHANGES_EXIST`                                         | `resetLocalData()` while unsynced ops exist, without `discardPending: true` |

Network and server problems are **never thrown from local writes**; they surface through status and events.

## 8. Extension interfaces

### 8.1 StorageAdapter

```ts
type StoreName = 'records' | 'operations' | 'conflicts' | 'cursors' | 'meta';

interface StorageAdapter {
  readonly capabilities: { durableCommit: boolean; sharedAcrossContexts: boolean };
  open(layout: StorageLayout): Promise<void>; // creates stores + indexes declared by core and the schema
  transaction<T>(
    mode: 'readonly' | 'readwrite',
    stores: StoreName[],
    fn: (tx: StorageTx) => Promise<T>,
  ): Promise<T>; // resolves after durable commit
  close(): Promise<void>;
  destroy(): Promise<void>;
}

interface StorageTx {
  get(store: StoreName, key: Key): Promise<Row | undefined>;
  getMany(store: StoreName, keys: Key[]): Promise<(Row | undefined)[]>;
  put(store: StoreName, row: Row): Promise<void>;
  delete(store: StoreName, key: Key): Promise<void>;
  query(
    store: StoreName,
    q: { index?: string; range?: KeyRange; direction?: 'asc' | 'desc'; limit?: number },
  ): Promise<Row[]>;
  count(store: StoreName, q?: { index?: string; range?: KeyRange }): Promise<number>;
}
```

Contract (enforced by `@offline-sync/testing`'s conformance suite):

1. `fn` may only await `tx` methods. Core never awaits timers, network or user callbacks inside `fn`.
2. If `fn` throws or rejects, nothing is written.
3. The returned promise resolves only after the commit is durable to the extent the platform allows (`capabilities.durableCommit`).
4. Readwrite transactions on overlapping stores are serialized.

### 8.2 Transport

```ts
interface Transport {
  push(req: PushRequest, signal: AbortSignal): Promise<PushResponse>; // throws TransportError with classification
  pull(req: PullRequest, signal: AbortSignal): Promise<PullResponse>;
  status(signal: AbortSignal): Promise<StatusResponse>;
}
```

`httpTransport` implements the protocol in [05](05-sync-protocol.md). Tests use `memoryTransport(server)` and `faultyTransport(inner, faults)`.

### 8.3 Platform

```ts
interface Platform {
  onConnectivityChange(cb: (online: boolean | 'unknown') => void): Unsubscribe;
  onForeground(cb: () => void): Unsubscribe;
  onBackground(cb: () => void): Unsubscribe;
  acquireLeadership?(name: string, onAcquired: () => void): Unsubscribe; // Web Locks
  broadcast?(channel: string): BroadcastPort; // BroadcastChannel
  randomBytes(n: number): Uint8Array; // for UUIDv7
  now(): number;
}
```

## 9. React Native

```ts
import { createOfflineSync, httpTransport } from '@offline-sync/core';
import { sqliteAdapter } from '@offline-sync/sqlite';
import { expoSqliteDriver } from '@offline-sync/sqlite/expo';
import { reactNativePlatform } from '@offline-sync/react-native';

const sync = createOfflineSync({
  schema,
  storage: sqliteAdapter({ driver: expoSqliteDriver({ databaseName: 'my-app.db' }) }),
  platform: reactNativePlatform(), // AppState + NetInfo + expo-crypto randomness
  transport: httpTransport({ url, getAuthToken }),
  scopes: ['workspace:42'],
});
```

Same hooks as web via `@offline-sync/react-native` (re-exports `@offline-sync/react`).
