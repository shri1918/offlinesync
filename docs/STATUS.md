# Project Status

Last updated: 2026-12-12 · Current phase: **3b — Existing tables (complete, awaiting review)** · Next: Phase 4, web (IndexedDB adapter, React hooks, examples)

Phase 1's open questions were answered with the recommended defaults (Q1–Q9 option A) when Phase 2 was started.

## What works today

| Component                                                 | State                           | Notes                                                                                                                                                                                    |
| --------------------------------------------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@offlinesync/protocol`                                   | Implemented                     | Wire types for protocol v1, error codes, runtime validators for every message (server- and client-side).                                                                                 |
| `@offlinesync/core`                                       | Implemented                     | Sync engine, collections and queries, operation queue, push/pull, conflicts, retry, migrations, HTTP transport, in-memory storage adapter.                                               |
| `@offlinesync/testing`                                    | Implemented                     | In-process protocol v1 server (**test-only**), fault-injecting fetch, crash-injecting adapter, storage adapter conformance suite, test clock.                                            |
| Reference server (`server/python`)                        | Implemented                     | FastAPI + PostgreSQL: push/pull/status, conflicts, idempotency, row-level security, JWT/OIDC + custom auth, admin API, retention, CLI. See [guides/server.md](guides/server.md).         |
| Protocol conformance suite (`tests/protocol-conformance`) | Implemented                     | Black-box suite for any server; SDK end-to-end tests against a real server.                                                                                                              |
| Docker image + Compose                                    | Written, **not yet built**      | Docker Hub is unreachable where Phase 3 was built; the CI `docker` job builds the image and runs the conformance suite against it. Until that job has passed once, treat it as untested. |
| Sync into existing tables                                 | Implemented                     | Map an entity to your own PostgreSQL table; your backend's own writes are synced too. See [guides/server.md](guides/server.md#syncing-into-your-existing-tables), ADR-0015.              |
| `@offlinesync/web` (IndexedDB), `react`                   | Not started                     | Phase 4.                                                                                                                                                                                 |
| `@offlinesync/sqlite`, `react-native`                     | Not started                     | Phase 6.                                                                                                                                                                                 |
| Dashboard, examples, guides                               | Not started (server guide done) | Phases 4, 5, 7.                                                                                                                                                                          |

Nothing is published to npm or PyPI yet.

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

### Implemented in `@offlinesync/core`

- Local writes: record change + operation in one storage transaction; the promise resolves only after commit.
- Operation lifecycle `pending → in_flight → acknowledged | retry | conflict | failed`, with leases, per-record ordering, and blocking behind conflicts/failures.
- Shadow + overlay model with rebase of local edits over remote changes, including edits over remote deletes.
- Push in configurable batches with idempotent op ids; automatic batch splitting on `413`.
- Pull with cursor committed in the same transaction as the page (compare-and-set); full resync on `410` and on every first pull of a scope.
- Field-level conflicts surfaced to the app (`conflict` event, `conflicts.list/resolve` with keep local / keep remote / merge), delete-vs-update both ways; `operations.retry/discard` for failed ops.
- Retry with exponential backoff and full jitter, `Retry-After`, classification of transient/auth/forbidden/upgrade/permanent errors; token refresh on `401`; `syncStalled` warning; ops are never dropped.
- Triggers: startup, after-write debounce, connectivity restored, foreground, interval, retry timer, manual; pause/resume.
- Multi-tab: leader election and cross-tab change notifications via the `Platform` interface (Web Locks/BroadcastChannel bindings come with `@offlinesync/web`); correctness does not depend on the leader.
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

`pnpm build && pnpm bench` measures engine overhead with the in-memory adapter and in-process server (no real disk or network). On a 2-vCPU Xeon @ 2.3 GHz, Node 22, 2,000 records: local create ≈ 0.7 ms/record, push ≈ 0.24 ms/op, initial pull ≈ 13 µs/record, indexed query ≈ 1.9 ms. These are **not** IndexedDB or SQLite numbers; those come with their adapters.

## Known limitations

Design-level (see [10-risks-and-tradeoffs.md](architecture/10-risks-and-tradeoffs.md)):

- Read authorization is per scope, not per record. Moving a record between scopes is not supported.
- Conflict detection is per top-level field; nested objects and arrays are whole values; no counters or list operations.
- Unsynced data in browser storage can be evicted by the browser (relevant once the IndexedDB adapter exists).
- No attachments. No encryption at rest. No guaranteed background sync.

Implementation, as of Phase 2:

- The in-memory adapter copies a table on each write transaction and scans for queries (O(n)). It is meant for tests, Node scripts and SSR, not large datasets.
- Queries support equality/`in`/range on indexed fields plus in-memory filtering and sorting; there are no joins or aggregates.
- `syncStalled` is emitted after every cycle once an op has 10+ attempts (not de-duplicated).
- Telemetry counts sent with pushes are stored per device by the server; the dashboard (Phase 5) will display them.
- Conflict `base` values are only available while the device's server copy is still at the op's base version; otherwise `base` is `null`.
- TypeScript is pinned to 6.0.3 because typescript-eslint does not support TypeScript 7 yet.
- The SDK does not call `GET /sync/status` yet; admin-requested resyncs and revocations reach it through pull responses (`410`, `403`).

Server, as of Phase 3:

- Existing tables: `TRUNCATE` and trigger-less bulk loads are not tracked; integer id columns are not supported (devices create ids offline); the mapped table must be in the same database.
- The rate limiter is per process; a global limit needs the reverse proxy.
- `sync_operations` grows by one row per client operation and is not pruned (it is the idempotency record); partitioning is a later optimisation.
- Admins can dismiss conflicts on the server but not edit records; the device keeps its own copy of a conflict until the app resolves it.
- No attachments (`501`).
- Network-level fault injection (Toxiproxy) and server throughput benchmarks are not done yet.
