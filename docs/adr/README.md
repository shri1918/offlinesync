# Architecture Decision Records

Format: context → decision → consequences. Status is **Proposed** until reviewed at the end of Phase 1, then **Accepted**. Superseded records are kept and linked.

| ADR                                              | Decision                                                                            | Status   |
| ------------------------------------------------ | ----------------------------------------------------------------------------------- | -------- |
| [0001](0001-monorepo-pnpm.md)                    | Monorepo with pnpm workspaces; separate protocol package                            | Accepted |
| [0002](0002-server-assigned-versions.md)         | Server-assigned record versions and per-scope seqs; no trusted client clocks        | Accepted |
| [0003](0003-sync-scopes.md)                      | Scopes as the unit of replication and read authorization                            | Accepted |
| [0004](0004-latest-state-feed.md)                | Pull returns latest record state ordered by `last_seq`                              | Accepted |
| [0005](0005-per-scope-serialization.md)          | Serialize writes per scope with a row lock for gap-free cursors                     | Accepted |
| [0006](0006-field-level-conflicts.md)            | Field-level conflict detection with per-field version + device metadata             | Accepted |
| [0007](0007-shadow-overlay.md)                   | Client keeps server shadow + replays pending ops (overlay)                          | Accepted |
| [0008](0008-storage-adapter-contract.md)         | StorageAdapter contract: no foreign awaits inside transactions                      | Accepted |
| [0009](0009-esm-strict-typescript.md)            | ESM-only, strict TypeScript, zero-dependency core                                   | Accepted |
| [0010](0010-client-ids-uuidv7.md)                | Client-generated UUIDv7 ids for records and operations                              | Accepted |
| [0011](0011-pluggable-record-store.md)           | Pluggable RecordStore; JSONB store first                                            | Proposed |
| [0012](0012-dashboard-server-side-admin.md)      | Dashboard talks to the admin API only from its server side                          | Accepted |
| [0013](0013-snapshot-and-duplicate-semantics.md) | Cursorless pulls are snapshots; duplicate replays are not current state             | Accepted |
| [0014](0014-server-implementation-choices.md)    | Server: explicit SQL in a thread pool, forced RLS, TOML config, SHA-256 admin token | Accepted |
| [0015](0015-existing-tables.md)                  | Sync entities into existing application tables (mapping, trigger, tombstones)       | Accepted |
| [0016](0016-browser-packages.md)                 | Browser packages: native IndexedDB, browser platform, thin React bindings           | Accepted |
| [0017](0017-sqlite-and-react-native.md)          | SQLite adapter with small drivers; React Native platform from injected modules      | Accepted |
