# ADR-0010: Client-generated UUIDv7 identifiers

Status: Accepted (implemented client-side in Phase 2)

## Context

Records created offline need ids before the server sees them; operations need idempotency keys.

## Decision

Record ids, op ids, device ids and conflict ids are UUIDv7 (RFC 9562) generated from a cryptographically secure random source (`crypto.getRandomValues`; `expo-crypto` on React Native). Developers may pass their own record id if it matches the identifier rules.

## Consequences

- No id remapping after sync; references between records created offline work immediately.
- Time-ordered ids give good index locality in PostgreSQL and SQLite.
- The embedded timestamp reveals approximate creation time; acceptable, documented.
