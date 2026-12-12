# 03 — Repository Structure

## Layout

```
offlinesync/
├── packages/                    # TypeScript, published to npm under @offlinesync/*
│   ├── protocol/                # Wire types, constants, error codes, runtime validators. Zero deps.
│   ├── core/                    # Sync engine, op queue, collections, StorageAdapter + Transport interfaces,
│   │                            #   in-memory adapter, HTTP transport. Depends on protocol only.
│   ├── web/                     # IndexedDB adapter (Dexie), Web Locks/BroadcastChannel coordinator,
│   │                            #   browser lifecycle triggers, optional service-worker helper.
│   ├── react/                   # Provider + hooks (useSyncExternalStore). Peer dep: react.
│   ├── sqlite/                  # SQLite adapter over a small driver interface; drivers for expo-sqlite
│   │                            #   (React Native) and better-sqlite3 (Node, tests).
│   ├── react-native/            # AppState/NetInfo lifecycle triggers, RN defaults; re-exports react hooks.
│   └── testing/                 # Adapter conformance suite, fault-injecting transport, crash simulator,
│                                #   multi-device simulator, protocol conformance runner.
├── server/
│   └── python/                  # FastAPI reference server (package: offlinesync_server)
│       ├── src/offlinesync_server/
│       │   ├── api/             # sync + admin routers
│       │   ├── auth/            # Authenticator implementations (OIDC/JWT, trusted header, dev)
│       │   ├── sync/            # push processor, pull reader, conflict engine
│       │   ├── store/           # RecordStore protocol + JSONB implementation
│       │   ├── db/              # SQLAlchemy models, session management
│       │   └── config/          # project/entity config loading (YAML/Python)
│       ├── migrations/          # Alembic
│       └── tests/               # pytest: unit, integration (real PostgreSQL), property-based
├── dashboard/                   # Next.js + Tailwind, self-hosted, optional
├── examples/
│   ├── react-web/               # Task manager (Vite + React + service worker)
│   ├── nextjs/                  # "Existing app" integration
│   └── react-native/            # Expo app
├── docs/
│   ├── architecture/            # This design (Phase 1)
│   ├── adr/                     # Architecture decision records
│   ├── guides/                  # Quick start, integrations, deployment (Phase 7)
│   ├── protocol/                # Normative protocol spec + JSON Schemas (planned; today: architecture/05)
│   └── STATUS.md                # Implemented features and known limitations
├── tests/
│   ├── e2e/                     # Playwright: real browser, offline, reload, multi-tab
│   ├── protocol-conformance/    # Black-box HTTP suite runnable against any server
│   └── chaos/                   # Docker Compose + Toxiproxy fault scenarios
├── scripts/                     # Dev tooling (release, version checks, benchmarks)
├── docker/                      # Dockerfiles + compose files (dev, test, production example)
├── .github/workflows/           # CI
├── LICENSE  README.md  CONTRIBUTING.md  SECURITY.md  claude.md
```

Changes from the brief's proposed structure, and why:

- `packages/protocol` is a separate, zero-dependency package so a third-party backend written in TypeScript (Express/NestJS) can depend on the wire types without pulling in the sync engine.
- The in-memory adapter and HTTP transport live in `core` (not separate packages) because tests and Node users always need them and they add no dependencies.
- `tests/protocol-conformance` is new: it is how "other backends through the public protocol" (brief §3) can be verified.
- `tests/chaos` is new: network fault scenarios that need real processes (Toxiproxy between client and server).

## Package dependency rules

```mermaid
flowchart BT
  protocol
  core --> protocol
  web --> core
  sqlite --> core
  react --> core
  react-native --> react
  react-native --> sqlite
  testing --> core
```

- `core` must not import anything browser- or RN-specific (`window`, `indexedDB`, `navigator`, `react-native`). Platform hooks (online/visibility/locks) are injected through a `Platform` interface.
- Every package is independently usable and published with its own README.
- Runtime dependencies are kept minimal: `core` and `protocol` have **zero** runtime dependencies; `web` depends on `dexie`; `sqlite` declares drivers as optional peer dependencies.

## Tooling

| Concern                      | Choice                                                                                 | Notes                                                                                  |
| ---------------------------- | -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Package manager / workspaces | pnpm workspaces                                                                        | No Turborepo/Nx initially; pnpm `--filter` + `-r` is enough. Revisit if CI time grows. |
| TS build                     | plain `tsc -b` with project references (ESM + `.d.ts`)                                 | Decided in Phase 2: no bundler needed, one fewer pre-1.0 dependency; see ADR-0009.     |
| Type checking                | `tsc --noEmit` with `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes` |                                                                                        |
| Lint / format                | ESLint (flat config) + typescript-eslint, Prettier                                     |                                                                                        |
| Unit tests                   | Vitest                                                                                 | `fake-indexeddb` for fast adapter tests; Playwright for real browsers.                 |
| Property tests               | fast-check (TS), Hypothesis (Python)                                                   |                                                                                        |
| E2E                          | Playwright                                                                             | Chromium, Firefox, WebKit.                                                             |
| Python                       | `uv` for env/lockfile; Ruff; mypy `--strict`; pytest                                   |                                                                                        |
| DB access                    | SQLAlchemy 2.x (async) + psycopg 3, Alembic                                            |                                                                                        |
| Versioning / release         | Changesets for npm; Python version from git tag                                        |                                                                                        |
| Containers                   | Docker, Docker Compose                                                                 | Server image, dashboard image, Postgres, Toxiproxy for tests.                          |
| CI                           | GitHub Actions                                                                         | Lint, typecheck, unit, adapter conformance, server integration, e2e, chaos (nightly).  |

## Current versions (checked 2026-12-11 on npm and PyPI)

These are the versions to start Phase 2 with. Pin with lockfiles; recheck at the start of each phase.

| Package            | Latest           | Package                    | Latest                  |
| ------------------ | ---------------- | -------------------------- | ----------------------- |
| typescript         | 7.0.2            | fastapi                    | 0.167.0 (Python ≥ 3.11) |
| dexie              | 4.4.7            | sqlalchemy                 | 2.1.10                  |
| react              | 19.3.1           | alembic                    | 1.20.1                  |
| next               | 16.5.1           | psycopg                    | 3.3.10                  |
| react-native       | 0.89.0           | pydantic                   | 2.14.4                  |
| expo / expo-sqlite | 58.1.2 / 58.0.18 | uvicorn                    | 0.56.0                  |
| vitest             | 5.1.2            | pytest                     | 9.2.0                   |
| @playwright/test   | 1.66.0           | hypothesis                 | 6.173.0                 |
| tailwindcss        | 4.3.5            | testcontainers             | 4.15.0                  |
| fast-check         | 4.11.0           | pyjwt                      | 2.15.1                  |
| fake-indexeddb     | 6.2.9            | ruff / mypy                | 0.17.7 / 2.4.1          |
| pnpm               | 12.29.0          | uv                         | 0.13.14                 |
| tsdown             | 0.23.10          | eslint / typescript-eslint | 10.16.0 / 8.75.0        |
| better-sqlite3     | 13.2.0           | @standard-schema/spec      | 1.1.0                   |

Compatibility checks:

- **Checked at the start of Phase 2:** typescript-eslint 8.75 supports TypeScript `>=4.8.4 <6.1.0`, so TypeScript 7 cannot be linted yet. The workspace pins **TypeScript 6.0.3**; move to 7.x when typescript-eslint supports it.
- `tsdown` was not adopted: plain `tsc` emit is sufficient for ESM libraries.
- Python baseline: 3.12 (FastAPI and SQLAlchemy require ≥ 3.11).
- PostgreSQL baseline: 16 (community support until Nov 2028); CI matrix: 16 and the latest stable major. No extensions are required.
