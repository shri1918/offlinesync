"""Admin API (/admin/v1) for the self-hosted dashboard.

Disabled unless OFFLINESYNC_ADMIN_TOKEN_SHA256 is set. Called only from the dashboard's server side
(ADR-0012). Every mutating action is written to the audit log. Record values are hidden unless the project
sets `admin_show_record_values = true`, because operators are not necessarily entitled to user data.
"""

from __future__ import annotations

import hashlib
import hmac
from datetime import timedelta
from typing import Any

from fastapi import APIRouter, Body, Depends, Header, Query, Request
from fastapi.concurrency import run_in_threadpool
from sqlalchemy import Engine, text

from .db import project_tx
from .protocol import JsonObject, ProtocolError
from .retention import collect
from .service import ProjectRuntime, audit


def _rows(engine: Engine, project_id: str, sql: str, params: dict[str, Any]) -> list[JsonObject]:
    with project_tx(engine, project_id) as conn:
        return [_jsonable(dict(r)) for r in conn.execute(text(sql), {"p": project_id, **params}).mappings()]


def _jsonable(row: dict[str, Any]) -> JsonObject:
    out: JsonObject = {}
    for k, v in row.items():
        out[k] = v.isoformat() if hasattr(v, "isoformat") else v
    return out


def build_admin_router(engine: Engine, runtimes: dict[str, ProjectRuntime], token_sha256: str) -> APIRouter:
    router = APIRouter(prefix="/admin/v1")

    def require_admin(authorization: str = Header(default="")) -> str:
        token = authorization[7:].strip() if authorization.lower().startswith("bearer ") else ""
        digest = hashlib.sha256(token.encode()).hexdigest()
        if not token or not hmac.compare_digest(digest, token_sha256):
            raise ProtocolError(401, "UNAUTHENTICATED", "Invalid admin token")
        return "admin:" + digest[:12]

    def project(pid: str) -> ProjectRuntime:
        rt = runtimes.get(pid)
        if rt is None:
            raise ProtocolError(404, "UNKNOWN_PROJECT", "Unknown project")
        return rt

    def hide(rt: ProjectRuntime, rows: list[JsonObject], fields: tuple[str, ...]) -> list[JsonObject]:
        if rt.config.admin_show_record_values:
            return rows
        for r in rows:
            for f in fields:
                if r.get(f) is not None:
                    r[f] = "(hidden)"
        return rows

    @router.get("/projects")
    async def projects(_: str = Depends(require_admin)) -> JsonObject:
        return {
            "projects": [
                {"id": rt.config.id, "name": rt.config.name, "entities": sorted(rt.config.entities)}
                for rt in runtimes.values()
            ]
        }

    @router.get("/projects/{pid}/overview")
    async def overview(pid: str, _: str = Depends(require_admin)) -> JsonObject:
        project(pid)

        def q() -> JsonObject:
            with project_tx(engine, pid) as conn:

                def one(sql: str) -> int:
                    return int(conn.execute(text(sql), {"p": pid}).scalar_one())

                return {
                    "devices": one("SELECT count(*) FROM sync_devices WHERE project_id = :p"),
                    "activeDevices24h": one(
                        "SELECT count(*) FROM sync_devices WHERE project_id = :p AND last_seen_at > now() - interval '1 day'"
                    ),
                    "records": one("SELECT count(*) FROM sync_records WHERE project_id = :p AND NOT deleted"),
                    "tombstones": one("SELECT count(*) FROM sync_records WHERE project_id = :p AND deleted"),
                    "scopes": one("SELECT count(*) FROM sync_scopes WHERE project_id = :p"),
                    "operations24h": one(
                        "SELECT count(*) FROM sync_operations WHERE project_id = :p AND received_at > now() - interval '1 day'"
                    ),
                    "rejected24h": one(
                        "SELECT count(*) FROM sync_operations WHERE project_id = :p AND status = 'rejected' "
                        "AND received_at > now() - interval '1 day'"
                    ),
                    "openConflicts": one(
                        "SELECT count(*) FROM sync_conflicts WHERE project_id = :p AND status = 'open'"
                    ),
                    "requestErrors24h": one(
                        "SELECT count(*) FROM sync_requests WHERE project_id = :p AND outcome <> 'ok' "
                        "AND at > now() - interval '1 day'"
                    ),
                }

        return await run_in_threadpool(q)

    @router.get("/projects/{pid}/entities")
    async def entities(pid: str, _: str = Depends(require_admin)) -> JsonObject:
        cfg = project(pid).config
        return {
            "entities": [
                {
                    "name": e.name,
                    "conflict": e.conflict,
                    "onDeleteUpdate": e.on_delete_update,
                    "readOnlyFields": list(e.read_only_fields),
                    "fieldGroups": [list(g) for g in e.field_groups],
                    "hasSchema": e.json_schema is not None,
                }
                for e in cfg.entities.values()
            ],
            "minClientSchemaVersion": cfg.min_client_schema_version,
            "currentSchemaVersion": cfg.current_schema_version,
        }

    @router.get("/projects/{pid}/devices")
    async def devices(
        pid: str, limit: int = Query(200, ge=1, le=1000), _: str = Depends(require_admin)
    ) -> JsonObject:
        project(pid)
        rows = await run_in_threadpool(
            _rows,
            engine,
            pid,
            "SELECT device_id, principal, client, schema_version, status, resync_requested_at, telemetry, "
            "first_seen_at, last_seen_at, last_push_at, last_pull_at FROM sync_devices WHERE project_id = :p "
            "ORDER BY last_seen_at DESC LIMIT :n",
            {"n": limit},
        )
        return {"devices": rows}

    async def _device_action(pid: str, device_id: str, actor: str, action: str, sql: str) -> JsonObject:
        project(pid)

        def run() -> int:
            with project_tx(engine, pid) as conn:
                return conn.execute(text(sql), {"p": pid, "d": device_id}).rowcount

        if await run_in_threadpool(run) == 0:
            raise ProtocolError(404, "UNKNOWN_DEVICE", "Unknown device")
        await run_in_threadpool(audit, engine, pid, "admin", actor, action, device_id)
        return {"ok": True}

    @router.post("/projects/{pid}/devices/{device_id}/revoke")
    async def revoke(pid: str, device_id: str, actor: str = Depends(require_admin)) -> JsonObject:
        return await _device_action(
            pid,
            device_id,
            actor,
            "device.revoke",
            "UPDATE sync_devices SET status = 'revoked' WHERE project_id = :p AND device_id = :d",
        )

    @router.post("/projects/{pid}/devices/{device_id}/reactivate")
    async def reactivate(pid: str, device_id: str, actor: str = Depends(require_admin)) -> JsonObject:
        return await _device_action(
            pid,
            device_id,
            actor,
            "device.reactivate",
            "UPDATE sync_devices SET status = 'active' WHERE project_id = :p AND device_id = :d",
        )

    @router.post("/projects/{pid}/devices/{device_id}/resync")
    async def resync(pid: str, device_id: str, actor: str = Depends(require_admin)) -> JsonObject:
        return await _device_action(
            pid,
            device_id,
            actor,
            "device.resync",
            "UPDATE sync_devices SET resync_requested_at = now(), resync_done_scopes = '[]' "
            "WHERE project_id = :p AND device_id = :d",
        )

    @router.get("/projects/{pid}/operations")
    async def operations(
        pid: str,
        status: str = Query("problems", pattern="^(problems|all|applied|merged|conflict|rejected)$"),
        device: str | None = None,
        limit: int = Query(100, ge=1, le=1000),
        _: str = Depends(require_admin),
    ) -> JsonObject:
        rt = project(pid)
        rows = await run_in_threadpool(
            _rows,
            engine,
            pid,
            "SELECT op_id, device_id, principal, scope_id, entity, record_id, kind, base_version, status, "
            "result -> 'error' AS error, payload, resulting_version, seq, received_at FROM sync_operations "
            "WHERE project_id = :p AND (:st = 'all' OR (:st = 'problems' AND status IN ('conflict','rejected')) "
            "OR status = :st) AND (CAST(:d AS text) IS NULL OR device_id = :d) "
            "ORDER BY received_at DESC LIMIT :n",
            {"st": status, "d": device, "n": limit},
        )
        return {"operations": hide(rt, rows, ("payload",))}

    @router.get("/projects/{pid}/conflicts")
    async def conflicts(
        pid: str,
        status: str = Query("open", pattern="^(open|resolved|auto_resolved|all)$"),
        limit: int = Query(100, ge=1, le=1000),
        _: str = Depends(require_admin),
    ) -> JsonObject:
        rt = project(pid)
        rows = await run_in_threadpool(
            _rows,
            engine,
            pid,
            "SELECT id, scope_id, entity, record_id, op_id, device_id, kind, fields, base_version, server_version, "
            "incoming, server_values, policy, status, resolved_by, created_at, resolved_at FROM sync_conflicts "
            "WHERE project_id = :p AND (:st = 'all' OR status = :st) ORDER BY created_at DESC LIMIT :n",
            {"st": status, "n": limit},
        )
        return {"conflicts": hide(rt, rows, ("incoming", "server_values"))}

    @router.post("/projects/{pid}/conflicts/{conflict_id}/dismiss")
    async def dismiss(pid: str, conflict_id: str, actor: str = Depends(require_admin)) -> JsonObject:
        """Marks an open conflict resolved on the server. The device keeps its own copy of the conflict until
        the app resolves it there (the server cannot change data on a device)."""
        project(pid)

        def run() -> int:
            with project_tx(engine, pid) as conn:
                return conn.execute(
                    text(
                        "UPDATE sync_conflicts SET status = 'resolved', resolved_by = :a, resolved_at = now() "
                        "WHERE project_id = :p AND id = :c AND status = 'open'"
                    ),
                    {"p": pid, "c": conflict_id, "a": actor},
                ).rowcount

        if await run_in_threadpool(run) == 0:
            raise ProtocolError(404, "UNKNOWN_CONFLICT", "No open conflict with this id")
        await run_in_threadpool(audit, engine, pid, "admin", actor, "conflict.dismiss", conflict_id)
        return {"ok": True}

    @router.get("/projects/{pid}/activity")
    async def activity(
        pid: str, limit: int = Query(200, ge=1, le=2000), _: str = Depends(require_admin)
    ) -> JsonObject:
        project(pid)
        rows = await run_in_threadpool(
            _rows,
            engine,
            pid,
            "SELECT id, device_id, principal, kind, scope_id, op_count, change_count, outcome, duration_ms, "
            "request_id, at FROM sync_requests WHERE project_id = :p ORDER BY at DESC LIMIT :n",
            {"n": limit},
        )
        return {"requests": rows}

    @router.get("/projects/{pid}/audit")
    async def audit_log(
        pid: str, limit: int = Query(200, ge=1, le=2000), _: str = Depends(require_admin)
    ) -> JsonObject:
        project(pid)
        rows = await run_in_threadpool(
            _rows,
            engine,
            pid,
            "SELECT id, actor_type, actor, action, target, details, at FROM audit_log WHERE project_id = :p "
            "ORDER BY at DESC LIMIT :n",
            {"n": limit},
        )
        return {"entries": rows}

    @router.post("/projects/{pid}/maintenance/gc")
    async def gc(
        pid: str,
        body: JsonObject = Body(default={}),  # noqa: B008
        actor: str = Depends(require_admin),
    ) -> JsonObject:
        project(pid)
        tomb = body.get("tombstoneRetentionDays")
        reqs = body.get("requestRetentionDays")
        for v in (tomb, reqs):
            if v is not None and (not isinstance(v, (int, float)) or v < 0):
                raise ProtocolError(400, "MALFORMED_REQUEST", "retention days must be non-negative numbers")
        result = await run_in_threadpool(
            collect,
            engine,
            pid,
            timedelta(days=tomb) if tomb is not None else None,
            timedelta(days=reqs) if reqs is not None else None,
        )
        details = {
            "tombstonesRemoved": result.tombstones_removed,
            "scopesAffected": result.scopes_affected,
            "requestsRemoved": result.requests_removed,
        }
        await run_in_threadpool(audit, engine, pid, "admin", actor, "maintenance.gc", None, details)
        return details

    @router.get("/health")
    async def health(request: Request, _: str = Depends(require_admin)) -> JsonObject:
        def q() -> JsonObject:
            with engine.connect() as conn:
                rev = conn.execute(text("SELECT version_num FROM alembic_version")).scalar_one_or_none()
            return {"database": "ok", "migration": rev}

        return {**(await run_in_threadpool(q)), "projects": len(runtimes)}

    return router
