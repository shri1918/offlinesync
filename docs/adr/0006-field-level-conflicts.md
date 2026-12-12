# ADR-0006: Field-level conflict detection

Status: Accepted (implemented client-side in Phase 2)

## Context

Version-level detection (`baseVersion < current` → conflict) reports false conflicts whenever two devices edit different fields, and a device would conflict with its own earlier unacknowledged writes. Universal LWW loses data.

## Decision

The server stores, per record, the version and device of the last change to each top-level field (`field_meta`). An update conflicts only on fields changed after its `baseVersion` by a _different_ device. Non-overlapping changes merge. Overlapping changes follow the entity policy: `manual` (default), `lastWriteWins`, `serverWins` or `custom`. `fieldGroups` make related fields conflict as a unit. Every overwritten or dropped value is recorded in `sync_conflicts`.

## Consequences

- The brief's example (title on A, status on B) merges automatically.
- Nested objects and arrays are whole values in v1.
- Merged results are validated again; invalid merges are rejected rather than stored.
- `field_meta` adds a small JSONB column per record.
