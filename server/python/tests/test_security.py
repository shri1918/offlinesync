"""Tenant isolation (brief scenario 8), authentication, authorization and request guards."""

from __future__ import annotations

import datetime as dt
from pathlib import Path
from typing import Any

import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, make_url, text

from offlinesync_server.db import project_tx

from .conftest import ADMIN_TOKEN, Sync, build_client, create, superuser_url, update

# ---------------------------------------------------------------- row-level security


def test_rls_hides_other_projects_even_without_filters(client: TestClient, engine: Any) -> None:
    Sync(client, project="test").push(create("t1", {"title": "secret of test"}))
    Sync(client, project="other", device="d-other").push(create("t1", {"title": "secret of other"}))
    with engine.connect() as conn:  # no project set at all
        assert conn.execute(text("SELECT count(*) FROM sync_records")).scalar_one() == 0
    with project_tx(engine, "other") as conn:
        rows = conn.execute(
            text("SELECT project_id, data FROM sync_records")
        ).all()  # deliberately unfiltered
        assert rows == [("other", {"title": "secret of other"})]


def test_rls_blocks_writes_into_another_project(client: TestClient, engine: Any) -> None:
    Sync(client, project="test").push(create("t1", {"title": "x"}))
    with pytest.raises(Exception, match="row-level security"), project_tx(engine, "other") as conn:
        conn.execute(text("INSERT INTO sync_scopes (project_id, scope_id) VALUES ('test', 'ws:evil')"))
    with project_tx(engine, "other") as conn:
        n = conn.execute(
            text("UPDATE sync_records SET data = '{}'::jsonb WHERE project_id = 'test'")
        ).rowcount
        assert n == 0


def test_server_refuses_to_run_as_a_role_that_bypasses_rls(
    config_dir: Path, clean: None, database_url: str
) -> None:
    super_url = superuser_url(make_url(database_url).database)
    superuser_engine = create_engine(super_url)
    with pytest.raises(RuntimeError, match="BYPASSRLS"), build_client(superuser_engine, config_dir):
        pass
    superuser_engine.dispose()


def test_same_record_ids_in_two_projects_are_independent(client: TestClient) -> None:
    t, o = Sync(client, project="test"), Sync(client, project="other", device="d-other")
    t.push(create("t1", {"title": "test"}))
    [r] = o.push(create("t1", {"title": "other"}))
    assert r["status"] == "applied" and r["seq"] == "1"
    changes, _ = o.pull_all("ws:1")
    assert [c["data"] for c in changes] == [{"title": "other"}]


# ---------------------------------------------------------------- scope authorization


def test_scope_permissions_are_enforced_server_side(client: TestClient) -> None:
    alice, bob, carol, eve = (Sync(client, u, f"dev-{u}") for u in ("alice", "bob", "carol", "eve"))
    bob.push(create("t2", {"title": "ws2 data"}, scope="ws:2"))
    # alice: read-only on ws:2
    assert [c["recordId"] for c in alice.pull_all("ws:2")[0]] == ["t2"]
    [r] = alice.push(update("t2", 1, {"title": "x"}, scope="ws:2"))
    assert r["error"]["code"] == "FORBIDDEN"
    # carol: no access to ws:1
    resp = carol.pull_raw("ws:1")
    assert resp.status_code == 403 and resp.json()["error"]["code"] == "FORBIDDEN"
    # eve: only the public:* wildcard grant
    assert eve.pull_raw("public:news").status_code == 200
    assert eve.pull_raw("ws:2").status_code == 403
    entries = admin(client, "get", "/projects/test/audit")["entries"]
    assert any(e["action"] == "pull.forbidden" and e["actor"] == "carol" for e in entries)


def test_device_is_bound_to_its_first_user(client: TestClient) -> None:
    Sync(client, "alice", "shared-device").push(create("t1", {"title": "x"}))
    r = Sync(client, "bob", "shared-device").pull_raw("ws:1")
    assert r.status_code == 403 and r.json()["error"]["code"] == "DEVICE_OWNED_BY_OTHER_PRINCIPAL"
    entries = admin(client, "get", "/projects/test/audit")["entries"]
    assert any(e["action"] == "device.binding_violation" for e in entries)


def test_missing_or_invalid_device_and_auth(client: TestClient) -> None:
    s = Sync(client)
    h = s.headers()
    del h["Authorization"]
    r = client.get("/sync/pull", headers=h, params={"scope": "ws:1"})
    assert r.status_code == 401 and r.json()["error"]["code"] == "UNAUTHENTICATED"
    r = client.get(
        "/sync/pull", headers={**s.headers(), "OfflineSync-Device": "bad id!"}, params={"scope": "ws:1"}
    )
    assert r.status_code == 400


# ---------------------------------------------------------------- transport guards


def test_https_is_required_unless_configured(engine: Any, config_dir: Path, clean: None) -> None:
    with build_client(engine, config_dir, allow_insecure_http=False) as c:
        r = c.get("/sync/status", headers=Sync(c).headers())
        assert r.status_code == 400 and r.json()["error"]["code"] == "HTTPS_REQUIRED"
    with build_client(engine, config_dir, allow_insecure_http=False, trust_proxy_headers=True) as c:
        r = c.get("/sync/status", headers={**Sync(c).headers(), "X-Forwarded-Proto": "https"})
        assert r.status_code == 200
    with build_client(engine, config_dir, allow_insecure_http=False) as c:
        # Proxy headers are ignored unless trusted.
        r = c.get("/sync/status", headers={**Sync(c).headers(), "X-Forwarded-Proto": "https"})
        assert r.status_code == 400


def test_body_limit_and_rate_limit(engine: Any, config_dir: Path, clean: None) -> None:
    def limits(raw: dict[str, Any]) -> None:
        raw["projects"][0]["limits"].update({"max_body_bytes": 500, "rate_per_second": 1, "rate_burst": 3})

    with build_client(engine, config_dir, limits) as c:
        s = Sync(c)
        r = s.push_raw([create("t1", {"title": "x" * 600})])
        assert r.status_code == 413
        codes = [c.get("/sync/status", headers=s.headers()).status_code for _ in range(5)]
        assert 429 in codes
        limited = next(
            resp
            for resp in (c.get("/sync/status", headers=s.headers()) for _ in range(3))
            if resp.status_code == 429
        )
        assert int(limited.headers["Retry-After"]) >= 1 and limited.json()["error"]["retryable"] is True


# ---------------------------------------------------------------- JWT


@pytest.fixture(scope="module")
def rsa_keys() -> tuple[Any, str]:
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    pem = (
        key.public_key()
        .public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo)
        .decode()
    )
    return key, pem


def jwt_client(engine: Any, config_dir: Path, pem: str) -> TestClient:
    def use_jwt(raw: dict[str, Any]) -> None:
        p = raw["projects"][0]
        p["auth"] = {
            "type": "jwt",
            "public_key": pem,
            "issuer": "https://idp.test",
            "audience": "offlinesync",
        }
        p["authorization"] = {"type": "claims", "claim": "scopes"}

    return build_client(engine, config_dir, use_jwt)


def token(key: Any, **claims: Any) -> str:
    now = dt.datetime.now(dt.UTC)
    body = {
        "sub": "alice",
        "iss": "https://idp.test",
        "aud": "offlinesync",
        "exp": now + dt.timedelta(minutes=5),
        "scopes": ["ws:1"],
        **claims,
    }
    return jwt.encode(body, key, algorithm="RS256")


def test_jwt_authentication_and_claims_authorization(
    engine: Any, config_dir: Path, clean: None, rsa_keys: Any
) -> None:
    key, pem = rsa_keys
    with jwt_client(engine, config_dir, pem) as c:
        s = Sync(c)

        def call(tok: str, scope: str = "ws:1") -> Any:
            return c.get(
                "/sync/pull",
                headers={**s.headers(), "Authorization": f"Bearer {tok}"},
                params={"scope": scope},
            )

        assert call(token(key)).status_code == 200
        assert call(token(key), "ws:2").status_code == 403
        assert call(token(key, scopes={"ws:2": "read"}), "ws:2").status_code == 200
        expired = call(token(key, exp=dt.datetime.now(dt.UTC) - dt.timedelta(minutes=5)))
        assert expired.status_code == 401 and expired.json()["error"]["code"] == "TOKEN_EXPIRED"
        assert call(token(key, aud="someone-else")).status_code == 401
        assert call(token(key, iss="https://evil.test")).status_code == 401
        unsigned = jwt.encode(
            {
                "sub": "alice",
                "aud": "offlinesync",
                "iss": "https://idp.test",
                "exp": dt.datetime.now(dt.UTC) + dt.timedelta(minutes=5),
            },
            key=None,
            algorithm="none",
        )
        assert call(unsigned).status_code == 401
        # Key-confusion attack: HS256 signed with the PUBLIC key must be rejected.
        assert call(confused_token(pem)).status_code == 401
        other_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        assert call(token(other_key)).status_code == 401


def confused_token(public_pem: str) -> str:
    """Key-confusion attack: an HS256 token whose HMAC secret is the server's PUBLIC key (built by hand,
    since PyJWT itself refuses to create it)."""
    import base64
    import hashlib
    import hmac
    import json

    def b64(b: bytes) -> str:
        return base64.urlsafe_b64encode(b).rstrip(b"=").decode()

    exp = int((dt.datetime.now(dt.UTC) + dt.timedelta(minutes=5)).timestamp())
    head = b64(json.dumps({"alg": "HS256", "typ": "JWT"}).encode())
    body = b64(
        json.dumps(
            {"sub": "alice", "aud": "offlinesync", "iss": "https://idp.test", "exp": exp, "scopes": ["ws:1"]}
        ).encode()
    )
    sig = hmac.new(public_pem.encode(), f"{head}.{body}".encode(), hashlib.sha256).digest()
    return f"{head}.{body}.{b64(sig)}"


def test_jwt_config_rejects_unsafe_options() -> None:
    from offlinesync_server.auth import JwtAuthenticator

    with pytest.raises(ValueError, match="none"):
        JwtAuthenticator({"secret": "x" * 40, "audience": "a", "algorithms": ["none"]})
    with pytest.raises(ValueError, match="public key"):
        JwtAuthenticator({"public_key": "pem", "audience": "a", "algorithms": ["HS256"]})
    with pytest.raises(ValueError, match="32"):
        JwtAuthenticator({"secret": "short", "audience": "a"})
    with pytest.raises(ValueError, match="audience"):
        JwtAuthenticator({"secret": "x" * 40})
    with pytest.raises(ValueError, match="https"):
        JwtAuthenticator({"jwks_url": "http://idp/jwks", "audience": "a"})


def test_jwt_secret_from_environment() -> None:
    import jwt as pyjwt

    from offlinesync_server.auth import JwtAuthenticator, RequestInfo

    secret = "s" * 40
    auth = JwtAuthenticator(
        {"secret_env": "APP_SYNC_SECRET", "audience": "a"}, env={"APP_SYNC_SECRET": secret}
    )
    token = pyjwt.encode({"sub": "u1", "aud": "a", "exp": 4102444800}, secret, algorithm="HS256")
    principal = auth.authenticate(RequestInfo(headers={"authorization": f"Bearer {token}"}, client_host=None))
    assert principal.subject == "u1"
    with pytest.raises(ValueError, match="APP_SYNC_SECRET"):
        JwtAuthenticator({"secret_env": "APP_SYNC_SECRET", "audience": "a"}, env={})
    with pytest.raises(ValueError, match="32"):
        JwtAuthenticator({"secret_env": "S", "audience": "a"}, env={"S": "short"})


def test_trusted_header_only_from_trusted_proxies(engine: Any, config_dir: Path, clean: None) -> None:
    def proxy(raw: dict[str, Any]) -> None:
        raw["projects"][0]["auth"] = {"type": "trusted-header", "trusted_proxies": ["10.0.0.0/8"]}

    with build_client(engine, config_dir, proxy) as c:
        h = {**Sync(c).headers(), "X-Forwarded-User": "alice"}
        assert c.get("/sync/status", headers=h).status_code == 401  # TestClient is not 10.x


def test_dev_auth_is_refused_in_production(config_dir: Path) -> None:
    from offlinesync_server.config import ConfigError, parse_config

    from .conftest import BASE_CONFIG

    with pytest.raises(ConfigError, match="development"):
        parse_config(BASE_CONFIG, config_dir, "production")


# ---------------------------------------------------------------- admin API


AUTH = {"Authorization": f"Bearer {ADMIN_TOKEN}"}


def test_admin_config_never_contains_secrets(engine: Any, config_dir: Path, clean: None) -> None:
    secret = "s" * 48

    def jwt_project(raw: dict[str, Any]) -> None:
        raw["projects"][0]["auth"] = {"type": "jwt", "secret": secret, "audience": "aud", "issuer": "iss"}

    with build_client(engine, config_dir, jwt_project) as c:
        r = c.get("/admin/v1/projects/test/config", headers=AUTH)
        assert r.status_code == 200
        body = r.json()
        assert body["auth"] == {"type": "jwt", "audience": "aud", "issuer": "iss"}
        assert secret not in r.text
        assert body["limits"]["maxPushOperations"] > 0 and isinstance(body["corsOrigins"], list)


def admin(client: TestClient, method: str, path: str, **kw: Any) -> Any:
    r = client.request(method, "/admin/v1" + path, headers={"Authorization": f"Bearer {ADMIN_TOKEN}"}, **kw)
    assert r.status_code == 200, r.text
    return r.json()


def test_admin_requires_the_admin_token(client: TestClient) -> None:
    assert client.get("/admin/v1/projects").status_code == 401
    assert client.get("/admin/v1/projects", headers={"Authorization": "Bearer wrong"}).status_code == 401
    assert client.get("/admin/v1/projects", headers={"Authorization": "Bearer alice"}).status_code == 401
    assert admin(client, "get", "/projects")["projects"][0]["id"] == "test"


def test_admin_api_disabled_without_token(engine: Any, config_dir: Path, clean: None) -> None:
    from offlinesync_server.app import create_app
    from offlinesync_server.config import Settings, parse_config

    from .conftest import BASE_CONFIG

    settings = Settings(
        database_url="x", config_path=config_dir, environment="development", allow_insecure_http=True
    )
    with TestClient(
        create_app(settings, parse_config(BASE_CONFIG, config_dir, "development"), engine=engine)
    ) as c:
        assert (
            c.get("/admin/v1/projects", headers={"Authorization": f"Bearer {ADMIN_TOKEN}"}).status_code == 404
        )


def test_admin_overview_devices_operations_revoke_resync(client: TestClient) -> None:
    a = Sync(client, "alice", "dev-a")
    a.push(create("t1", {"title": "x"}), create("t2", {"status": "open"}))
    a.pull_all("ws:1")
    ov = admin(client, "get", "/projects/test/overview")
    assert ov["devices"] == 1 and ov["records"] == 1 and ov["rejected24h"] == 1
    assert admin(client, "get", "/projects/test/devices")["devices"][0]["device_id"] == "dev-a"
    ops = admin(client, "get", "/projects/test/operations")["operations"]
    assert [o["status"] for o in ops] == ["rejected"] and ops[0]["error"]["code"] == "VALIDATION_FAILED"
    acts = admin(client, "get", "/projects/test/activity")["requests"]
    assert {r["kind"] for r in acts} == {"push", "pull"}
    assert {e["name"] for e in admin(client, "get", "/projects/test/entities")["entities"]} >= {
        "tasks",
        "notes",
    }

    ents = {e["name"]: e for e in admin(client, "get", "/projects/test/entities")["entities"]}
    assert ents["tasks"]["records"] == 1 and ents["tasks"]["storage"] == {"type": "records"}
    hours = admin(client, "get", "/projects/test/stats?hours=3")["hours"]
    assert len(hours) == 3 and hours[0]["hour"] < hours[-1]["hour"]
    assert hours[-1]["requests_ok"] == 2 and hours[-1]["ops_applied"] == 1 and hours[-1]["ops_rejected"] == 1
    assert sum(h["requests_ok"] for h in hours[:-1]) == 0
    assert client.get("/admin/v1/projects/test/stats?hours=0", headers=AUTH).status_code == 422

    # resync: every scope pulled with a cursor answers 410 once
    _, cursor = a.pull_all("ws:1")
    admin(client, "post", "/projects/test/devices/dev-a/resync")
    assert a.pull_raw("ws:1", cursor).status_code == 410
    assert a.pull_raw("ws:1", cursor).status_code == 200
    assert a.pull_raw("ws:1").status_code == 200  # initial pulls are never affected

    admin(client, "post", "/projects/test/devices/dev-a/revoke")
    r = a.pull_raw("ws:1")
    assert r.status_code == 403 and r.json()["error"]["code"] == "DEVICE_REVOKED"
    admin(client, "post", "/projects/test/devices/dev-a/reactivate")
    assert a.pull_raw("ws:1").status_code == 200
    actions = [e["action"] for e in admin(client, "get", "/projects/test/audit")["entries"]]
    assert {"device.resync", "device.revoke", "device.reactivate"} <= set(actions)
    r = client.post(
        "/admin/v1/projects/test/devices/nope/revoke", headers={"Authorization": f"Bearer {ADMIN_TOKEN}"}
    )
    assert r.status_code == 404


def test_admin_conflicts_and_dismiss(client: TestClient) -> None:
    a, b = Sync(client, "alice", "dev-a"), Sync(client, "bob", "dev-b")
    a.push(create("t1", {"title": "A"}))
    a.push(update("t1", 1, {"title": "A2"}))
    b.push(update("t1", 1, {"title": "B"}))
    [c] = admin(client, "get", "/projects/test/conflicts")["conflicts"]
    assert (
        c["kind"] == "update_update"
        and c["incoming"] == {"title": "B"}
        and c["server_values"] == {"title": "A2"}
    )
    admin(client, "post", f"/projects/test/conflicts/{c['id']}/dismiss")
    assert admin(client, "get", "/projects/test/conflicts")["conflicts"] == []


def test_admin_hides_record_values_by_default(engine: Any, config_dir: Path, clean: None) -> None:
    def hide(raw: dict[str, Any]) -> None:
        raw["projects"][0]["admin_show_record_values"] = False

    with build_client(engine, config_dir, hide) as c:
        Sync(c).push(create("t1", {"status": "open"}))  # rejected → visible in problems
        ops = admin(c, "get", "/projects/test/operations")["operations"]
        assert ops[0]["payload"] == "(hidden)"


def test_gc_raises_horizon_and_stale_cursors_get_410(client: TestClient) -> None:
    a = Sync(client)
    a.push(create("t1", {"title": "x"}), create("t2", {"title": "y"}))
    _, old_cursor = a.pull_all("ws:1")
    from .conftest import delete

    a.push(delete("t1", 1))
    _, fresh_cursor = a.pull_all("ws:1", old_cursor)
    res = admin(
        client,
        "post",
        "/projects/test/maintenance/gc",
        json={"tombstoneRetentionDays": 0, "requestRetentionDays": 0},
    )
    assert res["tombstonesRemoved"] == 1 and res["scopesAffected"] == 1
    r = a.pull_raw("ws:1", old_cursor)
    assert r.status_code == 410 and r.json()["error"]["code"] == "CURSOR_EXPIRED"
    assert a.pull_raw("ws:1", fresh_cursor).status_code == 200
    changes, _ = a.pull_all("ws:1")
    assert [c["recordId"] for c in changes] == ["t2"]


def test_pathologically_nested_json_is_a_permanent_400_not_a_server_error(client: TestClient) -> None:
    dev = Sync(client, "alice")
    depth = 200_000  # well under the body limit, far beyond the parser's recursion limit
    body = '{"clientSchemaVersion":1,"operations":[{"data":' + "[" * depth + "]" * depth + "}]}"
    r = client.post("/sync/push", content=body, headers={**dev.headers(), "Content-Type": "application/json"})
    assert r.status_code == 400, r.text
    assert r.json()["error"] == {
        "code": "MALFORMED_REQUEST",
        "message": "JSON is nested too deeply",
        "retryable": False,
    }

    import base64

    deep = base64.urlsafe_b64encode(("[" * 3000 + "]" * 3000).encode()).decode().rstrip("=")
    r = client.get("/sync/pull", params={"scope": "ws:1", "cursor": deep}, headers=dev.headers())
    assert r.status_code == 400 and r.json()["error"]["code"] == "INVALID_CURSOR", r.text
    assert client.get("/healthz").status_code == 200


def test_database_errors_never_carry_record_data_into_logs(engine: Any) -> None:
    from sqlalchemy.exc import DBAPIError

    from offlinesync_server.db import make_engine

    eng = make_engine(engine.url.render_as_string(hide_password=False))
    secret = "credit-card-4111111111111111"
    try:
        with eng.connect() as conn:
            # Division by zero: PostgreSQL's own message does not repeat the value, so anything left in
            # the exception text would come from SQLAlchemy listing the statement's parameters.
            conn.execute(text("SELECT CAST(:v AS text), 1 / 0"), {"v": secret})
    except DBAPIError as exc:
        assert secret not in str(exc)
    else:
        raise AssertionError("expected a database error")
    finally:
        eng.dispose()
