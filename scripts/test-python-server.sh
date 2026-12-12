#!/usr/bin/env bash
# Runs the protocol conformance suite and the SDK end-to-end tests against the Python reference server
# (see with-python-server.sh for what it needs). Extra arguments go to vitest.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OFFLINESYNC_SERVER_PROJECTS=dev,mapped exec "$ROOT/scripts/with-python-server.sh" pnpm vitest run tests/protocol-conformance "$@"
