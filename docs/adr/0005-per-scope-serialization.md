# ADR-0005: Per-scope write serialization for gap-free cursors

Status: Accepted (server-side; implemented in Phase 3 — the test server in @offlinesync/testing models it)

## Context

With concurrent transactions, a PostgreSQL sequence value can become visible _after_ a larger one: transaction A takes seq 104, B takes 105, B commits first. A reader that saw 105 and stored cursor 105 would never see 104. This is a classic cause of silently missed changes.

## Decision

Each push transaction locks the rows of the scopes it touches in `sync_scopes` (`SELECT … FOR UPDATE`, in sorted order) before allocating seqs, and holds the lock until commit. Seqs come from `sync_scopes.last_seq + 1`. Therefore, within a scope, seq order equals commit order and any snapshot sees a gap-free prefix.

## Alternatives considered

- Visibility watermark (`pg_snapshot_xmin` / `xid8` per row; pull only below the oldest running transaction): allows parallel writers but is harder to reason about and to port to other databases.
- Single global sequencer process: extra moving part.

## Consequences

- Correct by construction and easy to port to other databases (the protocol only requires the guarantee, not the mechanism).
- Writes to one scope are serialized; batch size caps and statement timeouts bound lock hold time. Throughput per scope to be benchmarked in Phase 3; the mechanism can be swapped without a protocol change.
