# Project Status

Last updated: 2026-12-11 · Current phase: **2 — Core SDK (complete, awaiting review)** · Next: Phase 3, reference server

Phase 1's open questions were answered with the recommended defaults (Q1–Q9 option A) when Phase 2 was started.

## What works today

| Package                                 | State       | Notes                                                                                                                                         |
| --------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `@offlinesync/protocol`                 | Implemented | Wire types for protocol v1, error codes, runtime validators for every message (server- and client-side).                                      |
| `@offlinesync/core`                     | Implemented | Sync engine, collections and queries, operation queue, push/pull, conflicts, retry, migrations, HTTP transport, in-memory storage adapter.    |
| `@offlinesync/testing`                  | Implemented | In-process protocol v1 server (**test-only**), fault-injecting fetch, crash-injecting adapter, storage adapter conformance suite, test clock. |
| `@offlinesync/web` (IndexedDB), `react` | Not started | Phase 4.                                                                                                                                      |
| `@offlinesync/sqlite`, `react-native`   | Not started | Phase 6.                                                                                                                                      |
| Reference server (FastAPI/PostgreSQL)   | Not started | Phase 3.                                                                                                                                      |
| Dashboard, examples, guides             | Not started | Phases 4, 5, 7.                                                                                                                               |

Nothing is published to npm yet. **There is no production server yet**, so the SDK can only be used against the test server or against your own implementation of the protocol.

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
- Telemetry counts are sent with pushes but nothing consumes them until the server and dashboard exist.
- Conflict `base` values are only available while the device's server copy is still at the op's base version; otherwise `base` is `null`.
- TypeScript is pinned to 6.0.3 because typescript-eslint does not support TypeScript 7 yet.
- The folder is not under git yet (deleting files in the connected folder is not permitted in the session that created it); run `git init` before Phase 3.
