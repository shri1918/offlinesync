# ADR-0007: Shadow + overlay client model

Status: Accepted (implemented client-side in Phase 2)

## Context

Remote changes arrive while local edits are pending. Overwriting the local record loses pending intent; ignoring the remote change leaves stale data. Conflict UIs need base, local and remote values.

## Decision

Each local record stores the last known server state (shadow) separately; the readable local view is computed as shadow ⊕ unacknowledged ops in `localSeq` order and stored denormalized for fast queries. Pull updates the shadow and recomputes the view; acknowledgement folds the op into the shadow in the same transaction that removes it from the queue.

## Consequences

- Clean rebase of local edits over remote changes.
- Three-way data available for conflicts.
- Failed ops can be excluded from the view without losing them.
- Extra storage for records with pending edits; recomputation cost is proportional to pending ops per record (small in practice).
