"""Field-level conflict detection and policies (docs/architecture/02 §5, protocol §7).

Pure functions: given the current stored record and an incoming operation, decide what to do. The push
processor turns the decision into database writes. The rules are identical to the protocol test server
(packages/testing/src/memory-server.ts), which the SDK's property-based tests run against.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from .config import EntityConfig
from .protocol import JsonObject, Operation

DELETED_META = "_os_deleted"


@dataclass(frozen=True)
class StoredRecord:
    scope: str
    version: int
    data: JsonObject | None
    last_data: JsonObject | None
    deleted: bool
    #: field -> {"v": version, "d": device_id}
    field_meta: dict[str, dict[str, Any]]


@dataclass(frozen=True)
class AutoConflict:
    kind: str
    fields: list[str]
    policy: str


@dataclass(frozen=True)
class Reject:
    code: str
    message: str


@dataclass(frozen=True)
class Conflict:
    kind: str
    fields: list[str]


@dataclass(frozen=True)
class Apply:
    """Write a new version of the record."""

    data: JsonObject | None
    deleted: bool
    #: Fields whose metadata is bumped (the fields this op wrote).
    changed_fields: list[str]
    auto_conflict: AutoConflict | None = None
    #: Set when a tombstone comes back to life.
    resurrected: bool = False


@dataclass(frozen=True)
class Unchanged:
    """Nothing to write (e.g. delete of a deleted record, or serverWins dropped every field)."""

    auto_conflict: AutoConflict | None = None


Decision = Reject | Conflict | Apply | Unchanged


@dataclass
class _Ctx:
    current: StoredRecord | None
    device_id: str
    base: int = 0
    notes: list[str] = field(default_factory=list)

    def changed_by_other(self, f: str) -> bool:
        if self.current is None:
            return False
        m = self.current.field_meta.get(f)
        if not m:
            return False
        return int(m["v"]) > self.base and m["d"] != self.device_id


def decide(op: Operation, current: StoredRecord | None, device_id: str, entity: EntityConfig) -> Decision:
    ro = [f for f in (op.payload or {}) if f in entity.read_only_fields]
    if ro:
        return Reject("FIELD_READ_ONLY", f"Read-only fields: {', '.join(ro)}")
    if current is not None and current.scope != op.scope:
        return Reject("SCOPE_MISMATCH", "Record belongs to another scope")

    if op.kind == "create":
        if current is not None:
            return Reject("ALREADY_EXISTS", "Record already exists")
        data = dict(op.payload or {})
        return Apply(data=data, deleted=False, changed_fields=list(data))

    if current is None:
        return Reject("RECORD_NOT_FOUND", "Record not found")
    ctx = _Ctx(current=current, device_id=device_id, base=op.base_version or 0)

    if op.kind == "update":
        changes = dict(op.payload or {})
        if current.deleted:
            deleted_by_other = ctx.changed_by_other(DELETED_META)
            auto: AutoConflict | None = None
            if deleted_by_other:
                if entity.on_delete_update == "manual":
                    return Conflict("delete_update", list(changes))
                if entity.on_delete_update == "deleteWins":
                    return Unchanged(AutoConflict("delete_update", list(changes), "deleteWins"))
                auto = AutoConflict("delete_update", list(changes), "updateWins")
            # Resurrection: the device knew about the deletion (or the policy lets the update win).
            data = {**(current.last_data or {}), **changes}
            return Apply(
                data=data, deleted=False, changed_fields=list(data), auto_conflict=auto, resurrected=True
            )

        overlap: list[str] = []
        for f in changes:
            touched = ctx.changed_by_other(f) or any(
                f in g and any(ctx.changed_by_other(x) for x in g) for g in entity.field_groups
            )
            if touched:
                overlap.append(f)
        auto = None
        if overlap:
            if entity.conflict == "manual":
                return Conflict("update_update", overlap)
            auto = AutoConflict("update_update", overlap, entity.conflict)
            if entity.conflict == "serverWins":
                for f in overlap:
                    del changes[f]
                if not changes:
                    return Unchanged(auto)
        data = {**(current.data or {}), **changes}
        return Apply(data=data, deleted=False, changed_fields=list(changes), auto_conflict=auto)

    # delete
    if current.deleted:
        return Unchanged(None)
    changed = [f for f in current.field_meta if f != DELETED_META and ctx.changed_by_other(f)]
    auto = None
    if changed:
        if entity.conflict == "manual":
            return Conflict("update_delete", changed)
        auto = AutoConflict("update_delete", changed, entity.conflict)
        if entity.conflict == "serverWins":
            return Unchanged(auto)
    return Apply(data=None, deleted=True, changed_fields=[], auto_conflict=auto)
