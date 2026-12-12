# Changelog

All notable changes. Versions follow [Semantic Versioning](https://semver.org); before 1.0, minor versions may change APIs. All npm packages and the Python server share one version.

## [0.1.0] — first public release

### Packages

| Package                      | What it is                                                                                  |
| ---------------------------- | ------------------------------------------------------------------------------------------- |
| `@offline-sync/core`         | Sync engine: local writes and queue, push/pull, field-level conflicts, retries, migrations. |
| `@offline-sync/protocol`     | Protocol types, error codes and validators.                                                 |
| `@offline-sync/web`          | IndexedDB storage and browser platform (connectivity, lifecycle, multiple tabs).            |
| `@offline-sync/react`        | Provider and hooks.                                                                         |
| `@offline-sync/react-native` | App lifecycle, connectivity, background sync.                                               |
| `@offline-sync/sqlite`       | SQLite storage: expo-sqlite, op-sqlite, `node:sqlite`.                                      |
| `@offline-sync/testing`      | In-memory protocol server, fault injection, storage conformance suite.                      |
| `offlinesync-server` (PyPI)  | Self-hosted FastAPI + PostgreSQL server; also as a Docker image.                            |
| Dashboard (Docker image)     | Self-hosted operations dashboard.                                                           |

The npm packages are published under the **`@offline-sync`** scope: the `@offlinesync` scope on npm belongs to an unrelated project.

### Highlights

- Offline reads and writes committed locally before they resolve; changes sync on start, reconnect, resume, after writes and on a timer.
- Idempotent operations, gap-free cursors committed with their data, recovery after crashes at any point (tested by killing processes mid-sync).
- Conflict policies per entity: manual, last-write-wins, server-wins, field groups; field-level merge of independent changes.
- Server: scopes as the unit of authorization, PostgreSQL row-level security per project, JWT / trusted-header / custom authentication, sync into your existing tables, admin API, audit log.
- Examples: React (Vite), Next.js (existing app with its own tables), React Native (Expo).

### Security review fixes (since the phase builds)

- Deeply nested JSON in a push body or pull cursor made the server answer `500` (retryable) instead of a permanent `400`.
- Rate limiting: a user's devices share a budget (rotating device ids no longer bypasses it), and the limiter's memory stays bounded.
- Request bodies are accumulated in linear time (many tiny chunks could make reading a body quadratic).
- Database error messages no longer include statement parameters (record data) when they reach the server log.
- Removed an unused helper that would have treated a field named `__proto__` as a prototype.
- The React Native example pins a fixed `minimatch` inside Expo's build tooling (two moderate advisories).

See [docs/security-review.md](docs/security-review.md) and [docs/STATUS.md](docs/STATUS.md) for what is and is not verified.
