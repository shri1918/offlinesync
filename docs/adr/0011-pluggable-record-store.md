# ADR-0011: Pluggable RecordStore, JSONB store first

Status: Accepted (generic store Phase 3, table store Phase 3b — ADR-0015)

## Context

New apps can let OfflineSync own storage; existing apps already have tables. The sync logic (locking, idempotency, conflicts, feed) should not depend on how records are stored.

## Decision

The server's sync engine talks to a `RecordStore` interface. The first implementation stores records in `sync_records` (JSONB `data`). A `TableRecordStore` mapping an entity to a developer-owned table with `os_*` sync columns is designed and scheduled per Q1.

## Consequences

- Fast path to a working server; existing-table integration without rewriting the engine.
- The generic store means data is not queryable as typed columns by other services until mapped tables exist.
