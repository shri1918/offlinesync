# ADR-0002: Server-assigned versions and sequences

Status: Accepted (implemented client-side in Phase 2)

## Context

Ordering changes by device timestamps fails with clock skew, manual clock changes and timezone bugs. Vector clocks or HLCs add complexity and still need a tie-break.

## Decision

- Each record has an integer `version` that only the server increments on every accepted write.
- Each scope has an integer `seq` counter; every accepted write gets the next value; pull order and cursors are based on it.
- Client timestamps are sent for information only and never used for correctness.
- Operations carry `baseVersion` (the server version the client last saw) for conflict detection.

## Consequences

- Device clocks cannot affect correctness (tested with ±1 day skew).
- "Last write wins", when selected, means last to reach the server.
- A central authority is required; peer-to-peer sync is out of scope.
