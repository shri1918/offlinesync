# ADR-0015: Syncing into existing application tables

Status: Accepted (Phase 3b)

## Context

Developers adopting OfflineSync usually already have a PostgreSQL schema and backend code that reads and writes it. Requiring them to move their data into OfflineSync's generic `sync_records` table (or to mirror it) would contradict "integrate into existing applications" and "no vendor lock-in". Open question Q1 chose to support this right after the generic store.

## Decision

An entity can be backed by an existing table (`[projects.entities.<name>.table]`):

1. **Explicit mapping.** Only listed columns are synced (`fields = { recordField = "column" }`), so internal columns never leave the server. The id column must be `uuid` or `text`, because devices create ids offline. The scope comes from an existing column plus a prefix (`workspace:` + `workspace_id`), or from an added `os_scope` column.
2. **Three added columns** — `os_version`, `os_last_seq`, `os_field_meta` — hold what `sync_records` holds for generic records. `offlinesync-server table-setup` adds them, an index, and the trigger, and backfills existing rows (version 1, a seq in their scope). The server refuses to start if a mapped table is not set up for its current mapping.
3. **PostgreSQL converts types.** Writes go through `jsonb_populate_record`, reads through `to_jsonb`, so any column type PostgreSQL can convert from JSON works without OfflineSync knowing about it. Results returned to devices are read back from the table (canonical form). A create inserts only the columns the device sent, so table defaults apply.
4. **Data the table cannot hold is a permanent rejection.** PostgreSQL errors of classes 22 (data) and 23 (integrity: NOT NULL, CHECK, FK, unique) become `rejected / VALIDATION_FAILED` with the database's message, scoped to that operation's savepoint.
5. **Writes made by the application itself are synced.** A row trigger (`offlinesync_track_change`, SECURITY DEFINER) assigns a version and a seq to inserts, updates of synced columns and deletes, and records which fields changed (device `server`). It allocates seqs with `offlinesync_next_seq`, which holds the scope's row lock until the application's transaction commits, so seq order equals commit order for application writes too (ADR-0005). Updates that touch only unsynced columns are not changes. The engine's own writes set `offlinesync.writer = 'sync'` and are skipped by the trigger.
6. **Deleted rows really disappear** from the application table; their tombstones live in `sync_tombstones`, keyed by `(entity, record, scope)`. An application that moves a row to another scope produces a tombstone in the old scope and a new record in the new scope.

## Consequences

- The application's existing queries need no change (no soft-delete column to filter).
- The mapped table must be in the same database as OfflineSync's tables. The trigger runs inside the application's transactions and briefly locks the scope row, as pushes do.
- `TRUNCATE` and bulk loads that disable triggers are not tracked; re-run `table-setup --apply` to backfill rows without a seq.
- Integer ids and `bigint` values above 2^53 are not supported for synced data (JavaScript numbers).
- Verified by `server/python/tests/test_tables.py` (including concurrent application and device writers, with a mutation check showing the test fails without the engine's scope lock) and by the conformance and SDK end-to-end suites running against a mapped-table project.
