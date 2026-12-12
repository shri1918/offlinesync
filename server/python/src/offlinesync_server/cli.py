"""Command line: `offlinesync-server serve | migrate | gc | admin-token | check-config`."""

from __future__ import annotations

import argparse
import hashlib
import logging
import secrets
import sys
from datetime import timedelta
from pathlib import Path

from .config import ConfigError, Settings, load_config


def _alembic_config(database_url: str):  # type: ignore[no-untyped-def]
    from alembic.config import Config

    cfg = Config()
    cfg.set_main_option("script_location", str(Path(__file__).parent / "migrations"))
    cfg.set_main_option("sqlalchemy.url", database_url.replace("%", "%%"))
    return cfg


def migrate(database_url: str) -> None:
    from alembic import command

    command.upgrade(_alembic_config(database_url), "head")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="offlinesync-server")
    sub = parser.add_subparsers(dest="command", required=True)
    serve = sub.add_parser("serve", help="run the HTTP server")
    serve.add_argument("--host", default="0.0.0.0")  # noqa: S104 - containers listen on all interfaces
    serve.add_argument("--port", type=int, default=8000)
    serve.add_argument("--workers", type=int, default=1)
    sub.add_parser("migrate", help="apply database migrations")
    gc = sub.add_parser("gc", help="collect old tombstones and prune request logs")
    gc.add_argument("--project", required=True)
    gc.add_argument("--tombstone-days", type=float)
    gc.add_argument("--request-days", type=float)
    sub.add_parser("admin-token", help="generate an admin token and its SHA-256 digest")
    ts = sub.add_parser(
        "table-setup", help="prepare an application table that backs an entity (columns, trigger, backfill)"
    )
    ts.add_argument("--project", required=True)
    ts.add_argument("--entity", required=True)
    mode = ts.add_mutually_exclusive_group(required=True)
    mode.add_argument("--print", action="store_true", help="print the SQL for a DBA to review and run")
    mode.add_argument("--apply", action="store_true", help="run the SQL and backfill existing rows")
    sub.add_parser("check-config", help="validate settings and the project config file")
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")

    if args.command == "admin-token":
        token = secrets.token_urlsafe(32)
        print(f"Admin token (give to the dashboard, keep secret): {token}")
        print(f"OFFLINESYNC_ADMIN_TOKEN_SHA256={hashlib.sha256(token.encode()).hexdigest()}")
        return 0

    try:
        settings = Settings.from_env()
        config = load_config(settings.config_path, settings.environment)
    except ConfigError as exc:
        print(f"configuration error: {exc}", file=sys.stderr)
        return 2

    if args.command == "check-config":
        from .app import build_runtimes

        build_runtimes(config)
        print(f"OK: {len(config.projects)} project(s): {', '.join(config.projects)}")
        return 0
    if args.command == "migrate":
        migrate(settings.database_url)
        return 0
    if args.command == "table-setup":
        from sqlalchemy import text

        from .db import make_engine, project_tx, register_project
        from .store import TableStore

        project = config.projects.get(args.project)
        entity = project.entities.get(args.entity) if project else None
        if project is None or entity is None or entity.table is None:
            print(f"{args.project}/{args.entity} is not an entity with a table mapping", file=sys.stderr)
            return 2
        engine = make_engine(settings.database_url, pool_size=1)
        with project_tx(engine, project.id) as conn:
            store = TableStore.inspect(conn, project.id, entity)
        statements = store.setup_sql()
        if args.print:
            for stmt in statements:
                print(stmt + ";")
            print("-- then run: offlinesync-server table-setup ... --apply  (adds versions to existing rows)")
            return 0
        with project_tx(engine, project.id, statement_timeout_ms=0) as conn:
            # The backfill registers existing rows' scopes, which belong to the project: setup can run
            # before the server has ever started on this database.
            register_project(conn, project.id, project.name)
            for stmt in statements:
                conn.execute(text(stmt))
        with project_tx(engine, project.id) as conn:
            store = TableStore.inspect(conn, project.id, entity)
        n = store.backfill(engine)
        with project_tx(engine, project.id) as conn:
            problems = store.setup_problems(conn)
        if problems:
            print("still not ready: " + "; ".join(problems), file=sys.stderr)
            return 1
        print(f"OK: {entity.table.table} is ready ({n} existing row(s) backfilled)")
        return 0
    if args.command == "gc":
        from .db import make_engine
        from .retention import collect

        if args.project not in config.projects:
            print(f"unknown project {args.project}", file=sys.stderr)
            return 2
        result = collect(
            make_engine(settings.database_url, pool_size=1),
            args.project,
            timedelta(days=args.tombstone_days) if args.tombstone_days is not None else None,
            timedelta(days=args.request_days) if args.request_days is not None else None,
        )
        print(result)
        return 0

    import uvicorn

    from .app import create_app

    app = create_app(settings, config)
    uvicorn.run(
        app,
        host=args.host,
        port=args.port,
        workers=args.workers,
        proxy_headers=settings.trust_proxy_headers,
        server_header=False,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
