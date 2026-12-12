# ADR-0013: Cursorless pulls are snapshots; duplicate replays are not current state

Status: Accepted (Phase 2)

## Context

Phase 2's property-based test (random multi-device programs with lost responses, corrupt responses, failed commits and crashes) found two ways a device could end up permanently out of sync with the server. Both came from the protocol as first drafted, not from a coding slip:

1. **Initial pull omits tombstones.** Device D creates a record; the push is applied but the response is lost. Another device deletes the record. D retries, receives the stored "applied" result, and stores it as its server copy. D's first pull has no cursor, so tombstones are omitted: D never learns about the deletion, and its cursor moves past it.
2. **Duplicate results carry stale snapshots.** The server answers a repeated `opId` with the result stored when the op was first processed. Its `record`/`conflict.server` snapshot can predate changes that the device's cursor already covers. Storing it as the current server copy can resurrect a deleted record or regress the data shown.

## Decision

- A client MUST treat a cursorless pull as a full snapshot (resync): after the last page, records of the scope not present in the snapshot are gone on the server. Records with unsynced local ops are kept, with their server copy marked deleted, and the server decides when those ops are pushed.
- A client MUST NOT store the snapshot from a result marked `duplicate: true` as its current server state. It acknowledges the op; the current state comes from pull.
- Retrying a rejected op uses a new `opId` (the old id would replay the rejection).

These rules are in the protocol spec (05 §2, §3) so that other client implementations follow them.

## Consequences

- The first sync of a scope does one extra local scan of that scope's records at the end.
- Clients cannot rely on push results alone to know the latest server state after retries; pull is the source of truth, which matches ADR-0004.
- The property test (`packages/core/test/property`) is now a regression test for both cases (it replays the original counterexamples within its normal search).
