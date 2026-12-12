#!/usr/bin/env bash
# Runs the protocol conformance suite and the SDK end-to-end tests against the Python reference server.
#
# Needs: a PostgreSQL superuser URL in OFFLINESYNC_TEST_ADMIN_URL (default postgresql://postgres@127.0.0.1:5432/postgres),
# uv, Node + pnpm. Creates a throwaway database and a non-superuser role, migrates, starts the server on
# PORT (default 8787), runs the tests, and cleans up.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ADMIN_URL="${OFFLINESYNC_TEST_ADMIN_URL:-postgresql://postgres@127.0.0.1:5432/postgres}"
PORT="${PORT:-8787}"
DB="offlinesync_e2e_$$"
ROLE="offlinesync_test_app"
PASSWORD="test-only-password"
ADMIN_TOKEN="e2e-admin-token-$(date +%s)-0123456789abcdef"
BASE="${ADMIN_URL%/*}"

psql "$ADMIN_URL" -qv ON_ERROR_STOP=1 <<SQL
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '$ROLE') THEN
    CREATE ROLE $ROLE LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '$PASSWORD';
  END IF;
END \$\$;
CREATE DATABASE $DB OWNER $ROLE;
SQL

DB_URL="$(echo "$BASE" | sed "s#postgresql://[^@]*@#postgresql://$ROLE:$PASSWORD@#")/$DB"
export OFFLINESYNC_DATABASE_URL="$DB_URL"
export OFFLINESYNC_ENV=development
export OFFLINESYNC_CONFIG="$ROOT/server/python/dev/offlinesync.e2e.toml"
export OFFLINESYNC_ADMIN_TOKEN_SHA256="$(printf '%s' "$ADMIN_TOKEN" | sha256sum | cut -d' ' -f1)"

cleanup() {
  [[ -n "${SERVER_PID:-}" ]] && kill "$SERVER_PID" 2>/dev/null || true
  psql "$ADMIN_URL" -qc "DROP DATABASE IF EXISTS $DB WITH (FORCE)" || true
}
trap cleanup EXIT

cd "$ROOT/server/python"
uv run offlinesync-server migrate
# An "existing application table" for the mapped project (ADR-0015), prepared by table-setup.
psql "$DB_URL" -qv ON_ERROR_STOP=1 -c "CREATE TABLE e2e_tasks (
  id text PRIMARY KEY, scope_key text NOT NULL, title text, n integer, status text, other boolean, notes text,
  app_only text DEFAULT 'untouched by sync')"
uv run offlinesync-server table-setup --project mapped --entity tasks --apply
uv run offlinesync-server serve --host 127.0.0.1 --port "$PORT" > "${TMPDIR:-/tmp}/offlinesync-server-$PORT.log" 2>&1 &
SERVER_PID=$!
for _ in $(seq 1 50); do
  curl -fs "http://127.0.0.1:$PORT/readyz" > /dev/null && break
  sleep 0.2
done
curl -fs "http://127.0.0.1:$PORT/readyz" > /dev/null || { cat "${TMPDIR:-/tmp}/offlinesync-server-$PORT.log"; exit 1; }

cd "$ROOT"
OFFLINESYNC_SERVER_URL="http://127.0.0.1:$PORT/sync" \
OFFLINESYNC_SERVER_PROJECTS=dev,mapped \
OFFLINESYNC_ADMIN_TOKEN="$ADMIN_TOKEN" \
  pnpm vitest run tests/protocol-conformance "$@"
