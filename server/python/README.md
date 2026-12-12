# offlinesync-server

Self-hosted reference server for the OfflineSync sync protocol v1: FastAPI + PostgreSQL, MIT licensed.

- Push/pull/status endpoints with idempotent operations, gap-free change feeds and field-level conflict detection
- PostgreSQL row-level security between projects; JWT/OIDC, trusted-proxy or custom authentication; per-scope authorization
- Admin API for the self-hosted dashboard; retention tooling; Docker image

```sh
uv sync
export OFFLINESYNC_DATABASE_URL=postgresql://offlinesync:PASSWORD@localhost:5432/offlinesync
export OFFLINESYNC_ENV=development OFFLINESYNC_CONFIG=dev/offlinesync.toml
uv run offlinesync-server migrate
uv run offlinesync-server serve --port 8000
```

Configuration, production checklist and operations: [docs/guides/server.md](../../docs/guides/server.md).

Tests need a PostgreSQL superuser URL (to create a throwaway database and a non-superuser role):

```sh
OFFLINESYNC_TEST_ADMIN_URL=postgresql://postgres:PASSWORD@localhost:5432/postgres uv run pytest
```
