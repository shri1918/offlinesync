# ADR-0008: StorageAdapter transaction contract

Status: Accepted (implemented client-side in Phase 2)

## Context

The core must be storage-agnostic, but IndexedDB transactions auto-commit as soon as control returns to the event loop without pending requests. Awaiting a network call, timer or user callback inside a transaction breaks atomicity.

## Decision

`StorageAdapter.transaction(mode, stores, fn)` runs `fn` with a `StorageTx`; `fn` may only await `StorageTx` methods. The returned promise resolves only after durable commit. The core performs all network I/O and user callbacks outside transactions, and re-validates state (compare-and-set) when a transaction depends on the result of a network call. The `@offline-sync/testing` conformance suite verifies atomicity, rollback on throw, isolation and durability semantics for every adapter, including in real browsers.

## Consequences

- IndexedDB and SQLite can implement the same interface.
- Core code follows a "read → network → transactional CAS write" pattern; this is enforced by review and tests.
