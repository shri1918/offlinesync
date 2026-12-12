"""Record stores: where an entity's records live (ADR-0011, ADR-0015).

* `JsonbStore` — the generic `sync_records` table (one JSONB document per record).
* `TableStore` — an existing application table. Only the configured columns are read and written; type
  conversion is done by PostgreSQL itself (`jsonb_populate_record` in, `to_jsonb` out), so any column type
  PostgreSQL can convert from JSON works. Deletions remove the row and leave a tombstone in
  `sync_tombstones`. A trigger tracks writes the application makes directly (migration 0002).

The push processor and pull reader are the same for both; only these methods differ.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from typing import Any, Protocol

from sqlalchemy import Connection, Engine, text
from sqlalchemy.exc import DBAPIError

from .config import EntityConfig, ProjectConfig, TableMapping
from .conflicts import DELETED_META, StoredRecord
from .db import project_tx
from .protocol import JsonObject

UUID_RE = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
ID_TYPES = ("uuid", "text", "character varying", "character")
TRIGGER = "offlinesync_track"


class StoreError(Exception):
    """A write was refused because the data does not fit the table (reported to the device as permanent)."""


@dataclass(frozen=True)
class Change:
    entity: str
    record_id: str
    version: int
    seq: int
    deleted: bool
    data: JsonObject | None


class RecordStore(Protocol):
    def load(self, conn: Connection, record_id: str, scope: str) -> StoredRecord | None:
        """Current record (locked FOR UPDATE), a tombstone, or None."""
        ...

    def save(
        self,
        conn: Connection,
        record_id: str,
        scope: str,
        current: StoredRecord | None,
        version: int,
        data: JsonObject | None,
        field_meta: dict[str, Any],
        seq: int,
        principal: str,
    ) -> JsonObject | None:
        """Writes the new state; returns the stored data as it will be read back (None when deleted)."""
        ...

    def check_fields(self, data: JsonObject) -> str | None:
        """Reason the record's fields cannot be stored, or None."""
        ...


def _j(v: Any) -> str | None:
    return None if v is None else json.dumps(v)


class JsonbStore:
    def __init__(self, project: str, entity: str) -> None:
        self.project = project
        self.entity = entity

    def load(self, conn: Connection, record_id: str, scope: str) -> StoredRecord | None:
        row = (
            conn.execute(
                text(
                    "SELECT scope_id, version, data, last_data, deleted, field_meta FROM sync_records "
                    "WHERE project_id = :p AND entity = :e AND record_id = :r FOR UPDATE"
                ),
                {"p": self.project, "e": self.entity, "r": record_id},
            )
            .mappings()
            .first()
        )
        if row is None:
            return None
        return StoredRecord(
            scope=row["scope_id"],
            version=int(row["version"]),
            data=row["data"],
            last_data=row["last_data"],
            deleted=bool(row["deleted"]),
            field_meta=dict(row["field_meta"] or {}),
        )

    def save(
        self,
        conn: Connection,
        record_id: str,
        scope: str,
        current: StoredRecord | None,
        version: int,
        data: JsonObject | None,
        field_meta: dict[str, Any],
        seq: int,
        principal: str,
    ) -> JsonObject | None:
        deleted = data is None
        last_data = current.data if (deleted and current) else None
        conn.execute(
            text(
                "INSERT INTO sync_records (project_id, entity, record_id, scope_id, version, data, last_data, "
                "field_meta, deleted, last_seq, deleted_at, created_by, updated_by) VALUES "
                "(:p, :e, :r, :s, :v, CAST(:data AS jsonb), CAST(:ld AS jsonb), CAST(:fm AS jsonb), :del, :seq, "
                "CASE WHEN :del THEN now() END, :pr, :pr) "
                "ON CONFLICT (project_id, entity, record_id) DO UPDATE SET version = EXCLUDED.version, "
                "data = EXCLUDED.data, last_data = EXCLUDED.last_data, field_meta = EXCLUDED.field_meta, "
                "deleted = EXCLUDED.deleted, last_seq = EXCLUDED.last_seq, deleted_at = EXCLUDED.deleted_at, "
                "updated_at = now(), updated_by = EXCLUDED.updated_by"
            ),
            {
                "p": self.project,
                "e": self.entity,
                "r": record_id,
                "s": scope,
                "v": version,
                "data": _j(data),
                "ld": _j(last_data),
                "fm": json.dumps(field_meta),
                "del": deleted,
                "seq": seq,
                "pr": principal,
            },
        )
        return data

    def check_fields(self, data: JsonObject) -> str | None:
        return None


@dataclass(frozen=True)
class ColumnInfo:
    name: str
    type: str


class TableStore:
    """An entity stored in an application table. Construct with `TableStore.inspect` (validates the table)."""

    def count_sql(self) -> str:
        """Rows in the mapped table (admin statistics)."""
        return f"SELECT count(*) FROM {self.t}"

    def __init__(self, project: str, entity: str, mapping: TableMapping, columns: dict[str, str]) -> None:
        self.project = project
        self.entity = entity
        self.m = mapping
        self.types = columns
        self.id_type = columns[mapping.id_column]
        self.scope_type = columns[mapping.scope_column] if mapping.scope_column else "text"
        self.c2f = mapping.column_to_field
        q = '"{}"'.format
        self.t = mapping.qualified
        self.id_col = q(mapping.id_column)
        self.scope_col = q(mapping.scope_column) if mapping.scope_column else '"os_scope"'
        self.cols = [q(c) for c in mapping.fields.values()]

    # ---------------------------------------------------------------- helpers

    def scope_value(self, scope: str) -> str | None:
        """The scope column value for a scope string, or None if the scope cannot live in this table."""
        if not scope.startswith(self.m.scope_prefix):
            return None
        return scope[len(self.m.scope_prefix) :]

    def _addressable(self, record_id: str) -> bool:
        # PostgreSQL normalizes UUIDs to lowercase; other spellings would come back as a different id.
        return self.id_type != "uuid" or (
            UUID_RE.match(record_id) is not None and record_id == record_id.lower()
        )

    def _to_fields(self, row: JsonObject) -> JsonObject:
        return {f: row.get(c) for c, f in self.c2f.items()}

    def _scope_of(self, row: JsonObject) -> str:
        if self.m.scope_column is None:
            return str(row.get("os_scope"))
        return self.m.scope_prefix + _text(row.get(self.m.scope_column))

    def check_fields(self, data: JsonObject) -> str | None:
        unknown = sorted(set(data) - set(self.m.fields))
        if unknown:
            return f"fields not stored by this entity: {', '.join(unknown)}"
        return None

    # ---------------------------------------------------------------- store interface

    def load(self, conn: Connection, record_id: str, scope: str) -> StoredRecord | None:
        if not self._addressable(record_id):
            return None
        row = conn.execute(
            text(
                f"SELECT to_jsonb(t.*) FROM {self.t} AS t "
                f"WHERE t.{self.id_col} = CAST(:id AS {self.id_type}) FOR UPDATE"
            ),
            {"id": record_id},
        ).scalar_one_or_none()
        if row is not None:
            return StoredRecord(
                scope=self._scope_of(row),
                version=int(row.get("os_version") or 0),
                data=self._to_fields(row),
                last_data=None,
                deleted=False,
                field_meta=dict(row.get("os_field_meta") or {}),
            )
        tomb = (
            conn.execute(
                text(
                    "SELECT version, last_data, field_meta FROM sync_tombstones WHERE project_id = :p "
                    "AND entity = :e AND record_id = :r AND scope_id = :s FOR UPDATE"
                ),
                {"p": self.project, "e": self.entity, "r": record_id, "s": scope},
            )
            .mappings()
            .first()
        )
        if tomb is None:
            return None
        return StoredRecord(
            scope=scope,
            version=int(tomb["version"]),
            data=None,
            last_data=tomb["last_data"],
            deleted=True,
            field_meta=dict(tomb["field_meta"] or {}),
        )

    def save(
        self,
        conn: Connection,
        record_id: str,
        scope: str,
        current: StoredRecord | None,
        version: int,
        data: JsonObject | None,
        field_meta: dict[str, Any],
        seq: int,
        principal: str,
    ) -> JsonObject | None:
        if not self._addressable(record_id):
            raise StoreError("record id must be a lowercase UUID for this entity")
        params: dict[str, Any] = {
            "id": record_id,
            "p": self.project,
            "e": self.entity,
            "s": scope,
            "v": version,
            "seq": seq,
            "fm": json.dumps(field_meta),
            "pr": principal,
        }
        if data is None:
            conn.execute(
                text(f"DELETE FROM {self.t} WHERE {self.id_col} = CAST(:id AS {self.id_type})"), params
            )
            conn.execute(
                text(
                    "INSERT INTO sync_tombstones (project_id, entity, record_id, scope_id, version, last_data, "
                    "field_meta, last_seq, deleted_by) VALUES (:p, :e, :id, :s, :v, CAST(:ld AS jsonb), "
                    "CAST(:fm AS jsonb), :seq, :pr) ON CONFLICT (project_id, entity, record_id, scope_id) DO UPDATE "
                    "SET version = EXCLUDED.version, last_data = EXCLUDED.last_data, field_meta = EXCLUDED.field_meta, "
                    "last_seq = EXCLUDED.last_seq, deleted_at = now(), deleted_by = EXCLUDED.deleted_by"
                ),
                {**params, "ld": _j(current.data if current else None)},
            )
            return None

        doc = {self.m.fields[f]: v for f, v in data.items() if f in self.m.fields}
        params["doc"] = json.dumps(doc)
        if current is None or current.deleted:
            sv = self.scope_value(scope)
            if sv is None:
                raise StoreError(f"scope {scope!r} does not start with {self.m.scope_prefix!r}")
            params["sv"] = sv
            # Only the columns the device sent: the table's own defaults apply to the others.
            sent = [f'"{c}"' for c in doc]
            cols = "".join(f"{c}, " for c in sent)
            values = "".join(f"r.{c}, " for c in sent)
            row = conn.execute(
                text(
                    f"INSERT INTO {self.t} AS t ({self.id_col}, {self.scope_col}, {cols}"
                    "os_version, os_last_seq, os_field_meta) "
                    f"SELECT CAST(:id AS {self.id_type}), CAST(:sv AS {self.scope_type}), {values}"
                    f":v, :seq, CAST(:fm AS jsonb) FROM jsonb_populate_record(NULL::{self.t}, CAST(:doc AS jsonb)) r "
                    "RETURNING to_jsonb(t.*)"
                ),
                params,
            ).scalar_one()
            if current is not None:
                conn.execute(
                    text(
                        "DELETE FROM sync_tombstones WHERE project_id = :p AND entity = :e AND record_id = :id "
                        "AND scope_id = :s"
                    ),
                    params,
                )
        else:
            # `data` is the full merged record, so every synced column gets its value.
            select_cols = ", ".join(f"r.{c}" for c in self.cols)
            row = conn.execute(
                text(
                    f"UPDATE {self.t} AS t SET ({', '.join(self.cols)}) = (SELECT {select_cols} "
                    f"FROM jsonb_populate_record(NULL::{self.t}, CAST(:doc AS jsonb)) r), "
                    "os_version = :v, os_last_seq = :seq, os_field_meta = CAST(:fm AS jsonb) "
                    f"WHERE t.{self.id_col} = CAST(:id AS {self.id_type}) RETURNING to_jsonb(t.*)"
                ),
                params,
            ).scalar_one()
        return self._to_fields(row)

    # ---------------------------------------------------------------- feed

    def changes_since(self, conn: Connection, scope: str, from_seq: int, limit: int) -> list[Change]:
        sv = self.scope_value(scope)
        if sv is None:
            return []
        if self.m.scope_column is not None and self.scope_type != "text":
            # A scope string that cannot be a value of the scope column (e.g. "ws:abc" for an integer column).
            sp = conn.begin_nested()
            try:
                conn.execute(text(f"SELECT CAST(:sv AS {self.scope_type})"), {"sv": sv})
                sp.commit()
            except DBAPIError:
                sp.rollback()
                return []
        rows = conn.execute(
            text(
                f"SELECT to_jsonb(t.*) AS row, t.{self.id_col}::text AS rid FROM {self.t} AS t "
                f"WHERE t.{self.scope_col} = CAST(:sv AS {self.scope_type}) AND t.os_last_seq > :c "
                "ORDER BY t.os_last_seq LIMIT :n"
            ),
            {"sv": sv, "c": from_seq, "n": limit},
        ).all()
        return [
            Change(
                entity=self.entity,
                record_id=r.rid,
                version=int(r.row["os_version"]),
                seq=int(r.row["os_last_seq"]),
                deleted=False,
                data=self._to_fields(r.row),
            )
            for r in rows
        ]

    # ---------------------------------------------------------------- setup / verification

    @staticmethod
    def read_columns(conn: Connection, mapping: TableMapping) -> dict[str, str]:
        rows = conn.execute(
            text(
                "SELECT a.attname, format_type(a.atttypid, a.atttypmod) FROM pg_attribute a "
                "JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace "
                "WHERE n.nspname = :s AND c.relname = :t AND a.attnum > 0 AND NOT a.attisdropped"
            ),
            {"s": mapping.schema_name, "t": mapping.table_name},
        ).all()
        return {r[0]: r[1] for r in rows}

    def trigger_args(self) -> list[str]:
        return [
            self.project,
            self.entity,
            json.dumps(self.c2f, sort_keys=True, separators=(",", ":")),
            self.m.id_column,
            self.m.scope_column or "",
            self.m.scope_prefix,
        ]

    @classmethod
    def inspect(cls, conn: Connection, project: str, entity: EntityConfig) -> TableStore:
        """Validates the table against the mapping; raises ValueError describing what to fix."""
        m = entity.table
        assert m is not None
        columns = cls.read_columns(conn, m)
        where = f"{m.table} (entity {entity.name}, project {project})"
        if not columns:
            raise ValueError(f"table {where} does not exist or is not visible to this database role")
        wanted = [m.id_column, *m.fields.values(), *([m.scope_column] if m.scope_column else [])]
        missing = [c for c in wanted if c not in columns]
        if missing:
            raise ValueError(f"table {where} has no column(s) {', '.join(missing)}")
        base_id = columns[m.id_column].split("(")[0]
        if base_id not in ID_TYPES:
            raise ValueError(
                f"{where}: id column {m.id_column} is {columns[m.id_column]}; devices create records offline "
                "with their own ids, so it must be uuid or text"
            )
        return cls(project, entity.name, m, columns)

    def setup_problems(self, conn: Connection) -> list[str]:
        """What `offlinesync-server table-setup` still has to do for this table (empty when ready)."""
        problems: list[str] = []
        needed = {"os_version": "bigint", "os_last_seq": "bigint", "os_field_meta": "jsonb"}
        if self.m.scope_column is None:
            needed["os_scope"] = "text"
        for col, typ in needed.items():
            if self.types.get(col) != typ:
                problems.append(f"column {col} {typ} is missing")
        args = conn.execute(
            text(
                "SELECT encode(tg.tgargs, 'escape') FROM pg_trigger tg JOIN pg_class c ON c.oid = tg.tgrelid "
                "JOIN pg_namespace n ON n.oid = c.relnamespace "
                "WHERE n.nspname = :s AND c.relname = :t AND tg.tgname = :g AND NOT tg.tgisinternal"
            ),
            {"s": self.m.schema_name, "t": self.m.table_name, "g": TRIGGER},
        ).scalar_one_or_none()
        if args is None:
            problems.append("change-tracking trigger is not installed")
        elif args.split("\\000")[:-1] != self.trigger_args():
            problems.append("change-tracking trigger was installed for a different mapping")
        if not problems:
            pending = conn.execute(
                text(f"SELECT count(*) FROM {self.t} WHERE os_last_seq IS NULL")
            ).scalar_one()
            if pending:
                problems.append(f"{pending} existing row(s) have not been backfilled")
        return problems

    def setup_sql(self) -> list[str]:
        """DDL that prepares the table (idempotent). Run by `table-setup --apply`, or by a DBA."""
        t = self.t
        name = self.m.table_name
        args = ", ".join("'" + a.replace("'", "''") + "'" for a in self.trigger_args())
        stmts = [
            f"ALTER TABLE {t} ADD COLUMN IF NOT EXISTS os_version bigint NOT NULL DEFAULT 0",
            f"ALTER TABLE {t} ADD COLUMN IF NOT EXISTS os_last_seq bigint",
            f"ALTER TABLE {t} ADD COLUMN IF NOT EXISTS os_field_meta jsonb NOT NULL DEFAULT '{{}}'::jsonb",
        ]
        if self.m.scope_column is None:
            stmts.append(f"ALTER TABLE {t} ADD COLUMN IF NOT EXISTS os_scope text")
        stmts += [
            f'CREATE INDEX IF NOT EXISTS "{name}_offlinesync_feed" ON {t} ({self.scope_col}, os_last_seq)',
            f"DROP TRIGGER IF EXISTS {TRIGGER} ON {t}",
            f"CREATE TRIGGER {TRIGGER} BEFORE INSERT OR UPDATE OR DELETE ON {t} "
            f"FOR EACH ROW EXECUTE FUNCTION offlinesync_track_change({args})",
        ]
        return stmts

    def backfill(self, engine: Engine, batch: int = 5000) -> int:
        """Gives every existing row a version and a seq in its scope, so devices receive it."""
        total = 0
        meta = json.dumps({f: {"v": 1, "d": "server"} for f in self.m.fields})
        while True:
            with project_tx(engine, self.project, statement_timeout_ms=300_000) as conn:
                conn.execute(text("SELECT set_config('offlinesync.writer', 'sync', true)"))
                sv = conn.execute(
                    text(f"SELECT {self.scope_col}::text FROM {self.t} WHERE os_last_seq IS NULL LIMIT 1")
                ).scalar_one_or_none()
                if sv is None:
                    return total
                scope = self.m.scope_prefix + sv
                conn.execute(
                    text(
                        "INSERT INTO sync_scopes (project_id, scope_id) VALUES (:p, :s) "
                        "ON CONFLICT (project_id, scope_id) DO NOTHING"
                    ),
                    {"p": self.project, "s": scope},
                )
                base = conn.execute(
                    text(
                        "SELECT last_seq FROM sync_scopes WHERE project_id = :p AND scope_id = :s FOR UPDATE"
                    ),
                    {"p": self.project, "s": scope},
                ).scalar_one()
                n = conn.execute(
                    text(
                        f"WITH todo AS (SELECT {self.id_col} AS id, row_number() OVER (ORDER BY {self.id_col}) AS rn "
                        f"FROM {self.t} WHERE os_last_seq IS NULL AND {self.scope_col}::text = :sv LIMIT :b) "
                        f"UPDATE {self.t} AS t SET os_version = 1, os_last_seq = :base + todo.rn, "
                        "os_field_meta = CAST(:meta AS jsonb) FROM todo WHERE t." + self.id_col + " = todo.id"
                    ),
                    {"sv": sv, "b": batch, "base": base, "meta": meta},
                ).rowcount
                conn.execute(
                    text("UPDATE sync_scopes SET last_seq = :q WHERE project_id = :p AND scope_id = :s"),
                    {"q": base + n, "p": self.project, "s": scope},
                )
                total += n


def _text(v: Any) -> str:
    if isinstance(v, str):
        return v
    if isinstance(v, bool):
        return "true" if v else "false"
    return json.dumps(v) if not isinstance(v, (int, float)) else str(v)


def jsonb_changes_since(
    conn: Connection, project: str, scope: str, from_seq: int, limit: int
) -> list[Change]:
    """Generic-store records plus tombstones of table-backed records."""
    rows = conn.execute(
        text(
            "(SELECT entity, record_id, version, deleted, data, last_seq FROM sync_records "
            " WHERE project_id = :p AND scope_id = :s AND last_seq > :c ORDER BY last_seq LIMIT :n) "
            "UNION ALL "
            "(SELECT entity, record_id, version, true, NULL::jsonb, last_seq FROM sync_tombstones "
            " WHERE project_id = :p AND scope_id = :s AND last_seq > :c ORDER BY last_seq LIMIT :n)"
        ),
        {"p": project, "s": scope, "c": from_seq, "n": limit},
    ).all()
    return [
        Change(
            entity=r[0],
            record_id=r[1],
            version=int(r[2]),
            seq=int(r[5]),
            deleted=bool(r[3]),
            data=None if r[3] else r[4],
        )
        for r in rows
    ]


def build_stores(conn: Connection, project: ProjectConfig) -> dict[str, RecordStore]:
    stores: dict[str, RecordStore] = {}
    for name, entity in project.entities.items():
        stores[name] = (
            TableStore.inspect(conn, project.id, entity) if entity.table else JsonbStore(project.id, name)
        )
    return stores


__all__ = ["DELETED_META", "Change", "JsonbStore", "RecordStore", "StoreError", "TableStore", "build_stores"]
