# ADR-0003: Sync scopes

Status: Accepted (implemented client-side in Phase 2)

## Context

Devices must receive only data they may read, and the server must be able to authorize every request cheaply. Per-record read filtering makes revocation and backfill hard (a record leaving or entering a user's visibility has no natural change event).

## Decision

Every record belongs to exactly one developer-named scope (e.g. `workspace:42`). Devices subscribe to scopes. The server authorizes each request per scope (`NONE | READ | READ_WRITE`) plus a per-record write hook. Cursors are per scope.

## Consequences

- Simple, verifiable tenant isolation and revocation (lose the scope → local removal).
- Developers must model permissions as scopes; documentation will give patterns (per-user, per-team, per-workspace, shared).
- Moving a record between scopes is not supported in v1 (delete + create).
- Per-record read rules are deferred (open question Q2).
