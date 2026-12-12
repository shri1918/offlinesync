# Project Status

Last updated: 2026-12-12 · Current phase: **7 — Release 0.1.0 prepared (awaiting the release tag)** · All seven phases of the plan are complete

Phase 1's open questions were answered with the recommended defaults (Q1–Q9 option A) when Phase 2 was started.

## What works today

| Component                                                 | State                      | Notes                                                                                                                                                                                     |
| --------------------------------------------------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@offline-sync/protocol`                                  | Implemented                | Wire types for protocol v1, error codes, runtime validators for every message (server- and client-side).                                                                                  |
| `@offline-sync/core`                                      | Implemented                | Sync engine, collections and queries, operation queue, push/pull, conflicts, retry, migrations, HTTP transport, in-memory storage adapter.                                                |
| `@offline-sync/testing`                                   | Implemented                | In-process protocol v1 server (**test-only**), fault-injecting fetch, crash-injecting adapter, storage adapter conformance suite, test clock.                                             |
| Reference server (`server/python`)                        | Implemented                | FastAPI + PostgreSQL: push/pull/status, conflicts, idempotency, row-level security, JWT/OIDC + custom auth, admin API, retention, CLI. See [guides/server.md](guides/server.md).          |
| Protocol conformance suite (`tests/protocol-conformance`) | Implemented                | Black-box suite for any server; SDK end-to-end tests against a real server.                                                                                                               |
| Docker image + Compose                                    | Written, **not yet built** | Docker Hub is unreachable where Phase 3 was built; the CI `docker` job builds the image and runs the conformance suite against it. Until that job has passed once, treat it as untested.  |
| Sync into existing tables                                 | Implemented                | Map an entity to your own PostgreSQL table; your backend's own writes are synced too. See [guides/server.md](guides/server.md#syncing-into-your-existing-tables), ADR-0015.               |
| `@offline-sync/web`                                       | Implemented                | IndexedDB storage adapter and browser platform (connectivity, lifecycle, Web Locks leadership, BroadcastChannel, storage persistence checks). See [guides/browser.md](guides/browser.md). |
| `@offline-sync/react`                                     | Implemented                | Provider and hooks: live queries, records with sync metadata, mutations, status, conflicts, operations, events. See [guides/react.md](guides/react.md).                                   |
| Examples                                                  | React (Vite), Next.js      | `examples/react-web` (task manager with service worker) and `examples/nextjs` (existing app with own login and tables), both with Playwright suites against the real server.              |
| `@offline-sync/sqlite`                                    | Implemented                | SQLite storage: expo-sqlite, op-sqlite and `node:sqlite` drivers. See [guides/react-native.md](guides/react-native.md), ADR-0017.                                                         |
| `@offline-sync/react-native`                              | Implemented                | App lifecycle (`AppState`), connectivity (NetInfo), secure ids, `runBackgroundSync`. **Not yet run on a device**; see below.                                                              |
| Dashboard (`dashboard/`)                                  | Implemented                | Self-hosted Next.js operations dashboard on the admin API. Docker image written, **not yet built** (CI builds it). See [dashboard/README.md](../dashboard/README.md).                     |
| Guides                                                    | Partly written             | Quick start, React, browser, Next.js, server, troubleshooting. React Native, conflict resolution and API reference guides come with Phases 6–7.                                           |

Nothing is published to npm or PyPI yet.

## Phase 7 — release preparation

- **Security review** ([security-review.md](security-review.md)): seven findings fixed, each with a test that fails without the fix where it is testable — a rate-limit bypass and unbounded limiter memory via rotating device ids (medium), deeply nested JSON answered with a retryable `500`, quadratic body reading, record data in database error logs, an unused prototype-unsafe helper, two moderate `minimatch` advisories in Expo's build tooling (override), and an npm scope that belongs to another project. Dependency audits clean (pnpm, pip-audit, npm). Known limitations listed.
- **npm**: packages renamed to **`@offline-sync/*`** (the `@offlinesync` scope is an unrelated project's). Version 0.1.0, full metadata, provenance, LICENSE in each package, build cache excluded. Checked: `publint` clean for all seven; type resolution correct for Node ESM and bundlers (Are The Types Wrong; ESM-only by design); `pnpm publish --dry-run` publishes all seven in dependency order; the tarballs installed into a project outside the repository type-check (nodenext and bundler, library types included) and sync a SQLite "phone" with an IndexedDB "browser".
- **PyPI**: `offlinesync-server` 0.1.0 with compatible dependency ranges (the lockfile keeps exact pins), project links, classifiers, `py.typed`. Checked: the wheel installed into a fresh virtualenv migrates a new database as an ordinary role, serves, and syncs two devices using the npm tarballs.
- **Release automation**: `.github/workflows/release.yml` on `v*.*.*` tags: verify (version check, full suite, server suite) → npm (provenance) / PyPI (trusted publishing) / multi-arch images to GHCR (SBOM, provenance) → GitHub release from the CHANGELOG. Actions pinned to commit SHAs. `scripts/version.mjs` sets and checks versions. [RELEASING.md](../RELEASING.md), [CHANGELOG.md](../CHANGELOG.md).

Not verified: the release workflow and the Docker images have not run yet — the first tag is their first run. Nothing has been published; publishing needs the one-time setup in RELEASING.md (npm organization `offline-sync`, PyPI trusted publisher).

## Phase 6 — mobile

- **`@offline-sync/sqlite`**: one adapter over a five-function driver; drivers for expo-sqlite, op-sqlite and Node's built-in `node:sqlite` (`@offline-sync/sqlite/node`). Keys are encoded into ASCII whose byte order equals the storage key order, so SQLite sorts and range-scans them natively. Tables per store and per index (`WITHOUT ROWID`), layout changes migrated in one transaction (indexes added with backfill, rebuilt or dropped; changed primary keys refused). `BEGIN IMMEDIATE`/`COMMIT` on one connection, WAL with `synchronous = FULL`. Reopens after `stop()`/`resetLocalData()`.
- **`@offline-sync/react-native`**: `reactNativePlatform({ AppState, NetInfo, getRandomValues })` — sync on resume and when the connection returns ("connected but no internet" counts as offline), refuses to run without a secure random source; `runBackgroundSync(client, { timeoutMs })` for background tasks.
- **Example** (`examples/react-native`, Expo SDK 58, React Native 0.88): task list with SQLite, status, conflicts and optional background sync. Outside the pnpm workspace with its own lockfile.
- Guide: [React Native](guides/react-native.md).

Bugs found and fixed:

1. **A change could appear to revert, and the app could write over it.** When a process died after the server applied an update but before the acknowledgement was stored, the resent operation was acknowledged with a replayed result (whose snapshot is not stored, ADR-0013); the device then showed its older server copy until the next pull, and the app wrote from that stale value. Acknowledged operations now stay in the local view (`awaitingPull`) until the shadow reaches the version the server reported, or until the server's state supersedes them (resync without the record, lost scope). Found by the kill -9 test; two engine scenarios reproduce it and fail without the fix.
2. **After a crash, unsent changes waited a minute.** Operations left "in flight" by a dead process were only retried when their lease expired (2 × request timeout). Storage that cannot be shared between processes now reclaims them at startup.
3. `AppStateLike` did not accept React Native's real `AppState` (`currentState` may be `undefined`) — found by type-checking the example against the real types.

Tests:

- **Key encoding** (fast-check, 5,000 random keys per property, including `-0`, infinities, lone surrogates and nested arrays): encoded order equals `compareKeys`; prefix bounds select exactly what `hasPrefix` selects.
- **Storage adapter conformance** for three drivers: `node:sqlite` files, and stand-ins with the expo-sqlite and op-sqlite APIs (checked against expo-sqlite 58 and op-sqlite 19 type definitions) backed by `node:sqlite`.
- **Every engine scenario and the property test on SQLite files** (`pnpm test:sqlite`, 125 tests; property test 200 runs per policy locally).
- **Process kill test**: a child process writing and syncing over HTTP is killed with SIGKILL at varying moments and restarted on the same file, 12 rounds by default (60 rounds passed three times in a row locally; 40 in CI, 300 nightly). Checks: every create and update it reported saved is on the server, the device converges with nothing pending, failed or in conflict, and every record's version equals one plus its number of updates (no update applied twice or written from a stale view).
- **React Native platform** with simulated `AppState` and NetInfo, on SQLite: offline writes, sync on reconnect without `syncNow()`, changes arriving on resume, listeners removed on stop, `runBackgroundSync` within and over its time budget.
- **Example app**: type-checked against the real React Native, expo-sqlite, NetInfo and expo-crypto types, and bundled with Metro for Android and iOS (Hermes bytecode); the bundles contain no Node-only code.

Not verified: the app has **not been run on a device or emulator**, and the expo-sqlite / op-sqlite drivers have not run against the native libraries (only against stand-ins with their APIs). That needs a manual run (`npx expo run:android`) or a device-farm job.

## Phase 5 — dashboard

- **`dashboard/`** (Next.js 16, Tailwind 4): overview with counts and hourly charts (operations by result, requests by outcome; hover tooltips and a table view; palette validated for colour-vision deficiencies in light and dark), devices (revoke, reactivate, request resync), operations by result with server errors, conflicts (open / auto-resolved / resolved, dismiss), sync activity (request log with request ids), entities (policy, record counts, record store or mapped table and columns), configuration (no secrets) with cleanup, audit log, server health. Project switcher. Light and dark mode; usable on a phone.
- **Security** (ADR-0012, now accepted): the admin token stays on the dashboard server; operators sign in with one password (SHA-256 configured), signed `HttpOnly`/`SameSite=Strict` session cookie bound to the password, 12-hour sessions, login rate limits per client and overall, a session check in every page and server action, two-step confirmation for recovery actions, `X-Frame-Options: DENY` and `no-store` on pages. Record contents stay hidden unless the project opts in.
- **Admin API additions**: `stats` (hourly buckets), `config` (effective configuration with a fixed allow-list of public auth options), record counts and storage per entity, and overview counts that include mapped tables and their tombstones (they previously counted only the record store).
- **Deployment**: `output: 'standalone'`, `docker/dashboard.Dockerfile`, and an optional `dashboard` profile in `docker/compose.yml`.

Tests:

- **Playwright, real server and PostgreSQL** (`pnpm test:e2e:dashboard`): SDK clients create records, a rejected operation and a two-user conflict; the browser then checks sign-in (wrong password, sign-out, protected pages), overview counts and the chart's table view, rejected operations with their error, conflict values hidden by default, dismissal and its audit entry, device revocation and reactivation verified **from the device's side** (its sync is refused, then works again), entities of a mapped-table project, configuration, health, and no horizontal scrolling at phone width. 7 tests, passing on repeated runs in Chrome.
- **Unit** (Vitest): session tokens (expiry, tampering, foreign keys, malformed input), password checks, the login limiter, configuration validation — 6 tests.
- **Server**: 2 new pytest tests (stats, entity counts, configuration never contains a configured JWT secret; counts for mapped tables). 66 pytest in total.
- The production build was started the way the Docker image starts it (`node dashboard/server.js` from the standalone output): pages, static assets, redirects and security headers work. The image itself has not been built (Docker Hub is unreachable here).

## Phase 4 — web integration

- **`@offline-sync/web`**: native IndexedDB adapter (ADR-0016) — `durability: 'strict'` commits, automatic database versioning when the schema's stores or indexes change (data kept; other tabs told via `onVersionChange`), `QuotaExceededError` → `QUOTA_EXCEEDED`. `browserPlatform()` — online/offline, `visibilitychange`/`pageshow`/`pagehide`, Web Locks leadership (with an immediate "another tab leads" signal), BroadcastChannel, `navigator.storage` persistence and quota checks reported as `storageWarning` events; optional `persist()` request.
- **`@offline-sync/react`**: `OfflineSyncProvider` (StrictMode-safe start/stop), `useOfflineQuery`, `useOfflineRecord`, `useOfflineMutation`, `useSyncStatus`, `useOfflineReady`, `useConflicts`, `useOperations`, `useSyncEvent`, and `createOfflineSyncHooks<typeof schema>()` for schema-typed hooks. SSR-safe; renders no UI.
- **Examples**: React task manager (create/edit/tick/delete, status bar, conflict and failed-change panels, storage warnings, hand-written service worker so the build reopens offline, one database per user). Next.js inventory app with its own cookie login and PostgreSQL tables: a `/api/sync-token` route issues 5-minute HS256 JWTs with team scopes, the server syncs the app's `items` table in place (ADR-0015), server-rendered pages and a server action keep using SQL.
- **Server**: JWT `secret_env` (HS256 secret from the environment instead of the config file); `table-setup` now works on a database the server has never started on.
- **Guides**: quick start, React, browser, Next.js, troubleshooting.

Bugs found and fixed in this phase:

1. **Tab coordination was keyed by the client's `name` option (default `'default'`), not by its database.** Two clients with different databases on one origin — e.g. Alice in one tab and Bob in another — shared one leader lock, so only one of them ever synced. Coordination now defaults to the storage adapter's `id` (`indexeddb:<name>`). Found by the IndexedDB benchmark; covered by a real-browser test that fails without the fix.
2. **`start()` returned before leadership was known**, so `await start(); await syncNow()` was skipped as `notLeader` in the tab that was about to lead. `start()` now waits until the platform reports "acquired" or "another tab leads" (bounded at 1 s).
3. **The engine reported `phase: 'idle'` before `start()` finished**, so a status subscriber could call the API and get `NotStartedError`. `phase` now leaves `stopped` only when the client is usable.
4. **`table-setup --apply` failed on a fresh database with existing rows** (the backfill referenced a project row that only server startup created; the test fixture had masked it). Found by the Next.js example's seed data; covered by a new test that fails without the fix.
5. **`useOfflineQuery` ignored changes to a query's `filter` function** (the stable-query key was a JSON serialization, which drops functions). Covered by a test that fails without the fix.
6. **The example's service worker served a blank page offline** because cached assets missed on `Vary: Origin`; it now matches with `ignoreVary`. Found by the Playwright offline-reload test.
7. Controlled checkboxes snapped back while the local write committed; both examples now show the value optimistically, and the React guide documents the pattern.

A failing `getAuthToken` (e.g. the app's token route unreachable while offline) is now reported as a retryable network failure without sending the request.

Tests:

- **Every engine, scenario and property test also runs on the IndexedDB adapter** (`pnpm test:idb`, fake-indexeddb): 123 tests, part of `pnpm check` and CI.
- **Real browser** (`pnpm test:browser`, Vitest browser mode): the storage adapter conformance suite, Web Locks/BroadcastChannel behaviour, two tabs on one database, two databases on one origin — 15 tests, passing in Google Chrome 158 locally.
- **React hooks** (jsdom): live queries in StrictMode, status, remote changes, records with metadata, conflict resolution, failed operations, query identity — 5 tests.
- **Example apps end to end** (Playwright, Chrome, real Python server and PostgreSQL):
  - React: offline creates/edits/deletes, reload while offline through the service worker, reconnect; a same-field conflict between two users resolved in the UI while a different field merges; two tabs sharing data offline. 3 tests, 15/15 passing with `--repeat-each 5`.
  - Next.js: device edits appear in the server-rendered report from SQL; the app's own SQL update reaches the device; another team never sees the data; an offline edit colliding with a teammate's is resolved; the token route requires a session and scopes tokens. 3 tests, passing on three consecutive runs.
- Totals: 174 Node tests (8 skipped without a server), 123 on IndexedDB, 15 in the browser, 6 Playwright, 64 pytest, 55 against the real server.

Firefox and WebKit runs are configured in CI (`browser` job, matrix of three engines) but have **not been run yet**: only Chrome is available where this phase was built. The offline-reload step is Chromium-only in the React suite, because Playwright's Firefox does not support service workers.

## Phase 3b — existing tables

- Entities can be backed by existing application tables: explicit field ↔ column mapping, uuid/text ids, scope from an existing column (with prefix) or an added `os_scope` column.
- `offlinesync-server table-setup --print | --apply`: adds three bookkeeping columns, an index and a change-tracking trigger, and backfills existing rows. The server refuses to start while a mapped table is not ready for the current mapping.
- PostgreSQL converts types both ways; creates write only the fields sent, so table defaults apply; constraint and type errors are permanent per-operation rejections.
- A trigger syncs the application's own inserts, updates (of synced columns only) and deletes, with field-level conflict detection, under the same scope locks as device pushes. Rows moved to another scope become a deletion there and a creation in the new scope.
- Tombstones for table-backed records live in `sync_tombstones`; retention covers them.

Tests: 21 new pytest tests (62 in total) with realistic tables (UUID ids, integer workspace scope, `date`/`numeric`/`boolean`, unsynced columns, pre-existing rows), including concurrent application and device writers with a reader — which misses 27–30 of 160 records if the engine's scope lock is removed. The conformance suite and the SDK end-to-end tests also run against a mapped-table project (55 tests against the real server; the randomized convergence test passes 100 runs per project).

## Phase 3 — reference server

- Push: scope rows locked in sorted order before any seq is allocated and held until commit (gap-free feed, ADR-0005); one savepoint per op; idempotency by `(project, opId)` with request hash; per-record blocking after a conflict or rejection; field-level conflicts with `manual`, `lastWriteWins`, `serverWins`, field groups, delete/update policies and resurrection; read-only fields; JSON Schema validation of the merged record; size limits.
- Pull: `REPEATABLE READ` snapshot, latest-state feed by `last_seq`, tombstones (omitted on first pull), opaque cursors, `410` below the tombstone horizon.
- Security: PostgreSQL row-level security on every table (`FORCE`), startup refusal for superuser/`BYPASSRLS` roles, device binding, per-scope authorization on every request, per-record write hook, HTTPS enforcement, body/batch/record limits, per-device rate limiting, audit log, record values hidden from admins by default.
- Auth: JWT via JWKS or key (asymmetric by default; `none` and key confusion refused), trusted proxy header, custom factories; authorization from token claims, static grants or custom code.
- Admin API for the dashboard: overview, entities, devices (revoke, reactivate, request resync), operations, conflicts (dismiss), activity, audit log, retention.
- CLI: `serve`, `migrate`, `gc`, `admin-token`, `check-config`.

Tests:

- **41 pytest tests** against real PostgreSQL 16 as a non-superuser role (so RLS is enforced as in production): protocol behaviour, every conflict policy, rejections, request errors, isolation at SQL level and through the API, JWT attacks, HTTPS/proxy handling, limits, rate limiting, admin API, retention.
- **Concurrency test:** 8 writers stalling mid-transaction plus a reader pulling continuously; the reader must see every record and seqs must be contiguous. Removing the scope lock makes it fail (181 of 240 records missed), so it really guards the guarantee.
- **Fuzzing (Hypothesis):** random request bodies never produce a 500. This found that Python's JSON parser accepted `NaN`/`Infinity`; the server now refuses non-standard JSON.
- **Conformance suite:** 13 black-box checks, passing against both the test server and the Python server.
- **SDK end to end against the Python server:** brief scenarios 1, 2, 3, 5, 6, 7, 8, 9, plus a randomized three-device convergence test with lost/duplicated/corrupt responses and crashes (passes 200 runs locally, 15 per CI run).
- ruff and mypy `--strict` pass.

### Implemented in `@offline-sync/core`

- Local writes: record change + operation in one storage transaction; the promise resolves only after commit.
- Operation lifecycle `pending → in_flight → acknowledged | retry | conflict | failed`, with leases, per-record ordering, and blocking behind conflicts/failures.
- Shadow + overlay model with rebase of local edits over remote changes, including edits over remote deletes.
- Push in configurable batches with idempotent op ids; automatic batch splitting on `413`.
- Pull with cursor committed in the same transaction as the page (compare-and-set); full resync on `410` and on every first pull of a scope.
- Field-level conflicts surfaced to the app (`conflict` event, `conflicts.list/resolve` with keep local / keep remote / merge), delete-vs-update both ways; `operations.retry/discard` for failed ops.
- Retry with exponential backoff and full jitter, `Retry-After`, classification of transient/auth/forbidden/upgrade/permanent errors; token refresh on `401`; `syncStalled` warning; ops are never dropped.
- Triggers: startup, after-write debounce, connectivity restored, foreground, interval, retry timer, manual; pause/resume.
- Multi-tab: leader election and cross-tab change notifications via the `Platform` interface (Web Locks/BroadcastChannel bindings come with `@offline-sync/web`); correctness does not depend on the leader.
- Schema migrations of records and unsynced op payloads in one transaction; index changes re-index existing rows; new entities trigger a resync; refuses to open data from a newer schema.
- Status store (`useSyncExternalStore`-compatible), typed events, typed errors.
- UUIDv7 ids (monotonic, collision-resistant).

## Test results (Phase 2 exit)

- **140 tests**, all passing: unit, storage adapter conformance (memory adapter), engine scenarios covering brief §16 scenarios 1–7, 9 and 10 (scenario 8, tenant isolation, is covered client-side here and server-side in Phase 3), lifecycle and multi-tab tests.
- **Property-based test** (fast-check): random programs on three devices with lost requests, lost responses, duplicated requests, `503`s, corrupt bodies, failed server commits and crashes at random storage calls. It checks invariants I1–I4 continuously and at the end, for three conflict policies. It passes 1,000 runs per policy locally (40 per policy in the default `pnpm test`, 300 per policy in the nightly CI job).
- Coverage of `packages/core/src/engine`: 93 % statements, 96 % lines.
- `tsc` (strict), ESLint (type-checked rules), Prettier and the build all pass.

### Bugs found by the property test and fixed in Phase 2

1. A device that created a record, lost the push response, and made its first pull after another device deleted the record kept the record forever (initial pulls omit tombstones). → First pulls are run as resyncs. Protocol spec updated (ADR-0013).
2. Results replayed for duplicate requests carry the record as it was at first processing; storing them could resurrect deleted records. → Duplicate snapshots are not stored. Protocol spec updated (ADR-0013).

Two further bugs were found by the lifecycle tests and fixed: `pause()` during a running cycle was overwritten in the status, and `operations.retry()` resent the rejected op id, so the server replayed the rejection. Retry now uses a new id.

## Benchmarks

Engine overhead (`pnpm build && pnpm bench`, in-memory adapter, in-process server, Node 22, 2-vCPU Xeon @ 2.3 GHz, 2,000 records): local create ≈ 0.7 ms/record, push ≈ 0.24 ms/op, initial pull ≈ 13 µs/record, indexed query ≈ 1.9 ms.

IndexedDB in Google Chrome 158 (`pnpm bench:browser`, headless, 2-vCPU Xeon @ 2.1 GHz VM, in-page test server, 2,000 records, two runs):

| Measurement                                           | Result                        |
| ----------------------------------------------------- | ----------------------------- |
| Local create (one durable transaction each, `strict`) | 1.7–1.8 ms per record         |
| Indexed equality query returning 1,000 records        | ≈ 80 ms                       |
| Indexed range query returning 100 records             | ≈ 7–8 ms                      |
| Push of 2,000 operations (batches of 200), incl. acks | ≈ 2.3 ms per operation        |
| Initial pull of 2,000 records into an empty database  | ≈ 0.6 ms per record (≈ 1.2 s) |

These are measurements on a slow shared VM, not a claim about your users' devices; run `pnpm bench:browser` on yours. Push spends most of its time in IndexedDB requests while applying acknowledgements; batching those further is a possible optimisation.

## Known limitations

Design-level (see [10-risks-and-tradeoffs.md](architecture/10-risks-and-tradeoffs.md)):

- Read authorization is per scope, not per record. Moving a record between scopes is not supported.
- Conflict detection is per top-level field; nested objects and arrays are whole values; no counters or list operations.
- Unsynced data in browser storage can be evicted by the browser unless the origin has persistent storage; the SDK warns (`storageWarning`) and can request persistence, but cannot prevent eviction.
- No attachments. No encryption at rest. No guaranteed background sync.

Implementation, as of Phase 2:

- The in-memory adapter copies a table on each write transaction and scans for queries (O(n)). It is meant for tests, Node scripts and SSR, not large datasets.
- Queries support equality/`in`/range on indexed fields plus in-memory filtering and sorting; there are no joins or aggregates.
- `syncStalled` is emitted after every cycle once an op has 10+ attempts (not de-duplicated).
- Telemetry counts sent with pushes are stored per device by the server; the dashboard (Phase 5) will display them.
- Conflict `base` values are only available while the device's server copy is still at the op's base version; otherwise `base` is `null`.
- TypeScript is pinned to 6.0.3 because typescript-eslint does not support TypeScript 7 yet.
- The SDK does not call `GET /sync/status` yet; admin-requested resyncs and revocations reach it through pull responses (`410`, `403`).

Mobile, as of Phase 6:

- Not run on a real device or emulator yet (see Phase 6).
- One JavaScript context per database; an app extension or widget with its own JS runtime cannot share it.
- Background sync is opportunistic (the OS decides); the app never depends on it.

Dashboard, as of Phase 5:

- One shared operator password and one role; per-person accounts belong to an SSO or reverse proxy in front of it. The server's audit log attributes dashboard actions to the admin token, not to a person.
- Lists show the latest 100–200 entries without paging or search; charts cover the last 24 hours.
- Admins can dismiss conflicts and revoke devices but not edit records.

Web, as of Phase 4:

- `syncNow()` in a tab that is not the leader forwards the request to the leading tab and returns `skipped: 'notLeader'` without waiting for that tab's result.
- The Next.js example has no service worker, so it cannot be opened with no network at all (it keeps working offline once loaded). The React example's worker is a starting point, not a general-purpose PWA setup.
- No SQLite / React Native adapter yet (Phase 6).

Server, as of Phase 3:

- Existing tables: `TRUNCATE` and trigger-less bulk loads are not tracked; integer id columns are not supported (devices create ids offline); the mapped table must be in the same database.
- The rate limiter is per process; a global limit needs the reverse proxy.
- `sync_operations` grows by one row per client operation and is not pruned (it is the idempotency record); partitioning is a later optimisation.
- Admins can dismiss conflicts on the server but not edit records; the device keeps its own copy of a conflict until the app resolves it.
- No attachments (`501`).
- Network-level fault injection (Toxiproxy) and server throughput benchmarks are not done yet.
