"""Database access: table definitions (SQLAlchemy Core) and project-scoped transactions.

Every table carries project_id and has a row-level security policy keyed on the transaction-local setting
`offlinesync.project_id`. `project_tx()` sets it, so a query can only ever see one project's rows even if
application code forgot a filter (defense in depth; the code filters explicitly too).
"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager

from sqlalchemy import (
    BigInteger,
    Boolean,
    Column,
    Connection,
    DateTime,
    Engine,
    Integer,
    LargeBinary,
    MetaData,
    Table,
    Text,
    create_engine,
    text,
)
from sqlalchemy.dialects.postgresql import ARRAY, JSONB

metadata = MetaData()

projects = Table(
    "projects",
    metadata,
    Column("id", Text, primary_key=True),
    Column("name", Text, nullable=False),
    Column("created_at", DateTime(timezone=True), nullable=False, server_default=text("now()")),
)

sync_scopes = Table(
    "sync_scopes",
    metadata,
    Column("project_id", Text, primary_key=True),
    Column("scope_id", Text, primary_key=True),
    Column("last_seq", BigInteger, nullable=False, server_default="0"),
    Column("tombstone_horizon_seq", BigInteger, nullable=False, server_default="0"),
    Column("created_at", DateTime(timezone=True), nullable=False, server_default=text("now()")),
)

sync_records = Table(
    "sync_records",
    metadata,
    Column("project_id", Text, primary_key=True),
    Column("entity", Text, primary_key=True),
    Column("record_id", Text, primary_key=True),
    Column("scope_id", Text, nullable=False),
    Column("version", BigInteger, nullable=False),
    Column("data", JSONB),
    Column("last_data", JSONB),
    Column("field_meta", JSONB, nullable=False),
    Column("deleted", Boolean, nullable=False, server_default="false"),
    Column("last_seq", BigInteger, nullable=False),
    Column("created_at", DateTime(timezone=True), nullable=False, server_default=text("now()")),
    Column("updated_at", DateTime(timezone=True), nullable=False, server_default=text("now()")),
    Column("deleted_at", DateTime(timezone=True)),
    Column("created_by", Text),
    Column("updated_by", Text),
)

sync_operations = Table(
    "sync_operations",
    metadata,
    Column("project_id", Text, primary_key=True),
    Column("op_id", Text, primary_key=True),
    Column("device_id", Text, nullable=False),
    Column("principal", Text, nullable=False),
    Column("scope_id", Text, nullable=False),
    Column("entity", Text, nullable=False),
    Column("record_id", Text, nullable=False),
    Column("kind", Text, nullable=False),
    Column("base_version", BigInteger),
    Column("payload", JSONB),
    Column("request_hash", LargeBinary, nullable=False),
    Column("status", Text, nullable=False),
    Column("result", JSONB, nullable=False),
    Column("changed", Boolean, nullable=False),
    Column("resulting_version", BigInteger),
    Column("seq", BigInteger),
    Column("received_at", DateTime(timezone=True), nullable=False, server_default=text("now()")),
)

sync_conflicts = Table(
    "sync_conflicts",
    metadata,
    Column("id", Text, primary_key=True),
    Column("project_id", Text, nullable=False),
    Column("scope_id", Text, nullable=False),
    Column("entity", Text, nullable=False),
    Column("record_id", Text, nullable=False),
    Column("op_id", Text, nullable=False),
    Column("device_id", Text, nullable=False),
    Column("kind", Text, nullable=False),
    Column("fields", ARRAY(Text), nullable=False),
    Column("base_version", BigInteger),
    Column("server_version", BigInteger, nullable=False),
    Column("incoming", JSONB),
    Column("server_values", JSONB),
    Column("policy", Text, nullable=False),
    Column("status", Text, nullable=False),
    Column("resolved_by", Text),
    Column("created_at", DateTime(timezone=True), nullable=False, server_default=text("now()")),
    Column("resolved_at", DateTime(timezone=True)),
)

sync_devices = Table(
    "sync_devices",
    metadata,
    Column("project_id", Text, primary_key=True),
    Column("device_id", Text, primary_key=True),
    Column("principal", Text, nullable=False),
    Column("client", Text),
    Column("schema_version", Integer),
    Column("status", Text, nullable=False, server_default="active"),
    Column("resync_requested_at", DateTime(timezone=True)),
    Column("resync_done_scopes", JSONB, nullable=False, server_default=text("'[]'::jsonb")),
    Column("telemetry", JSONB),
    Column("first_seen_at", DateTime(timezone=True), nullable=False, server_default=text("now()")),
    Column("last_seen_at", DateTime(timezone=True), nullable=False, server_default=text("now()")),
    Column("last_push_at", DateTime(timezone=True)),
    Column("last_pull_at", DateTime(timezone=True)),
)

sync_requests = Table(
    "sync_requests",
    metadata,
    Column("id", BigInteger, primary_key=True, autoincrement=True),
    Column("project_id", Text, nullable=False),
    Column("device_id", Text),
    Column("principal", Text),
    Column("kind", Text, nullable=False),
    Column("scope_id", Text),
    Column("op_count", Integer),
    Column("change_count", Integer),
    Column("outcome", Text, nullable=False),
    Column("duration_ms", Integer, nullable=False),
    Column("request_id", Text),
    Column("at", DateTime(timezone=True), nullable=False, server_default=text("now()")),
)

audit_log = Table(
    "audit_log",
    metadata,
    Column("id", BigInteger, primary_key=True, autoincrement=True),
    Column("project_id", Text, nullable=False),
    Column("actor_type", Text, nullable=False),
    Column("actor", Text, nullable=False),
    Column("action", Text, nullable=False),
    Column("target", Text),
    Column("details", JSONB),
    Column("at", DateTime(timezone=True), nullable=False, server_default=text("now()")),
)


def make_engine(url: str, pool_size: int = 10) -> Engine:
    # psycopg 3 driver; accept plain postgresql:// URLs.
    if url.startswith("postgresql://"):
        url = "postgresql+psycopg://" + url[len("postgresql://") :]
    # hide_parameters: SQLAlchemy otherwise puts statement parameters (users' record data, tokens'
    # subjects) into exception messages, which end up in the server's error logs.
    return create_engine(
        url, pool_size=pool_size, max_overflow=pool_size, pool_pre_ping=True, hide_parameters=True
    )


@contextmanager
def project_tx(engine: Engine, project_id: str, statement_timeout_ms: int = 15_000) -> Iterator[Connection]:
    """A transaction restricted to one project by row-level security."""
    with engine.begin() as conn:
        conn.execute(text("SELECT set_config('offlinesync.project_id', :p, true)"), {"p": project_id})
        conn.execute(
            text("SELECT set_config('statement_timeout', :t, true)"), {"t": str(statement_timeout_ms)}
        )
        yield conn


def register_project(conn: Connection, project_id: str, name: str) -> None:
    """Creates or renames the project's row; everything else of a project references it."""
    conn.execute(
        text(
            "INSERT INTO projects (id, name) VALUES (:p, :n) "
            "ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name"
        ),
        {"p": project_id, "n": name},
    )


def check_role_is_restricted(engine: Engine) -> tuple[bool, str]:
    """Row-level security does not apply to superusers or roles with BYPASSRLS."""
    with engine.connect() as conn:
        row = conn.execute(
            text("SELECT current_user, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user")
        ).one()
    user, superuser, bypass = row
    return (not superuser and not bypass), str(user)
