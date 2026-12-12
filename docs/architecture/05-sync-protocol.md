# 05 — Sync Protocol, Version 1 (draft)

This protocol is the contract between any OfflineSync client and any server. It is independent of database and backend language. The key words MUST, SHOULD and MAY are used as in RFC 2119.

## 1. Transport and conventions

- HTTPS is REQUIRED in production. Servers MUST refuse plain HTTP unless explicitly configured for local development.
- Bodies are JSON (`application/json; charset=utf-8`). Servers MAY accept `Content-Encoding: gzip` requests and SHOULD compress responses.
- Every request carries:

| Header                 | Required                                        | Meaning                                                    |
| ---------------------- | ----------------------------------------------- | ---------------------------------------------------------- |
| `Authorization`        | yes (unless server uses another auth mechanism) | e.g. `Bearer <token>` from the app's own identity provider |
| `OfflineSync-Protocol` | yes                                             | protocol major version, `1`                                |
| `OfflineSync-Project`  | yes                                             | project id                                                 |
| `OfflineSync-Device`   | yes                                             | device id (UUIDv7 string, generated once per install)      |
| `OfflineSync-Client`   | recommended                                     | `<sdk>/<version>`, e.g. `offlinesync-js/0.1.0`             |
| `X-Request-Id`         | optional                                        | echoed back for log correlation                            |

- Identifiers: `opId`, `recordId`, `deviceId` are strings of 1–64 chars from `[A-Za-z0-9_-:.]`. The reference SDK uses UUIDv7. `scope` and `entity` are 1–128 chars from `[A-Za-z0-9_-:.]`.
- Integers that can exceed 2^53 (`seq`) are encoded as **strings**. `version` is a JSON number (≤ 2^53 is ample per record).
- Timestamps are RFC 3339 UTC strings and are informational only — no correctness decision depends on client time.
- Record `data` is a JSON object. Its top-level keys are fields. `id` is not allowed inside `data`. Field names starting with `_os` are reserved.

## 2. `POST /sync/push`

Sends a batch of operations. Operations are processed in array order.

### Request

```json
{
  "clientSchemaVersion": 2,
  "operations": [
    {
      "opId": "01939b2e-6f3a-7c41-9a3e-5d2f0b8c1a10",
      "scope": "workspace:42",
      "entity": "tasks",
      "recordId": "01939b2e-6f39-7000-8000-1b2c3d4e5f60",
      "kind": "create",
      "baseVersion": null,
      "data": { "title": "Write docs", "status": "open", "projectId": "p1" },
      "clientTime": "2026-12-11T10:02:03.120Z"
    },
    {
      "opId": "01939b2e-7a10-7d22-8b4f-0c1d2e3f4a5b",
      "scope": "workspace:42",
      "entity": "tasks",
      "recordId": "01939b2a-0000-7000-8000-aaaaaaaaaaaa",
      "kind": "update",
      "baseVersion": 7,
      "changes": { "status": "done" }
    },
    {
      "opId": "01939b2e-8000-7000-8000-bbbbbbbbbbbb",
      "scope": "workspace:42",
      "entity": "tasks",
      "recordId": "01939b2a-0000-7000-8000-cccccccccccc",
      "kind": "delete",
      "baseVersion": 3
    }
  ],
  "telemetry": { "pending": 14, "failed": 0, "conflicts": 1, "storage": "indexeddb", "persisted": true }
}
```

| Field       | Rules                                                                                                                                                                                                                                                                                                      |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kind`      | `create` (requires `data`, `baseVersion: null`), `update` (requires non-empty `changes`, integer `baseVersion ≥ 0`), `delete` (requires integer `baseVersion ≥ 0`). `0` means the device has not seen any server version of the record (e.g. it created the record and the create is not yet acknowledged) |
| `changes`   | Top-level fields to set. A field set to `null` is stored as `null` (not removed). Removing a field is not supported in v1.                                                                                                                                                                                 |
| `telemetry` | Optional, informational. Servers MAY store it for dashboards and MUST NOT depend on it.                                                                                                                                                                                                                    |

Limits are advertised by `GET /sync/status` (defaults: 500 operations, 1 MiB body, 256 KiB per record).

### Response `200 OK`

One result per operation, in the same order.

```json
{
  "results": [
    {
      "opId": "…1a10",
      "status": "applied",
      "version": 1,
      "seq": "1042",
      "record": {
        "data": { "title": "Write docs", "status": "open", "projectId": "p1" },
        "version": 1,
        "deleted": false
      }
    },
    {
      "opId": "…4a5b",
      "status": "conflict",
      "conflict": {
        "conflictId": "c_01939b2e…",
        "kind": "update_update",
        "fields": ["status"],
        "server": { "data": { "title": "Old", "status": "archived" }, "version": 9, "deleted": false }
      }
    },
    {
      "opId": "…bbbb",
      "status": "rejected",
      "error": {
        "code": "FORBIDDEN",
        "message": "Not allowed to delete tasks in this scope",
        "retryable": false
      }
    }
  ],
  "serverTime": "2026-12-11T10:02:04.001Z"
}
```

| `status`   | Meaning                                                                                                                                                                            | Client action                                        |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| `applied`  | Written. `version`, `seq` and resulting `record` returned. May include `"duplicate": true` if this `opId` was already applied earlier — the original result is returned unchanged. | Acknowledge op; update shadow if `version` is newer. |
| `conflict` | Not applied (policy `manual`). Server state returned.                                                                                                                              | Mark op `conflict`; raise conflict.                  |
| `merged`   | Applied with policy-driven changes (e.g. `serverWins` dropped some fields; `lastWriteWins` overwrote). Includes `record` and `autoResolvedConflictId`.                             | Acknowledge; update shadow.                          |
| `rejected` | Permanently refused; `error.retryable` is `false`.                                                                                                                                 | Mark op `failed`.                                    |
| `deferred` | Not processed now; `error.retryable` is `true` (e.g. `BLOCKED_BY_PRIOR_OPERATION`, `TEMPORARY_FAILURE`).                                                                           | Mark op `retry`.                                     |

Server guarantees:

1. **Idempotency.** For a given `(project, opId)` the server applies the operation at most once and returns the same result for every repeat (marked `"duplicate": true`), for at least the advertised `idempotencyRetentionDays` (reference server: indefinitely). A repeated `opId` whose content differs is `rejected` with `IDEMPOTENCY_KEY_REUSED`.
2. **Ordering.** Operations on the same record are applied in array order. If one is `conflict`/`rejected`, later operations on the same record in the batch are `deferred` with `BLOCKED_BY_PRIOR_OPERATION`.
3. **Atomicity.** Either the whole response is produced from one committed transaction, or the request fails with a 5xx and **no** operation in it was applied. (Implementations that cannot guarantee this MUST still satisfy idempotency; the client handles both.)
4. **Seq order = commit order** within a scope (see §3 guarantees).

**Duplicate results carry old snapshots.** The `record` (or `conflict.server`) inside a result marked `duplicate: true` describes the record as it was when the operation was first processed, not as it is now. Clients MUST NOT store it as their current copy of the server state; they acknowledge the operation and take the current state from pull. (Found by property-based testing in Phase 2: storing the stale snapshot could resurrect a record that was deleted after the original push.)

A rejected operation has no effect. To try again after fixing the cause, a client sends it under a **new** `opId`; resending the old one returns the stored rejection.

## 3. `GET /sync/pull`

```
GET /sync/pull?scope=workspace%3A42&cursor=eyJ2IjoxLCJzIjoiMTA0MiJ9&limit=500
```

| Param    | Rules                                                          |
| -------- | -------------------------------------------------------------- |
| `scope`  | Required. One scope per request.                               |
| `cursor` | Opaque string from a previous response; omitted on first sync. |
| `limit`  | 1 … `maxPullLimit` (default 1000). Server MAY return fewer.    |

### Response `200 OK`

```json
{
  "scope": "workspace:42",
  "changes": [
    {
      "entity": "tasks",
      "recordId": "…5f60",
      "version": 3,
      "seq": "1040",
      "deleted": false,
      "data": { "title": "Write docs", "status": "done", "projectId": "p1" }
    },
    { "entity": "tasks", "recordId": "…cccc", "version": 4, "seq": "1042", "deleted": true, "data": null }
  ],
  "cursor": "eyJ2IjoxLCJzIjoiMTA0MiJ9",
  "hasMore": false,
  "serverTime": "2026-12-11T10:02:05.000Z"
}
```

Server guarantees:

1. `changes` are ordered by `seq` ascending; each record appears at most once per page, in its **current** state.
2. **No gaps.** A change with `seq ≤` the returned cursor will never be committed later. (The reference server achieves this by serializing writes per scope; other implementations may use any mechanism that provides the guarantee.)
3. Changes include tombstones (`deleted: true`, `data: null`), except that on the first sync (no cursor) tombstones MAY be omitted.
4. The cursor is opaque. Clients MUST NOT construct or modify it. Servers MUST validate it and reject malformed cursors with `400 INVALID_CURSOR`.
5. If the cursor is older than the server's tombstone retention, the response is `410 CURSOR_EXPIRED`; the client must do a full resync of the scope.

Client obligations: persist the returned cursor only in the same local transaction that applies the page; apply a change only if its `version` is greater than the local shadow's.

**A pull without a cursor is a snapshot.** Because it may omit tombstones, a client that already holds server copies for the scope (for example from push acknowledgements received before its first pull) MUST treat the cursorless pull as a full resync: when the last page has been applied, any record it holds for that scope that was not in the snapshot is gone on the server. The reference SDK runs every first pull of a scope this way. (Found by property-based testing in Phase 2: without this rule, a record created by the device, deleted by another device, and never seen in a pull stays on the device forever.)

## 4. `GET /sync/status`

```json
{
  "protocolVersions": [1],
  "server": { "name": "offlinesync-server", "version": "0.1.0" },
  "project": "my-app",
  "limits": {
    "maxPushOperations": 500,
    "maxBodyBytes": 1048576,
    "maxRecordBytes": 262144,
    "maxPullLimit": 1000
  },
  "idempotencyRetentionDays": null,
  "conflictDetection": "field",
  "schema": { "minClientSchemaVersion": 1, "currentSchemaVersion": 2 },
  "device": { "status": "active", "resyncRequested": false },
  "serverTime": "2026-12-11T10:02:05.000Z"
}
```

Authenticated. Used at startup, by health checks in the SDK, and to deliver admin instructions to a device (`resyncRequested`, `status: "revoked"`).

## 5. `POST /sync/attachments`

Reserved for the attachments phase. v1 servers MUST respond `501 Not Implemented` with code `NOT_IMPLEMENTED`. The intended design (content-addressed uploads, records reference attachments by hash) will be specified before implementation.

## 6. Errors

Request-level errors use this envelope and an appropriate HTTP status:

```json
{
  "error": {
    "code": "RATE_LIMITED",
    "message": "Too many requests",
    "retryable": true,
    "details": { "retryAfterSeconds": 30 }
  }
}
```

| HTTP | `code`                                                                          | Retryable        | Notes                                                                    |
| ---- | ------------------------------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------ |
| 400  | `MALFORMED_REQUEST`, `INVALID_CURSOR`, `UNKNOWN_SCOPE_FORMAT`, `HTTPS_REQUIRED` | no               |                                                                          |
| 401  | `UNAUTHENTICATED`, `TOKEN_EXPIRED`                                              | after re-auth    |                                                                          |
| 403  | `FORBIDDEN`, `DEVICE_REVOKED`, `DEVICE_OWNED_BY_OTHER_PRINCIPAL`                | no               | access may be restored later; client keeps ops                           |
| 404  | `UNKNOWN_PROJECT`                                                               | no               |                                                                          |
| 410  | `CURSOR_EXPIRED`                                                                | full resync      | Also sent once per scope when an administrator requests a device resync. |
| 413  | `PAYLOAD_TOO_LARGE`                                                             | split batch      |                                                                          |
| 426  | `PROTOCOL_UPGRADE_REQUIRED`, `SCHEMA_UPGRADE_REQUIRED`                          | after app update |                                                                          |
| 429  | `RATE_LIMITED`                                                                  | yes              | `Retry-After` header                                                     |
| 500  | `INTERNAL_ERROR`                                                                | yes              |                                                                          |
| 503  | `UNAVAILABLE`, `TEMPORARY_FAILURE`                                              | yes              | `Retry-After` header                                                     |

Per-operation error codes (inside `results[].error`):

| Code                         | Retryable | Meaning                                                    |
| ---------------------------- | --------- | ---------------------------------------------------------- |
| `VALIDATION_FAILED`          | no        | `details.fields` lists field errors                        |
| `FIELD_READ_ONLY`            | no        | write to a server-authoritative field                      |
| `UNKNOWN_ENTITY`             | no        |                                                            |
| `RECORD_NOT_FOUND`           | no        | update/delete of a record that never existed in this scope |
| `ALREADY_EXISTS`             | no        | create with an existing `recordId`                         |
| `SCOPE_MISMATCH`             | no        | record exists in a different scope                         |
| `FORBIDDEN`                  | no        | per-record authorization failed                            |
| `RECORD_TOO_LARGE`           | no        |                                                            |
| `IDEMPOTENCY_KEY_REUSED`     | no        |                                                            |
| `BLOCKED_BY_PRIOR_OPERATION` | yes       |                                                            |
| `TEMPORARY_FAILURE`          | yes       |                                                            |
| `INTERNAL_ERROR`             | yes       |                                                            |

## 7. Conflict semantics (normative for servers that claim field-level merge)

**Updates to deleted records.** An `update` of a tombstone is a `delete_update` conflict if the deletion was made by another device after `baseVersion` (subject to the entity's `onDeleteUpdate` policy). Otherwise the device knew about the deletion — typically because it is resolving that conflict — and the update **resurrects** the record: `changes` are applied over the last known data, so clients resurrecting a record send the full record.

A server MUST implement at least _version-level_ detection: an `update` or `delete` whose `baseVersion` is lower than the current version MAY be treated as a conflict. Servers that advertise `"conflictDetection": "field"` in `/sync/status` MUST implement the rules in [02 §5](02-system-architecture.md#5-conflict-detection-and-resolution): an update conflicts only if one of its fields was changed by a different device after `baseVersion`; a device's own earlier writes never conflict with its later ones.

## 8. Versioning of the protocol

- Additive changes (new optional fields, new error codes, new `status` values that older clients can treat as `deferred`) do not change the major version. Clients MUST ignore unknown fields and treat unknown per-op statuses as `deferred`.
- Breaking changes increment `OfflineSync-Protocol`. Servers list supported majors in `/sync/status`.

## 9. Implementing the protocol in another backend

A conforming server needs:

1. A records table with `version`, `deleted`, `last_seq`, and per-field change metadata (or version-level detection only).
2. A per-scope counter whose increments commit in order (a locked row, or an equivalent single-writer mechanism).
3. An operations table keyed by `(project, opId)` storing the result returned to the client.
4. Authorization of the scope on every request and of each write.

The protocol conformance suite (`tests/protocol-conformance`, Phase 3) runs against any base URL and reports which guarantees hold. A guide with an Express + PostgreSQL example is planned for Phase 7.
