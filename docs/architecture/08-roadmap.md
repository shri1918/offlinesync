# 08 — Development Roadmap

Each phase ends with: all tests, type checks, lint and builds passing in CI; `docs/STATUS.md` updated with what works and what does not; a short review with you before the next phase starts. No phase is "done" with failing tests.

Sizes are relative (S < M < L < XL) rather than dates, because pace depends on review cycles.

## Phase 1 — Architecture · M — ✅ done

- [x] Repository inspection
- [x] Architecture, protocol, data model, SDK API, security, testing strategy, risks, ADRs
- [ ] **Your review** of the documents and decisions in [open-questions.md](open-questions.md)

Exit: open questions answered; API and protocol frozen as `v0` draft.

## Phase 2 — Core SDK · XL — ✅ done

- Monorepo scaffolding (pnpm, tsconfig strict, ESLint, Prettier, Vitest, CI skeleton, Changesets)
- `@offline-sync/protocol`: wire types, error codes, runtime validators
- `@offline-sync/core`: StorageAdapter/Transport/Platform interfaces; in-memory adapter; UUIDv7; collections + query evaluator; write path; operation manager and lifecycle; shadow/overlay + rebase; push worker; pull worker with CAS cursor; retry manager; status store; events; conflict manager (client side); schema migrations; lease-based claiming
- `@offline-sync/testing`: adapter conformance suite; `memoryServer` (an in-process implementation of protocol v1 used only for tests, clearly separated from production code); `faultyTransport`; crash simulator; multi-device simulator
- Property-based tests: random multi-device workloads with faults → invariants hold, devices converge

Exit: invariants I1–I7 ([09](09-testing-strategy.md)) proven by property tests against the in-memory stack; ≥ 90 % line coverage on `core` sync modules; benchmark harness in place.

## Phase 3 — Reference server · XL — ✅ done

- FastAPI app, settings, logging, request ids, health/readiness endpoints
- SQLAlchemy models + Alembic migration for the schema in [06](06-data-model.md); RLS policies
- Authenticators (OIDC/JWT, trusted header, custom, dev); Authorizer interface + examples
- Push processor (scope locking, savepoints, idempotency, validation, conflict engine with policies), pull reader, status endpoint, attachments `501`
- Device registry and binding; rate limiting; limits; audit logging; retention jobs
- Admin API v1 (read endpoints + recovery actions)
- Tests: pytest unit; integration against real PostgreSQL (Testcontainers / Compose); Hypothesis concurrency tests (parallel pushes to one scope → gap-free seqs); cross-tenant tests
- **Protocol conformance suite** (TypeScript, black-box HTTP) passing against the server
- Docker image + Compose (server + Postgres)

Exit: conformance suite green; SDK `core` ↔ real server end-to-end tests green, including fault injection through Toxiproxy.

Outcome: conformance and SDK end-to-end suites green against the Python server and PostgreSQL, with fault injection at the HTTP-client level (lost responses, duplicates, corrupt bodies, crashes). Toxiproxy network-level faults (latency, resets mid-transfer) are not set up yet; they move to the Phase 7 chaos suite. The Docker image is built and tested in CI only (Docker Hub is not reachable from the environment Phase 3 was built in).

## Phase 3b — Existing tables (Q1) · M — ✅ done (ADR-0015)

- `TableRecordStore`: sync an entity to a developer-owned PostgreSQL table with added `os_*` columns, behind the same push/pull/conflict engine
- Migration helper to add the columns; conformance and e2e suites run against a mapped-table configuration
- Used by the Next.js "existing app" example (Phase 4)

## Phase 4 — Web integration · L

- `@offline-sync/web`: Dexie adapter (passes conformance suite in fake-indexeddb **and** real Chromium/Firefox/WebKit via Playwright), browser platform (online, visibility, pageshow, Web Locks leader election, BroadcastChannel), storage persistence request + `storageWarning`, optional service-worker Background Sync helper
- `@offline-sync/react`: provider and hooks
- `examples/react-web`: task manager (Vite, service worker for the app shell, offline indicator, pending count, conflict UI)
- `examples/nextjs`: integration into an existing Next.js app with its own auth
- Playwright e2e: offline create/edit/delete, reload with pending ops, multi-tab, two browser contexts editing the same task

Exit: critical scenarios 1–7, 9 pass in real browsers.

## Phase 5 — Dashboard · L

- Next.js + Tailwind; server-side admin API client; login; CSRF
- Views: overview, projects, entities, devices, activity, failed ops, conflicts, logs, health, configuration
- Recovery actions: resolve conflict, revoke device, request resync
- Playwright tests; Docker image; Compose with server + dashboard

Exit: an operator can diagnose a stuck device and a conflict end-to-end using only the dashboard.

## Phase 6 — Mobile · L

- `@offline-sync/sqlite`: adapter + `expo-sqlite` driver + `better-sqlite3` driver (Node tests); passes the same conformance suite
- `@offline-sync/react-native`: AppState/NetInfo platform, randomness
- `examples/react-native`: Expo task manager
- Tests: adapter conformance (Node), lifecycle tests (background/foreground, kill during push/pull) on emulator via Maestro or Detox (decide in Phase 6)

Exit: restart recovery and lifecycle scenarios pass on Android emulator and iOS simulator.

## Phase 7 — Release · M

- Security review (threat model revisited, dependency audit, fuzzing of protocol endpoints)
- Full test suite + chaos suite in CI; published benchmark results with hardware and method
- Documentation set from brief §17 (quick start verified by someone following it cold)
- MIT license headers, CONTRIBUTING, SECURITY, code of conduct, issue templates
- npm publishing (provenance), Docker images (GHCR, multi-arch), GitHub release `v0.1.0`

## Later (not in MVP)

Attachments · mapped-table RecordStore (if not pulled into Phase 3) · per-record read rules with eviction · Node/Express server package · encryption at rest · CRDT/text merge for selected fields · counters/list ops · partial sync by query · WebSocket/SSE "poke" for faster pulls.
