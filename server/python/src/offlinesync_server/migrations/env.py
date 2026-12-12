"""Alembic environment. Run migrations with `offlinesync-server migrate`."""

from __future__ import annotations

from alembic import context
from sqlalchemy import Connection

from offlinesync_server.db import make_engine, metadata

config = context.config


def run(connection: Connection) -> None:
    context.configure(connection=connection, target_metadata=metadata, transaction_per_migration=True)
    with context.begin_transaction():
        context.run_migrations()


existing = config.attributes.get("connection")
if existing is not None:
    run(existing)
else:
    engine = make_engine(config.get_main_option("sqlalchemy.url") or "", pool_size=1)
    with engine.connect() as conn:
        run(conn)
        conn.commit()
