"""Gap-free change feed under concurrent writers (invariant I7, ADR-0005), and input fuzzing."""

from __future__ import annotations

import contextlib
import json
import random
import threading
import time
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient
from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st
from sqlalchemy import text

from offlinesync_server.app import build_runtimes
from offlinesync_server.auth import Principal
from offlinesync_server.config import parse_config
from offlinesync_server.db import project_tx
from offlinesync_server.protocol import ProtocolError, decode_cursor, parse_push_request
from offlinesync_server.service import pull, push

from .conftest import BASE_CONFIG, Sync, create


def test_concurrent_writers_never_create_gaps_for_readers(engine: Any, config_dir: Path, clean: None) -> None:
    """8 writers push to ONE scope while a reader pulls continuously from its cursor. Writers deliberately
    stall between allocating a seq and committing. If seq order could differ from commit order, the reader
    would advance past a seq that commits later and miss that record."""
    rt = build_runtimes(parse_config(BASE_CONFIG, config_dir, "development"))["test"]
    with project_tx(engine, "test") as conn:
        conn.execute(text("INSERT INTO projects (id, name) VALUES ('test', 'Test')"))
    original = rt.authorizer.authorize_write

    def slow(principal: Any, op: Any, current: Any) -> str | None:
        time.sleep(random.uniform(0, 0.004))  # runs while this batch already holds allocated seqs
        return original(principal, op, current)

    rt.authorizer.authorize_write = slow  # type: ignore[method-assign]
    writers, batches, per_batch = 8, 15, 2
    expected = {f"w{w}-{b}-{i}" for w in range(writers) for b in range(batches) for i in range(per_batch)}
    seen: dict[str, int] = {}
    cursor_seqs: list[int] = []
    done = threading.Event()
    errors: list[BaseException] = []

    def writer(w: int) -> None:
        try:
            p = Principal("bob")
            for b in range(batches):
                ops = [create(f"w{w}-{b}-{i}", {"title": f"{w}/{b}/{i}"}) for i in range(per_batch)]
                body = json.dumps({"clientSchemaVersion": 1, "operations": ops}).encode()
                resp, _ = push(engine, rt, p, f"dev-w{w}", body)
                assert all(r["status"] == "applied" for r in resp["results"]), resp
        except BaseException as exc:
            errors.append(exc)

    def reader() -> None:
        try:
            cursor: str | None = None
            device = {"status": "active", "resync_requested_at": None}
            while True:
                finished = done.is_set()
                page = pull(engine, rt, Principal("bob"), device, "dev-reader", "ws:1", cursor, "3")
                for c in page["changes"]:
                    seen[c["recordId"]] = int(c["seq"])
                cursor = page["cursor"]
                cursor_seqs.append(decode_cursor(cursor))
                if finished and not page["hasMore"]:
                    return
        except BaseException as exc:
            errors.append(exc)

    with project_tx(engine, "test") as conn:
        for w in ["reader", *[f"w{i}" for i in range(writers)]]:
            conn.execute(
                text(
                    "INSERT INTO sync_devices (project_id, device_id, principal) VALUES ('test', :d, 'bob')"
                ),
                {"d": f"dev-{w}"},
            )
    threads = [threading.Thread(target=writer, args=(w,)) for w in range(writers)]
    r = threading.Thread(target=reader)
    r.start()
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    done.set()
    r.join(timeout=60)
    assert not errors, errors
    assert set(seen) == expected, f"reader missed {len(expected - set(seen))} records"
    assert cursor_seqs == sorted(cursor_seqs)
    with project_tx(engine, "test") as conn:
        seqs = sorted(r[0] for r in conn.execute(text("SELECT seq FROM sync_operations WHERE changed")))
        last = conn.execute(text("SELECT last_seq FROM sync_scopes WHERE scope_id = 'ws:1'")).scalar_one()
    assert seqs == list(range(1, len(expected) + 1)), "seqs are contiguous and unique"
    assert last == len(expected)


def test_concurrent_updates_to_one_record_are_serialized(engine: Any, config_dir: Path, clean: None) -> None:
    rt = build_runtimes(parse_config(BASE_CONFIG, config_dir, "development"))["test"]
    with project_tx(engine, "test") as conn:
        conn.execute(text("INSERT INTO projects (id, name) VALUES ('test', 'Test')"))
    body = json.dumps(
        {"clientSchemaVersion": 1, "operations": [create("hot", {"title": "x", "n": 0})]}
    ).encode()
    push(engine, rt, Principal("bob"), "dev-0", body)
    results: list[dict[str, Any]] = []
    lock = threading.Lock()

    def bump(i: int) -> None:
        op = {
            "opId": f"u{i}",
            "scope": "ws:1",
            "entity": "tasks",
            "recordId": "hot",
            "kind": "update",
            "baseVersion": 1,
            "changes": {f"f{i}": i},
        }
        resp, _ = push(
            engine,
            rt,
            Principal("bob"),
            "dev-0",
            json.dumps({"clientSchemaVersion": 1, "operations": [op]}).encode(),
        )
        with lock:
            results.extend(resp["results"])

    threads = [threading.Thread(target=bump, args=(i,)) for i in range(20)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sorted(r["version"] for r in results) == list(range(2, 22))
    with project_tx(engine, "test") as conn:
        data = conn.execute(text("SELECT data FROM sync_records WHERE record_id = 'hot'")).scalar_one()
    assert all(data[f"f{i}"] == i for i in range(20))  # every independent field survived


json_values = st.recursive(
    st.none() | st.booleans() | st.integers() | st.floats(allow_nan=True) | st.text(max_size=8),
    lambda children: (
        st.lists(children, max_size=4) | st.dictionaries(st.text(max_size=6), children, max_size=4)
    ),
    max_leaves=20,
)


@settings(max_examples=300, deadline=None)
@given(json_values)
def test_push_parser_only_raises_protocol_errors(body: Any) -> None:
    with contextlib.suppress(ProtocolError):
        parse_push_request(body, 50, 32)


op_like = st.fixed_dictionaries(
    {
        "opId": st.sampled_from(["o1", "o2", "", "bad id", 5]),
        "scope": st.sampled_from(["ws:1", "ws:2", "x" * 200]),
        "entity": st.sampled_from(["tasks", "notes", "nope"]),
        "recordId": st.sampled_from(["r1", "r2"]),
        "kind": st.sampled_from(["create", "update", "delete", "upsert"]),
        "baseVersion": st.one_of(st.none(), st.integers(-2, 5)),
    },
    optional={"data": json_values, "changes": json_values},
)


@settings(max_examples=150, deadline=None, suppress_health_check=[HealthCheck.function_scoped_fixture])
@given(st.lists(op_like, min_size=0, max_size=5))
def test_push_endpoint_never_fails_with_500(client: TestClient, ops: list[dict[str, Any]]) -> None:
    s = Sync(client, "bob", "fuzz-dev")
    # allow_nan: also send the non-standard NaN/Infinity tokens, which the server must refuse (400).
    body = json.dumps({"clientSchemaVersion": 1, "operations": ops}, allow_nan=True)
    r = client.post("/sync/push", headers={**s.headers(), "Content-Type": "application/json"}, content=body)
    assert r.status_code in (200, 400, 413), r.text
    if r.status_code == 200:
        assert len(r.json()["results"]) == len(ops)
