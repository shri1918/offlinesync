# ADR-0016: Browser packages — native IndexedDB, browser platform, React bindings

Status: Accepted (Phase 4)

## Context

Phase 4 brings the SDK to browsers: a storage adapter, the browser side of the `Platform` interface (connectivity, page lifecycle, tab coordination), and optional React bindings. The brief suggests "Dexie where useful". The storage adapter contract (ADR-0008) is small: ordered keys, prefix and range queries over indexes, and transactions whose callbacks await only the transaction's own requests.

## Decision

1. **`@offline-sync/web` uses IndexedDB directly, not Dexie.** The contract maps one to one onto IndexedDB (`IDBKeyRange.bound(prefix, [...prefix, []])` for prefixes, `getAll` / `openCursor('prev')` for ordered reads, `count`). A wrapper would add ~25 kB minified and a second transaction model (Dexie's zone-based promise tracking) between the contract and IndexedDB, for no feature the engine uses. The adapter is ~300 lines, has no dependencies, and runs the same conformance suite as the memory adapter, in Node (fake-indexeddb) and in real browsers.
2. **Durable commits.** Read-write transactions request `durability: 'strict'`, so a local write resolves only after the browser has flushed it where it supports the option (Chromium defaults to `relaxed`). `QuotaExceededError` becomes `StorageError('QUOTA_EXCEEDED')`.
3. **The database version is managed by the adapter.** The app does not number IndexedDB versions. On open, the adapter compares the stores and indexes on disk with the layout the schema needs; if they differ, it reopens at the next version and creates or drops only what changed (data is never dropped; a changed key path is refused). Other tabs running an older app version receive `versionchange`, close their connection, and call `onVersionChange` (typically: reload). Record migrations remain the engine's job (schema `migrations`).
4. **`browserPlatform()`** provides: `online`/`offline` events (`navigator.onLine === false` is trusted, `true` only means "maybe"), foreground on `visibilitychange`/`pageshow`, background on `pagehide`, leader election with Web Locks (held until the tab closes or the client stops), cross-tab change notifications with `BroadcastChannel`, crypto randomness, and a storage check (`navigator.storage.persisted()` / `estimate()`) that the engine reports as `storageWarning` events. Requesting persistent storage is opt-in because Firefox may prompt. There is no Background Sync dependency: sync runs on start, foreground, reconnect, writes, interval and manual triggers (brief §10).
5. **`@offline-sync/react` is a thin layer over the core API.** Status uses `useSyncExternalStore` with `INITIAL_STATUS` as the server snapshot, so server rendering works. Live queries wrap `collection.subscribe`. Hooks treat `phase !== 'stopped'` as "ready" and subscribe only then; to make that signal reliable the engine now leaves `stopped` only after `start()` has finished. The provider serializes `start()`/`stop()` per client so React StrictMode's double mount is safe. `createOfflineSyncHooks<typeof schema>()` returns the same hooks with entity names and record types checked against the schema. Nothing renders UI.
6. **Offline app shell is the application's concern.** Opening a web app without a network needs a service worker, and caching strategy is tied to the app's build and deployment. The SDK does not ship one; the React example contains a small hand-written worker (precache the build, network-first navigation, cache-first hashed assets) that apps can copy.

## Consequences

- No runtime dependency in `@offline-sync/web`; `react` is a peer dependency of `@offline-sync/react` only.
- Engine tests can run on either adapter (`OFFLINESYNC_TEST_STORAGE=indexeddb`), which runs every engine scenario and the property test on IndexedDB semantics.
- An app that never handles `onVersionChange` keeps working in its other tabs until they reload; their writes fail with `STORAGE_UNAVAILABLE` instead of corrupting data.
- Browsers can still evict non-persistent storage under pressure; the engine reports it and apps decide whether to ask for persistence (documented in the browser guide).
- `status.get` and `status.subscribe` are function-valued properties (not methods) so they can be passed unbound; this is a type-level change only.
