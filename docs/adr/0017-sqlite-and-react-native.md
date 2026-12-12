# ADR-0017: SQLite storage and React Native integration

Status: Accepted (Phase 6)

## Context

Mobile apps need durable local storage that survives the app being killed at any moment, and a way to follow the app lifecycle and connectivity. React Native has several SQLite libraries (expo-sqlite, op-sqlite, react-native-quick-sqlite …) with different APIs, and no single one every app uses. The storage contract (ADR-0008) asks for ordered keys, prefix and range queries over indexes, and atomic transactions.

## Decision

1. **`@offline-sync/sqlite`: one adapter, small drivers.** The adapter needs five things from a library: open, run a statement, run with parameters, fetch rows, close (plus delete). Drivers for expo-sqlite and op-sqlite are a few lines each and take the library as an argument, so the package has no dependency on either; `@offline-sync/sqlite/node` adds a driver for Node's built-in `node:sqlite` (Node apps, Electron, tests). Other libraries need only those five functions.
2. **Order-preserving key encoding.** Keys (numbers < strings < arrays, as in IndexedDB) are encoded into ASCII text whose byte order equals the key order, so SQLite's default collation sorts them correctly and prefix/range queries are plain comparisons on an indexed column. A property test checks the encoding against the reference comparison on random keys.
3. **Tables.** One `WITHOUT ROWID` table per store (encoded primary key → JSON row) and one per index (encoded index key, primary key). The layout is recorded in `os_layout`; added indexes are created and backfilled, changed ones rebuilt, removed ones dropped, in one transaction. A changed primary key path is refused rather than dropping data.
4. **Transactions** run one at a time on the driver's single connection: `BEGIN IMMEDIATE` for writes, `BEGIN` for reads, `COMMIT` after the callback, `ROLLBACK` if it throws. WAL journal with `synchronous = FULL` by default, so a resolved write survives power loss (`NORMAL` is available: survives app crashes). OfflineSync should have a database of its own.
5. **Storage that cannot be shared reclaims leases at startup.** Operations left "in flight" by a process that died are sent again at once when the storage is not shared between processes (`sharedAcrossContexts: false`), instead of after their lease expires (a minute). Shared storage (IndexedDB tabs) keeps waiting for the lease, because another tab may really be sending them.
6. **`@offline-sync/react-native`** builds the platform from modules the app passes in — `AppState` (foreground on `active`, background on `background`), NetInfo (offline when not connected or when the internet is not reachable), `getRandomValues` — so it works with bare React Native and Expo and pins none of them. `runBackgroundSync(client, { timeoutMs })` runs one bounded cycle for a background task; nothing depends on background execution.
7. **`@offline-sync/react` works unchanged in React Native.**

## Consequences

- No native code in OfflineSync's packages; the app chooses its SQLite library.
- Every engine scenario and property test also runs on SQLite files (`pnpm test:sqlite`), and a test kills real processes with SIGKILL while they write and sync (`packages/sqlite/test/crash.test.ts`).
- The expo-sqlite and op-sqlite drivers are tested in Node against stand-ins with the same API (checked against their published type definitions), not against the native libraries; the example app is type-checked against the real libraries and bundled for Android and iOS, but not run on a device in CI.
- Queries hold the connection: one slow transaction delays others. Engine transactions are short by design (ADR-0008).

## Found while building it

Killing a process right after the server applied an update, but before the acknowledgement was stored, exposed an engine bug: the resent operation was acknowledged with a replayed result whose snapshot is not stored (ADR-0013), so the device showed its older server copy until the next pull, and the app could write over the user's change from that stale view. Acknowledged operations now stay in the local view (`awaitingPull`) until the shadow reaches the version the server reported, or until the server's state supersedes them (a resync that finds the record gone, a lost scope).
