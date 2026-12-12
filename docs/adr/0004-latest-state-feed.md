# ADR-0004: Latest-state change feed

Status: Accepted (implemented client-side in Phase 2)

## Context

Pull can either replay every operation since the cursor (op log) or return the current state of every record changed since the cursor.

## Decision

Each record stores `last_seq`, the seq of its latest write. Pull returns records with `last_seq > cursor` in seq order, in their current state, including tombstones. The operation log (`sync_operations`) is used for idempotency and audit, not for pull.

## Consequences

- Pull size is bounded by the number of changed records, not the number of changes; compaction is automatic.
- Clients never see intermediate states; they don't need to.
- A record updated during pagination moves forward and is delivered later — nothing is skipped (given ADR-0005).
- Tombstones must be retained until all cursors pass them; collection requires the `410` + resync path.
