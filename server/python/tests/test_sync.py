"""Push, pull and status behaviour of the protocol endpoints against real PostgreSQL."""

from __future__ import annotations

from typing import Any

from fastapi.testclient import TestClient

from offlinesync_server.protocol import decode_cursor

from .conftest import Sync, create, delete, op_id, update


def test_create_update_delete_and_pull(client: TestClient) -> None:
    a = Sync(client)
    [r1] = a.push(create("t1", {"title": "a", "status": "open"}))
    assert r1["status"] == "applied" and r1["version"] == 1 and r1["seq"] == "1"
    assert r1["record"] == {"data": {"title": "a", "status": "open"}, "version": 1, "deleted": False}
    [r2] = a.push(update("t1", 1, {"status": "done"}))
    assert r2["record"]["data"] == {"title": "a", "status": "done"} and r2["version"] == 2
    changes, cursor = a.pull_all("ws:1")
    assert [(c["recordId"], c["version"], c["seq"]) for c in changes] == [("t1", 2, "2")]
    assert decode_cursor(cursor) == 2
    [r3] = a.push(delete("t1", 2))
    assert r3["record"] == {"data": None, "version": 3, "deleted": True}
    changes, _ = a.pull_all("ws:1", cursor)
    assert changes == [
        {"entity": "tasks", "recordId": "t1", "version": 3, "seq": "3", "deleted": True, "data": None}
    ]
    # A first pull (no cursor) omits tombstones but its cursor covers them.
    initial, c0 = a.pull_all("ws:1")
    assert initial == [] and decode_cursor(c0) == 3


def test_pagination_returns_each_record_once_in_seq_order(client: TestClient) -> None:
    a = Sync(client)
    a.push(*[create(f"r{i:02}", {"title": f"t{i}"}) for i in range(25)])
    a.push(update("r03", 1, {"title": "changed"}))
    pages = []
    cursor = None
    while True:
        r = a.pull_raw("ws:1", cursor, limit=7).json()
        pages.append(r["changes"])
        cursor = r["cursor"]
        if not r["hasMore"]:
            break
    flat = [c for p in pages for c in p]
    assert len(pages) == 4
    assert len(flat) == 25 and len({c["recordId"] for c in flat}) == 25
    seqs = [int(c["seq"]) for c in flat]
    assert seqs == sorted(seqs)
    assert next(c for c in flat if c["recordId"] == "r03")["data"] == {"title": "changed"}


def test_idempotency_duplicate_and_key_reuse(client: TestClient) -> None:
    a = Sync(client)
    op = create("t1", {"title": "a"}, oid="fixed-op")
    [first] = a.push(op)
    [again] = a.push(op)
    assert again == {**first, "duplicate": True}
    [reused] = a.push(create("t2", {"title": "b"}, oid="fixed-op"))
    assert reused["status"] == "rejected" and reused["error"]["code"] == "IDEMPOTENCY_KEY_REUSED"
    changes, _ = a.pull_all("ws:1")
    assert [c["version"] for c in changes] == [1]
    # clientTime is not part of the idempotency hash
    [dup2] = a.push({**op, "clientTime": "2026-01-01T00:00:00Z"})
    assert dup2.get("duplicate") is True


def test_field_level_merge_and_own_writes(client: TestClient) -> None:
    a, b = Sync(client, "alice", "dev-a"), Sync(client, "bob", "dev-b")
    a.push(create("t1", {"title": "A", "status": "open"}))
    [ra] = a.push(update("t1", 1, {"title": "A2"}))
    [rb] = b.push(update("t1", 1, {"status": "done"}))
    assert rb["status"] == "applied" and rb["record"]["data"] == {"title": "A2", "status": "done"}
    # Device A's later op still carries base 1; its own earlier write is not a conflict.
    [ra2] = a.push(update("t1", 1, {"title": "A3"}))
    assert ra["status"] == ra2["status"] == "applied" and ra2["version"] == 4


def test_manual_conflict_blocks_later_ops_of_the_record(client: TestClient) -> None:
    a, b = Sync(client, "alice", "dev-a"), Sync(client, "bob", "dev-b")
    a.push(create("t1", {"title": "A"}), create("t2", {"title": "x"}))
    a.push(update("t1", 1, {"title": "from A"}))
    res = b.push(
        update("t1", 1, {"title": "from B"}),
        update("t1", 1, {"status": "done"}),
        update("t2", 1, {"title": "y"}),
    )
    assert [r["status"] for r in res] == ["conflict", "deferred", "applied"]
    c = res[0]["conflict"]
    assert c["kind"] == "update_update" and c["fields"] == ["title"]
    assert c["server"] == {"data": {"title": "from A"}, "version": 2, "deleted": False}
    assert res[1]["error"]["code"] == "BLOCKED_BY_PRIOR_OPERATION" and res[1]["error"]["retryable"] is True


def test_field_groups_conflict_as_a_unit(client: TestClient) -> None:
    a, b = Sync(client, "alice", "dev-a"), Sync(client, "bob", "dev-b")
    a.push(create("t1", {"title": "x", "start": 1, "end": 5}))
    a.push(update("t1", 1, {"end": 3}))
    [r] = b.push(update("t1", 1, {"start": 4}))
    assert r["status"] == "conflict" and r["conflict"]["fields"] == ["start"]


def test_last_write_wins_records_the_loser(client: TestClient, engine: Any) -> None:
    a, b = Sync(client, "alice", "dev-a"), Sync(client, "bob", "dev-b")
    a.push(create("n1", {"text": "v1"}, entity="notes"))
    a.push(update("n1", 1, {"text": "A"}, entity="notes"))
    [r] = b.push(update("n1", 1, {"text": "B"}, entity="notes"))
    assert r["status"] == "merged" and r["record"]["data"] == {"text": "B"} and r["autoResolvedConflictId"]
    conflicts = admin_get(client, "/projects/test/conflicts?status=auto_resolved")["conflicts"]
    assert conflicts[0]["server_values"] == {"text": "A"} and conflicts[0]["incoming"] == {"text": "B"}


def test_server_wins_and_delete_wins(client: TestClient) -> None:
    a, b = Sync(client, "alice", "dev-a"), Sync(client, "bob", "dev-b")
    a.push(create("i1", {"name": "x", "qty": 1}, entity="items"))
    a.push(update("i1", 1, {"name": "A"}, entity="items"))
    [r] = b.push(update("i1", 1, {"name": "B", "qty": 2}, entity="items"))
    assert r["status"] == "merged" and r["record"]["data"] == {"name": "A", "qty": 2}
    [only_overlap] = b.push(update("i1", 1, {"name": "C"}, entity="items"))
    assert only_overlap["status"] == "merged" and only_overlap["seq"] is None
    a.push(delete("i1", 3, entity="items"))
    [late] = b.push(update("i1", 3, {"qty": 9}, entity="items"))
    assert late["status"] == "merged" and late["record"]["deleted"] is True


def test_delete_update_conflict_then_resurrection(client: TestClient) -> None:
    a, b = Sync(client, "alice", "dev-a"), Sync(client, "bob", "dev-b")
    a.push(create("t1", {"title": "A", "status": "open"}))
    a.push(delete("t1", 1))
    [r] = b.push(update("t1", 1, {"status": "done"}))
    assert r["status"] == "conflict" and r["conflict"]["kind"] == "delete_update"
    assert r["conflict"]["server"] == {"data": None, "version": 2, "deleted": True}
    # B resolves "keep local": full record, based on the tombstone version → resurrection.
    [res] = b.push(update("t1", 2, {"title": "A", "status": "done"}))
    assert res["status"] == "applied" and res["record"] == {
        "data": {"title": "A", "status": "done"},
        "version": 3,
        "deleted": False,
    }


def test_update_wins_policy_resurrects(client: TestClient) -> None:
    a, b = Sync(client, "alice", "dev-a"), Sync(client, "bob", "dev-b")
    a.push(create("d1", {"body": "x", "tag": 1}, entity="docs"))
    a.push(delete("d1", 1, entity="docs"))
    [r] = b.push(update("d1", 1, {"tag": 2}, entity="docs"))
    assert r["status"] == "merged" and r["record"]["data"] == {"body": "x", "tag": 2}


def test_update_delete_conflict(client: TestClient) -> None:
    a, b = Sync(client, "alice", "dev-a"), Sync(client, "bob", "dev-b")
    a.push(create("t1", {"title": "A"}))
    a.push(update("t1", 1, {"title": "edited"}))
    [r] = b.push(delete("t1", 1))
    assert (
        r["status"] == "conflict"
        and r["conflict"]["kind"] == "update_delete"
        and r["conflict"]["fields"] == ["title"]
    )
    [again] = b.push(delete("t1", 2))
    assert again["status"] == "applied" and again["record"]["deleted"] is True
    [noop] = a.push(delete("t1", 1))
    assert noop["status"] == "merged" and noop["seq"] is None


def test_permanent_rejections(client: TestClient) -> None:
    a = Sync(client)
    a.push(create("t1", {"title": "a"}))
    cases = [
        (create("t1", {"title": "b"}), "ALREADY_EXISTS"),
        (update("nope", 1, {"title": "x"}), "RECORD_NOT_FOUND"),
        (create("t9", {"title": "x"}, entity="unknown"), "UNKNOWN_ENTITY"),
        (create("t2", {"title": "x", "approvedBy": "me"}), "FIELD_READ_ONLY"),
        (create("t3", {"status": "open"}), "VALIDATION_FAILED"),
        (create("t4", {"title": "x" * 3000}), "RECORD_TOO_LARGE"),
        (create("t1", {"title": "b"}, scope="public:x"), "FORBIDDEN"),
    ]
    for op, code in cases:
        [r] = a.push(op)
        assert (
            r["status"] == "rejected" and r["error"]["code"] == code and r["error"]["retryable"] is False
        ), (code, r)
    [v] = a.push(create("t5", {"status": "maybe", "title": ""}))
    assert {d["path"] for d in v["error"]["details"]["fields"]} == {"title", "status"}


def test_scope_mismatch(client: TestClient) -> None:
    b = Sync(client, "bob", "dev-b")
    b.push(create("t1", {"title": "a"}, scope="ws:1"))
    [r] = b.push(update("t1", 1, {"title": "x"}, scope="ws:2"))
    assert r["error"]["code"] == "SCOPE_MISMATCH"


def test_request_level_errors(client: TestClient) -> None:
    a = Sync(client)
    r = client.post("/sync/push", headers=a.headers(), content=b"not json")
    assert r.status_code == 400 and r.json()["error"]["code"] == "MALFORMED_REQUEST"
    r = a.push_raw([update("t1", -1, {"a": 1})])
    assert r.status_code == 400
    r = a.push_raw([create(f"x{i}", {"title": "a"}) for i in range(51)])
    assert r.status_code == 413 and r.json()["error"]["code"] == "PAYLOAD_TOO_LARGE"
    r = client.post("/sync/push", headers={**a.headers(), "OfflineSync-Protocol": "2"}, json={})
    assert r.status_code == 426 and r.json()["error"]["code"] == "PROTOCOL_UPGRADE_REQUIRED"
    r = client.post("/sync/push", headers={**a.headers(), "OfflineSync-Project": "nope"}, json={})
    assert r.status_code == 404
    r = a.pull_raw("ws:1", cursor="garbage")
    assert r.status_code == 400 and r.json()["error"]["code"] == "INVALID_CURSOR"
    r = client.post("/sync/attachments", headers=a.headers())
    assert r.status_code == 501
    r = client.get("/sync/pull", headers=a.headers())
    assert r.status_code == 400


def test_schema_upgrade_required(engine: Any, config_dir: Any, clean: None) -> None:
    from .conftest import build_client

    def bump(raw: dict[str, Any]) -> None:
        raw["projects"][0]["min_client_schema_version"] = 3

    with build_client(engine, config_dir, bump) as c:
        r = Sync(c).push_raw([create("t1", {"title": "a"})], schema_version=2)
        assert r.status_code == 426 and r.json()["error"]["code"] == "SCHEMA_UPGRADE_REQUIRED"


def test_status_endpoint(client: TestClient) -> None:
    r = client.get("/sync/status", headers=Sync(client).headers())
    body = r.json()
    assert r.status_code == 200
    assert body["protocolVersions"] == [1] and body["conflictDetection"] == "field"
    assert body["limits"]["maxPushOperations"] == 50 and body["device"] == {
        "status": "active",
        "resyncRequested": False,
    }


def test_batch_with_internal_error_in_one_op(engine: Any, config_dir: Any, clean: None) -> None:
    """An unexpected exception affects only that op: rolled back to its savepoint, returned as retryable."""
    from .conftest import build_client

    with build_client(engine, config_dir) as c:
        rt = c.app.state.runtimes["test"]
        original = rt.authorizer.authorize_write

        def flaky(principal: Any, op: Any, current: Any) -> str | None:
            if op.record_id == "boom":
                raise RuntimeError("bug in hook")
            return original(principal, op, current)

        rt.authorizer.authorize_write = flaky
        res = Sync(c).push(
            create("ok1", {"title": "a"}), create("boom", {"title": "b"}), create("ok2", {"title": "c"})
        )
        assert [r["status"] for r in res] == ["applied", "deferred", "applied"]
        assert res[1]["error"] == {"code": "INTERNAL_ERROR", "message": "Operation failed", "retryable": True}
        assert [r["seq"] for r in (res[0], res[2])] == ["1", "2"]  # no gap left by the failed op
        rt.authorizer.authorize_write = original
        [retry] = Sync(c).push({**create("boom", {"title": "b"}), "opId": res[1]["opId"]})
        assert retry["status"] == "applied"


def admin_get(client: TestClient, path: str) -> Any:
    from .conftest import ADMIN_TOKEN

    r = client.get("/admin/v1" + path, headers={"Authorization": f"Bearer {ADMIN_TOKEN}"})
    assert r.status_code == 200, r.text
    return r.json()


def test_unused_helper_op_id() -> None:
    assert op_id() != op_id()
