"""Protocol v1 operations: push, pull, status, plus device binding and request/audit logging.

Correctness notes (see docs/architecture/02 §4 and ADR-0005):

* Push locks the `sync_scopes` rows of every scope it writes, in sorted order, before allocating any seq,
  and holds the locks until commit. Within a scope, seq order therefore equals commit order, and any
  snapshot sees a gap-free prefix of seqs: a pull cursor can never skip a change that commits late.
* Every op runs in a SAVEPOINT. An unexpected error affects only that op (returned as retryable
  `deferred`); a failed COMMIT fails the whole request with 503 and applies nothing.
* Every processed op (applied, merged, conflict, rejected) is stored with its exact result, keyed by
  (project, opId). A repeat returns that result with `duplicate: true` — at most one effect per op.
* Pull runs in a REPEATABLE READ transaction so the tombstone horizon and the page come from one snapshot.
"""

from __future__ import annotations

import json
import logging
import time
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

from jsonschema import Draft202012Validator
from sqlalchemy import Connection, Engine, text
from sqlalchemy.exc import DBAPIError

from . import conflicts as cf
from .auth import Authenticator, Authorizer, Principal, ScopeAccess
from .config import ProjectConfig
from .db import project_tx
from .protocol import (
    JsonObject,
    Operation,
    ProtocolError,
    canonical_json,
    decode_cursor,
    encode_cursor,
    is_valid_name,
    parse_push_request,
    uuid7,
)
from .store import JsonbStore, RecordStore, StoreError, TableStore, build_stores, jsonb_changes_since

log = logging.getLogger("offlinesync.service")


def now_iso() -> str:
    return datetime.now(UTC).isoformat().replace("+00:00", "Z")


@dataclass
class ProjectRuntime:
    config: ProjectConfig
    authenticator: Authenticator
    authorizer: Authorizer
    validators: dict[str, Draft202012Validator]
    #: Where each entity's records live; filled by `attach_stores` (needs the database).
    stores: dict[str, RecordStore] = field(default_factory=dict)

    @property
    def tables(self) -> list[TableStore]:
        return [s for s in self.stores.values() if isinstance(s, TableStore)]

    def store(self, entity: str) -> RecordStore:
        s = self.stores.get(entity)
        if s is None:
            s = self.stores[entity] = JsonbStore(self.config.id, entity)
        return s


def attach_stores(engine: Engine, rt: ProjectRuntime, check_setup: bool = True) -> None:
    """Inspects application tables backing entities; refuses to run with a table that is not set up."""
    with project_tx(engine, rt.config.id) as conn:
        stores = build_stores(conn, rt.config)
        if check_setup:
            for s in stores.values():
                if isinstance(s, TableStore):
                    problems = s.setup_problems(conn)
                    if problems:
                        raise RuntimeError(
                            f"table {s.m.table} for entity {s.entity!r} (project {rt.config.id!r}) is not ready: "
                            f"{'; '.join(problems)}. Run: offlinesync-server table-setup --project "
                            f"{rt.config.id} --entity {s.entity} --apply"
                        )
    rt.stores = stores


def _data_error(exc: Exception) -> str | None:
    """A message for errors caused by the data itself (PostgreSQL classes 22 and 23), else None."""
    if isinstance(exc, StoreError):
        return str(exc)
    sqlstate = getattr(getattr(exc, "orig", None), "sqlstate", None) or ""
    if sqlstate[:2] in ("22", "23"):
        diag = getattr(getattr(exc, "orig", None), "diag", None)
        primary = getattr(diag, "message_primary", None) or "value does not fit the table"
        return f"rejected by the database: {primary}"
    return None


def _reject_constant(name: str) -> Any:
    raise ValueError(f"non-standard JSON constant {name}")


def _j(value: Any) -> str | None:
    return None if value is None else json.dumps(value)


def audit(
    engine: Engine,
    project_id: str,
    actor_type: str,
    actor: str,
    action: str,
    target: str | None = None,
    details: JsonObject | None = None,
) -> None:
    """Append to the audit log in its own transaction; never raises into the caller."""
    try:
        with project_tx(engine, project_id) as conn:
            conn.execute(
                text(
                    "INSERT INTO audit_log (project_id, actor_type, actor, action, target, details) "
                    "VALUES (:p, :t, :a, :act, :tg, CAST(:d AS jsonb))"
                ),
                {"p": project_id, "t": actor_type, "a": actor, "act": action, "tg": target, "d": _j(details)},
            )
    except Exception:
        log.exception("failed to write audit log entry %s", action)


def log_request(
    engine: Engine,
    project_id: str,
    *,
    device_id: str | None,
    principal: str | None,
    kind: str,
    scope: str | None,
    op_count: int | None,
    change_count: int | None,
    outcome: str,
    started: float,
    request_id: str | None,
) -> None:
    try:
        with project_tx(engine, project_id) as conn:
            conn.execute(
                text(
                    "INSERT INTO sync_requests (project_id, device_id, principal, kind, scope_id, op_count, "
                    "change_count, outcome, duration_ms, request_id) VALUES "
                    "(:p, :d, :pr, :k, :s, :oc, :cc, :o, :ms, :rid)"
                ),
                {
                    "p": project_id,
                    "d": device_id,
                    "pr": principal,
                    "k": kind,
                    "s": scope,
                    "oc": op_count,
                    "cc": change_count,
                    "o": outcome,
                    "ms": int((time.monotonic() - started) * 1000),
                    "rid": request_id,
                },
            )
    except Exception:
        log.exception("failed to log request")


# ---------------------------------------------------------------- devices


def bind_device(
    engine: Engine, project_id: str, device_id: str, principal: Principal, client: str | None
) -> JsonObject:
    """Registers the device on first use and binds it to the principal. Returns the device row."""
    with project_tx(engine, project_id) as conn:
        conn.execute(
            text(
                "INSERT INTO sync_devices (project_id, device_id, principal, client) VALUES (:p, :d, :pr, :c) "
                "ON CONFLICT (project_id, device_id) DO NOTHING"
            ),
            {"p": project_id, "d": device_id, "pr": principal.subject, "c": client},
        )
        row = (
            conn.execute(
                text(
                    "SELECT principal, status, resync_requested_at, resync_done_scopes FROM sync_devices "
                    "WHERE project_id = :p AND device_id = :d"
                ),
                {"p": project_id, "d": device_id},
            )
            .mappings()
            .one()
        )
        if row["principal"] == principal.subject and row["status"] == "active":
            conn.execute(
                text(
                    "UPDATE sync_devices SET last_seen_at = now(), client = COALESCE(:c, client) "
                    "WHERE project_id = :p AND device_id = :d"
                ),
                {"p": project_id, "d": device_id, "c": client},
            )
    if row["principal"] != principal.subject:
        audit(engine, project_id, "principal", principal.subject, "device.binding_violation", device_id)
        raise ProtocolError(403, "DEVICE_OWNED_BY_OTHER_PRINCIPAL", "Device belongs to another user")
    if row["status"] == "revoked":
        raise ProtocolError(403, "DEVICE_REVOKED", "Device revoked")
    return dict(row)


# ---------------------------------------------------------------- push


def _server_record(r: cf.StoredRecord) -> JsonObject:
    return {"data": None if r.deleted else r.data, "version": r.version, "deleted": r.deleted}


class _Push:
    def __init__(
        self,
        conn: Connection,
        rt: ProjectRuntime,
        principal: Principal,
        device_id: str,
        access: dict[str, ScopeAccess],
        seqs: dict[str, int],
    ) -> None:
        self.conn = conn
        self.rt = rt
        self.cfg = rt.config
        self.principal = principal
        self.device_id = device_id
        self.access = access
        self.seqs = seqs

    def _store_conflict(
        self,
        op: Operation,
        current: cf.StoredRecord | None,
        kind: str,
        fields: list[str],
        policy: str,
        status: str,
    ) -> str:
        cid = uuid7()
        server_values = None if current is None else (current.last_data if current.deleted else current.data)
        self.conn.execute(
            text(
                "INSERT INTO sync_conflicts (id, project_id, scope_id, entity, record_id, op_id, device_id, kind, "
                "fields, base_version, server_version, incoming, server_values, policy, status, resolved_at) "
                "VALUES (:id, :p, :s, :e, :r, :op, :d, :k, :f, :b, :sv, CAST(:inc AS jsonb), CAST(:srv AS jsonb), "
                ":pol, :st, CASE WHEN :st = 'auto_resolved' THEN now() END)"
            ),
            {
                "id": cid,
                "p": self.cfg.id,
                "s": op.scope,
                "e": op.entity,
                "r": op.record_id,
                "op": op.op_id,
                "d": self.device_id,
                "k": kind,
                "f": fields,
                "b": op.base_version,
                "sv": current.version if current else 0,
                "inc": _j(op.payload),
                "srv": _j(server_values),
                "pol": policy,
                "st": status,
            },
        )
        return cid

    def _validate(self, op: Operation, data: JsonObject) -> JsonObject | None:
        """Returns a rejected result if the resulting record is not acceptable."""
        if len(canonical_json(data).encode()) > self.cfg.limits.max_record_bytes:
            return self._rejected(op, "RECORD_TOO_LARGE", "Record exceeds the size limit")
        validator = self.rt.validators.get(op.entity)
        if validator is not None:
            errors = sorted(validator.iter_errors(data), key=lambda e: list(e.absolute_path))
            if errors:
                details = [
                    {"path": ".".join(str(p) for p in e.absolute_path), "message": e.message}
                    for e in errors[:20]
                ]
                return {
                    "opId": op.op_id,
                    "status": "rejected",
                    "error": {
                        "code": "VALIDATION_FAILED",
                        "message": "Record failed schema validation",
                        "retryable": False,
                        "details": {"fields": details},
                    },
                }
        return None

    @staticmethod
    def _rejected(op: Operation, code: str, message: str) -> JsonObject:
        return {
            "opId": op.op_id,
            "status": "rejected",
            "error": {"code": code, "message": message, "retryable": False},
        }

    def process(self, op: Operation) -> tuple[JsonObject, bool, int | None, int | None]:
        """Returns (result, changed, resulting_version, seq)."""
        entity = self.cfg.entities.get(op.entity)
        if entity is None:
            return self._rejected(op, "UNKNOWN_ENTITY", f"Unknown entity {op.entity}"), False, None, None
        if self.access.get(op.scope) != "readwrite":
            return self._rejected(op, "FORBIDDEN", "No write access to scope"), False, None, None

        store = self.rt.store(op.entity)
        current = store.load(self.conn, op.record_id, op.scope)
        reason = self.rt.authorizer.authorize_write(self.principal, op, current)
        if reason:
            return self._rejected(op, "FORBIDDEN", reason), False, None, None

        decision = cf.decide(op, current, self.device_id, entity)
        if isinstance(decision, cf.Reject):
            return self._rejected(op, decision.code, decision.message), False, None, None
        if isinstance(decision, cf.Conflict):
            assert current is not None
            cid = self._store_conflict(op, current, decision.kind, decision.fields, "manual", "open")
            conflict_result: JsonObject = {
                "opId": op.op_id,
                "status": "conflict",
                "conflict": {
                    "conflictId": cid,
                    "kind": decision.kind,
                    "fields": decision.fields,
                    "server": _server_record(current),
                },
            }
            return conflict_result, False, None, None
        if isinstance(decision, cf.Unchanged):
            assert current is not None
            merged: JsonObject = {
                "opId": op.op_id,
                "status": "merged",
                "version": current.version,
                "seq": None,
                "record": _server_record(current),
            }
            if decision.auto_conflict:
                ac = decision.auto_conflict
                merged["autoResolvedConflictId"] = self._store_conflict(
                    op, current, ac.kind, ac.fields, ac.policy, "auto_resolved"
                )
            return merged, False, current.version, None

        # Apply
        if not decision.deleted and decision.data is not None:
            unstorable = store.check_fields(decision.data)
            if unstorable:
                return self._rejected(op, "VALIDATION_FAILED", unstorable), False, None, None
            problem = self._validate(op, decision.data)
            if problem:
                return problem, False, None, None
        auto_id = None
        if decision.auto_conflict:
            ac = decision.auto_conflict
            auto_id = self._store_conflict(op, current, ac.kind, ac.fields, ac.policy, "auto_resolved")
        version = (current.version if current else 0) + 1
        seq = self.seqs[op.scope] + 1
        self.seqs[op.scope] = seq
        meta = dict(current.field_meta) if current else {}
        for f in decision.changed_fields:
            meta[f] = {"v": version, "d": self.device_id}
        if decision.deleted:
            meta[cf.DELETED_META] = {"v": version, "d": self.device_id}
        stored = store.save(
            self.conn,
            op.record_id,
            op.scope,
            current,
            version,
            None if decision.deleted else decision.data,
            meta,
            seq,
            self.principal.subject,
        )
        record = {
            "data": stored,
            "version": version,
            "deleted": decision.deleted,
        }
        result: JsonObject = {
            "opId": op.op_id,
            "status": "merged" if auto_id else "applied",
            "version": version,
            "seq": str(seq),
            "record": record,
        }
        if auto_id:
            result["autoResolvedConflictId"] = auto_id
        return result, True, version, seq


def push(
    engine: Engine, rt: ProjectRuntime, principal: Principal, device_id: str, body: bytes
) -> tuple[JsonObject, int]:
    """Processes a push request. Returns (response body, number of operations)."""
    cfg = rt.config
    try:
        raw = json.loads(body, parse_constant=_reject_constant)
    except RecursionError as exc:
        # The parser itself overflows before the max_json_depth check can run: same permanent error.
        raise ProtocolError(400, "MALFORMED_REQUEST", "JSON is nested too deeply") from exc
    except ValueError as exc:
        raise ProtocolError(400, "MALFORMED_REQUEST", "Body is not JSON") from exc
    req = parse_push_request(raw, cfg.limits.max_push_operations, cfg.limits.max_json_depth)
    if req.client_schema_version < cfg.min_client_schema_version:
        raise ProtocolError(426, "SCHEMA_UPGRADE_REQUIRED", "Client schema version is too old")

    access: dict[str, ScopeAccess] = {}
    for op in req.operations:
        if op.scope not in access:
            access[op.scope] = rt.authorizer.scope_access(principal, op.scope)
    writable = sorted(s for s, a in access.items() if a == "readwrite")

    results: list[JsonObject] = []
    try:
        with project_tx(engine, cfg.id) as conn:
            # Application-table triggers skip writes made by the engine (it sets versions and seqs itself).
            conn.execute(text("SELECT set_config('offlinesync.writer', 'sync', true)"))
            for scope in writable:
                conn.execute(
                    text(
                        "INSERT INTO sync_scopes (project_id, scope_id) VALUES (:p, :s) "
                        "ON CONFLICT (project_id, scope_id) DO NOTHING"
                    ),
                    {"p": cfg.id, "s": scope},
                )
            seqs: dict[str, int] = {}
            if writable:
                # Lock every scope this request writes, in a fixed order (no deadlocks), until COMMIT.
                rows = conn.execute(
                    text(
                        "SELECT scope_id, last_seq FROM sync_scopes WHERE project_id = :p AND scope_id = ANY(:s) "
                        "ORDER BY scope_id FOR UPDATE"
                    ),
                    {"p": cfg.id, "s": writable},
                ).all()
                seqs = {r[0]: int(r[1]) for r in rows}
            start_seqs = dict(seqs)
            worker = _Push(conn, rt, principal, device_id, access, seqs)
            blocked: set[tuple[str, str]] = set()
            for op in req.operations:
                h = op.request_hash()
                prior = conn.execute(
                    text(
                        "SELECT request_hash, result FROM sync_operations WHERE project_id = :p AND op_id = :o"
                    ),
                    {"p": cfg.id, "o": op.op_id},
                ).first()
                if prior is not None:
                    if bytes(prior[0]) == h:
                        results.append({**prior[1], "duplicate": True})
                    else:
                        results.append(
                            _Push._rejected(
                                op, "IDEMPOTENCY_KEY_REUSED", "opId reused with different content"
                            )
                        )
                    continue
                key = (op.entity, op.record_id)
                if key in blocked:
                    results.append(
                        {
                            "opId": op.op_id,
                            "status": "deferred",
                            "error": {
                                "code": "BLOCKED_BY_PRIOR_OPERATION",
                                "message": "An earlier operation on this record was not applied",
                                "retryable": True,
                            },
                        }
                    )
                    continue
                savepoint = conn.begin_nested()
                seqs_before = dict(seqs)
                try:
                    try:
                        result, changed, version, seq = worker.process(op)
                    except (StoreError, DBAPIError) as exc:
                        reason = _data_error(exc)
                        if reason is None:
                            raise
                        # The data does not fit the table (type, NOT NULL, CHECK, FK…): a permanent rejection.
                        savepoint.rollback()
                        savepoint = conn.begin_nested()
                        seqs.clear()
                        seqs.update(seqs_before)
                        result, changed, version, seq = (
                            _Push._rejected(op, "VALIDATION_FAILED", reason),
                            False,
                            None,
                            None,
                        )
                    conn.execute(
                        text(
                            "INSERT INTO sync_operations (project_id, op_id, device_id, principal, scope_id, entity, "
                            "record_id, kind, base_version, payload, request_hash, status, result, changed, "
                            "resulting_version, seq) VALUES (:p, :o, :d, :pr, :s, :e, :r, :k, :b, "
                            "CAST(:pl AS jsonb), :h, :st, CAST(:res AS jsonb), :ch, :v, :seq)"
                        ),
                        {
                            "p": cfg.id,
                            "o": op.op_id,
                            "d": device_id,
                            "pr": principal.subject,
                            "s": op.scope,
                            "e": op.entity,
                            "r": op.record_id,
                            "k": op.kind,
                            "b": op.base_version,
                            "pl": _j(op.payload),
                            "h": h,
                            "st": result["status"],
                            "res": json.dumps(result),
                            "ch": changed,
                            "v": version,
                            "seq": seq,
                        },
                    )
                    savepoint.commit()
                except Exception:
                    savepoint.rollback()
                    seqs.clear()
                    seqs.update(seqs_before)
                    log.exception("operation %s failed", op.op_id)
                    results.append(
                        {
                            "opId": op.op_id,
                            "status": "deferred",
                            "error": {
                                "code": "INTERNAL_ERROR",
                                "message": "Operation failed",
                                "retryable": True,
                            },
                        }
                    )
                    blocked.add(key)
                    continue
                if result["status"] in ("conflict", "rejected"):
                    blocked.add(key)
                results.append(result)
            for scope, seq in seqs.items():
                if seq != start_seqs.get(scope):
                    conn.execute(
                        text("UPDATE sync_scopes SET last_seq = :q WHERE project_id = :p AND scope_id = :s"),
                        {"q": seq, "p": cfg.id, "s": scope},
                    )
            conn.execute(
                text(
                    "UPDATE sync_devices SET last_push_at = now(), schema_version = :v, "
                    "telemetry = COALESCE(CAST(:t AS jsonb), telemetry) WHERE project_id = :p AND device_id = :d"
                ),
                {"v": req.client_schema_version, "t": _j(req.telemetry), "p": cfg.id, "d": device_id},
            )
    except ProtocolError:
        raise
    except Exception as exc:
        log.exception("push transaction failed")
        raise ProtocolError(
            503, "TEMPORARY_FAILURE", "Could not commit", retryable=True, headers={"Retry-After": "1"}
        ) from exc
    return {"results": results, "serverTime": now_iso()}, len(req.operations)


# ---------------------------------------------------------------- pull


def pull(
    engine: Engine,
    rt: ProjectRuntime,
    principal: Principal,
    device: JsonObject,
    device_id: str,
    scope: str | None,
    cursor: str | None,
    limit_raw: str | None,
) -> JsonObject:
    cfg = rt.config
    if not scope or not is_valid_name(scope):
        raise ProtocolError(400, "MALFORMED_REQUEST", "scope is required")
    if rt.authorizer.scope_access(principal, scope) == "none":
        raise ProtocolError(403, "FORBIDDEN", "No read access to scope")
    try:
        limit = int(limit_raw) if limit_raw is not None else 500
    except ValueError as exc:
        raise ProtocolError(400, "MALFORMED_REQUEST", "limit must be an integer") from exc
    limit = max(1, min(cfg.limits.max_pull_limit, limit))
    from_seq = decode_cursor(cursor) if cursor is not None else 0
    initial = cursor is None

    # Admin-requested resync: answer 410 once per scope, which makes the SDK resync that scope.
    if cursor is not None and device.get("resync_requested_at") is not None:
        done = list(device.get("resync_done_scopes") or [])
        if scope not in done:
            with project_tx(engine, cfg.id) as conn:
                conn.execute(
                    text(
                        "UPDATE sync_devices SET resync_done_scopes = resync_done_scopes || CAST(:s AS jsonb) "
                        "WHERE project_id = :p AND device_id = :d"
                    ),
                    {"s": json.dumps([scope]), "p": cfg.id, "d": device_id},
                )
            raise ProtocolError(410, "CURSOR_EXPIRED", "A full resync was requested for this device")

    with engine.connect().execution_options(isolation_level="REPEATABLE READ") as conn, conn.begin():
        conn.execute(text("SELECT set_config('offlinesync.project_id', :p, true)"), {"p": cfg.id})
        horizon_row = conn.execute(
            text("SELECT tombstone_horizon_seq FROM sync_scopes WHERE project_id = :p AND scope_id = :s"),
            {"p": cfg.id, "s": scope},
        ).first()
        if not initial and horizon_row is not None and from_seq < int(horizon_row[0]):
            raise ProtocolError(410, "CURSOR_EXPIRED", "Cursor is older than tombstone retention")
        # Every source returns its lowest seqs above the cursor; the global page is the lowest of those.
        found = jsonb_changes_since(conn, cfg.id, scope, from_seq, limit + 1)
        for table in rt.tables:
            found.extend(table.changes_since(conn, scope, from_seq, limit + 1))
        rows = sorted(found, key=lambda c: c.seq)[: limit + 1]
        conn.execute(
            text("UPDATE sync_devices SET last_pull_at = now() WHERE project_id = :p AND device_id = :d"),
            {"p": cfg.id, "d": device_id},
        )
    has_more = len(rows) > limit
    page = rows[:limit]
    changes = [
        {
            "entity": r.entity,
            "recordId": r.record_id,
            "version": r.version,
            "seq": str(r.seq),
            "deleted": r.deleted,
            "data": None if r.deleted else r.data,
        }
        for r in page
        if not (initial and r.deleted)
    ]
    next_seq = page[-1].seq if page else from_seq
    return {
        "scope": scope,
        "changes": changes,
        "cursor": encode_cursor(next_seq),
        "hasMore": has_more,
        "serverTime": now_iso(),
    }


def status(rt: ProjectRuntime, device: JsonObject) -> JsonObject:
    cfg = rt.config
    return {
        "protocolVersions": [1],
        "server": {"name": "offlinesync-server", "version": _version()},
        "project": cfg.id,
        "limits": {
            "maxPushOperations": cfg.limits.max_push_operations,
            "maxBodyBytes": cfg.limits.max_body_bytes,
            "maxRecordBytes": cfg.limits.max_record_bytes,
            "maxPullLimit": cfg.limits.max_pull_limit,
        },
        "idempotencyRetentionDays": None,
        "conflictDetection": "field",
        "schema": {
            "minClientSchemaVersion": cfg.min_client_schema_version,
            "currentSchemaVersion": cfg.current_schema_version,
        },
        "device": {
            "status": device.get("status", "active"),
            "resyncRequested": device.get("resync_requested_at") is not None,
        },
        "serverTime": now_iso(),
    }


def _version() -> str:
    from importlib.metadata import PackageNotFoundError, version

    try:
        return version("offlinesync-server")
    except PackageNotFoundError:
        return "0.0.0"
