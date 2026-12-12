# React

`@offline-sync/react` connects an OfflineSync client to React components. It renders nothing: your app keeps its own pages, forms, tables and design. Everything it does is also available from the core API.

```sh
pnpm add @offline-sync/core @offline-sync/web @offline-sync/react
```

React 18 or newer. Examples: [`examples/react-web`](../../examples/react-web) (Vite) and [`examples/nextjs`](../../examples/nextjs).

## Provider

```tsx
import { OfflineSyncProvider } from '@offline-sync/react';

const client = useMemo(() => createClient(user.id), [user.id]);
return (
  <OfflineSyncProvider client={client} onStartError={setStorageError}>
    {children}
  </OfflineSyncProvider>
);
```

| Prop              | Default          | Meaning                                                                                                    |
| ----------------- | ---------------- | ---------------------------------------------------------------------------------------------------------- |
| `client`          | —                | The client from `createOfflineSync`.                                                                       |
| `manageLifecycle` | `true`           | Call `start()` on mount and `stop()` on unmount. Set `false` if your code starts and stops the client.     |
| `onStartError`    | rethrown (async) | `start()` failed — usually local storage is unavailable (some private modes, disabled storage, full disk). |

Create **one client per signed-in user**, each with its own database name, and remount the provider when the user changes (`key={user.id}` on a parent works). A device shared by two people then never sends one person's unsynced changes with the other's credentials.

Starting and stopping are serialized per client, so React StrictMode's mount → unmount → mount in development is safe.

## Typed hooks

```ts
export const { useOfflineQuery, useOfflineRecord, useOfflineMutation, useConflicts, useOfflineSync } =
  createOfflineSyncHooks<typeof schema>();
```

These are the same hooks as the untyped exports, with entity names and record types checked against your schema. Export them from the module that defines the schema and import them in components.

## Reading data

```ts
const { data, loading, error } = useOfflineQuery('tasks', {
  where: { done: false, priority: { gte: 2 } },
  orderBy: { field: 'createdAt', direction: 'desc' },
  limit: 50,
});
```

- `data` is the current local result (`Doc<Task>[]`, each with `id`). It updates after local writes, after sync applies remote changes, and when another tab writes.
- `loading` is `true` only until the first local read — never while waiting for the network. Reads work offline.
- The query object may be written inline; it is compared by content. An in-memory `filter: (doc) => boolean` is compared by identity, so wrap it in `useCallback`.
- Fields listed in the entity's `indexes` are looked up through an index; other conditions filter in memory.

```ts
const { data: task, meta, loading } = useOfflineRecord('tasks', id);
// meta: { scope, version, pendingOps, failedOps, hasConflict, remoteDeleted }
```

Use `meta` to mark records that are not synced yet (`pendingOps > 0`), were refused (`failedOps > 0`) or are in conflict.

## Writing data

```ts
const { create, update, remove } = useOfflineMutation('tasks');
const task = await create({ title: 'Call Sam', done: false });
await update(task.id, { done: true }); // patch of top-level fields
await remove(task.id);
```

Each call resolves once the change and its sync operation are committed to local storage together; it never waits for the network. It rejects when the write itself is invalid (`ValidationError`, `ReadOnlyFieldError`, `RecordNotFoundError`), when storage fails (`StorageError`, e.g. `QUOTA_EXCEEDED`), or with `NotStartedError` if called before the client has started. Network and server problems are not thrown here; they appear in the status, as conflicts, or as failed operations.

With several scopes subscribed, pass the scope on create: `create(data, { scope: 'team:42' })`.

### Controlled inputs: show the new value immediately

A committed local write takes a few milliseconds. A checkbox bound to `task.done` would snap back during that time and flip again when the query updates. Show the value optimistically while the write runs — with React 19's `useOptimistic`:

```tsx
const [done, setDone] = useOptimistic(task.done);
<input
  type="checkbox"
  checked={done}
  onChange={(e) =>
    startTransition(async () => {
      setDone(e.target.checked);
      await update(task.id, { done: e.target.checked });
    })
  }
/>;
```

or with a `useState` override that you clear when the promise settles (see `TaskItem` in the React example). Text inputs that edit a local draft and save on submit need nothing special.

## Sync status

```ts
const status = useSyncStatus();
```

| Field                          | Meaning                                                                                                                              |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `connection`                   | `'online'`, `'offline'` or `'unknown'` (browsers only know "offline" for sure).                                                      |
| `phase`                        | `'stopped'`, `'idle'`, `'pushing'`, `'pulling'`, `'backoff'` (server unreachable, retrying), `'paused'`.                             |
| `pendingCount`                 | Local changes not yet acknowledged by the server.                                                                                    |
| `failedCount`, `conflictCount` | Operations the server refused; open conflicts.                                                                                       |
| `lastSyncedAt`                 | Time of the last complete push + pull.                                                                                               |
| `lastError`                    | Last sync error (`code`, `message`, `retryable`).                                                                                    |
| `blockedReason`                | `'authRequired'` (token refused — sign the user in again), `'forbidden'`, `'upgradeRequired'` (app too old), `'storageUnavailable'`. |
| `isLeader`                     | Whether this tab runs sync (one tab per database does).                                                                              |

`useOfflineReady()` is `true` once the client has started. `useOfflineSync()` returns the client for `syncNow()`, `pause()`, `resume()` and the rest of the core API.

## Conflicts

```tsx
const { data: conflicts, resolve } = useConflicts('tasks');
// each: { id, kind, fields, local, remote, base, recordId, … }
await resolve(conflict.id, { keep: 'local' }); // or { keep: 'remote' } or { merge: { title: '…' } }
```

`kind` is `'update_update'` (both sides changed `fields`), `'delete_update'` (you deleted, someone edited) or `'update_delete'` (you edited, someone deleted). The record shows your local version until you resolve; your change is never dropped silently. Which fields conflict at all is decided by the server's policy for the entity (`manual`, `lastWriteWins`, `serverWins`, field groups) — see [server.md](server.md).

## Failed operations

```tsx
const { data: failed, retry, discard } = useOperations('failed');
```

An operation fails when the server refuses it permanently — validation, a constraint in your table, an authorization rule. Later changes to the same record wait behind it. Let the user fix and `retry` (sent again with a new operation id), or `discard` (that change is dropped; the record shows the server's version with your other pending changes, if any, applied on top). `useOperations(['pending', 'retry'])` lists what is still waiting.

## Events

```ts
useSyncEvent('storageWarning', (w) => setBanner(w.kind)); // 'notPersistent' | 'quotaLow' | …
useSyncEvent('conflict', (c) => toast(`Conflict on ${c.entity}`));
useSyncEvent('authRequired', () => signInAgain());
```

All events of the core API are available (`change`, `conflict`, `operationFailed`, `syncError`, `syncStalled`, `authRequired`, `upgradeRequired`, `storageWarning`, `resyncRequired`, `scopeAccessLost`).

## Server rendering

The client uses IndexedDB, so create it in the browser only. In Next.js, render the component that creates it with `next/dynamic` and `ssr: false` (see the [Next.js guide](nextjs.md)). Hooks rendered on the server return `loading: true` and `INITIAL_STATUS`; they never touch storage.
