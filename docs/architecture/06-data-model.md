# 06 — Data Model

## 1. Client storage (all adapters)

The same logical layout is used by IndexedDB and SQLite. Core defines it; adapters map it.

### `records`

Key: `[scope, entity, id]`

| Field                   | Type                                             | Meaning                                                                                                                     |
| ----------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `scope`, `entity`, `id` | string                                           | identity                                                                                                                    |
| `server`                | `{ data, version, deleted, fieldMeta? } \| null` | **shadow**: last known server state; `null` for records created locally and not yet acknowledged                            |
| `local`                 | object \| null                                   | **local view**: shadow ⊕ unacknowledged ops; what queries read; `null` if locally deleted                                   |
| `localDeleted`          | boolean                                          |                                                                                                                             |
| `remoteDeleted`         | boolean                                          | shadow is a tombstone but local edits keep the record visible                                                               |
| `pendingOps`            | number                                           | count of pending/in_flight/retry/conflict ops for this record                                                               |
| `hasConflict`           | boolean                                          |                                                                                                                             |
| `resyncGen`             | number \| null                                   | used during full resync                                                                                                     |
| `updatedAt`             | number                                           | local time of last change (UI sorting only)                                                                                 |
| `idx_<field>`           | scalar                                           | denormalized copies of indexed fields from `local` (IndexedDB indexes these; SQLite uses generated columns or JSON indexes) |

Indexes: `[scope, entity]`, `[entity, idx_<field>]` for each declared index, `[entity, pendingOps]`.

### `operations`

Key: `opId`

| Field                          | Type                                                                  | Meaning                                                                            |
| ------------------------------ | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `opId`                         | string (UUIDv7)                                                       | idempotency key                                                                    |
| `localSeq`                     | number                                                                | strictly increasing per device; defines send order (stored in `meta.nextLocalSeq`) |
| `scope`, `entity`, `recordId`  | string                                                                | target                                                                             |
| `kind`                         | `'create' \| 'update' \| 'delete'`                                    |                                                                                    |
| `baseVersion`                  | number \| null                                                        | shadow version at write time                                                       |
| `data` / `changes`             | object                                                                | payload                                                                            |
| `schemaVersion`                | number                                                                | local schema version when written                                                  |
| `state`                        | `pending \| in_flight \| retry \| conflict \| failed \| acknowledged` |                                                                                    |
| `attempts`                     | number                                                                |                                                                                    |
| `nextAttemptAt`                | number \| null                                                        |                                                                                    |
| `leaseOwner`, `leaseExpiresAt` | string, number                                                        | claiming tab/process                                                               |
| `lastError`                    | `{ code, message, retryable, at }` \| null                            |                                                                                    |
| `result`                       | `{ version, seq }` \| null                                            | after acknowledgement                                                              |
| `createdAt`, `ackedAt`         | number                                                                |                                                                                    |

Indexes: `[state, localSeq]`, `[scope, entity, recordId, localSeq]`.

Acknowledged ops are kept for a short window (default 24 h, max 1,000) for diagnostics, then pruned.

### `conflicts`

Key: `id` (server `conflictId`). Fields: `opId`, `scope`, `entity`, `recordId`, `kind`, `fields`, `base`, `local`, `remote`, `remoteVersion`, `status: open | resolved`, `detectedAt`, `resolvedAt`.

### `cursors`

Key: `scope`. Fields: `cursor` (opaque string \| null), `updatedAt`, `resync: { generation, cursor } | null`.

### `meta`

Key/value: `deviceId`, `schemaVersion`, `nextLocalSeq`, `lastSyncedAt`, `protocolVersion`, `subscribedScopes`.

### Platform specifics

- **IndexedDB (Dexie 4):** one database per app name; object stores as above; `durability: 'strict'` on readwrite transactions where supported; the IndexedDB schema version is derived from the core layout version plus declared indexes (changing indexes triggers an IndexedDB upgrade, which is separate from the app's _data_ schema migrations).
- **SQLite:** one table per store; `data`/`local`/`server` as JSON text; indexed fields as `GENERATED ALWAYS AS (json_extract(local, '$.field')) VIRTUAL` columns with indexes; `PRAGMA journal_mode=WAL`, `synchronous=FULL` for durable commits.

## 2. Server (PostgreSQL, reference implementation)

> **Implemented in Phase 3** (`server/python/src/offlinesync_server/migrations/versions/0001_initial.py` is authoritative). Differences from the sketch below: `sync_records.last_data` keeps the data of a deleted record (needed to resurrect it); `sync_operations.changed` records whether an op bumped the version; `sync_devices` tracks admin-requested resyncs in `resync_requested_at` / `resync_done_scopes`; conflicts have no `superseded` status (superseding happens on the device).

All tables include `project_id`. Every query filters by it, and row-level security (RLS) provides defense in depth (see [07](07-security.md)).

```sql
CREATE TABLE projects (
  id            text PRIMARY KEY,
  name          text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- One row per scope; the row lock serializes writes within a scope (ADR-0005)
CREATE TABLE sync_scopes (
  project_id              text   NOT NULL REFERENCES projects(id),
  scope_id                text   NOT NULL,
  last_seq                bigint NOT NULL DEFAULT 0,
  tombstone_horizon_seq   bigint NOT NULL DEFAULT 0,   -- cursors below this get 410
  created_at              timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, scope_id)
);

-- Current state of every record (generic JSONB RecordStore)
CREATE TABLE sync_records (
  project_id      text        NOT NULL,
  scope_id        text        NOT NULL,
  entity          text        NOT NULL,
  record_id       text        NOT NULL,
  version         bigint      NOT NULL,
  data            jsonb,                          -- NULL when deleted
  field_meta      jsonb       NOT NULL DEFAULT '{}',  -- {"title":{"v":7,"d":"<device>"}, "_os_deleted":{...}}
  deleted         boolean     NOT NULL DEFAULT false,
  last_seq        bigint      NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz,
  created_by      text,                           -- principal subject
  updated_by      text,
  PRIMARY KEY (project_id, entity, record_id),
  FOREIGN KEY (project_id, scope_id) REFERENCES sync_scopes(project_id, scope_id)
);
CREATE INDEX sync_records_feed ON sync_records (project_id, scope_id, last_seq);

-- Idempotency + audit of every operation received
CREATE TABLE sync_operations (
  project_id        text        NOT NULL,
  op_id             text        NOT NULL,
  device_id         text        NOT NULL,
  principal         text        NOT NULL,
  scope_id          text        NOT NULL,
  entity            text        NOT NULL,
  record_id         text        NOT NULL,
  kind              text        NOT NULL CHECK (kind IN ('create','update','delete')),
  base_version      bigint,
  payload           jsonb,
  request_hash      bytea       NOT NULL,          -- SHA-256 of canonical op JSON
  status            text        NOT NULL CHECK (status IN ('applied','merged','conflict','rejected')),
  result            jsonb       NOT NULL,          -- exact per-op result returned to the client
  resulting_version bigint,
  seq               bigint,
  received_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, op_id)
);
CREATE INDEX sync_operations_device ON sync_operations (project_id, device_id, received_at DESC);
CREATE INDEX sync_operations_status ON sync_operations (project_id, status, received_at DESC)
  WHERE status IN ('conflict','rejected');

CREATE TABLE sync_conflicts (
  id                 text        PRIMARY KEY,      -- UUIDv7
  project_id         text        NOT NULL,
  scope_id           text        NOT NULL,
  entity             text        NOT NULL,
  record_id          text        NOT NULL,
  op_id              text        NOT NULL,
  device_id          text        NOT NULL,
  kind               text        NOT NULL,         -- update_update | delete_update | update_delete
  fields             text[]      NOT NULL,
  base_version       bigint,
  server_version     bigint      NOT NULL,
  incoming           jsonb,                        -- values the device sent
  server_values      jsonb,                        -- values that were current on the server
  policy             text        NOT NULL,         -- manual | lastWriteWins | serverWins | custom
  status             text        NOT NULL CHECK (status IN ('open','resolved','auto_resolved')),
  resolved_by_op     text,
  resolved_by        text,                         -- principal or 'admin:<id>'
  created_at         timestamptz NOT NULL DEFAULT now(),
  resolved_at        timestamptz
);
CREATE INDEX sync_conflicts_open ON sync_conflicts (project_id, status, created_at DESC);

CREATE TABLE sync_devices (
  project_id        text        NOT NULL,
  device_id         text        NOT NULL,
  principal         text        NOT NULL,          -- first principal to use this device id; others get 403
  platform          text,
  sdk_version       text,
  schema_version    int,
  status            text        NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  resync_requested  boolean     NOT NULL DEFAULT false,
  telemetry         jsonb,                         -- last reported pending/failed/conflict counts
  first_seen_at     timestamptz NOT NULL DEFAULT now(),
  last_seen_at      timestamptz NOT NULL DEFAULT now(),
  last_push_at      timestamptz,
  last_pull_at      timestamptz,
  PRIMARY KEY (project_id, device_id)
);

-- Request-level activity for the dashboard; pruned by retention job (default 30 days)
CREATE TABLE sync_requests (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project_id    text        NOT NULL,
  device_id     text,
  principal     text,
  kind          text        NOT NULL,              -- push | pull | status
  scope_id      text,
  op_count      int,
  change_count  int,
  outcome       text        NOT NULL,              -- ok | error code
  duration_ms   int         NOT NULL,
  request_id    text,
  at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sync_requests_recent ON sync_requests (project_id, at DESC);

-- Append-only audit of admin and security-relevant actions
CREATE TABLE audit_log (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project_id  text,
  actor_type  text        NOT NULL,                -- admin | system | principal
  actor       text        NOT NULL,
  action      text        NOT NULL,                -- e.g. device.revoke, conflict.resolve, auth.failure
  target      text,
  details     jsonb,
  at          timestamptz NOT NULL DEFAULT now()
);
```

Notes:

- **Primary key of `sync_records` excludes `scope_id`** so a record id is unique per entity within a project. A write naming a different scope than the stored one is rejected with `SCOPE_MISMATCH`. Moving records between scopes is not supported in v1.
- **Tombstones** stay in `sync_records`. A retention job (opt-in, e.g. 90 days) deletes old tombstones and raises `sync_scopes.tombstone_horizon_seq`; clients with older cursors get `410` and resync.
- **`sync_operations` growth:** one row per client op, kept indefinitely by default for idempotency and audit. A retention setting (e.g. 180 days) is available; it must exceed the longest expected offline period, and is advertised in `/sync/status` as `idempotencyRetentionDays`. Partitioning by month is a later optimisation.
- **Entity configuration** (schemas, policies, read-only fields, field groups) is loaded from configuration at startup — a YAML file or Python module per project — not from the database. This keeps it reviewable in git and identical across server replicas. The dashboard reads it through the admin API.
- **Existing tables (Phase 3b, ADR-0015):** an entity can live in a developer-owned table with three added columns (`os_version bigint`, `os_last_seq bigint`, `os_field_meta jsonb`, plus `os_scope text` when no existing column holds the scope). Deleted rows are removed from that table; their tombstones are kept in `sync_tombstones (project_id, entity, record_id, scope_id, version, last_data, field_meta, last_seq, deleted_at, deleted_by)`, primary key `(project_id, entity, record_id, scope_id)`, with the same row-level security policy as every other table.
