# 02 — System Architecture

## 1. Layers

```mermaid
flowchart LR
  subgraph Device["Device (browser tab / mobile app)"]
    APP[Developer's app UI] --> HOOKS["@offline-sync/react (optional)"]
    HOOKS --> CORE["@offline-sync/core<br/>collections · op queue · sync engine"]
    APP --> CORE
    CORE --> SA{{StorageAdapter}}
    SA --> IDB["@offline-sync/web<br/>IndexedDB"]
    SA --> SQL["@offline-sync/sqlite<br/>SQLite"]
    CORE --> TR{{Transport}}
  end
  TR -- "HTTPS · OfflineSync protocol v1" --> SRV
  subgraph Server["Self-hosted server (any backend)"]
    SRV["Sync endpoints<br/>/sync/push · /sync/pull · /sync/status"] --> AUTH[Authenticator + Authorizer hooks]
    SRV --> STORE{{RecordStore}}
    STORE --> PG[(PostgreSQL)]
    ADMIN["/admin/v1 API"] --> PG
  end
  DASH["Dashboard (Next.js, optional)"] -- "server-side admin token" --> ADMIN
```

Three independent layers, as the brief requires:

| Layer                    | Depends on                       | Must work without                   |
| ------------------------ | -------------------------------- | ----------------------------------- |
| SDK (`packages/*`)       | The protocol spec only           | The reference server, the dashboard |
| Server (`server/python`) | PostgreSQL                       | The dashboard, any specific SDK     |
| Dashboard (`dashboard/`) | The reference server's admin API | — (it is optional)                  |

The **protocol** ([05](05-sync-protocol.md)) is the contract between SDK and server. A developer can implement it in Express, NestJS, Go or anything else, and verify that implementation with the protocol conformance suite ([09](09-testing-strategy.md)).

## 2. Core concepts

| Concept                  | Definition                                                                                                                                                                                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Project**              | One deployment of the developer's application, configured on one server. A server can host several projects.                                                                                                                                     |
| **Scope**                | A replication and authorization partition inside a project, named by the developer, e.g. `workspace:42` or `user:alice`. Each record belongs to exactly one scope. A device syncs a set of scopes. The server authorizes each request per scope. |
| **Entity**               | A record type such as `tasks`. Has a schema, indexes and a conflict policy.                                                                                                                                                                      |
| **Record**               | `{ id, data, version, deleted }`. `id` is a client-generated UUIDv7 string. `data` is a JSON object; its top-level keys are _fields_.                                                                                                            |
| **Version**              | Per-record integer, assigned only by the server, starting at 1 on create, incremented on every accepted write.                                                                                                                                   |
| **Seq**                  | Per-scope integer, assigned by the server to every accepted write. Defines the pull order. Cursors are opaque wrappers around a seq.                                                                                                             |
| **Operation (op)**       | One local write: `create`, `update` (a patch of top-level fields) or `delete`. Has a UUIDv7 `opId`, a `baseVersion` and the changes.                                                                                                             |
| **Device**               | One installation of the app (one browser profile + origin, or one mobile install). Has a stable `deviceId` stored locally.                                                                                                                       |
| **Shadow**               | The client's copy of the server state of a record (`data`, `version`, `deleted`, per-field metadata).                                                                                                                                            |
| **Overlay / local view** | Shadow with all unacknowledged ops for that record replayed in order. This is what the app reads.                                                                                                                                                |
| **Tombstone**            | A deleted record kept with `deleted = true` so that deletes replicate.                                                                                                                                                                           |

## 3. Client architecture (`@offline-sync/core`)

```mermaid
flowchart TB
  API["Collection API<br/>create · update · delete · get · find · subscribe"] --> WP[Write path]
  API --> QE["Query evaluator<br/>(index scan + filter/sort)"]
  WP --> TXN[[Storage transaction]]
  QE --> SA{{StorageAdapter}}
  TXN --> SA
  SC[Sync coordinator] --> PUSH[Push worker]
  SC --> PULL[Pull worker]
  PUSH --> TR{{Transport}}
  PULL --> TR
  PUSH --> TXN
  PULL --> TXN
  TRIG["Triggers<br/>startup · online · visibility · resume · manual · interval · after-write"] --> SC
  RM[Retry manager<br/>backoff + jitter] --> SC
  LEAD["Tab/process coordinator<br/>Web Locks + BroadcastChannel"] --> SC
  CM[Conflict manager] --> TXN
  EV[Event bus] --> API
  SC --> EV
  CM --> EV
```

### 3.1 Local write path

For `collection.update(id, patch)`:

1. Validate `patch` against the entity schema (if a schema validator was supplied) and reject writes to server-authoritative fields.
2. Open one read-write storage transaction over `records`, `operations` and `meta`.
3. Read the record. If it does not exist or is locally deleted, abort with `RecordNotFoundError`.
4. Append an operation `{ opId: uuidv7(), localSeq: next, kind: 'update', scope, entity, recordId, baseVersion: shadow.version, changes: patch, state: 'pending', schemaVersion }`.
5. Recompute the record's local view (shadow + all unacknowledged ops) and write it back with `pendingCount += 1`.
6. Commit. On IndexedDB the transaction uses `durability: 'strict'` where the browser supports it.
7. **Only after the commit event**, resolve the promise, emit `change` to subscribers (same tab and, via BroadcastChannel, other tabs) and schedule a push (debounced, default 250 ms).

If the transaction fails, the promise rejects and nothing is emitted. No network I/O ever happens inside a storage transaction (IndexedDB transactions auto-commit when control returns to the event loop with no pending requests; see ADR-0008).

`baseVersion` is the shadow version _at the time of the write_. A second update to the same record before the first is acknowledged carries the same `baseVersion`. The server's field-level check (§5) recognises that the intervening change came from the same device, so a device never conflicts with itself.

### 3.2 Operation lifecycle

```mermaid
stateDiagram-v2
  [*] --> pending: local write committed
  pending --> in_flight: claimed by push worker (lease)
  in_flight --> acknowledged: server result applied/duplicate, persisted locally
  in_flight --> retry: transient error (network, 5xx, 429, timeout, 401 before refresh)
  in_flight --> pending: lease expired (tab/app died)
  retry --> in_flight: nextAttemptAt reached
  in_flight --> conflict: server returned conflict
  in_flight --> failed: server rejected (permanent error)
  conflict --> acknowledged: resolved (resolution emitted as a new op) or discarded
  failed --> pending: app calls retry() after fixing (new opId)
  failed --> acknowledged: app calls discard()
  acknowledged --> [*]: pruned after retention window
```

| State          | Meaning                                                             | In local view?                  | Sent to server?     |
| -------------- | ------------------------------------------------------------------- | ------------------------------- | ------------------- |
| `pending`      | Committed locally, not yet sent                                     | yes                             | next push           |
| `in_flight`    | Claimed by a push worker; holds `leaseOwner` + `leaseExpiresAt`     | yes                             | in progress         |
| `retry`        | Last attempt failed transiently; has `nextAttemptAt` and `attempts` | yes                             | after backoff       |
| `acknowledged` | Server accepted it; shadow updated in the same transaction          | no (now part of shadow)         | never again         |
| `conflict`     | Server detected a conflict; a conflict record exists                | yes (local intent is preserved) | no, until resolved  |
| `failed`       | Server rejected it permanently (validation, forbidden)              | **no** (excluded from replay)   | no, until `retry()` |

Rules:

- **Per-record ordering.** Ops for one record are sent in `localSeq` order. If an op is in `conflict` or `failed`, later ops for the _same record_ are held (not sent) and reported as `blockedBy: opId`. Ops for other records continue.
- **No disappearing ops.** An op leaves the queue only in the same transaction that writes its acknowledgement into the shadow. A crash between the server applying the op and the client persisting the ack causes a re-send; the server answers with the stored result (idempotency) and the client then acknowledges.
- **Restart recovery.** On start, `in_flight` ops whose lease has expired return to `pending`. With several tabs, a live tab's leases are respected.
- **Retry uses a new op id.** A rejected op had no effect, and the server would replay the stored rejection for its old id, so `retry()` re-queues it under a fresh `opId` in the same queue position.
- **Failed ops do not silently disappear.** They stay in the queue with `lastError` until the app calls `retry(opId)` (after editing) or `discard(opId)`. `failedCount` is exposed in status and in the dashboard via device telemetry.

### 3.3 Push

```
loop while there are sendable ops:
  txn: claim up to batchSize ops in localSeq order
       (state in {pending, retry with nextAttemptAt <= now}, not blocked)
       → set in_flight, leaseOwner = this coordinator, leaseExpiresAt = now + requestTimeout * 2
  POST /sync/push { ops }
  on HTTP success: txn: for each result
       applied | merged   → update shadow from result.record (if result.version > shadow.version
                             and the result is NOT a duplicate replay: its snapshot may be stale),
       (incl. duplicate)     set op acknowledged, recompute local view
                             (merged = applied with policy changes; auto-resolved conflict is listed)
       conflict           → set op conflict, store conflict record, emit 'conflict'
       rejected           → set op failed with error, recompute local view (op excluded), emit 'operationFailed'
       deferred           → set op retry (server asked to send it later)
  on transient failure: txn: set claimed ops to retry, attempts += 1, nextAttemptAt = backoff(attempts)
  on 413 PAYLOAD_TOO_LARGE: halve batchSize for this run and retry immediately
  on 401: call auth.refresh() once, then retry; if refresh fails → ops back to pending, status 'authRequired'
```

### 3.4 Pull

```
for each subscribed scope:
  cursor = meta.cursors[scope]           // null on first sync
  loop:
    GET /sync/pull?scope=…&cursor=…&limit=pullPageSize
    txn:
      if stored cursor != cursor used for the request → abort page (another tab advanced it)
      for each change: if change.version > shadow.version (or no shadow):
          write shadow ← change
          recompute local view = shadow + unacknowledged ops for that record
      store cursor ← response.cursor     // SAME transaction as the shadow writes
    emit 'remoteChange' for touched records
    stop when hasMore == false
```

Properties:

- The cursor is committed in the same transaction as the data it covers. A crash mid-page loses the whole page and the cursor together, so the page is fetched again. Applying a change twice is harmless because of the `version >` guard.
- Pull runs **after** push in each sync cycle so freshly acknowledged writes are not reported back as remote changes needlessly (they would be ignored by the version guard anyway).
- The **first pull of a scope** (no cursor) is run as a full resync too: the snapshot may omit tombstones, and the device may already hold server copies from push acknowledgements.
- `410 CURSOR_EXPIRED` (the server garbage-collected tombstones older than the cursor) triggers a **full resync** of that scope: pull from `cursor = null` while marking each received record with a resync generation; when the last page commits, shadows of that scope not seen in this generation are removed if they have no pending ops, or marked deleted-on-server if they do. Resync progress is persisted so it survives restarts. Pending local ops are never touched.

### 3.5 Rebase (remote change under local edits)

Because the local view is always recomputed as `shadow ⊕ op₁ ⊕ op₂ …`, a remote change to a record with pending edits updates the shadow and the pending edits are re-applied on top. Example: shadow `{title:"A", status:"open"} v3`; pending `update {title:"B"}`; remote `{title:"A", status:"done"} v4` arrives. New local view: `{title:"B", status:"done"}`. When the pending op is pushed, the server sees `status` changed by another device and `title` untouched since v3, so it applies cleanly.

Replay rules for the overlay: `create` sets data; `update` assigns top-level fields; `delete` marks the local view deleted. An `update` replayed over a remotely deleted shadow keeps the record visible locally (the user's edit is not hidden) and flags it `remoteDeleted: true` until the server resolves the delete-vs-update case.

### 3.6 Sync triggers and lifecycle

The SDK never relies on background execution. Sync runs on:

| Trigger                         | Web                                                                                  | React Native                                       |
| ------------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------- |
| Startup                         | `sync.start()`                                                                       | `sync.start()`                                     |
| After local write               | debounced 250 ms                                                                     | debounced 250 ms                                   |
| Connectivity restored           | `online` event                                                                       | `@react-native-community/netinfo` via adapter hook |
| Resume / foreground             | `visibilitychange` → visible, `pageshow`                                             | `AppState` → `active`                              |
| Manual                          | `sync.syncNow()`                                                                     | `sync.syncNow()`                                   |
| Interval while online & visible | default 60 s, configurable, off when hidden                                          | default 60 s while active                          |
| Opportunistic background        | Background Sync API where available (Chromium) via an optional service-worker helper | Not in MVP (see risks)                             |

`navigator.onLine` is treated as a hint only: `true` does not mean the server is reachable. Reachability is learned from request outcomes and reported as `connection: 'online' | 'offline' | 'unknown'`.

Before going to background (`visibilitychange` → hidden, `AppState` → `background`) the SDK does not try to finish a long sync; it lets in-flight requests run and relies on lease expiry and idempotency if the process is killed.

### 3.7 Multiple tabs and processes

- One IndexedDB database is shared by all tabs of an origin.
- **Leader election** uses the Web Locks API (`navigator.locks.request('offlinesync:<db>:sync', …)`). Only the lock holder runs push/pull; other tabs forward `syncNow()` requests via `BroadcastChannel`.
- **Correctness does not depend on the leader.** Op claiming uses leases inside transactions and the cursor uses compare-and-set, so if Web Locks are unavailable or two tabs sync at once, the worst case is a duplicate request that the server de-duplicates.
- Local writes in any tab are broadcast so other tabs' subscriptions refresh. Subscriptions also re-query after every committed pull page.
- React Native runs a single JS context per app; multi-process coordination is not needed there in the MVP.

### 3.8 Retry policy

- Exponential backoff with **full jitter**: `delay = random(0, min(maxDelay, base * 2^attempt))`, defaults `base = 1 s`, `maxDelay = 5 min`.
- `Retry-After` from `429`/`503` is respected as a lower bound.
- Timeouts: default 30 s per request (`AbortController`).
- A successful request resets the global backoff; per-op `attempts` is kept for diagnostics.
- Classification:

| Outcome                                                      | Class                 | Action                                                                       |
| ------------------------------------------------------------ | --------------------- | ---------------------------------------------------------------------------- |
| Network error, DNS failure, timeout, connection reset        | transient             | retry                                                                        |
| `408`, `425`, `429`, `500`, `502`, `503`, `504`              | transient             | retry (respect `Retry-After`)                                                |
| `401`                                                        | auth                  | refresh token once, then retry; else `authRequired` status, ops stay pending |
| `403` on whole request                                       | permanent for request | ops stay pending, status `forbidden`, event emitted (access may be restored) |
| `413`                                                        | size                  | split batch                                                                  |
| `426` `PROTOCOL_UPGRADE_REQUIRED`, `SCHEMA_UPGRADE_REQUIRED` | needs app update      | ops held, status `upgradeRequired`                                           |
| Per-op `rejected` with `retryable: false`                    | permanent             | op → `failed`                                                                |
| Per-op error with `retryable: true`                          | transient             | op → `retry`                                                                 |

There is no maximum attempt count that drops ops. After `maxAttemptsBeforeWarning` (default 10) the SDK emits `syncStalled` so the app can inform the user.

## 4. Server architecture (reference implementation)

```mermaid
flowchart TB
  REQ[HTTP request] --> MW["Middleware: TLS check · body limit · rate limit · request id"]
  MW --> AN["Authenticator (pluggable)<br/>→ Principal"]
  AN --> DEV["Device registry<br/>bind deviceId ↔ principal"]
  DEV --> AZ["Authorizer (pluggable)<br/>scope access · write checks"]
  AZ --> H{endpoint}
  H -->|push| PP["Push processor<br/>lock scopes → per op: idempotency → validate → conflict check → write → seq"]
  H -->|pull| PL["Pull reader<br/>records where last_seq > cursor"]
  H -->|status| ST[Status]
  PP --> RS{{RecordStore}}
  PL --> RS
  RS --> PG[(PostgreSQL)]
  PP --> AUD[(sync_operations · conflicts · audit_log)]
```

### 4.1 Push processing

One database transaction per push request:

1. Authenticate; resolve or register the device (bound to the principal).
2. Collect the distinct scopes in the batch; authorize write access to each (`403` per op if denied).
3. `SELECT … FROM sync_scopes WHERE (project_id, scope_id) IN (…) ORDER BY scope_id FOR UPDATE` — locks scopes in a fixed order (no deadlocks) and creates missing scope rows with `INSERT … ON CONFLICT DO NOTHING` first.
4. For each op in order, inside a `SAVEPOINT`:
   1. **Idempotency:** look up `(project_id, op_id)` in `sync_operations`. If found and the request hash matches, return the stored result with `duplicate: true`. If found and the hash differs, reject with `IDEMPOTENCY_KEY_REUSED`.
   2. If an earlier op in this batch for the same record ended in `conflict`/`rejected`, mark this op `deferred` (`BLOCKED_BY_PRIOR_OPERATION`).
   3. Validate payload: entity exists, record belongs to the op's scope, fields against the entity schema, size limits, no server-authoritative fields.
   4. Load the current record `FOR UPDATE`.
   5. Run the **conflict check** (§5) and the per-record write authorizer hook.
   6. Apply: compute new data, `version += 1`, `seq = ++sync_scopes.last_seq`, update `field_meta` for changed fields, set `last_seq = seq`.
   7. Insert the `sync_operations` row (status, result, resulting version, seq).
   8. On an unexpected error, roll back to the savepoint and return `INTERNAL_ERROR` with `retryable: true` for that op.
5. Commit. If the commit fails, the HTTP response is `503` and no op is applied; the client retries the whole batch.

Holding the scope lock from the first seq allocation until commit guarantees that **seq order equals commit order** within a scope (ADR-0005). Batches are capped (default 500 ops, 1 MiB) to bound lock hold time.

### 4.2 Pull processing

```sql
SELECT entity, record_id, version, deleted, data, last_seq
FROM sync_records
WHERE project_id = $1 AND scope_id = $2 AND last_seq > $cursor_seq
ORDER BY last_seq
LIMIT $limit + 1;
```

- Uses the index `(project_id, scope_id, last_seq)`.
- Because writes to a scope commit in seq order, any snapshot sees a gap-free prefix of seqs, so `next cursor = max(last_seq returned)` is safe.
- A record updated during pagination moves to a higher `last_seq` and is returned on a later page; nothing is skipped.
- With `cursor = null` (initial sync) tombstones are omitted from the response but still advance the cursor.
- If `cursor_seq < sync_scopes.tombstone_horizon_seq`, respond `410 CURSOR_EXPIRED`.

### 4.3 Pluggable server interfaces

```python
class Authenticator(Protocol):
    async def authenticate(self, request: Request) -> Principal: ...      # raise Unauthenticated

class Authorizer(Protocol):
    async def scope_access(self, p: Principal, project: str, scope: str) -> ScopeAccess: ...  # NONE | READ | READ_WRITE
    async def authorize_write(self, p: Principal, op: Operation, current: Record | None) -> None: ...  # raise Forbidden

class RecordStore(Protocol):  # default: JsonbRecordStore over sync_records
    async def get_for_update(self, tx, key: RecordKey) -> Record | None: ...
    async def write(self, tx, record: Record) -> None: ...
    async def changes_since(self, tx, project, scope, seq, limit) -> list[Change]: ...
```

Built-in authenticators: OIDC/JWT (JWKS URL, issuer, audience — works with Keycloak, Auth0, Cognito, Supabase Auth, Firebase, or the developer's own issuer) and a "trusted header" mode for deployments behind an auth proxy. No authenticator is enabled by default: the server refuses to start without one (an explicit `insecure_dev` mode exists for local development and logs a warning on every request).

## 5. Conflict detection and resolution

### 5.1 Detection (server)

The server stores, per record, `field_meta = { field: { v: <version>, d: <deviceId> } }`, updated on every accepted write for the fields it changed.

For an `update` from device `D` with `baseVersion = b` and changed fields `F`:

```
if record is deleted and field_meta._os_deleted.v > b
   and field_meta._os_deleted.d != D:                                 → DELETE_UPDATE conflict
overlapping = { f ∈ F : field_meta[f].v > b and field_meta[f].d != D }
if overlapping is empty:                                              → apply (field-level merge)
else apply entity policy to overlapping fields
```

For a `delete` from `D` with base `b`: if any field changed after `b` by another device → `UPDATE_DELETE` conflict (policy decides; default: conflict). For a `create` whose `recordId` already exists → `ALREADY_EXISTS` (permanent rejection; UUIDv7 makes accidental collisions practically impossible, so this indicates a bug or a replay).

### 5.2 Policies (per entity, optionally per field)

| Policy                            | Behaviour on overlapping fields                                                                                                                                                    |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `manual` (**default**)            | Op is not applied. A conflict record is stored and returned. The app resolves it.                                                                                                  |
| `lastWriteWins` (explicit opt-in) | Incoming value wins (server _arrival_ order — not device clocks). The overwritten values are stored in a conflict record with status `auto_resolved`, so nothing is silently lost. |
| `serverWins`                      | Incoming value for those fields is dropped; non-overlapping fields still apply; conflict record `auto_resolved` keeps the dropped values.                                          |
| `custom`                          | Server-side Python resolver hook `(base, server, incoming) -> Resolution`.                                                                                                         |

Additional per-entity settings:

- `serverAuthoritativeFields`: fields clients may never write (rejected with `FIELD_READ_ONLY`).
- `fieldGroups`: sets of fields treated as one unit for conflict detection (e.g. `["startDate", "endDate"]`), so a merge cannot produce an invalid combination.
- `onDeleteUpdate`: `manual` (default) | `deleteWins` | `updateWins` (resurrect).

Field-level detection is on **top-level fields only**. Nested objects and arrays are compared as whole values. Counters (`increment`) and list operations are not merge-aware in the MVP (see risks).

### 5.3 Resolution (client)

The `conflict` event and `sync.conflicts.list()` expose:

```ts
{ id, entity, recordId, kind: 'update_update' | 'delete_update' | 'update_delete',
  fields: ['title'], base: {...} | null, local: {...}, remote: {...} | null,
  remoteVersion: 9, opId, createdAt }
```

The app resolves with `sync.conflicts.resolve(id, resolution)`, where resolution is `{ keep: 'local' }`, `{ keep: 'remote' }` or `{ merge: { title: '…' } }`. Resolution is itself a normal local write: in one transaction the conflicted op becomes `acknowledged` (superseded), the shadow is updated to the remote state, and — unless `keep: 'remote'` — a new op with `baseVersion = remoteVersion` is queued. Held ops for the same record are rebased onto the new base and released.

## 6. Dashboard architecture

- Next.js (App Router) + Tailwind; all calls to the server's `/admin/v1` API are made **server-side** (route handlers / server components) with an admin token from the dashboard's environment. The token never reaches the browser.
- The dashboard has its own login (single admin user from environment variables with a bcrypt/argon2 hash in the MVP; OIDC later).
- Views: Overview, Projects, Entities (read-only config), Devices, Sync activity, Failed operations, Conflicts, Logs, Health, Configuration.
- Recovery actions go through the admin API and are audit-logged: resolve a server-side conflict, revoke a device, request a full resync for a device (flag delivered on its next `/sync/status` or pull), rotate project keys.
- Client-side state (pending/failed counts on devices) is only visible if devices opt into the small telemetry block sent with push/pull (see protocol §6).
