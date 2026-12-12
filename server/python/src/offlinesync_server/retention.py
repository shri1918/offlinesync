"""Retention: tombstone collection and request-log pruning.

Collecting tombstones raises the scope's `tombstone_horizon_seq`; devices whose cursor is older get
`410 CURSOR_EXPIRED` and resync. The retention period must exceed the longest time a device may stay
offline, or that device will need a full resync (it never loses its own unsynced changes).

Operations (`sync_operations`) are never pruned here: they are the idempotency record and the audit trail.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import timedelta

from sqlalchemy import Engine, text

from .db import project_tx


@dataclass(frozen=True)
class GcResult:
    tombstones_removed: int
    scopes_affected: int
    requests_removed: int


def collect(
    engine: Engine,
    project_id: str,
    tombstone_retention: timedelta | None,
    request_retention: timedelta | None,
) -> GcResult:
    removed = 0
    scopes = 0
    if tombstone_retention is not None:
        with project_tx(engine, project_id, statement_timeout_ms=300_000) as conn:
            candidates = [
                r[0]
                for r in conn.execute(
                    text(
                        "SELECT scope_id FROM sync_records WHERE project_id = :p AND deleted "
                        "AND deleted_at < now() - :age UNION "
                        "SELECT scope_id FROM sync_tombstones WHERE project_id = :p AND deleted_at < now() - :age "
                        "ORDER BY scope_id"
                    ),
                    {"p": project_id, "age": tombstone_retention},
                )
            ]
            if candidates:
                # Same locks as push: no write to these scopes can interleave with the collection.
                conn.execute(
                    text(
                        "SELECT 1 FROM sync_scopes WHERE project_id = :p AND scope_id = ANY(:s) "
                        "ORDER BY scope_id FOR UPDATE"
                    ),
                    {"p": project_id, "s": candidates},
                )
                rows: list[tuple[str, int]] = []
                # Generic records, then tombstones of records that live in application tables (ADR-0015).
                for table, extra in (("sync_records", "AND deleted "), ("sync_tombstones", "")):
                    rows += [
                        (str(r[0]), int(r[1]))
                        for r in conn.execute(
                            text(
                                f"DELETE FROM {table} WHERE project_id = :p AND scope_id = ANY(:s) {extra}"  # noqa: S608 - fixed names
                                "AND deleted_at < now() - :age RETURNING scope_id, last_seq"
                            ),
                            {"p": project_id, "s": candidates, "age": tombstone_retention},
                        )
                    ]
                horizon: dict[str, int] = {}
                for scope_id, seq in rows:
                    horizon[scope_id] = max(horizon.get(scope_id, 0), int(seq))
                for scope_id, seq in horizon.items():
                    conn.execute(
                        text(
                            "UPDATE sync_scopes SET tombstone_horizon_seq = GREATEST(tombstone_horizon_seq, :q) "
                            "WHERE project_id = :p AND scope_id = :s"
                        ),
                        {"q": seq, "p": project_id, "s": scope_id},
                    )
                removed = len(rows)
                scopes = len(horizon)
    pruned = 0
    if request_retention is not None:
        with project_tx(engine, project_id, statement_timeout_ms=300_000) as conn:
            pruned = conn.execute(
                text("DELETE FROM sync_requests WHERE project_id = :p AND at < now() - :age"),
                {"p": project_id, "age": request_retention},
            ).rowcount
    return GcResult(tombstones_removed=removed, scopes_affected=scopes, requests_removed=pruned)
