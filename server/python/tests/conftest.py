"""Test fixtures: a throwaway PostgreSQL database owned by a NON-superuser role, so row-level security is
enforced exactly as in production. Requires a PostgreSQL server; set OFFLINESYNC_TEST_ADMIN_URL to a
superuser URL (default postgresql://postgres@127.0.0.1:5432/postgres)."""

from __future__ import annotations

import copy
import json
import os
import uuid
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, make_url, text

from offlinesync_server.app import create_app
from offlinesync_server.cli import migrate
from offlinesync_server.config import Settings, parse_config
from offlinesync_server.db import make_engine

ADMIN_URL = os.environ.get("OFFLINESYNC_TEST_ADMIN_URL", "postgresql://postgres@127.0.0.1:5432/postgres")
APP_ROLE = "offlinesync_test_app"
APP_PASSWORD = "test-only-password"
ADMIN_TOKEN = "test-admin-token-0123456789abcdef0123456789"

TASK_SCHEMA = {
    "type": "object",
    "properties": {"title": {"type": "string", "minLength": 1}, "status": {"enum": ["open", "done"]}},
    "required": ["title"],
}

BASE_CONFIG: dict[str, Any] = {
    "projects": [
        {
            "id": "test",
            "name": "Test",
            "auth": {"type": "dev"},
            "authorization": {
                "type": "static",
                "grants": {
                    "alice": {"ws:1": "readwrite", "ws:2": "read"},
                    "bob": {"ws:1": "readwrite", "ws:2": "readwrite"},
                    "carol": {"ws:2": "readwrite"},
                    "*": {"public:*": "read"},
                },
            },
            "entities": {
                "tasks": {
                    "read_only_fields": ["approvedBy"],
                    "field_groups": [["start", "end"]],
                    "schema": "task.schema.json",
                },
                "notes": {"conflict": "lastWriteWins"},
                "items": {"conflict": "serverWins", "on_delete_update": "deleteWins"},
                "docs": {"on_delete_update": "updateWins"},
            },
            "min_client_schema_version": 1,
            "limits": {"max_push_operations": 50, "max_record_bytes": 2000, "rate_per_second": 0},
            "admin_show_record_values": True,
        },
        {
            "id": "other",
            "name": "Other tenant",
            "auth": {"type": "dev"},
            "authorization": {"type": "allow-all"},
            "entities": {"tasks": {}},
            "limits": {"rate_per_second": 0},
        },
    ]
}


def _app_url(dbname: str) -> str:
    url = make_url(ADMIN_URL).set(username=APP_ROLE, password=APP_PASSWORD, database=dbname)
    return url.render_as_string(hide_password=False)


def superuser_url(dbname: str | None = None) -> str:
    """psycopg-driver URL of the admin (superuser) connection, optionally to another database."""
    url = make_url(ADMIN_URL).set(drivername="postgresql+psycopg")
    if dbname is not None:
        url = url.set(database=dbname)
    return url.render_as_string(hide_password=False)


@pytest.fixture(scope="session")
def database_url(tmp_path_factory: pytest.TempPathFactory) -> Iterator[str]:
    admin = create_engine(superuser_url(), isolation_level="AUTOCOMMIT")
    dbname = f"offlinesync_test_{uuid.uuid4().hex[:8]}"
    with admin.connect() as conn:
        exists = conn.execute(text("SELECT 1 FROM pg_roles WHERE rolname = :r"), {"r": APP_ROLE}).first()
        if not exists:
            conn.execute(
                text(f"CREATE ROLE {APP_ROLE} LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '{APP_PASSWORD}'")
            )
        conn.execute(text(f"CREATE DATABASE {dbname} OWNER {APP_ROLE}"))
    url = _app_url(dbname)
    migrate(url)
    yield url
    with admin.connect() as conn:
        conn.execute(text(f"DROP DATABASE IF EXISTS {dbname} WITH (FORCE)"))
    admin.dispose()


@pytest.fixture(scope="session")
def engine(database_url: str) -> Iterator[Any]:
    eng = make_engine(database_url, pool_size=20)
    yield eng
    eng.dispose()


@pytest.fixture()
def clean(database_url: str) -> None:
    admin = create_engine(superuser_url(make_url(database_url).database), isolation_level="AUTOCOMMIT")
    with admin.connect() as conn:
        conn.execute(
            text(
                "TRUNCATE audit_log, sync_requests, sync_devices, sync_conflicts, sync_operations, "
                "sync_records, sync_scopes, projects CASCADE"
            )
        )
    admin.dispose()


@pytest.fixture()
def config_dir(tmp_path: Path) -> Path:
    (tmp_path / "task.schema.json").write_text(json.dumps(TASK_SCHEMA))
    return tmp_path


def build_client(engine: Any, config_dir: Path, mutate: Any = None, **settings_kw: Any) -> TestClient:
    raw = copy.deepcopy(BASE_CONFIG)
    if mutate:
        mutate(raw)
    config = parse_config(raw, config_dir, "development")
    import hashlib

    settings = Settings(
        database_url="unused",
        config_path=config_dir / "offlinesync.toml",
        environment="development",
        admin_token_sha256=hashlib.sha256(ADMIN_TOKEN.encode()).hexdigest(),
        allow_insecure_http=settings_kw.pop("allow_insecure_http", True),
        **settings_kw,
    )
    return TestClient(create_app(settings, config, engine=engine))


@pytest.fixture()
def client(engine: Any, config_dir: Path, clean: None) -> Iterator[TestClient]:
    with build_client(engine, config_dir) as c:
        yield c


class Sync:
    """Small protocol client for tests."""

    def __init__(
        self, client: TestClient, user: str = "alice", device: str = "dev-alice", project: str = "test"
    ):
        self.client = client
        self.user = user
        self.device = device
        self.project = project

    def headers(self, **extra: str) -> dict[str, str]:
        h = {
            "Authorization": f"Bearer {self.user}",
            "OfflineSync-Protocol": "1",
            "OfflineSync-Project": self.project,
            "OfflineSync-Device": self.device,
        }
        h.update(extra)
        return h

    def push_raw(self, ops: list[dict[str, Any]], schema_version: int = 1) -> Any:
        return self.client.post(
            "/sync/push",
            headers=self.headers(),
            json={"clientSchemaVersion": schema_version, "operations": ops},
        )

    def push(self, *ops: dict[str, Any]) -> list[dict[str, Any]]:
        r = self.push_raw(list(ops))
        assert r.status_code == 200, r.text
        return r.json()["results"]  # type: ignore[no-any-return]

    def pull_raw(self, scope: str, cursor: str | None = None, limit: int = 500) -> Any:
        params: dict[str, Any] = {"scope": scope, "limit": limit}
        if cursor is not None:
            params["cursor"] = cursor
        return self.client.get("/sync/pull", headers=self.headers(), params=params)

    def pull_all(
        self, scope: str, cursor: str | None = None, limit: int = 500
    ) -> tuple[list[dict[str, Any]], str]:
        changes: list[dict[str, Any]] = []
        while True:
            r = self.pull_raw(scope, cursor, limit)
            assert r.status_code == 200, r.text
            body = r.json()
            changes.extend(body["changes"])
            cursor = body["cursor"]
            if not body["hasMore"]:
                return changes, cursor


_n = 0


def op_id() -> str:
    global _n
    _n += 1
    return f"op-{uuid.uuid4().hex[:12]}-{_n}"


def create(
    rid: str, data: dict[str, Any], scope: str = "ws:1", entity: str = "tasks", oid: str | None = None
) -> dict[str, Any]:
    return {
        "opId": oid or op_id(),
        "scope": scope,
        "entity": entity,
        "recordId": rid,
        "kind": "create",
        "baseVersion": None,
        "data": data,
    }


def update(
    rid: str,
    base: int,
    changes: dict[str, Any],
    scope: str = "ws:1",
    entity: str = "tasks",
    oid: str | None = None,
) -> dict[str, Any]:
    return {
        "opId": oid or op_id(),
        "scope": scope,
        "entity": entity,
        "recordId": rid,
        "kind": "update",
        "baseVersion": base,
        "changes": changes,
    }


def delete(
    rid: str, base: int, scope: str = "ws:1", entity: str = "tasks", oid: str | None = None
) -> dict[str, Any]:
    return {
        "opId": oid or op_id(),
        "scope": scope,
        "entity": entity,
        "recordId": rid,
        "kind": "delete",
        "baseVersion": base,
    }
