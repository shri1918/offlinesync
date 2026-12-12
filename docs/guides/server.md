# Running the OfflineSync server

The reference server (`server/python`) implements protocol v1 with FastAPI and PostgreSQL. You host it; your data stays in your database. Any other backend can implement the protocol instead — see [Implementing the protocol elsewhere](#implementing-the-protocol-elsewhere).

## Quick start (local development)

With Docker:

```sh
docker compose -f docker/compose.yml up --build
curl http://localhost:8000/readyz        # {"status":"ok"}
```

This starts PostgreSQL, applies migrations and serves `http://localhost:8000/sync` with the **development** configuration in `server/python/dev/offlinesync.toml`. In that configuration the bearer token is simply the user name (`alice`, `bob`, `rita`), and permissions are static grants. Never use it in production.

Without Docker (PostgreSQL 16+ and [uv](https://docs.astral.sh/uv/) installed):

```sh
createuser --no-superuser --login --pwprompt offlinesync      # a role WITHOUT superuser / BYPASSRLS
createdb --owner offlinesync offlinesync
cd server/python
export OFFLINESYNC_DATABASE_URL=postgresql://offlinesync:PASSWORD@localhost:5432/offlinesync
export OFFLINESYNC_ENV=development OFFLINESYNC_CONFIG=dev/offlinesync.toml
uv sync
uv run offlinesync-server migrate
uv run offlinesync-server serve --port 8000
```

Point the SDK at it:

```ts
httpTransport({ url: 'http://localhost:8000/sync', project: 'dev', getAuthToken: () => 'alice' });
```

## Configuration

### Environment variables

| Variable                          | Required                           | Meaning                                                                                                                                                 |
| --------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OFFLINESYNC_DATABASE_URL`        | yes                                | `postgresql://user:password@host:5432/db`. The role must **not** be a superuser or have `BYPASSRLS` (checked at startup).                               |
| `OFFLINESYNC_CONFIG`              | no (default `offlinesync.toml`)    | Path of the project configuration file.                                                                                                                 |
| `OFFLINESYNC_ENV`                 | no (default `production`)          | `development` enables the `dev` authenticator, `allow-all` authorization, plain HTTP and `/docs`.                                                       |
| `OFFLINESYNC_ADMIN_TOKEN_SHA256`  | no                                 | Enables the admin API (`/admin/v1`) for the dashboard. Generate with `offlinesync-server admin-token`.                                                  |
| `OFFLINESYNC_TRUST_PROXY_HEADERS` | no (default `false`)               | Trust `X-Forwarded-Proto` / `X-Forwarded-For` from the reverse proxy in front of the server. Only enable when clients cannot reach the server directly. |
| `OFFLINESYNC_ALLOW_INSECURE_HTTP` | no (default `false` in production) | Accept plain HTTP. In production, terminate TLS at a proxy and use `OFFLINESYNC_TRUST_PROXY_HEADERS` instead.                                           |
| `OFFLINESYNC_REQUIRE_RLS`         | no (default `true`)                | Refuse to start as a role that bypasses row-level security.                                                                                             |

### Project file (`offlinesync.toml`)

One server can host several projects. A production example:

```toml
[[projects]]
id = "my-app"
name = "My App"
min_client_schema_version = 1        # older clients get 426 SCHEMA_UPGRADE_REQUIRED; their changes are kept
current_schema_version = 2
cors_origins = ["https://app.example.com"]
admin_show_record_values = false     # dashboard shows ids and fields, not user data

[projects.auth]                      # any OIDC / JWT issuer
type = "jwt"
jwks_url = "https://auth.example.com/.well-known/jwks.json"
issuer = "https://auth.example.com/"
audience = "my-app-sync"

[projects.authorization]             # scopes come from a token claim…
type = "claims"
claim = "offlinesync_scopes"         # ["workspace:42"] or {"workspace:42" = "read"}

[projects.entities.tasks]
conflict = "manual"                  # manual | lastWriteWins | serverWins
on_delete_update = "manual"          # manual | deleteWins | updateWins
read_only_fields = ["approvedBy"]    # only the server may set these
field_groups = [["startDate", "endDate"]]   # conflict as one unit
schema = "schemas/task.json"         # JSON Schema the full record must satisfy

[projects.entities.comments]
conflict = "lastWriteWins"           # overwritten values are still recorded in the conflict log

[projects.limits]
max_push_operations = 500
max_body_bytes = 1048576
max_record_bytes = 262144
max_pull_limit = 1000
rate_per_second = 20                 # per device; a user's devices together get 4× this; 0 disables
rate_burst = 60
```

**Authentication** (`[projects.auth]`):

| `type`           | Options                                                                                                                                                                               | Use                                                                                                            |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `jwt`            | `jwks_url` _or_ `public_key` / `public_key_file` _or_ `secret` (HS256, ≥ 32 chars, explicit opt-in); `issuer`; `audience` (required); `algorithms`; `leeway_seconds`; `subject_claim` | Keycloak, Auth0, Cognito, Supabase, Firebase, your own issuer. `none` and HS/public-key confusion are refused. |
| `trusted-header` | `header` (default `x-forwarded-user`), `trusted_proxies` (CIDRs, required)                                                                                                            | An authenticating reverse proxy.                                                                               |
| `custom`         | `factory = "module:callable"` returning an object with `authenticate(request) -> Principal`                                                                                           | Your existing sessions or API keys.                                                                            |
| `dev`            | —                                                                                                                                                                                     | Development only.                                                                                              |

**Authorization** (`[projects.authorization]`):

| `type`      | Options                                                                                                                               | Use                                                        |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `claims`    | `claim`                                                                                                                               | Scopes listed in the token.                                |
| `static`    | `grants = { "<user or glob>" = { "<scope or glob>" = "read" \| "readwrite" } }`                                                       | Small deployments, tests.                                  |
| `custom`    | `factory = "module:callable"` returning an object with `scope_access(principal, scope)` and `authorize_write(principal, op, current)` | Your permission model, e.g. a lookup in your own database. |
| `allow-all` | —                                                                                                                                     | Development only.                                          |

`authorize_write` sees the current server record, so rules like "only the creator may delete" are possible. Read access is per scope (ADR-0003).

## Syncing into your existing tables

By default the server keeps records in its own `sync_records` table. If your data already lives in your own tables, map an entity to one. Your backend keeps reading and writing it as before; devices see your backend's changes, and your backend sees theirs.

```toml
[projects.entities.tasks.table]
name = "public.tasks"                 # your table (same database as OfflineSync)
id_column = "id"                      # uuid or text: devices create ids offline
scope_column = "workspace_id"         # scope = scope_prefix + workspace_id …
scope_prefix = "workspace:"           # … e.g. workspace_id 42 ↔ scope "workspace:42"
fields = { title = "title", status = "status", dueDate = "due_date", done = "done" }
# Only these columns are synced. Other columns (internal notes, audit columns, …) never leave the server.
```

Omit `scope_column` to have setup add an `os_scope` text column instead; your backend must then set it on inserts.

Prepare the table once (and again whenever the mapping changes):

```sh
offlinesync-server table-setup --project my-app --entity tasks --print   # review the SQL
offlinesync-server table-setup --project my-app --entity tasks --apply   # run it and backfill existing rows
```

Setup adds three columns (`os_version`, `os_last_seq`, `os_field_meta`), an index on `(scope, os_last_seq)`, and a trigger. The server refuses to start while a mapped table is not set up for its current mapping.

How it behaves:

- **Types** are converted by PostgreSQL (`date`, `numeric`, `boolean`, `jsonb`, …). Devices receive values as PostgreSQL renders them in JSON (a `date` is `"2026-01-05"`, a `numeric(6,2)` is `1.5`).
- **Creates** write only the fields the device sent; your column defaults fill the rest, and the device receives the complete row.
- **Constraints** (`NOT NULL`, `CHECK`, foreign keys, unique) and type errors reject that one operation permanently (`VALIDATION_FAILED` with the database's message); the rest of the batch is unaffected.
- **Your backend's writes** — inserts, updates of synced columns, deletes — are picked up by the trigger and delivered to devices, with field-level conflict detection against device edits. Updates that only touch unsynced columns are not sent.
- **Deletes** remove the row; the deletion is remembered separately so offline devices learn about it. Moving a row to another scope (changing `workspace_id`) is a deletion in the old scope and a creation in the new one.
- **Not tracked:** `TRUNCATE`, and bulk loads with triggers disabled. Run `table-setup --apply` afterwards to give new rows a version.
- The OfflineSync database role needs `SELECT, INSERT, UPDATE, DELETE` on the table; whoever runs `table-setup` needs to own it.

## Production checklist

- [ ] Dedicated database role without superuser/`BYPASSRLS` owning the database; run `migrate` with it.
- [ ] TLS terminated at a reverse proxy; `OFFLINESYNC_TRUST_PROXY_HEADERS=true` only behind it.
- [ ] `jwt` (or `custom`) authentication with `audience` and `issuer` set; `claims` or `custom` authorization.
- [ ] `cors_origins` limited to your app's origins.
- [ ] Admin API: token generated with `offlinesync-server admin-token`, stored as a secret, used only by the dashboard's server side. Bind the dashboard to a private network.
- [ ] Retention job (below) with a tombstone retention longer than the longest time a device may stay offline.
- [ ] Backups of the PostgreSQL database.
- [ ] Several replicas are fine (state is in PostgreSQL). The built-in rate limiter is per process; add a limit at the proxy if you need a global one.

## Operations

```sh
offlinesync-server check-config                     # validate settings + project file
offlinesync-server migrate                          # apply database migrations (idempotent)
offlinesync-server gc --project my-app --tombstone-days 90 --request-days 30
offlinesync-server admin-token                      # prints a token and OFFLINESYNC_ADMIN_TOKEN_SHA256
```

`gc` deletes tombstones older than the retention and raises each scope's horizon. Devices whose cursor is older receive `410 CURSOR_EXPIRED` and resync automatically; their unsynced changes are kept. `sync_operations` (the idempotency record and audit trail) is never pruned by `gc`.

Health endpoints: `GET /healthz` (process) and `GET /readyz` (database).

### Admin API

Enabled by `OFFLINESYNC_ADMIN_TOKEN_SHA256`; all routes need `Authorization: Bearer <admin token>`. The [dashboard](../../dashboard/README.md) is a UI for these routes.

| Route                                                                                         | Purpose                                                                                                                |
| --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/v1/projects` · `GET /admin/v1/health`                                             | Projects and entities · database and migration status                                                                  |
| `GET /admin/v1/projects/{p}/overview`                                                         | Counts: devices, records (including mapped tables), tombstones, operations, rejections, open conflicts, request errors |
| `GET …/stats?hours=24`                                                                        | Hourly buckets: requests by outcome, operations by result                                                              |
| `GET …/entities`                                                                              | Entity configuration, record counts and storage (record store or mapped table and columns)                             |
| `GET …/config`                                                                                | Effective project configuration without secrets (auth type and public options, CORS, limits)                           |
| `GET …/devices`                                                                               | Devices with last activity and reported pending/failed counts                                                          |
| `POST …/devices/{d}/revoke` · `…/reactivate` · `…/resync`                                     | Block a device; or ask it to resync every scope (served as one `410` per scope)                                        |
| `GET …/operations?status=problems\|all\|rejected\|conflict&device=`                           | Recent operations                                                                                                      |
| `GET …/conflicts?status=open\|auto_resolved\|resolved\|all` · `POST …/conflicts/{id}/dismiss` | Conflict log                                                                                                           |
| `GET …/activity` · `GET …/audit`                                                              | Request log, audit log                                                                                                 |
| `POST …/maintenance/gc`                                                                       | `{"tombstoneRetentionDays": 90, "requestRetentionDays": 30}`                                                           |

Mutating admin actions are written to the audit log.

## Security model in one paragraph

Every request is authenticated, its project resolved, its device bound to the first user that used it, and every scope it touches authorized. All tables carry `project_id`, and PostgreSQL row-level security policies keyed on a per-transaction setting make rows of other projects invisible and unwritable, even to code that forgets a filter. Client-sent versions and sequence numbers are never trusted. Details: [07-security.md](../architecture/07-security.md).

## Implementing the protocol elsewhere

The protocol is specified in [05-sync-protocol.md](../architecture/05-sync-protocol.md). To check another implementation (Express, NestJS, Go, …), run the black-box conformance suite against it:

```sh
OFFLINESYNC_SERVER_URL=https://your-server.example.com/sync \
OFFLINESYNC_SERVER_PROJECT=my-app \
OFFLINESYNC_TOKEN_WRITER=… OFFLINESYNC_TOKEN_READER=… OFFLINESYNC_TOKEN_OUTSIDER=… \
OFFLINESYNC_CONFORMANCE_SCOPE=conf:a \
pnpm vitest run tests/protocol-conformance
```

The writer needs read+write on the scope, the reader read-only, the outsider no access. The SDK end-to-end tests in the same folder also run against any conforming server.
