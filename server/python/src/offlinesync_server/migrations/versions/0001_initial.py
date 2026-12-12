"""Initial schema (docs/architecture/06-data-model.md) with row-level security.

Revision ID: 0001
Revises:
Create Date: 2026-12-12
"""

from alembic import op

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None

TABLES = [
    "sync_scopes",
    "sync_records",
    "sync_operations",
    "sync_conflicts",
    "sync_devices",
    "sync_requests",
    "audit_log",
]


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE projects (
          id          text PRIMARY KEY,
          name        text NOT NULL,
          created_at  timestamptz NOT NULL DEFAULT now()
        );

        CREATE TABLE sync_scopes (
          project_id            text   NOT NULL REFERENCES projects(id),
          scope_id              text   NOT NULL,
          last_seq              bigint NOT NULL DEFAULT 0,
          tombstone_horizon_seq bigint NOT NULL DEFAULT 0,
          created_at            timestamptz NOT NULL DEFAULT now(),
          PRIMARY KEY (project_id, scope_id)
        );

        CREATE TABLE sync_records (
          project_id  text        NOT NULL,
          entity      text        NOT NULL,
          record_id   text        NOT NULL,
          scope_id    text        NOT NULL,
          version     bigint      NOT NULL CHECK (version >= 1),
          data        jsonb,
          last_data   jsonb,
          field_meta  jsonb       NOT NULL DEFAULT '{}',
          deleted     boolean     NOT NULL DEFAULT false,
          last_seq    bigint      NOT NULL,
          created_at  timestamptz NOT NULL DEFAULT now(),
          updated_at  timestamptz NOT NULL DEFAULT now(),
          deleted_at  timestamptz,
          created_by  text,
          updated_by  text,
          PRIMARY KEY (project_id, entity, record_id),
          FOREIGN KEY (project_id, scope_id) REFERENCES sync_scopes (project_id, scope_id),
          CHECK (deleted OR data IS NOT NULL)
        );
        CREATE INDEX sync_records_feed ON sync_records (project_id, scope_id, last_seq);
        CREATE INDEX sync_records_tombstones ON sync_records (project_id, scope_id, deleted_at) WHERE deleted;

        CREATE TABLE sync_operations (
          project_id        text        NOT NULL,
          op_id             text        NOT NULL,
          device_id         text        NOT NULL,
          principal         text        NOT NULL,
          scope_id          text        NOT NULL,
          entity            text        NOT NULL,
          record_id         text        NOT NULL,
          kind              text        NOT NULL CHECK (kind IN ('create','update','delete')),
          base_version      bigint,
          payload           jsonb,
          request_hash      bytea       NOT NULL,
          status            text        NOT NULL CHECK (status IN ('applied','merged','conflict','rejected')),
          result            jsonb       NOT NULL,
          changed           boolean     NOT NULL,
          resulting_version bigint,
          seq               bigint,
          received_at       timestamptz NOT NULL DEFAULT now(),
          PRIMARY KEY (project_id, op_id)
        );
        CREATE INDEX sync_operations_device ON sync_operations (project_id, device_id, received_at DESC);
        CREATE INDEX sync_operations_problems ON sync_operations (project_id, status, received_at DESC)
          WHERE status IN ('conflict','rejected');
        CREATE INDEX sync_operations_record ON sync_operations (project_id, entity, record_id);

        CREATE TABLE sync_conflicts (
          id             text        PRIMARY KEY,
          project_id     text        NOT NULL,
          scope_id       text        NOT NULL,
          entity         text        NOT NULL,
          record_id      text        NOT NULL,
          op_id          text        NOT NULL,
          device_id      text        NOT NULL,
          kind           text        NOT NULL CHECK (kind IN ('update_update','delete_update','update_delete')),
          fields         text[]      NOT NULL,
          base_version   bigint,
          server_version bigint      NOT NULL,
          incoming       jsonb,
          server_values  jsonb,
          policy         text        NOT NULL,
          status         text        NOT NULL CHECK (status IN ('open','resolved','auto_resolved')),
          resolved_by    text,
          created_at     timestamptz NOT NULL DEFAULT now(),
          resolved_at    timestamptz
        );
        CREATE INDEX sync_conflicts_status ON sync_conflicts (project_id, status, created_at DESC);

        CREATE TABLE sync_devices (
          project_id          text        NOT NULL,
          device_id           text        NOT NULL,
          principal           text        NOT NULL,
          client              text,
          schema_version      int,
          status              text        NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
          resync_requested_at timestamptz,
          resync_done_scopes  jsonb       NOT NULL DEFAULT '[]',
          telemetry           jsonb,
          first_seen_at       timestamptz NOT NULL DEFAULT now(),
          last_seen_at        timestamptz NOT NULL DEFAULT now(),
          last_push_at        timestamptz,
          last_pull_at        timestamptz,
          PRIMARY KEY (project_id, device_id)
        );

        CREATE TABLE sync_requests (
          id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
          project_id    text        NOT NULL,
          device_id     text,
          principal     text,
          kind          text        NOT NULL,
          scope_id      text,
          op_count      int,
          change_count  int,
          outcome       text        NOT NULL,
          duration_ms   int         NOT NULL,
          request_id    text,
          at            timestamptz NOT NULL DEFAULT now()
        );
        CREATE INDEX sync_requests_recent ON sync_requests (project_id, at DESC);

        CREATE TABLE audit_log (
          id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
          project_id  text        NOT NULL,
          actor_type  text        NOT NULL,
          actor       text        NOT NULL,
          action      text        NOT NULL,
          target      text,
          details     jsonb,
          at          timestamptz NOT NULL DEFAULT now()
        );
        CREATE INDEX audit_log_recent ON audit_log (project_id, at DESC);
        """
    )
    # Row-level security: rows are visible only to transactions that set offlinesync.project_id to their
    # project. FORCE makes the policy apply to the table owner too; only superusers / BYPASSRLS roles are
    # exempt, and the server refuses to run as one of those by default.
    op.execute(
        """
        ALTER TABLE projects ENABLE ROW LEVEL SECURITY;
        ALTER TABLE projects FORCE ROW LEVEL SECURITY;
        CREATE POLICY project_isolation ON projects
          USING (id = current_setting('offlinesync.project_id', true))
          WITH CHECK (id = current_setting('offlinesync.project_id', true));
        """
    )
    for table in TABLES:
        op.execute(
            f"""
            ALTER TABLE {table} ENABLE ROW LEVEL SECURITY;
            ALTER TABLE {table} FORCE ROW LEVEL SECURITY;
            CREATE POLICY project_isolation ON {table}
              USING (project_id = current_setting('offlinesync.project_id', true))
              WITH CHECK (project_id = current_setting('offlinesync.project_id', true));
            """
        )


def downgrade() -> None:
    op.execute(
        "DROP TABLE audit_log, sync_requests, sync_devices, sync_conflicts, sync_operations, "
        "sync_records, sync_scopes, projects"
    )
