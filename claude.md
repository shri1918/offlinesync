# Master Project Prompt: OfflineSync

Act as a Principal Software Architect, Senior TypeScript Engineer, Distributed Systems Engineer, Backend Engineer, and Open-Source Product Engineer.

Your task is to design and build **OfflineSync**, a production-oriented, fully open-source offline-first synchronization platform that developers can integrate into their existing applications.

Do not treat this as a simple CRUD application or a demo. Build a reusable developer platform with a reliable synchronization engine, SDKs, backend protocol, self-hosted server, developer dashboard, documentation, and working example applications.

# 1. Product Vision

OfflineSync enables any developer to add offline-first capabilities to an existing application.

The primary promise:

"Your application keeps working, even when the internet stops."

Users should be able to:
- Open an already installed or cached application without internet.
- View previously synchronized data.
- Create new records.
- Edit existing records.
- Delete records.
- Continue working while offline.
- Close and reopen the application without losing committed local changes.
- Automatically synchronize changes when internet connectivity returns.
- Detect and handle conflicting changes from multiple devices or users.

Developers should not need to build their own offline storage, operation queue, retry engine, synchronization protocol, or conflict detection.

# 2. Product Rules

These are mandatory product decisions:

- Entire project must be open-source.
- License: MIT.
- Free for personal and commercial use.
- No paid features.
- No subscription model.
- No managed cloud offering.
- No mandatory external service.
- No dependency on OfflineSync-owned infrastructure.
- Developers host their own synchronization servers and databases.
- Developers own their application data.
- No vendor lock-in.
- No custom database engine.
- No mandatory AI APIs or paid services.

Use free and open-source technologies wherever possible.

# 3. Target Developers

Design for developers with existing applications and backends.

Initial support:
- React
- Next.js
- React Native
- TypeScript
- IndexedDB
- SQLite
- PostgreSQL reference backend
- Python/FastAPI reference server

Future compatibility:
- Node.js
- Express
- NestJS
- MongoDB
- MySQL
- Other backend languages and databases through the public sync protocol.

Do not make FastAPI or PostgreSQL mandatory for all integrations.

# 4. Architecture

Design the system with three independent layers.

## A. OfflineSync SDK

Responsible for:
- Local persistence.
- Local reads and writes.
- Operation queue.
- Sync coordination.
- Push and pull synchronization.
- Conflict detection.
- Retry management.
- Version management.
- Cursor/checkpoint management.
- Event notifications.
- Schema migrations.
- Recovery after application restart.
- Multi-tab or multi-process coordination.

## B. OfflineSync Server

A self-hosted reference implementation.

Responsibilities:
- Authentication integration.
- Authorization and tenant isolation.
- Receive client operations.
- Validate operations.
- Idempotency and duplicate prevention.
- Transactional writes.
- Maintain change feeds.
- Provide incremental pull APIs.
- Track versions.
- Detect concurrent modifications.
- Expose sync status and health endpoints.
- Support attachment synchronization in a future phase.

## C. OfflineSync Dashboard

A self-hosted developer operations dashboard.

Responsibilities:
- Project configuration.
- Connected device visibility.
- Sync health.
- Pending and failed operations.
- Conflict visibility.
- Error logs.
- Recovery actions.
- Sync statistics.
- Schema and entity configuration.

The dashboard is optional. The SDK and server must work without it.

# 5. Repository Structure

Use a monorepo.

Proposed structure:

offlinesync/
  packages/
    core/
    protocol/
    web/
    react/
    react-native/
    sqlite/
    testing/
  server/
    python/
  dashboard/
  examples/
    react-web/
    nextjs/
    react-native/
  docs/
  tests/
  scripts/
  docker/
  LICENSE
  README.md
  CONTRIBUTING.md
  SECURITY.md

You may improve this structure if there is a strong technical reason. Document architectural decisions.

# 6. Technology Stack

Prefer:

SDK:
- TypeScript
- Modern package tooling
- IndexedDB for browser storage
- SQLite for mobile storage
- Dexie where useful
- React hooks

Server:
- Python
- FastAPI
- PostgreSQL
- SQLAlchemy or an appropriate maintained database layer
- Alembic migrations

Dashboard:
- Next.js
- React
- TypeScript
- Tailwind CSS

Testing:
- Vitest
- Playwright
- Pytest
- Docker Compose
- Integration and fault-injection testing

Infrastructure:
- Docker
- Docker Compose
- GitHub Actions

Use stable, maintained dependencies. Check current compatibility before selecting versions.

# 7. Synchronization Engine

This is the most important component.

Implement a reliable bidirectional synchronization mechanism.

## Local write

When an application creates, updates, or deletes a record:

1. Save the local record.
2. Create a corresponding operation.
3. Save both in the same local transaction.
4. Mark the operation pending.
5. Notify the application that the local write succeeded.
6. Schedule synchronization when possible.

Never acknowledge a committed local write before it is safely persisted.

## Push synchronization

The SDK must:
- Collect pending operations.
- Send them in configurable batches.
- Include unique operation IDs.
- Include entity type and record ID.
- Include base version.
- Include changed fields.
- Handle server acknowledgements.
- Retry failed requests.
- Prevent duplicate logical effects.

The server must use idempotency keys and transactional writes.

## Pull synchronization

The SDK must:
- Request remote changes from the last committed cursor.
- Download incremental changes.
- Apply changes transactionally.
- Update the cursor only after the corresponding changes are safely applied.
- Recover correctly if the application crashes during pull.

Never advance the cursor before local application succeeds.

## Operation lifecycle

Implement and document states such as:

pending
in_flight
acknowledged
retry
conflict
failed

Operations must not disappear before acknowledgement is safely persisted.

## Retry

Use exponential backoff with jitter.

Handle:
- Network disconnection.
- Server unavailable.
- Request timeout.
- Authentication expiration.
- Rate limiting.
- Temporary database errors.

Distinguish temporary errors from permanent validation errors.

# 8. Conflict Resolution

Do not implement universal last-write-wins as the only conflict strategy.

Support configurable strategies:

- Last-write-wins where explicitly selected.
- Field-level merge for non-overlapping changes.
- Server-authoritative fields.
- Manual conflict resolution.
- Delete-versus-update conflict handling.

For example:

Device A changes a task title.

Device B changes the same task's status.

If these are independent fields, a field-level merge may safely preserve both changes.

If both devices change the title, detect a conflict according to the configured policy.

Provide a conflict event/API for the application to show its own resolution UI.

Do not silently discard user changes.

CRDT support is not required for the initial MVP.

# 9. Offline Storage

Implement local storage adapters.

Web:
- IndexedDB.
- Persistent local records.
- Operation queue.
- Sync state.
- Conflict records.
- Schema version.
- Tombstones.

Mobile:
- SQLite adapter.
- Persistent operations.
- Restart recovery.
- Mobile lifecycle integration.

Use a consistent storage interface so the synchronization core does not depend directly on IndexedDB or SQLite.

# 10. Network and Lifecycle Behaviour

The SDK must handle:

- Initial application startup.
- Online/offline transitions.
- Browser tab visibility changes.
- Application resume.
- Manual sync requests.
- Background sync where supported.
- Mobile application lifecycle.
- Multiple browser tabs.
- Multiple devices.

IMPORTANT:

Do not assume browser background sync is guaranteed.

The application must remain usable without background execution. Trigger synchronization on startup, resume, connectivity restoration, and manual requests, with opportunistic background execution where supported.

# 11. Application UI Integration

OfflineSync must not dictate the developer's application UI.

The developer owns:
- Pages.
- Layout.
- Forms.
- Buttons.
- Tables.
- Navigation.
- Visual design.

Provide a clean SDK API and optional React hooks.

Example target API:

const sync = createOfflineSync({
  serverUrl: "https://example.com/sync",
  storage: indexedDBAdapter(),
  entities: ["tasks", "projects"]
});

Example usage:

const { data, loading, error } = useOfflineQuery("tasks");

const { create, update, remove } =
  useOfflineMutation("tasks");

await create({
  title: "Complete project"
});

The above is an illustrative API. Design the final API carefully before implementation.

Provide optional UI components or hooks for:
- Online/offline status.
- Syncing status.
- Pending operation count.
- Sync error status.
- Conflict notifications.

Never require developers to use our UI components.

# 12. Sync Protocol

Create a database-independent and backend-independent public protocol.

Proposed endpoints:

POST /sync/push
GET /sync/pull
GET /sync/status
POST /sync/attachments

Design proper request and response schemas.

Include:
- Project identity.
- Device identity.
- Operation IDs.
- Entity type.
- Record ID.
- Base version.
- Operation payload.
- Idempotency.
- Cursor pagination.
- Server version.
- Error codes.
- Conflict information.

Document how developers can implement the protocol in any backend language.

# 13. Security Requirements

Treat security as a first-class requirement.

Implement:
- Authentication integration interfaces.
- Server-side authorization.
- Tenant isolation.
- Device registration.
- Input validation.
- Request limits.
- Secure transport requirements.
- Safe handling of credentials.
- No secrets in SDK bundles.
- No cross-tenant data access.
- Auditability for server operations.

Never assume that client-side filtering is sufficient for authorization.

The server must enforce data access permissions.

# 14. Developer Dashboard

Build a clean, responsive developer dashboard.

Include:

1. Overview
2. Projects
3. Entities
4. Devices
5. Synchronization activity
6. Failed operations
7. Conflicts
8. Configuration
9. Logs
10. Health status

The dashboard must connect to the developer's own OfflineSync server.

It must not require an account on an OfflineSync cloud service.

# 15. Example Applications

Create complete working examples.

Example 1: React Task Manager.

Requirements:
- Create tasks.
- Edit tasks.
- Delete tasks.
- Display task list.
- Display offline indicator.
- Display pending sync count.
- Demonstrate offline writes.
- Demonstrate reconnection and synchronization.

Example 2: Next.js application.

Demonstrate integration with an existing application.

Example 3: React Native application.

Demonstrate local persistence and synchronization across mobile lifecycle events.

# 16. Testing Requirements

Do not consider the product ready just because basic CRUD works.

Build a synchronization test harness that can simulate:

- No internet.
- Slow internet.
- Intermittent internet.
- Packet loss.
- Server downtime.
- Duplicate requests.
- Delayed responses.
- Application termination.
- Browser refresh.
- Concurrent edits.
- Authentication expiration.
- Large synchronization batches.
- Interrupted synchronization.

Critical scenarios:

1. Create 100 records offline and reconnect.
2. Update the same record on two devices.
3. Disconnect during push.
4. Disconnect during pull.
5. Restart the application with pending operations.
6. Send the same operation twice.
7. Expire authentication during synchronization.
8. Test tenant isolation.
9. Test deletion and tombstone handling.
10. Test schema migration with pending operations.

Acceptance criteria:

- No lost committed local operations.
- No duplicate logical effects.
- No cursor advancement before successful local application.
- Correct restart recovery.
- Correct conflict reporting.
- No unauthorized cross-tenant data access.
- Consistent protocol behaviour across supported storage adapters.

Measure performance instead of making unsupported performance claims.

# 17. Documentation

Write documentation for real developers.

Required guides:

- What is OfflineSync?
- Architecture.
- Installation.
- Quick start.
- React integration.
- Next.js integration.
- React Native integration.
- Backend integration.
- Protocol specification.
- Self-hosted server deployment.
- Docker Compose setup.
- Authentication and authorization.
- Conflict resolution.
- Troubleshooting.
- API reference.
- Contributing guide.

A developer should be able to follow the quick start without needing personal assistance.

# 18. Development Process

Do not immediately generate the entire codebase in one response.

Work in phases.

PHASE 1 — Architecture:
- Inspect the existing repository.
- Check whether code already exists.
- Finalize architecture.
- Define package boundaries.
- Define public API.
- Define protocol.
- Define data models.
- Create architecture documentation.
- Identify technical risks.

PHASE 2 — Core SDK:
- Implement storage interfaces.
- Implement operation manager.
- Implement local transactions.
- Implement sync coordinator.
- Implement retry manager.
- Implement cursor management.
- Add unit tests.

PHASE 3 — Reference Server:
- Implement FastAPI endpoints.
- Implement PostgreSQL schema.
- Implement idempotency.
- Implement change feed.
- Implement authorization interfaces.
- Add integration tests.

PHASE 4 — Web Integration:
- Implement IndexedDB adapter.
- Implement React hooks.
- Build the React Task Manager.
- Test offline operation and recovery.

PHASE 5 — Dashboard:
- Build the self-hosted dashboard.
- Connect it to the reference server.
- Add device, conflict, operation and health views.

PHASE 6 — Mobile:
- Implement SQLite adapter.
- Implement React Native integration.
- Test mobile lifecycle and restart recovery.

PHASE 7 — Release:
- Security review.
- Full test suite.
- Documentation.
- MIT license.
- GitHub release preparation.
- npm package preparation.
- Docker image preparation.

# 19. Rules for Claude Code

1. First inspect the existing project and repository.
2. Do not overwrite existing work without understanding it.
3. Do not generate placeholder implementations and claim they are production-ready.
4. Do not leave critical synchronization logic as TODOs.
5. Do not silently ignore errors.
6. Do not use fake synchronization responses in production code.
7. Do not introduce paid services.
8. Do not add a managed cloud dependency.
9. Do not build a custom database.
10. Do not compromise data integrity for simplicity.
11. Use strict TypeScript.
12. Add tests alongside implementation.
13. Run tests, type checks, linting and builds after each phase.
14. Fix failures before moving forward.
15. Maintain clear architecture documentation.
16. Keep packages independently reusable.
17. Avoid unnecessary dependencies.
18. Explain major architectural decisions.
19. Track implemented features and known limitations honestly.
20. Ask me before making major product-scope changes.

# 20. First Task

Start with PHASE 1 only.

Inspect the repository and provide:

1. Existing project analysis.
2. Proposed final architecture.
3. Repository structure.
4. SDK API design.
5. Synchronization protocol design.
6. Database schema proposal.
7. Security design.
8. Development roadmap.
9. Testing strategy.
10. Technical risks and trade-offs.

Create the architecture documents in the repository.

Do not start implementing the full SDK until the architecture and public API have been reviewed.

The objective is to build a reliable, reusable, developer-friendly, fully open-source offline synchronization platform that developers can integrate into real production applications.