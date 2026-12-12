"""Server settings (environment) and project configuration (TOML file).

Settings that differ per deployment and may be secret come from environment variables. Project and entity
configuration (conflict policies, schemas, auth) lives in a TOML file so it is reviewable and versioned
with the application (docs/architecture/open-questions.md, Q4).
"""

from __future__ import annotations

import json
import os
import re
import tomllib
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

NAME_RE = re.compile(r"^[A-Za-z0-9_\-:.]{1,128}$")

ConflictPolicy = Literal["manual", "lastWriteWins", "serverWins"]
DeleteUpdatePolicy = Literal["manual", "deleteWins", "updateWins"]


class ConfigError(ValueError):
    """The configuration is invalid; the server refuses to start."""


@dataclass(frozen=True)
class Settings:
    database_url: str
    config_path: Path
    environment: Literal["production", "development"] = "production"
    #: SHA-256 hex digest of the admin token (see `offlinesync-server admin-token`). Admin API is off if unset.
    admin_token_sha256: str | None = None
    #: Trust X-Forwarded-Proto/For from the proxy in front of the server.
    trust_proxy_headers: bool = False
    #: Serve plain HTTP (never in production unless TLS is terminated elsewhere and proxy headers are off).
    allow_insecure_http: bool = False
    #: Refuse to run as a PostgreSQL role that bypasses row-level security.
    require_rls: bool = True

    @staticmethod
    def from_env(env: dict[str, str] | None = None) -> Settings:
        e = os.environ if env is None else env
        url = e.get("OFFLINESYNC_DATABASE_URL")
        if not url:
            raise ConfigError("OFFLINESYNC_DATABASE_URL is required")
        environment = e.get("OFFLINESYNC_ENV", "production")
        if environment not in ("production", "development"):
            raise ConfigError("OFFLINESYNC_ENV must be 'production' or 'development'")

        def flag(name: str, default: bool) -> bool:
            v = e.get(name)
            if v is None:
                return default
            if v.lower() in ("1", "true", "yes"):
                return True
            if v.lower() in ("0", "false", "no"):
                return False
            raise ConfigError(f"{name} must be true or false")

        token_hash = e.get("OFFLINESYNC_ADMIN_TOKEN_SHA256") or None
        if token_hash is not None and not re.fullmatch(r"[0-9a-f]{64}", token_hash):
            raise ConfigError("OFFLINESYNC_ADMIN_TOKEN_SHA256 must be a lowercase hex SHA-256 digest")
        return Settings(
            database_url=url,
            config_path=Path(e.get("OFFLINESYNC_CONFIG", "offlinesync.toml")),
            environment=environment,  # type: ignore[arg-type]
            admin_token_sha256=token_hash,
            trust_proxy_headers=flag("OFFLINESYNC_TRUST_PROXY_HEADERS", False),
            allow_insecure_http=flag("OFFLINESYNC_ALLOW_INSECURE_HTTP", environment == "development"),
            require_rls=flag("OFFLINESYNC_REQUIRE_RLS", True),
        )


IDENT_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,62}$")
FIELD_RE = re.compile(r"^[A-Za-z0-9_\-:.]{1,128}$")
RESERVED_COLUMNS = ("os_version", "os_last_seq", "os_field_meta", "os_scope")


@dataclass(frozen=True)
class TableMapping:
    """Sync an entity into an existing application table (Phase 3b, ADR-0015)."""

    #: "schema.table" or "table"
    table: str
    id_column: str
    #: record field -> table column; only these columns are ever read or written
    fields: dict[str, str]
    #: column holding the scope; None means the added `os_scope` column holds it
    scope_column: str | None = None
    #: scope = scope_prefix + text of scope_column (e.g. "workspace:" + workspace_id)
    scope_prefix: str = ""

    @property
    def schema_name(self) -> str:
        return self.table.split(".", 1)[0] if "." in self.table else "public"

    @property
    def table_name(self) -> str:
        return self.table.split(".", 1)[1] if "." in self.table else self.table

    @property
    def qualified(self) -> str:
        return f'"{self.schema_name}"."{self.table_name}"'

    @property
    def column_to_field(self) -> dict[str, str]:
        return {c: f for f, c in self.fields.items()}


@dataclass(frozen=True)
class EntityConfig:
    name: str
    conflict: ConflictPolicy = "manual"
    on_delete_update: DeleteUpdatePolicy = "manual"
    read_only_fields: tuple[str, ...] = ()
    field_groups: tuple[tuple[str, ...], ...] = ()
    #: JSON Schema the full record must satisfy (after merging), or None.
    json_schema: dict[str, Any] | None = None
    #: Store records in an existing table instead of the generic sync_records table.
    table: TableMapping | None = None


@dataclass(frozen=True)
class Limits:
    max_push_operations: int = 500
    max_body_bytes: int = 1_048_576
    max_record_bytes: int = 262_144
    max_pull_limit: int = 1000
    max_json_depth: int = 32
    #: Token bucket per (principal, device): sustained requests/second and burst size. 0 disables.
    rate_per_second: float = 20.0
    rate_burst: int = 60


@dataclass(frozen=True)
class AuthConfig:
    type: Literal["jwt", "trusted-header", "dev", "custom"]
    options: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class AuthorizationConfig:
    type: Literal["static", "claims", "allow-all", "custom"]
    options: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class ProjectConfig:
    id: str
    name: str
    auth: AuthConfig
    authorization: AuthorizationConfig
    entities: dict[str, EntityConfig]
    min_client_schema_version: int = 1
    current_schema_version: int = 1
    cors_origins: tuple[str, ...] = ()
    limits: Limits = field(default_factory=Limits)
    #: Show record contents (op payloads, conflict values) in the admin API / dashboard.
    admin_show_record_values: bool = False


@dataclass(frozen=True)
class AppConfig:
    projects: dict[str, ProjectConfig]


def _str_tuple(value: Any, what: str) -> tuple[str, ...]:
    if not isinstance(value, list) or not all(isinstance(v, str) for v in value):
        raise ConfigError(f"{what} must be a list of strings")
    return tuple(value)


def _table_mapping(entity: str, raw: Any) -> TableMapping:
    at = f"entities.{entity}.table"
    if not isinstance(raw, dict):
        raise ConfigError(f"{at} must be a table with name, id_column and fields")
    name = raw.get("name")
    if (
        not isinstance(name, str)
        or not all(IDENT_RE.match(p) for p in name.split("."))
        or name.count(".") > 1
    ):
        raise ConfigError(f"{at}.name must be 'table' or 'schema.table' (letters, digits, underscores)")
    id_column = raw.get("id_column", "id")
    fields = raw.get("fields")
    if not isinstance(fields, dict) or not fields:
        raise ConfigError(f"{at}.fields must map record fields to columns (only listed columns are synced)")
    scope_column = raw.get("scope_column")
    prefix = raw.get("scope_prefix", "")
    if not isinstance(prefix, str):
        raise ConfigError(f"{at}.scope_prefix must be a string")
    special = [c for c in (id_column, scope_column) if c is not None]
    for c in special:
        if not isinstance(c, str) or not IDENT_RE.match(c) or c in RESERVED_COLUMNS:
            raise ConfigError(f"{at}: invalid column name {c!r}")
    seen: set[str] = set()
    for field_name, column in fields.items():
        if field_name == "id" or field_name.startswith("_os") or not FIELD_RE.match(field_name):
            raise ConfigError(f"{at}.fields: invalid field name {field_name!r}")
        if not isinstance(column, str) or not IDENT_RE.match(column) or column in RESERVED_COLUMNS:
            raise ConfigError(f"{at}.fields.{field_name}: invalid column name {column!r}")
        if column in special:
            raise ConfigError(
                f"{at}.fields.{field_name}: the id and scope columns cannot be synced as fields"
            )
        if column in seen:
            raise ConfigError(f"{at}.fields: column {column!r} is mapped twice")
        seen.add(column)
    return TableMapping(
        table=name, id_column=id_column, fields=dict(fields), scope_column=scope_column, scope_prefix=prefix
    )


def _entity(name: str, raw: dict[str, Any], base_dir: Path) -> EntityConfig:
    if not NAME_RE.match(name):
        raise ConfigError(f"invalid entity name {name!r}")
    conflict = raw.get("conflict", "manual")
    if conflict not in ("manual", "lastWriteWins", "serverWins"):
        raise ConfigError(f"entities.{name}.conflict must be manual, lastWriteWins or serverWins")
    odu = raw.get("on_delete_update", "manual")
    if odu not in ("manual", "deleteWins", "updateWins"):
        raise ConfigError(f"entities.{name}.on_delete_update must be manual, deleteWins or updateWins")
    groups_raw = raw.get("field_groups", [])
    if not isinstance(groups_raw, list):
        raise ConfigError(f"entities.{name}.field_groups must be a list of lists")
    groups = tuple(_str_tuple(g, f"entities.{name}.field_groups[]") for g in groups_raw)
    schema: dict[str, Any] | None = None
    if "schema" in raw:
        schema_path = base_dir / str(raw["schema"])
        try:
            schema = json.loads(schema_path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            raise ConfigError(f"cannot read JSON schema for {name}: {exc}") from exc
        from jsonschema import Draft202012Validator

        Draft202012Validator.check_schema(schema)
    table = _table_mapping(name, raw.get("table")) if "table" in raw else None
    return EntityConfig(
        name=name,
        table=table,
        conflict=conflict,
        on_delete_update=odu,
        read_only_fields=_str_tuple(raw.get("read_only_fields", []), f"entities.{name}.read_only_fields"),
        field_groups=groups,
        json_schema=schema,
    )


def parse_config(data: dict[str, Any], base_dir: Path, environment: str) -> AppConfig:
    projects_raw = data.get("projects")
    if not isinstance(projects_raw, list) or not projects_raw:
        raise ConfigError("at least one [[projects]] entry is required")
    projects: dict[str, ProjectConfig] = {}
    for p in projects_raw:
        if not isinstance(p, dict):
            raise ConfigError("[[projects]] entries must be tables")
        pid = p.get("id")
        if not isinstance(pid, str) or not NAME_RE.match(pid):
            raise ConfigError("projects.id must be a valid name")
        if pid in projects:
            raise ConfigError(f"duplicate project id {pid!r}")
        auth_raw = dict(p.get("auth") or {})
        auth_type = auth_raw.pop("type", None)
        if auth_type not in ("jwt", "trusted-header", "dev", "custom"):
            raise ConfigError(f"projects.{pid}.auth.type must be jwt, trusted-header, dev or custom")
        if auth_type == "dev" and environment != "development":
            raise ConfigError("auth type 'dev' is only allowed with OFFLINESYNC_ENV=development")
        authz_raw = dict(p.get("authorization") or {})
        authz_type = authz_raw.pop("type", None)
        if authz_type not in ("static", "claims", "allow-all", "custom"):
            raise ConfigError(
                f"projects.{pid}.authorization.type must be static, claims, allow-all or custom"
            )
        if authz_type == "allow-all" and environment != "development":
            raise ConfigError(
                "authorization type 'allow-all' is only allowed with OFFLINESYNC_ENV=development"
            )
        entities_raw = p.get("entities") or {}
        if not isinstance(entities_raw, dict) or not entities_raw:
            raise ConfigError(f"projects.{pid}.entities must define at least one entity")
        entities = {n: _entity(n, dict(e), base_dir) for n, e in entities_raw.items()}
        limits_raw = p.get("limits") or {}
        try:
            limits = Limits(**limits_raw)
        except TypeError as exc:
            raise ConfigError(f"projects.{pid}.limits: {exc}") from exc
        tables = [e.table.qualified for e in entities.values() if e.table]
        if len(tables) != len(set(tables)):
            raise ConfigError(f"projects.{pid}: a table can back only one entity")
        projects[pid] = ProjectConfig(
            id=pid,
            name=str(p.get("name", pid)),
            auth=AuthConfig(type=auth_type, options=auth_raw),
            authorization=AuthorizationConfig(type=authz_type, options=authz_raw),
            entities=entities,
            min_client_schema_version=int(p.get("min_client_schema_version", 1)),
            current_schema_version=int(p.get("current_schema_version", 1)),
            cors_origins=_str_tuple(p.get("cors_origins", []), f"projects.{pid}.cors_origins"),
            limits=limits,
            admin_show_record_values=bool(p.get("admin_show_record_values", False)),
        )
    all_tables = [e.table.qualified for p in projects.values() for e in p.entities.values() if e.table]
    if len(all_tables) != len(set(all_tables)):
        raise ConfigError("a table can back only one entity of one project")
    return AppConfig(projects=projects)


def load_config(path: Path, environment: str) -> AppConfig:
    try:
        data = tomllib.loads(path.read_text(encoding="utf-8"))
    except OSError as exc:
        raise ConfigError(f"cannot read config file {path}: {exc}") from exc
    except tomllib.TOMLDecodeError as exc:
        raise ConfigError(f"invalid TOML in {path}: {exc}") from exc
    return parse_config(data, path.parent, environment)
