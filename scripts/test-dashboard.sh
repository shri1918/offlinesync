#!/usr/bin/env bash
# Browser end-to-end test of the dashboard against the Python server (see with-python-server.sh for what it
# needs; run `pnpm build` first). Extra arguments go to `playwright test`.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${PORT:-8789}" exec "$ROOT/scripts/with-python-server.sh" pnpm --dir "$ROOT/dashboard" exec playwright test -c e2e/playwright.config.ts "$@"
