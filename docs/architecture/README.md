# OfflineSync — Phase 1 Architecture

Status: **Reviewed design.** The client side (protocol package and core SDK) is implemented as of Phase 2; see [STATUS.md](../STATUS.md). Phase 2 refined the protocol in two places (ADR-0013).

| #   | Document                                                     | Covers                                                   |
| --- | ------------------------------------------------------------ | -------------------------------------------------------- |
| 01  | [Existing project analysis](01-existing-project-analysis.md) | What was in the repository before Phase 1                |
| 02  | [System architecture](02-system-architecture.md)             | Layers, components, data flow, sync algorithm            |
| 03  | [Repository structure](03-repository-structure.md)           | Monorepo layout, package boundaries, tooling, versions   |
| 04  | [SDK API design](04-sdk-api.md)                              | Public TypeScript API, React hooks, events, errors       |
| 05  | [Sync protocol](05-sync-protocol.md)                         | `/sync/push`, `/sync/pull`, `/sync/status`, error codes  |
| 06  | [Data model](06-data-model.md)                               | Client storage schema, PostgreSQL schema                 |
| 07  | [Security design](07-security.md)                            | Auth, authorization, tenant isolation, threat model      |
| 08  | [Roadmap](08-roadmap.md)                                     | Phases 2–7 with exit criteria                            |
| 09  | [Testing strategy](09-testing-strategy.md)                   | Invariants, harness, fault injection, critical scenarios |
| 10  | [Risks and trade-offs](10-risks-and-tradeoffs.md)            | Known hard problems and how the design handles them      |
| —   | [Open questions for review](open-questions.md)               | Decisions that need your sign-off before Phase 2         |
| —   | [Architecture Decision Records](../adr/README.md)            | One record per major decision                            |

## The design in one page

1. **Server-assigned versions, no trusted client clocks.** Every record has an integer `version` that only the server increments. Ordering never depends on device time.
2. **Sync scopes.** A _scope_ (for example `workspace:42`) is the unit of replication _and_ of authorization. A device subscribes to scopes. The server decides, per request, whether the caller may read or write each scope.
3. **Gap-free cursors.** Each scope has a monotonically increasing change sequence. Writes to a scope are serialized by a row lock in PostgreSQL, so sequence order equals commit order and a pull cursor can never skip a change that commits late.
4. **Latest-state change feed.** Pull returns the current state of every record whose `last_seq` is greater than the cursor, including tombstones. Clients do not replay the server's operation history.
5. **Shadow + overlay on the client.** The client stores the last known server copy of each record (_shadow_) separately from pending local operations. The visible record is _shadow + pending operations replayed in order_. Remote changes rebase cleanly under local edits.
6. **Field-level conflict detection.** The server tracks which version and which device last changed each top-level field. An update conflicts only if another device changed one of the same fields after the operation's base version. Non-overlapping edits merge automatically.
7. **Idempotent operations.** Every operation has a client-generated UUIDv7 `opId`. The server stores the result of every operation and returns it again for a duplicate, so retries never produce a second effect.
8. **Transactional local writes.** Record change + operation are written in one storage transaction. The SDK resolves the write promise only after the transaction has committed.
9. **Cursor after apply.** A pull page and its cursor are committed in the same local transaction, guarded by compare-and-set on the previous cursor.
10. **Storage-agnostic core.** `@offline-sync/core` depends only on a `StorageAdapter` interface. IndexedDB and SQLite are separate packages that must pass the same conformance suite.
