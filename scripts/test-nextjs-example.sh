#!/usr/bin/env bash
# Browser end-to-end test of examples/nextjs: PostgreSQL with the app's own schema (db/schema.sql), the
# OfflineSync server syncing its `items` table (offlinesync.toml), and the Next.js app (built and started
# by Playwright). Extra arguments go to `playwright test`. Needs what with-python-server.sh needs, plus
# `pnpm build` having been run (the example uses the packages' built output).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
EX="$ROOT/examples/nextjs"
export INVENTORY_SYNC_JWT_SECRET="e2e-jwt-secret-$(date +%s)-0123456789abcdef"
OFFLINESYNC_CONFIG="$EX/offlinesync.toml" \
OFFLINESYNC_SETUP_SQL="$EX/db/schema.sql" \
OFFLINESYNC_TABLE_SETUP="inventory/items" \
PORT="${PORT:-8788}" \
  exec "$ROOT/scripts/with-python-server.sh" pnpm --dir "$EX" exec playwright test "$@"
