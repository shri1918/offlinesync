# 09 — Testing Strategy

Basic CRUD passing proves little. Tests check **invariants** under **faults**, across **adapters** and **backends**.

## 1. Invariants

Every automated test that runs a sync scenario checks these at the end, and property-based tests check them after every step.

| Id  | Invariant                                                                                                                                                                                                         |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I1  | **No lost writes.** Every local write whose promise resolved is either in the operations store (non-acknowledged) or reflected in the server state, or recorded as a conflict/failure visible to the app.         |
| I2  | **At-most-once effect.** The server applies each `opId` at most once; a record's `version` equals the number of ops (client, admin or server-originated) applied or merged into it.                               |
| I3  | **Cursor safety.** For every scope, every change with `seq ≤` the persisted cursor is reflected in the local shadow (with equal or newer version).                                                                |
| I4  | **Convergence.** After faults stop and every device syncs twice with no new writes, all devices' shadows equal the server state for their scopes, and every local view equals its shadow plus its unresolved ops. |
| I5  | **No silent loss in conflicts.** Every value overwritten or dropped by a policy appears in a conflict record (open or auto-resolved).                                                                             |
| I6  | **Isolation.** No response to principal P contains data from a scope P cannot read; no write by P lands in a scope P cannot write.                                                                                |
| I7  | **Gap-free feed.** On the server, committed seqs per scope form a contiguous prefix at every observable moment.                                                                                                   |

## 2. Test layers

| Layer                 | Tool                                                    | Scope                                                                                                                            | Runs                                                    |
| --------------------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| Unit                  | Vitest, pytest                                          | Pure functions: overlay replay, conflict detection, backoff, cursor codec, query evaluator                                       | every commit                                            |
| Adapter conformance   | `@offlinesync/testing` on Vitest                        | Same suite for memory, IndexedDB (fake-indexeddb), IndexedDB (real browsers via Playwright), SQLite (better-sqlite3)             | every commit (real browsers: every PR)                  |
| Engine property tests | fast-check                                              | Random workloads × N simulated devices × fault schedule against `memoryServer`; check I1–I5                                      | every commit (short), nightly (long)                    |
| Crash simulation      | crash-injecting memory adapter                          | Kill the client at every storage-call boundary during write, push-ack and pull-apply; restart from persisted state; check I1, I3 | every commit                                            |
| Server integration    | pytest + real PostgreSQL (Testcontainers)               | Endpoints, transactions, RLS, idempotency, conflict engine                                                                       | every commit                                            |
| Server concurrency    | pytest + Hypothesis + threads                           | Parallel pushes to the same/different scopes; concurrent pulls; check I2, I7                                                     | every PR                                                |
| Protocol conformance  | TypeScript black-box HTTP suite                         | Any server URL; reports which guarantees hold                                                                                    | every PR against reference server                       |
| End-to-end            | Playwright                                              | Real browser + real server: offline mode, reload, multi-tab, two contexts                                                        | every PR                                                |
| Chaos                 | Docker Compose + Toxiproxy                              | Latency, bandwidth limits, packet loss/reset, timeouts, server kill/restart, Postgres restart                                    | nightly                                                 |
| Mobile                | Node (SQLite) + emulator suite (Maestro/Detox, Phase 6) | Lifecycle and kill/restart                                                                                                       | Phase 6 onwards, nightly                                |
| Benchmarks            | Vitest bench / scripts                                  | Local write latency, push/pull throughput, initial sync of N records, query latency                                              | on demand + release; published with hardware and method |

## 3. Fault injection

`faultyTransport(inner, schedule)` wraps any transport and can, per request:

- fail before sending (offline), after sending but **before the response** (the server applied it, the client doesn't know — the key idempotency case), or time out;
- delay, duplicate (send twice), or reorder concurrent requests;
- return 401 / 429 / 503 / 500 / 413;
- truncate or corrupt the response body.

The crash-injecting adapter wraps any adapter and can throw "process died" at the k-th storage call, discarding uncommitted transactions; the test then builds a new SDK instance on the persisted state.

Toxiproxy (MIT) provides real-network faults between real processes in the chaos suite.

## 4. Critical scenarios (from the brief)

| #   | Scenario                              | Where tested                    | Pass criteria                                                                                                                                   |
| --- | ------------------------------------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Create 100 records offline, reconnect | engine, e2e                     | all 100 on server once; pending → 0; I1–I4                                                                                                      |
| 2   | Same record updated on two devices    | engine, server, e2e             | different fields → merged; same field → conflict raised on the second pusher with base/local/remote; I5                                         |
| 3   | Disconnect during push                | engine (response lost), chaos   | re-send yields `duplicate`; no double effect; I2                                                                                                |
| 4   | Disconnect during pull                | engine, chaos                   | cursor unchanged for failed page; next pull completes; I3                                                                                       |
| 5   | Restart with pending ops              | crash sim, e2e (reload), mobile | ops survive; expired leases reclaimed; I1                                                                                                       |
| 6   | Same operation sent twice             | server, conformance             | second returns stored result with `duplicate: true`; version unchanged                                                                          |
| 7   | Auth expires during sync              | engine, e2e                     | 401 → refresh → retry; if refresh fails, `authRequired`, ops kept                                                                               |
| 8   | Tenant isolation                      | server, conformance             | every endpoint × foreign scope/project/device → 403/404, no data; I6                                                                            |
| 9   | Delete and tombstones                 | engine, server, e2e             | delete replicates; delete-vs-update conflict per policy; tombstone GC → 410 → resync converges                                                  |
| 10  | Schema migration with pending ops     | engine, e2e                     | migration rewrites records and pending op payloads in one transaction; ops push successfully; `SCHEMA_UPGRADE_REQUIRED` holds ops until upgrade |

Additional scenarios: large batches (10k ops; batch splitting on 413), slow network (pulls of 100k records at 256 kbit/s), intermittent connectivity (flapping every 2 s), concurrent tabs (3 tabs writing while leader changes), storage quota exceeded, clock skew of ±1 day on devices (must have no effect).

## 5. Acceptance gates

A phase cannot close if any of the following fail: invariants I1–I7 in their applicable suites; the critical scenarios assigned to that phase; adapter conformance for every adapter shipped; the protocol conformance suite against the reference server; `tsc`, ESLint, Ruff, mypy; the build of every package and image.

Performance numbers are reported only from the benchmark harness, with hardware, dataset size and method. No performance claims appear in docs without a linked result.
