# 07 — Security Design

## 1. Trust model

| Party                         | Trusted for                             | Not trusted for                                                                                               |
| ----------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Developer's identity provider | Who the user is (signed tokens)         | —                                                                                                             |
| OfflineSync server            | Authorization decisions, versions, seqs | —                                                                                                             |
| Client device / SDK           | Holding the user's own data and token   | Authorization, scope membership, versions, timestamps, field values beyond validation, device identity claims |
| Dashboard operator            | Admin actions (audit-logged)            | —                                                                                                             |

**The client is always assumed hostile.** Anything a client sends is validated; anything the server returns has been authorized for the authenticated principal. Client-side filtering is never relied upon.

## 2. Authentication

- The SDK does not implement login. The app passes `getAuthToken()` (and optionally `refreshAuth()`); tokens are fetched per request and never stored by the SDK.
- Server `Authenticator` implementations (pluggable):
  - **OIDC/JWT** (default for production): validates signature against a JWKS URL, `iss`, `aud`, `exp`, `nbf`, with small clock-skew leeway; only asymmetric algorithms allowed by default (`RS256`, `ES256`, `EdDSA`); `none` and HS* with a public key are rejected. Extracts `sub` and configured claims into a `Principal`.
  - **Trusted header**: for deployments behind an authenticating reverse proxy; must be explicitly enabled and restricted to a configured proxy network.
  - **Custom**: any Python callable — e.g. to validate the app's existing session cookies or API tokens.
  - **Dev mode**: accepts a fixed principal; refuses to start unless `OFFLINESYNC_ENV=development`; logs a warning on every request.
- The server refuses to start without an authenticator configured.

## 3. Authorization

Two levels, both enforced on the server on every request:

1. **Scope access** — `Authorizer.scope_access(principal, project, scope) → NONE | READ | READ_WRITE`. Pull requires `READ`; push requires `READ_WRITE` for every scope it touches. Results may be cached per request, never across principals.
2. **Write authorization** — `Authorizer.authorize_write(principal, op, current_record)` for each operation, with the current server record, so rules like "only the creator may delete" or "only managers may set `status = approved`" are possible.

Read authorization is scope-granular in v1: anyone with `READ` on a scope receives all records in it. Developers model finer read permissions by choosing scopes (e.g. `user:alice`, `team:7`, `workspace:42`). Per-record read filtering is deliberately excluded from v1 because revoking access to individual records on already-synced devices requires an eviction protocol (see Q2 in open questions).

**Revocation of scope access:** when `scope_access` returns `NONE` for a previously synced scope, pull returns `403 FORBIDDEN` for that scope. The SDK then emits `scopeAccessLost` and, by default, removes the scope's local records that have no pending ops (configurable to keep read-only). The server cannot force deletion on a device that never reconnects — this is inherent to offline systems and is documented.

## 4. Tenant isolation

- **Project isolation:** every table has `project_id`; every repository function requires it; PostgreSQL row-level security policies filter on `current_setting('offlinesync.project_id')`, set with `SET LOCAL` at the start of each transaction. The application database role is not the table owner and does not have `BYPASSRLS`.
- **Scope isolation:** the scope in each op is authorized before use; the stored record's scope must equal the op's scope (`SCOPE_MISMATCH` otherwise), so a client cannot write into another tenant's scope by reusing a record id.
- **Device binding:** a `deviceId` is bound to the first principal that uses it. Use by another principal → `403 DEVICE_OWNED_BY_OTHER_PRINCIPAL`. This prevents one user from reading another's device telemetry or tampering with its records via device id confusion. (Shared devices — users logging in and out — are handled by the SDK generating a new device id after `resetLocalData()`.)
- **Cursor tampering:** cursors are opaque but carry no authority; the server re-authorizes the scope on every pull, so a forged cursor can at most re-read data the principal may already read.
- Test suite includes cross-tenant tests for every endpoint (critical scenario 8).

## 5. Input validation and limits

- Pydantic models for all request bodies with strict types; unknown top-level properties rejected.
- Identifier formats and lengths validated (protocol §1).
- Entity payloads validated against the configured JSON Schema; maximum JSON depth (default 32), record size (256 KiB), body size (1 MiB), ops per push (500), pull limit (1000).
- Rate limiting per principal+device with a token bucket. The reference server ships an in-process limiter (exact for a single replica; per-replica budgets with several). A shared limiter is not implemented: deployments that need a global limit set it at the reverse proxy. No Redis required.
- Request timeouts and statement timeouts (`SET LOCAL statement_timeout`) bound lock hold times.

## 6. Transport and secrets

- HTTPS required; HSTS recommended in the deployment guide; the server answers `400 HTTPS_REQUIRED` to non-TLS requests unless behind a trusted proxy that sets `X-Forwarded-Proto: https`, or when plain HTTP is explicitly allowed (development).
- CORS: explicit allow-list of origins per project; credentials mode only if cookie auth is used.
- **No secrets in SDK bundles:** the SDK config contains only the server URL and project id. There is no "API key" for the sync endpoints — the user's own token is the credential. Admin tokens exist only on the server and the dashboard's server side.
- Server secrets (DB URL, admin token hash, JWKS URL) come from environment variables or files (Docker secrets); never logged. Logs redact `Authorization` headers and record `data` by default.

## 7. Data on the device

- Data in IndexedDB/SQLite is **not encrypted by the SDK**. It is protected by the OS/browser sandbox and device encryption. Any script running in the app's origin (e.g. via XSS) can read it — the same as any other web storage. The docs state this plainly and recommend a strict Content Security Policy.
- On logout, apps should call `resetLocalData()`; the SDK then deletes the database and generates a new device id.
- Optional encryption at rest (e.g. SQLCipher on mobile, WebCrypto-wrapped values on web) is a later-phase option; key management is the hard part and is out of MVP scope.

## 8. Dashboard and admin API

- Admin API under `/admin/v1`, disabled unless `OFFLINESYNC_ADMIN_TOKEN_HASH` is set; can be bound to a separate port/interface.
- Admin token: a random 256-bit token generated by `offlinesync-server admin-token`; the server stores only its SHA-256 digest and compares in constant time. (A slow password hash such as Argon2 adds nothing for random high-entropy tokens, so the implementation uses SHA-256; decided in Phase 3.)
- The dashboard calls the admin API only from its server side; the browser holds a dashboard session cookie (`HttpOnly`, `Secure`, `SameSite=Strict`) and never sees the admin token. CSRF protection on all mutating dashboard routes.
- Every admin action is written to `audit_log` with actor, target and details.
- Record contents are hidden in the dashboard by default (only ids, entity, fields changed); showing values is a per-deployment setting, since operators may not be entitled to see user data.

## 9. Auditability

- `sync_operations` records every operation received, by whom, from which device, with the result.
- `sync_conflicts` records every conflict, including auto-resolved ones and the values that lost.
- `audit_log` records admin actions and security events (authentication failures, device-binding violations, forbidden attempts) — rate-limited to avoid log flooding.

## 10. Threat checklist (STRIDE summary)

| Threat                 | Example                                                 | Mitigation                                                                               |
| ---------------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Spoofing               | Forged token; reused device id                          | JWT validation; device binding                                                           |
| Tampering              | Client sends fake `version`/`seq`; writes another scope | Server assigns versions/seqs; scope authorization; `SCOPE_MISMATCH`                      |
| Repudiation            | "I never deleted that"                                  | `sync_operations` audit with principal + device                                          |
| Information disclosure | Cross-tenant pull; verbose errors; logs with data       | RLS + authorization; generic error messages; log redaction                               |
| Denial of service      | Huge batches; deep JSON; lock contention on a hot scope | Limits; timeouts; rate limiting; batch caps                                              |
| Elevation of privilege | Writing server-authoritative fields; admin API exposure | `FIELD_READ_ONLY`; admin API disabled by default, separate token, optional separate port |

A full security review is scheduled in Phase 7 before the first release.
