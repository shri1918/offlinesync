# 10 — Technical Risks and Trade-offs

Ordered roughly by impact. "Mitigation" says what the design does; "Residual" says what remains true after it.

## R1. Browser storage can be evicted (High)

Browsers may delete IndexedDB data under storage pressure. Safari also deletes script-written storage for sites the user hasn't interacted with for 7 days (unless installed to the home screen). Evicted storage means **lost pending operations** — the one thing the product promises not to do.

- Mitigation: call `navigator.storage.persist()` on start (configurable); expose `persisted` and quota estimates; emit `storageWarning`; sync promptly whenever online so the window of unsynced data is small; recommend PWA installation in docs for offline-heavy web apps.
- Residual: on the web, durability of unsynced data is ultimately the browser's decision. The docs state this plainly. Native apps (SQLite) do not have this problem.

## R2. IndexedDB transaction semantics (High)

IndexedDB transactions commit automatically once no requests are pending at the end of a task. Awaiting anything else (fetch, timers, user callbacks) inside a transaction silently commits early or throws `TransactionInactiveError`, which could break write-path atomicity.

- Mitigation: the StorageAdapter contract forbids non-storage awaits inside transaction callbacks (ADR-0008); the core is written to respect it; the conformance suite runs against real browsers; Dexie's transaction handling is used rather than raw IDB.
- Residual: contributors must respect the rule; a lint rule / code review checklist covers the `core` write and sync paths.

## R3. Per-scope write serialization limits throughput (Medium)

Gap-free cursors come from locking the scope row for the duration of a push transaction (ADR-0005). All writes to one scope are serialized.

- Trade-off accepted: correctness and simplicity over peak throughput. Most apps have many small scopes (per workspace/user). A batch of a few hundred ops commits in milliseconds, which supports many writes per second per scope.
- Residual: a single very hot scope (thousands of concurrent writers) will queue. Alternative designs (transaction-id visibility watermarks via `pg_snapshot_xmin`, or a separate sequencer) can replace the lock later without changing the protocol. To be measured in Phase 3 benchmarks.

## R4. Generic JSONB store vs. existing application tables (Medium — product decision)

The reference server keeps synced data in its own `sync_records` table. Developers with existing tables must either (a) implement the protocol in their own backend, (b) mirror data between `sync_records` and their tables, or (c) wait for a mapped-table store.

- Mitigation: the `RecordStore` interface isolates storage; the protocol is backend-independent with a conformance suite; a mapped-table store is designed (columns in [06](06-data-model.md)).
- Decision needed: Q1 in [open-questions.md](open-questions.md).

## R5. Authorization changes and partial replication (Medium)

Once data is on a device, the server cannot take it back if the device stays offline. Per-record read rules make this worse: a record leaving a user's view would need an explicit eviction message.

- Mitigation: v1 authorizes reads per scope; losing scope access triggers local removal on next contact; per-record read rules are deferred (Q2).
- Residual: data already on a device that never reconnects remains there. This applies to every offline-capable system.

## R6. Field-level merge can produce semantically invalid records (Medium)

Two non-overlapping edits can each be valid but combine into an invalid record (e.g. `startDate` moved after an `endDate` edited elsewhere).

- Mitigation: `fieldGroups` treat related fields as one unit; server-side validation runs on the **merged** result and rejects the op if invalid (`VALIDATION_FAILED` with `details.reason = 'merge'`), surfacing it to the app; `custom` resolver hook.
- Residual: developers must declare groups for coupled fields. Documented with examples.

## R7. Nested data, arrays, counters (Medium)

Conflict detection is per top-level field. Two devices editing different keys of a nested object, appending to an array, or incrementing a counter will conflict (or overwrite under LWW).

- Mitigation: documented modelling guidance (normalize to separate records or top-level fields); conflicts are surfaced, not silently lost.
- Future: dotted-path field metadata, `increment` and set/list operations, optional CRDT fields.

## R8. Schema migrations with pending operations (Medium)

Pending ops written under schema vN must still be valid after the app upgrades to vN+1, and the server may be on either version during a rollout.

- Mitigation: client migrations transform records **and** pending op payloads in one transaction; ops carry `schemaVersion`; the server advertises `minClientSchemaVersion`; `SCHEMA_UPGRADE_REQUIRED` holds ops (never drops them) until the app updates. Guidance: server changes must be backward compatible for one client schema version (expand/contract).
- Residual: developers must write migrations for op payloads; the testing package provides a helper to test them.

## R9. Tombstone and operation-log growth (Low–Medium)

Tombstones and `sync_operations` grow without bound by default.

- Mitigation: retention jobs with explicit settings; `410 CURSOR_EXPIRED` + full resync when tombstones are collected; idempotency retention advertised to clients. Retention must exceed the longest expected offline period — documented with a warning.

## R10. Mobile background execution (Low)

iOS and Android heavily restrict background work; React Native background sync is unreliable.

- Mitigation: the design never depends on background execution — sync runs on start, resume, connectivity change, and manual request. Background tasks (e.g. `expo-background-task`) may be added later as opportunistic extras.

## R11. Multi-tab without Web Locks (Low)

Older browsers or unusual contexts may lack the Web Locks API.

- Mitigation: correctness relies on transactional leases and cursor CAS, not on leader election; without locks every tab may sync, causing duplicate requests that the server de-duplicates.

## R12. Large initial sync (Low–Medium)

A new device joining a scope with 100k+ records downloads everything.

- Mitigation: paginated pull with resumable cursors (progress survives restarts); gzip; tombstones omitted on first sync; status exposes progress. Partial sync by query is future work.

## R13. Dependency and toolchain churn (Low)

TypeScript 7 (native compiler) and pre-1.0 `tsdown` are new; ecosystem tools may lag.

- Mitigation: `core` and `protocol` have zero runtime deps; compatibility checks at the start of Phase 2 with a documented fallback (TypeScript 6.x, plain `tsc` emit).

## Summary of key trade-offs

| Choice                                     | Gain                                             | Cost                                                               |
| ------------------------------------------ | ------------------------------------------------ | ------------------------------------------------------------------ |
| Server-assigned versions, no client clocks | Correct ordering regardless of device clocks     | "Last write" in LWW means last to reach the server, not last typed |
| Per-scope serialization                    | Simple, provably gap-free cursors                | Throughput ceiling per scope                                       |
| Latest-state feed (not op replay)          | Small pulls, simple clients, compaction for free | Clients do not see intermediate states or server-side history      |
| Shadow + overlay                           | Clean rebase, three-way conflict data            | ~2× local storage for records with pending edits                   |
| `manual` as default conflict policy        | Never loses user intent                          | App must handle conflict events (hooks make it easy)               |
| Scope-granular reads                       | Clean revocation, simple server                  | Developers must design scopes to match permissions                 |
| JSONB generic store first                  | Fast to build, works for new apps                | Existing-table integration needs Q1                                |
