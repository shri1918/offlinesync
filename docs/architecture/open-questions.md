# Open Questions for Review

**Resolved:** Phase 2 was started with the recommended default (option A) for every question. Q1 (mapped tables right after the JSONB store) shapes Phase 3. Q8 (npm scope / GitHub org ownership) still needs a real answer before publishing in Phase 7.

Original questions, kept for reference:

### Q1. Existing application tables — when?

The reference server stores synced data in a generic `sync_records` JSONB table. Developers whose data already lives in their own PostgreSQL tables need a **mapped-table store** (entity ↔ their table, with five `os_*` columns added by migration).

- **A (recommended):** Ship the JSONB store in Phase 3; build the mapped-table store as Phase 3b immediately after, before web integration. The React example uses JSONB; the Next.js "existing app" example uses mapped tables.
- B: JSONB only for the MVP; mapped tables after the 0.1 release.
- C: Mapped tables only (no generic store).

### Q2. Read authorization granularity

- **A (recommended):** Scope-granular reads in v1 (developers choose scopes like `user:alice`, `team:7`). Per-record write checks are supported.
- B: Add per-record read rules in v1, with an eviction message type in the pull feed. Significantly more complex (records entering/leaving visibility, backfill on permission grant).

### Q3. Default conflict policy for overlapping fields

Non-overlapping field edits always merge automatically. For edits to the _same_ field:

- **A (recommended):** `manual` by default — the op is held, the app gets a conflict event with base/local/remote. Nothing is lost; apps must handle conflicts (hooks provided).
- B: `lastWriteWins` (server arrival order) by default, with the overwritten value kept in an auto-resolved conflict record. Easier to start with, but the brief says LWW should be explicitly selected.

### Q4. Where entity configuration lives

- **A (recommended):** In server config files (YAML or Python), versioned in git; dashboard shows it read-only.
- B: Editable in the dashboard and stored in the database (needs config versioning, validation and rollout handling).

### Q5. Mobile SQLite driver

- **A (recommended):** `expo-sqlite` first (maintained by Expo, works in bare React Native with Expo modules), via a driver interface so `op-sqlite` can be added later.
- B: `op-sqlite` first (faster, no Expo dependency).

### Q6. Module format

- **A (recommended):** ESM-only packages (Node ≥ 20, modern bundlers, Metro all support it).
- B: Dual ESM + CommonJS (larger build matrix, dual-package hazards).

### Q7. Minimum platforms

Proposed: last 2 major versions of Chrome, Edge, Firefox, Safari (desktop + iOS); React 18.3+ and 19; React Native New Architecture only; Node 20+ for tooling/tests; Python 3.12+; PostgreSQL 16+. Any constraints from your target users?

### Q8. Package scope and naming

Proposed npm scope `@offline-sync/*`, Python package `offlinesync-server`, Docker images `ghcr.io/<org>/offlinesync-server` and `…-dashboard`. The npm scope and GitHub org need to be checked/registered — who owns them?

### Q9. Version control

The folder is not a git repository. OK to `git init`, add a `.gitignore`, and commit Phase 1 as the first commit at the start of Phase 2?
