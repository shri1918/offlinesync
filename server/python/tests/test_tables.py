"""Phase 3b: entities stored in existing application tables (ADR-0015)."""

from __future__ import annotations

import copy
import json
import threading
import uuid
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from offlinesync_server.config import parse_config
from offlinesync_server.db import project_tx
from offlinesync_server.protocol import decode_cursor
from offlinesync_server.store import TableStore

from .conftest import ADMIN_TOKEN, BASE_CONFIG, Sync, build_client, create, delete, update

W = "workspace:42"

APP_DDL = """
CREATE TABLE app_tasks (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id   integer NOT NULL,
  title          text NOT NULL,
  status         text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
  due            date,
  estimate       numeric(6,2),
  done           boolean NOT NULL DEFAULT false,
  internal_notes text,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE app_notes (
  id     text PRIMARY KEY,
  body   text,
  pinned boolean
);
"""

MAPPED_PROJECT: dict[str, Any] = {
    "id": "mapped",
    "name": "Existing tables",
    "auth": {"type": "dev"},
    "authorization": {
        "type": "static",
        "grants": {"*": {"workspace:*": "readwrite", "notes:*": "readwrite", "other:*": "readwrite"}},
    },
    "entities": {
        "tasks": {
            "table": {
                "name": "public.app_tasks",
                "id_column": "id",
                "scope_column": "workspace_id",
                "scope_prefix": "workspace:",
                "fields": {
                    "title": "title",
                    "status": "status",
                    "dueDate": "due",
                    "estimate": "estimate",
                    "done": "done",
                },
            }
        },
        "notes": {
            "conflict": "lastWriteWins",
            "table": {"name": "app_notes", "fields": {"body": "body", "pinned": "pinned"}},
        },
    },
    "limits": {"rate_per_second": 0},
}


def add_mapped(raw: dict[str, Any]) -> None:
    raw["projects"].append(copy.deepcopy(MAPPED_PROJECT))


def mapped_config(config_dir: Path) -> Any:
    raw = copy.deepcopy(BASE_CONFIG)
    add_mapped(raw)
    return parse_config(raw, config_dir, "development").projects["mapped"]


def setup_table(engine: Any, project: Any, entity: str) -> TableStore:
    with project_tx(engine, project.id) as conn:
        store = TableStore.inspect(conn, project.id, project.entities[entity])
    with project_tx(engine, project.id) as conn:
        for stmt in store.setup_sql():
            conn.execute(text(stmt))
    with project_tx(engine, project.id) as conn:
        store = TableStore.inspect(conn, project.id, project.entities[entity])
    store.backfill(engine)
    return store


def sql(engine: Any, statement: str, **params: Any) -> Any:
    """Plain SQL as the application would run it (no OfflineSync settings)."""
    with engine.begin() as conn:
        return conn.execute(text(statement), params)


@pytest.fixture()
def tables(engine: Any, config_dir: Path, clean: None) -> Iterator[Any]:
    with engine.begin() as conn:
        conn.execute(text("DROP TABLE IF EXISTS app_tasks, app_notes"))
        conn.execute(text(APP_DDL))
    with project_tx(engine, "mapped") as conn:
        conn.execute(text("INSERT INTO projects (id, name) VALUES ('mapped', 'Existing tables')"))
    # Rows that exist before OfflineSync is set up.
    sql(
        engine,
        "INSERT INTO app_tasks (id, workspace_id, title, due, estimate, internal_notes) VALUES "
        "('00000000-0000-7000-8000-000000000001', 42, 'existing', '2026-01-05', 1.5, 'secret'),"
        "('00000000-0000-7000-8000-000000000002', 7, 'other workspace', NULL, NULL, NULL)",
    )
    project = mapped_config(config_dir)
    setup_table(engine, project, "tasks")
    setup_table(engine, project, "notes")
    yield project
    with engine.begin() as conn:
        conn.execute(text("DROP TABLE IF EXISTS app_tasks, app_notes"))


@pytest.fixture()
def mc(engine: Any, config_dir: Path, tables: Any) -> Iterator[TestClient]:
    with build_client(engine, config_dir, add_mapped) as c:
        yield c


def dev(c: TestClient, user: str = "alice", device: str | None = None) -> Sync:
    return Sync(c, user, device or f"dev-{user}-{uuid.uuid4().hex[:6]}", project="mapped")


def uid() -> str:
    return str(uuid.uuid4())


def t_create(rid: str, data: dict[str, Any], scope: str = W) -> dict[str, Any]:
    return create(rid, data, scope=scope)


def test_existing_rows_are_backfilled_and_mapped(mc: TestClient) -> None:
    changes, cursor = dev(mc).pull_all(W)
    assert changes == [
        {
            "entity": "tasks",
            "recordId": "00000000-0000-7000-8000-000000000001",
            "version": 1,
            "seq": "1",
            "deleted": False,
            "data": {
                "title": "existing",
                "status": "open",
                "dueDate": "2026-01-05",
                "estimate": 1.5,
                "done": False,
            },
        }
    ]
    assert decode_cursor(cursor) == 1
    other, _ = dev(mc).pull_all("workspace:7")
    assert [c["data"]["title"] for c in other] == ["other workspace"]


def test_admin_counts_records_in_application_tables(mc: TestClient, engine: Any) -> None:
    auth = {"Authorization": f"Bearer {ADMIN_TOKEN}"}
    rid = uid()
    dev(mc).push(t_create(rid, {"title": "from device"}))
    dev(mc).push(delete(rid, 1, scope=W))
    ov = mc.get("/admin/v1/projects/mapped/overview", headers=auth).json()
    assert ov["records"] == 2 and ov["tombstones"] == 1  # two pre-existing rows; one deleted record
    ents = {
        e["name"]: e for e in mc.get("/admin/v1/projects/mapped/entities", headers=auth).json()["entities"]
    }
    assert ents["tasks"]["records"] == 2
    assert (
        ents["tasks"]["storage"]["type"] == "table"
        and ents["tasks"]["storage"]["table"] == "public.app_tasks"
    )
    assert "internal_notes" not in ents["tasks"]["storage"]["fields"].values()


def test_push_create_writes_typed_columns_and_leaves_other_columns_alone(mc: TestClient, engine: Any) -> None:
    rid = uid()
    [r] = dev(mc).push(t_create(rid, {"title": "new", "dueDate": "2026-02-01", "estimate": 2.25}))
    assert r["status"] == "applied" and r["version"] == 1
    # Canonical data as stored: defaults filled in by the table.
    assert r["record"]["data"] == {
        "title": "new",
        "status": "open",
        "dueDate": "2026-02-01",
        "estimate": 2.25,
        "done": False,
    }
    row = sql(
        engine,
        "SELECT workspace_id, due, estimate, internal_notes, created_at FROM app_tasks WHERE id = :i",
        i=rid,
    ).one()
    assert row.workspace_id == 42 and str(row.due) == "2026-02-01" and float(row.estimate) == 2.25
    assert row.internal_notes is None and row.created_at is not None


def test_application_writes_are_synced_with_field_level_conflicts(mc: TestClient, engine: Any) -> None:
    a = dev(mc)
    rid = uid()
    a.push(t_create(rid, {"title": "t", "status": "open"}))
    _, cursor = a.pull_all(W)
    # The application changes the status directly in its own database.
    sql(engine, "UPDATE app_tasks SET status = 'done' WHERE id = :i", i=rid)
    changes, cursor = a.pull_all(W, cursor)
    assert [(c["recordId"], c["version"], c["data"]["status"]) for c in changes] == [(rid, 2, "done")]
    # A device that only saw version 1: a different field merges, the same field conflicts.
    [merged] = a.push(update(rid, 1, {"title": "renamed"}, scope=W))
    assert merged["status"] == "applied" and merged["record"]["data"]["status"] == "done"
    [conflict] = dev(mc, "bob").push(update(rid, 1, {"status": "open"}, scope=W))
    assert conflict["status"] == "conflict" and conflict["conflict"]["fields"] == ["status"]


def test_changes_to_columns_that_are_not_synced_are_not_feed_changes(mc: TestClient, engine: Any) -> None:
    a = dev(mc)
    _, cursor = a.pull_all(W)
    sql(
        engine,
        "UPDATE app_tasks SET internal_notes = 'changed' WHERE id = '00000000-0000-7000-8000-000000000001'",
    )
    changes, _ = a.pull_all(W, cursor)
    assert changes == []


def test_application_insert_and_delete_reach_devices(mc: TestClient, engine: Any) -> None:
    a = dev(mc)
    _, cursor = a.pull_all(W)
    rid = uid()
    sql(engine, "INSERT INTO app_tasks (id, workspace_id, title) VALUES (:i, 42, 'from app')", i=rid)
    changes, cursor = a.pull_all(W, cursor)
    assert [(c["recordId"], c["version"], c["data"]["title"]) for c in changes] == [(rid, 1, "from app")]
    sql(engine, "DELETE FROM app_tasks WHERE id = :i", i=rid)
    changes, cursor = a.pull_all(W, cursor)
    assert changes == [
        {
            "entity": "tasks",
            "recordId": rid,
            "version": 2,
            "seq": changes[0]["seq"],
            "deleted": True,
            "data": None,
        }
    ]
    # A device that edited it meanwhile gets a delete/update conflict, and can bring it back.
    [c] = a.push(update(rid, 1, {"title": "edited"}, scope=W))
    assert c["status"] == "conflict" and c["conflict"]["kind"] == "delete_update"
    [back] = a.push(update(rid, 2, {"title": "restored", "status": "open", "done": False}, scope=W))
    assert back["status"] == "applied" and back["version"] == 3
    assert sql(engine, "SELECT title FROM app_tasks WHERE id = :i", i=rid).scalar_one() == "restored"


def test_push_delete_removes_the_row_and_versions_continue_after_reinsert(
    mc: TestClient, engine: Any
) -> None:
    a = dev(mc)
    rid = uid()
    a.push(t_create(rid, {"title": "x"}))
    _, cursor = a.pull_all(W)
    [d] = a.push(delete(rid, 1, scope=W))
    assert d["status"] == "applied" and d["record"]["deleted"] is True
    assert sql(engine, "SELECT count(*) FROM app_tasks WHERE id = :i", i=rid).scalar_one() == 0
    changes, cursor = a.pull_all(W, cursor)
    assert [(c["recordId"], c["deleted"], c["version"]) for c in changes] == [(rid, True, 2)]
    # The application re-creates the same id: devices that hold the tombstone (v2) must accept it.
    sql(engine, "INSERT INTO app_tasks (id, workspace_id, title) VALUES (:i, 42, 'again')", i=rid)
    changes, _ = a.pull_all(W, cursor)
    assert [(c["recordId"], c["deleted"], c["version"]) for c in changes] == [(rid, False, 3)]


@pytest.mark.parametrize(
    ("op", "reason"),
    [
        (t_create(uid(), {"title": "x", "dueDate": "not a date"}), "date"),
        (t_create(uid(), {"status": "open"}), "null value"),
        (t_create(uid(), {"title": "x", "status": "maybe"}), "check constraint"),
        (t_create(uid(), {"title": "x", "color": "red"}), "fields not stored"),
        (t_create("not-a-uuid", {"title": "x"}), "UUID"),
        (t_create(uid(), {"title": "x"}, scope="other:1"), "does not start with"),
        (t_create(uid(), {"title": "x"}, scope="workspace:abc"), "integer"),
    ],
)
def test_data_the_table_cannot_hold_is_rejected_permanently(
    mc: TestClient, op: dict[str, Any], reason: str
) -> None:
    a = dev(mc)
    r, ok = a.push({**op, "opId": f"op-{uuid.uuid4().hex}"}, t_create(uid(), {"title": "fine"}))
    assert r["status"] == "rejected" and r["error"]["code"] == "VALIDATION_FAILED", r
    assert reason in r["error"]["message"]
    assert r["error"]["retryable"] is False
    assert ok["status"] == "applied"


def test_rejected_op_does_not_affect_the_rest_of_the_batch(mc: TestClient) -> None:
    a = dev(mc)
    ok1, bad, ok2 = uid(), uid(), uid()
    res = a.push(
        t_create(ok1, {"title": "a"}),
        t_create(bad, {"title": "b", "dueDate": "nope"}),
        t_create(ok2, {"title": "c"}),
    )
    assert [r["status"] for r in res] == ["applied", "rejected", "applied"]
    changes, _ = a.pull_all(W)
    seqs = sorted(int(c["seq"]) for c in changes)
    assert seqs == list(range(1, len(seqs) + 1)), "no gap left by the rejected op"


def test_scope_of_unknown_format_pulls_nothing(mc: TestClient) -> None:
    assert dev(mc).pull_all("workspace:abc")[0] == []


def test_record_moved_between_scopes_by_the_application(mc: TestClient, engine: Any) -> None:
    a = dev(mc)
    rid = "00000000-0000-7000-8000-000000000001"
    _, c42 = a.pull_all(W)
    sql(engine, "UPDATE app_tasks SET workspace_id = 43 WHERE id = :i", i=rid)
    old, _ = a.pull_all(W, c42)
    assert [(c["recordId"], c["deleted"]) for c in old] == [(rid, True)]
    new, _ = a.pull_all("workspace:43")
    assert [(c["recordId"], c["deleted"], c["data"]["title"]) for c in new] == [(rid, False, "existing")]
    [r] = a.push(update(rid, 1, {"title": "x"}, scope=W))
    assert r["error"]["code"] == "SCOPE_MISMATCH"


def test_table_with_added_scope_column(mc: TestClient, engine: Any) -> None:
    a = dev(mc)
    [r] = a.push(create("n1", {"body": "hello", "pinned": True}, scope="notes:me", entity="notes"))
    assert r["status"] == "applied"
    assert sql(engine, "SELECT os_scope FROM app_notes WHERE id = 'n1'").scalar_one() == "notes:me"
    sql(engine, "INSERT INTO app_notes (id, body, os_scope) VALUES ('n2', 'from app', 'notes:me')")
    changes, _ = a.pull_all("notes:me")
    assert [(c["recordId"], c["data"]) for c in changes] == [
        ("n1", {"body": "hello", "pinned": True}),
        ("n2", {"body": "from app", "pinned": None}),
    ]
    with pytest.raises(Exception, match="has no scope"):
        sql(engine, "INSERT INTO app_notes (id, body) VALUES ('n3', 'no scope')")


def test_server_refuses_to_start_with_a_table_that_is_not_set_up(
    engine: Any, config_dir: Path, tables: Any
) -> None:
    sql(engine, "DROP TRIGGER offlinesync_track ON app_tasks")
    with (
        pytest.raises(RuntimeError, match="trigger is not installed"),
        build_client(engine, config_dir, add_mapped),
    ):
        pass

    def changed_mapping(raw: dict[str, Any]) -> None:
        add_mapped(raw)
        del raw["projects"][-1]["entities"]["tasks"]["table"]["fields"]["done"]

    setup_table(engine, mapped_config(config_dir), "tasks")
    with (
        pytest.raises(RuntimeError, match="different mapping"),
        build_client(engine, config_dir, changed_mapping),
    ):
        pass

    def missing_column(raw: dict[str, Any]) -> None:
        add_mapped(raw)
        raw["projects"][-1]["entities"]["tasks"]["table"]["fields"]["nope"] = "no_such_column"

    with pytest.raises(ValueError, match="no_such_column"), build_client(engine, config_dir, missing_column):
        pass


def test_tombstone_collection_covers_table_records(mc: TestClient) -> None:
    from .test_security import admin

    a = dev(mc)
    rid = uid()
    a.push(t_create(rid, {"title": "x"}))
    _, old = a.pull_all(W)
    a.push(delete(rid, 1, scope=W))
    res = admin(mc, "post", "/projects/mapped/maintenance/gc", json={"tombstoneRetentionDays": 0})
    assert res["tombstonesRemoved"] == 1
    assert a.pull_raw(W, old).status_code == 410


def test_application_and_sync_writers_together_leave_no_gaps(mc: TestClient, engine: Any) -> None:
    """Application transactions (through the trigger) and device pushes write the same scope concurrently
    while a reader pulls; the reader must see every record."""
    expected: set[str] = set()
    lock = threading.Lock()
    done = threading.Event()
    seen: set[str] = set()
    errors: list[BaseException] = []

    def app_writer(n: int) -> None:
        try:
            for i in range(25):
                rid = str(uuid.uuid4())
                with engine.begin() as conn:
                    conn.execute(
                        text("INSERT INTO app_tasks (id, workspace_id, title) VALUES (:i, 42, :t)"),
                        {"i": rid, "t": f"app {n}/{i}"},
                    )
                    conn.execute(text("SELECT pg_sleep(0.002)"))
                with lock:
                    expected.add(rid)
        except BaseException as exc:
            errors.append(exc)

    def device_writer(n: int) -> None:
        try:
            s = dev(mc, "bob", f"dw-{n}")
            for i in range(10):
                ids = [uid(), uid()]
                res = s.push(*[t_create(x, {"title": f"dev {n}/{i}"}) for x in ids])
                assert all(r["status"] == "applied" for r in res)
                with lock:
                    expected.update(ids)
        except BaseException as exc:
            errors.append(exc)

    def reader() -> None:
        try:
            s = dev(mc, "rita", "reader")
            cursor = None
            while True:
                finished = done.is_set()
                r = s.pull_raw(W, cursor, limit=4).json()
                seen.update(c["recordId"] for c in r["changes"])
                cursor = r["cursor"]
                if finished and not r["hasMore"]:
                    return
        except BaseException as exc:
            errors.append(exc)

    threads = [threading.Thread(target=app_writer, args=(n,)) for n in range(4)]
    threads += [threading.Thread(target=device_writer, args=(n,)) for n in range(3)]
    rt = threading.Thread(target=reader)
    rt.start()
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    done.set()
    rt.join(timeout=120)
    assert not errors, errors
    missing = expected - seen
    assert not missing, f"reader missed {len(missing)} of {len(expected)}"
    with project_tx(engine, "mapped") as conn:
        last = conn.execute(
            text("SELECT last_seq FROM sync_scopes WHERE scope_id = :s"), {"s": W}
        ).scalar_one()
        seqs = sorted(
            r[0] for r in conn.execute(text("SELECT os_last_seq FROM app_tasks WHERE workspace_id = 42"))
        )
    assert seqs == list(range(1, last + 1)), "contiguous seqs across application and device writes"


def test_table_setup_cli(
    engine: Any, config_dir: Path, tables: Any, database_url: str, monkeypatch: Any, capsys: Any
) -> None:
    from offlinesync_server.cli import main

    raw = {"projects": [copy.deepcopy(MAPPED_PROJECT)]}
    raw["projects"][0]["entities"]["tasks"]["table"]["fields"]["notes"] = "internal_notes"
    (config_dir / "offlinesync.toml").write_text(_toml(raw))
    monkeypatch.setenv("OFFLINESYNC_DATABASE_URL", database_url)
    monkeypatch.setenv("OFFLINESYNC_CONFIG", str(config_dir / "offlinesync.toml"))
    monkeypatch.setenv("OFFLINESYNC_ENV", "development")
    assert main(["table-setup", "--project", "mapped", "--entity", "tasks", "--print"]) == 0
    printed = capsys.readouterr().out
    assert "CREATE TRIGGER offlinesync_track" in printed and "internal_notes" in printed
    assert main(["table-setup", "--project", "mapped", "--entity", "tasks", "--apply"]) == 0
    assert "is ready" in capsys.readouterr().out


def test_table_setup_on_a_database_the_server_never_started_on(
    engine: Any, config_dir: Path, database_url: str, clean: None, monkeypatch: Any, capsys: Any
) -> None:
    from offlinesync_server.cli import main

    with engine.begin() as conn:
        conn.execute(text("DROP TABLE IF EXISTS app_tasks, app_notes"))
        conn.execute(text(APP_DDL))
    sql(
        engine,
        "INSERT INTO app_tasks (id, workspace_id, title) VALUES "
        "('00000000-0000-7000-8000-0000000000a1', 42, 'before setup')",
    )
    raw = {"projects": [copy.deepcopy(MAPPED_PROJECT)]}
    del raw["projects"][0]["entities"]["notes"]
    (config_dir / "offlinesync.toml").write_text(_toml(raw))
    monkeypatch.setenv("OFFLINESYNC_DATABASE_URL", database_url)
    monkeypatch.setenv("OFFLINESYNC_CONFIG", str(config_dir / "offlinesync.toml"))
    monkeypatch.setenv("OFFLINESYNC_ENV", "development")
    try:
        assert main(["table-setup", "--project", "mapped", "--entity", "tasks", "--apply"]) == 0
        assert "1 existing row(s) backfilled" in capsys.readouterr().out
        row = sql(engine, "SELECT os_version, os_last_seq FROM app_tasks").one()
        assert row.os_version == 1 and row.os_last_seq == 1
    finally:
        with engine.begin() as conn:
            conn.execute(text("DROP TABLE IF EXISTS app_tasks, app_notes"))


def _toml(data: dict[str, Any]) -> str:
    """Tiny TOML writer for the test config (nested tables and scalars only)."""
    out: list[str] = []

    def emit(prefix: str, table: dict[str, Any]) -> None:
        scalars = {k: v for k, v in table.items() if not isinstance(v, dict)}
        if prefix:
            out.append(f"[{prefix}]")
        for k, v in scalars.items():
            out.append(f"{json.dumps(k)} = {json.dumps(v)}")
        for k, v in table.items():
            if isinstance(v, dict):
                emit(f"{prefix}.{json.dumps(k)}" if prefix else json.dumps(k), v)

    for p in data["projects"]:
        out.append("[[projects]]")
        scalars = {k: v for k, v in p.items() if not isinstance(v, dict)}
        for k, v in scalars.items():
            out.append(f"{k} = {json.dumps(v)}")
        for k, v in p.items():
            if isinstance(v, dict):
                emit(f"projects.{k}", v)
    return "\n".join(out) + "\n"
