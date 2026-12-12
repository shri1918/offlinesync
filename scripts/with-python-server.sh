#!/usr/bin/env bash
# Starts the Python reference server on a throwaway database, runs the given command, and cleans up:
#
#   scripts/with-python-server.sh <command> [args...]
#
# The command sees OFFLINESYNC_SERVER_URL (http://127.0.0.1:$PORT/sync) and OFFLINESYNC_ADMIN_TOKEN.
# Needs: a PostgreSQL superuser URL in OFFLINESYNC_TEST_ADMIN_URL (default postgresql://postgres@127.0.0.1:5432/postgres)
# and uv. Creates a non-superuser role and a database, migrates, runs the setup SQL as that role, prepares
# mapped tables, and starts the server on PORT (default 8787).
#
# Defaults suit the conformance tests; override for other setups:
#   OFFLINESYNC_CONFIG       project config (default server/python/dev/offlinesync.e2e.toml)
#   OFFLINESYNC_SETUP_SQL    space-separated SQL files creating application tables (default dev/e2e-tables.sql)
#   OFFLINESYNC_TABLE_SETUP  space-separated project/entity pairs for table-setup (default mapped/tasks)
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
export OFFLINESYNC_CONFIG="${OFFLINESYNC_CONFIG:-$ROOT/server/python/dev/offlinesync.e2e.toml}"
SETUP_SQL="${OFFLINESYNC_SETUP_SQL-$ROOT/server/python/dev/e2e-tables.sql}"
TABLE_SETUP="${OFFLINESYNC_TABLE_SETUP-mapped/tasks}"
export OFFLINESYNC_ADMIN_TOKEN_SHA256="$(printf '%s' "$ADMIN_TOKEN" | sha256sum | cut -d' ' -f1)"

cleanup() {
  [[ -n "${SERVER_PID:-}" ]] && kill "$SERVER_PID" 2>/dev/null || true
  psql "$ADMIN_URL" -qc "DROP DATABASE IF EXISTS $DB WITH (FORCE)" || true
}
trap cleanup EXIT

cd "$ROOT/server/python"
uv run offlinesync-server migrate
for f in $SETUP_SQL; do psql "$DB_URL" -qv ON_ERROR_STOP=1 -f "$f"; done
for pe in $TABLE_SETUP; do
  uv run offlinesync-server table-setup --project "${pe%%/*}" --entity "${pe#*/}" --apply
done
uv run offlinesync-server serve --host 127.0.0.1 --port "$PORT" > "${TMPDIR:-/tmp}/offlinesync-server-$PORT.log" 2>&1 &
SERVER_PID=$!
for _ in $(seq 1 50); do
  curl -fs "http://127.0.0.1:$PORT/readyz" > /dev/null && break
  sleep 0.2
done
curl -fs "http://127.0.0.1:$PORT/readyz" > /dev/null || { cat "${TMPDIR:-/tmp}/offlinesync-server-$PORT.log"; exit 1; }

cd "$ROOT"
export OFFLINESYNC_SERVER_URL="http://127.0.0.1:$PORT/sync"
export OFFLINESYNC_ADMIN_TOKEN="$ADMIN_TOKEN"
export OFFLINESYNC_TEST_DATABASE_URL="$DB_URL"
"$@"
