"""FastAPI application: sync endpoints, health checks, admin API, request guards."""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass

from fastapi import FastAPI, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from jsonschema import Draft202012Validator
from sqlalchemy import Engine, text

from .admin import build_admin_router
from .auth import AuthError, Principal, RequestInfo, build_authenticator, build_authorizer
from .config import AppConfig, Settings
from .db import check_role_is_restricted, make_engine, project_tx
from .protocol import PROTOCOL_VERSION, JsonObject, ProtocolError, is_valid_id
from .service import ProjectRuntime, attach_stores, audit, bind_device, log_request, pull, push, status

log = logging.getLogger("offlinesync.app")


class RateLimiter:
    """Token bucket per key, in process memory. With several server replicas, each enforces its own
    budget; put a shared limiter in the reverse proxy if a global limit is required."""

    def __init__(self) -> None:
        self._buckets: dict[tuple[str, ...], tuple[float, float]] = {}
        self._lock = threading.Lock()

    def take(self, key: tuple[str, ...], rate: float, burst: int) -> float:
        """Returns 0 if allowed, else seconds to wait."""
        if rate <= 0:
            return 0.0
        now = time.monotonic()
        with self._lock:
            tokens, last = self._buckets.get(key, (float(burst), now))
            tokens = min(float(burst), tokens + (now - last) * rate)
            if tokens >= 1:
                self._buckets[key] = (tokens - 1, now)
                return 0.0
            self._buckets[key] = (tokens, now)
            if len(self._buckets) > 100_000:  # bound memory
                self._buckets.clear()
            return (1 - tokens) / rate


@dataclass
class Context:
    runtime: ProjectRuntime
    principal: Principal
    device_id: str
    device: JsonObject
    request_id: str | None


def _error(exc: ProtocolError) -> JSONResponse:
    return JSONResponse(exc.envelope(), status_code=exc.status, headers=exc.headers)


def build_runtimes(config: AppConfig) -> dict[str, ProjectRuntime]:
    runtimes: dict[str, ProjectRuntime] = {}
    for pid, p in config.projects.items():
        runtimes[pid] = ProjectRuntime(
            config=p,
            authenticator=build_authenticator(p.auth.type, p.auth.options),
            authorizer=build_authorizer(p.authorization.type, p.authorization.options),
            validators={
                n: Draft202012Validator(e.json_schema) for n, e in p.entities.items() if e.json_schema
            },
        )
    return runtimes


def create_app(settings: Settings, config: AppConfig, engine: Engine | None = None) -> FastAPI:
    engine = engine or make_engine(settings.database_url)
    runtimes = build_runtimes(config)
    limiter = RateLimiter()

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        def prepare() -> None:
            restricted, user = check_role_is_restricted(engine)
            if not restricted and settings.require_rls:
                raise RuntimeError(
                    f"Database role {user!r} is a superuser or has BYPASSRLS, so row-level security would not "
                    "isolate projects. Use a dedicated role, or set OFFLINESYNC_REQUIRE_RLS=false (not recommended)."
                )
            for pid, rt in runtimes.items():
                attach_stores(engine, rt)
                with project_tx(engine, pid) as conn:
                    conn.execute(
                        text(
                            "INSERT INTO projects (id, name) VALUES (:p, :n) "
                            "ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name"
                        ),
                        {"p": pid, "n": rt.config.name},
                    )

        await run_in_threadpool(prepare)
        yield

    app = FastAPI(
        title="OfflineSync server",
        version="0.0.0",
        lifespan=lifespan,
        docs_url="/docs" if settings.environment == "development" else None,
        redoc_url=None,
        openapi_url="/openapi.json" if settings.environment == "development" else None,
    )
    origins = sorted({o for rt in runtimes.values() for o in rt.config.cors_origins})
    if origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=origins,
            allow_methods=["GET", "POST"],
            allow_headers=[
                "Authorization",
                "Content-Type",
                "OfflineSync-Protocol",
                "OfflineSync-Project",
                "OfflineSync-Device",
                "OfflineSync-Client",
                "X-Request-Id",
            ],
            max_age=600,
        )

    @app.exception_handler(ProtocolError)
    async def protocol_error(_: Request, exc: ProtocolError) -> JSONResponse:
        return _error(exc)

    @app.exception_handler(Exception)
    async def unexpected(_: Request, exc: Exception) -> JSONResponse:
        log.exception("unhandled error", exc_info=exc)
        return _error(ProtocolError(500, "INTERNAL_ERROR", "Internal error", retryable=True))

    def require_https(request: Request) -> None:
        if settings.allow_insecure_http:
            return
        scheme = request.url.scheme
        if settings.trust_proxy_headers:
            scheme = request.headers.get("x-forwarded-proto", scheme).split(",")[0].strip()
        if scheme != "https":
            raise ProtocolError(400, "HTTPS_REQUIRED", "This server only accepts HTTPS requests")

    def client_host(request: Request) -> str | None:
        if settings.trust_proxy_headers and "x-forwarded-for" in request.headers:
            return request.headers["x-forwarded-for"].split(",")[0].strip()
        return request.client.host if request.client else None

    def authenticate(request: Request) -> tuple[ProjectRuntime, Principal, str]:
        require_https(request)
        if request.headers.get("offlinesync-protocol") != str(PROTOCOL_VERSION):
            raise ProtocolError(426, "PROTOCOL_UPGRADE_REQUIRED", "Unsupported protocol version")
        rt = runtimes.get(request.headers.get("offlinesync-project", ""))
        if rt is None:
            raise ProtocolError(404, "UNKNOWN_PROJECT", "Unknown project")
        device_id = request.headers.get("offlinesync-device", "")
        if not is_valid_id(device_id):
            raise ProtocolError(400, "MALFORMED_REQUEST", "Missing or invalid device id")
        info = RequestInfo(
            headers={k.lower(): v for k, v in request.headers.items()}, client_host=client_host(request)
        )
        try:
            principal = rt.authenticator.authenticate(info)
        except AuthError as exc:
            raise ProtocolError(401, exc.code, exc.message) from exc
        lim = rt.config.limits
        wait = limiter.take((rt.config.id, principal.subject, device_id), lim.rate_per_second, lim.rate_burst)
        if wait > 0:
            raise ProtocolError(
                429,
                "RATE_LIMITED",
                "Too many requests",
                retryable=True,
                headers={"Retry-After": str(int(wait) + 1)},
            )
        return rt, principal, device_id

    async def context(request: Request) -> Context:
        rt, principal, device_id = authenticate(request)
        device = await run_in_threadpool(
            bind_device, engine, rt.config.id, device_id, principal, request.headers.get("offlinesync-client")
        )
        return Context(rt, principal, device_id, device, request.headers.get("x-request-id"))

    async def read_body(request: Request, limit: int) -> bytes:
        declared = request.headers.get("content-length")
        if declared is not None and declared.isdigit() and int(declared) > limit:
            raise ProtocolError(413, "PAYLOAD_TOO_LARGE", f"Body exceeds {limit} bytes")
        body = b""
        async for chunk in request.stream():
            body += chunk
            if len(body) > limit:
                raise ProtocolError(413, "PAYLOAD_TOO_LARGE", f"Body exceeds {limit} bytes")
        return body

    @app.post("/sync/push")
    async def push_endpoint(request: Request) -> JSONResponse:
        started = time.monotonic()
        ctx = await context(request)
        pid = ctx.runtime.config.id
        n_ops: int | None = None
        outcome = "ok"
        try:
            body = await read_body(request, ctx.runtime.config.limits.max_body_bytes)
            response, n_ops = await run_in_threadpool(
                push, engine, ctx.runtime, ctx.principal, ctx.device_id, body
            )
            return JSONResponse(response)
        except ProtocolError as exc:
            outcome = exc.code
            raise
        finally:
            await run_in_threadpool(
                log_request,
                engine,
                pid,
                device_id=ctx.device_id,
                principal=ctx.principal.subject,
                kind="push",
                scope=None,
                op_count=n_ops,
                change_count=None,
                outcome=outcome,
                started=started,
                request_id=ctx.request_id,
            )

    @app.get("/sync/pull")
    async def pull_endpoint(request: Request) -> JSONResponse:
        started = time.monotonic()
        ctx = await context(request)
        pid = ctx.runtime.config.id
        q = request.query_params
        outcome = "ok"
        changes: int | None = None
        try:
            response = await run_in_threadpool(
                pull,
                engine,
                ctx.runtime,
                ctx.principal,
                ctx.device,
                ctx.device_id,
                q.get("scope"),
                q.get("cursor"),
                q.get("limit"),
            )
            changes = len(response["changes"])
            return JSONResponse(response)
        except ProtocolError as exc:
            outcome = exc.code
            if exc.code == "FORBIDDEN":
                await run_in_threadpool(
                    audit, engine, pid, "principal", ctx.principal.subject, "pull.forbidden", q.get("scope")
                )
            raise
        finally:
            await run_in_threadpool(
                log_request,
                engine,
                pid,
                device_id=ctx.device_id,
                principal=ctx.principal.subject,
                kind="pull",
                scope=q.get("scope"),
                op_count=None,
                change_count=changes,
                outcome=outcome,
                started=started,
                request_id=ctx.request_id,
            )

    @app.get("/sync/status")
    async def status_endpoint(request: Request) -> JSONResponse:
        ctx = await context(request)
        return JSONResponse(status(ctx.runtime, ctx.device))

    @app.post("/sync/attachments")
    async def attachments(request: Request) -> JSONResponse:
        await context(request)
        raise ProtocolError(501, "NOT_IMPLEMENTED", "Attachments are not implemented in protocol v1")

    @app.get("/healthz")
    async def healthz() -> JsonObject:
        return {"status": "ok"}

    @app.get("/readyz")
    async def readyz() -> JSONResponse:
        def check() -> None:
            with engine.connect() as conn:
                conn.execute(text("SELECT 1"))

        try:
            await run_in_threadpool(check)
        except Exception:
            log.exception("readiness check failed")
            return JSONResponse({"status": "unavailable"}, status_code=503)
        return JSONResponse({"status": "ok"})

    if settings.admin_token_sha256:
        app.include_router(build_admin_router(engine, runtimes, settings.admin_token_sha256))

    app.state.engine = engine
    app.state.runtimes = runtimes
    return app
