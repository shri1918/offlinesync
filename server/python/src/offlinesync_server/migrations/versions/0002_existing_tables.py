"""Sync into existing application tables (ADR-0015).

* `sync_tombstones`: deletions of records that live in application tables. Keyed by scope as well, so a
  record that the application moves from one scope to another is a deletion in the old scope and a
  creation in the new one.
* `offlinesync_next_seq(project, scope)`: allocates the next seq of a scope while holding the scope's row
  lock until the end of the calling transaction (same rule as the push processor, ADR-0005).
* `offlinesync_track_change()`: row trigger installed on each mapped table by `offlinesync-server
  table-setup`. It turns writes made directly by the application into versioned, sequenced changes with
  field metadata, so devices receive them. Writes made by the sync engine itself are skipped (the engine
  sets `offlinesync.writer = 'sync'`).

Revision ID: 0002
Revises: 0001
Create Date: 2026-12-12
"""

from alembic import op

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE sync_tombstones (
          project_id  text        NOT NULL,
          entity      text        NOT NULL,
          record_id   text        NOT NULL,
          scope_id    text        NOT NULL,
          version     bigint      NOT NULL CHECK (version >= 1),
          last_data   jsonb,
          field_meta  jsonb       NOT NULL DEFAULT '{}',
          last_seq    bigint      NOT NULL,
          deleted_at  timestamptz NOT NULL DEFAULT now(),
          deleted_by  text,
          PRIMARY KEY (project_id, entity, record_id, scope_id),
          FOREIGN KEY (project_id, scope_id) REFERENCES sync_scopes (project_id, scope_id)
        );
        CREATE INDEX sync_tombstones_feed ON sync_tombstones (project_id, scope_id, last_seq);
        CREATE INDEX sync_tombstones_age ON sync_tombstones (project_id, scope_id, deleted_at);
        ALTER TABLE sync_tombstones ENABLE ROW LEVEL SECURITY;
        ALTER TABLE sync_tombstones FORCE ROW LEVEL SECURITY;
        CREATE POLICY project_isolation ON sync_tombstones
          USING (project_id = current_setting('offlinesync.project_id', true))
          WITH CHECK (project_id = current_setting('offlinesync.project_id', true));
        """
    )
    op.execute(
        """
        CREATE FUNCTION offlinesync_next_seq(p_project text, p_scope text) RETURNS bigint
        LANGUAGE plpgsql SECURITY DEFINER SET search_path FROM CURRENT AS $fn$
        DECLARE v_seq bigint;
        BEGIN
          PERFORM set_config('offlinesync.project_id', p_project, true);
          INSERT INTO sync_scopes (project_id, scope_id) VALUES (p_project, p_scope)
            ON CONFLICT (project_id, scope_id) DO NOTHING;
          UPDATE sync_scopes SET last_seq = last_seq + 1
            WHERE project_id = p_project AND scope_id = p_scope
            RETURNING last_seq INTO v_seq;
          RETURN v_seq;
        END
        $fn$;

        CREATE FUNCTION offlinesync_track_change() RETURNS trigger
        LANGUAGE plpgsql SECURITY DEFINER SET search_path FROM CURRENT AS $fn$
        DECLARE
          v_project   text  := TG_ARGV[0];
          v_entity    text  := TG_ARGV[1];
          v_fieldmap  jsonb := TG_ARGV[2]::jsonb;  -- {"column": "field"}
          v_id_col    text  := TG_ARGV[3];
          v_scope_col text  := TG_ARGV[4];         -- '' when the os_scope column holds the scope
          v_prefix    text  := TG_ARGV[5];
          v_new jsonb; v_old jsonb; v_scope text; v_old_scope text; v_rid text;
          v_seq bigint; v_ver bigint; v_meta jsonb; v_data jsonb; v_changed boolean := false;
          v_col text; v_field text;
        BEGIN
          IF current_setting('offlinesync.writer', true) = 'sync' THEN
            IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
            RETURN NEW;
          END IF;
          PERFORM set_config('offlinesync.project_id', v_project, true);

          IF TG_OP IN ('UPDATE', 'DELETE') THEN
            v_old := to_jsonb(OLD);
            v_old_scope := CASE WHEN v_scope_col = '' THEN v_old ->> 'os_scope'
                                ELSE v_prefix || (v_old ->> v_scope_col) END;
          END IF;

          -- A deleted row (or a row moved out of its scope) becomes a tombstone in its old scope.
          IF TG_OP = 'DELETE' OR (TG_OP = 'UPDATE' AND v_old_scope IS DISTINCT FROM
               (CASE WHEN v_scope_col = '' THEN to_jsonb(NEW) ->> 'os_scope'
                     ELSE v_prefix || (to_jsonb(NEW) ->> v_scope_col) END)) THEN
            IF v_old_scope IS NOT NULL AND (v_old ->> 'os_last_seq') IS NOT NULL THEN
              v_seq := offlinesync_next_seq(v_project, v_old_scope);
              v_ver := COALESCE((v_old ->> 'os_version')::bigint, 0) + 1;
              v_data := '{}'::jsonb;
              FOR v_col, v_field IN SELECT key, value #>> '{}' FROM jsonb_each(v_fieldmap) LOOP
                v_data := v_data || jsonb_build_object(v_field, v_old -> v_col);
              END LOOP;
              INSERT INTO sync_tombstones (project_id, entity, record_id, scope_id, version, last_data,
                                           field_meta, last_seq, deleted_by)
              VALUES (v_project, v_entity, v_old ->> v_id_col, v_old_scope, v_ver, v_data,
                      COALESCE(v_old -> 'os_field_meta', '{}'::jsonb)
                        || jsonb_build_object('_os_deleted', jsonb_build_object('v', v_ver, 'd', 'server')),
                      v_seq, 'server')
              ON CONFLICT (project_id, entity, record_id, scope_id) DO UPDATE
                SET version = EXCLUDED.version, last_data = EXCLUDED.last_data, field_meta = EXCLUDED.field_meta,
                    last_seq = EXCLUDED.last_seq, deleted_at = now(), deleted_by = EXCLUDED.deleted_by;
            END IF;
            IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
            v_old := NULL;  -- the row arrives in its new scope as a new record
          END IF;

          v_new := to_jsonb(NEW);
          v_scope := CASE WHEN v_scope_col = '' THEN v_new ->> 'os_scope' ELSE v_prefix || (v_new ->> v_scope_col) END;
          IF v_scope IS NULL THEN
            RAISE EXCEPTION 'offlinesync: % row % has no scope', v_entity, v_new ->> v_id_col
              USING ERRCODE = 'not_null_violation';
          END IF;
          v_rid := v_new ->> v_id_col;

          IF v_old IS NULL THEN
            -- New in this scope: continue after any tombstone of the same record in the same scope.
            SELECT version INTO v_ver FROM sync_tombstones
              WHERE project_id = v_project AND entity = v_entity AND record_id = v_rid AND scope_id = v_scope;
            DELETE FROM sync_tombstones
              WHERE project_id = v_project AND entity = v_entity AND record_id = v_rid AND scope_id = v_scope;
            v_ver := GREATEST(COALESCE(v_ver, 0), COALESCE((v_new ->> 'os_version')::bigint, 0)) + 1;
            v_meta := '{}'::jsonb;
            FOR v_col, v_field IN SELECT key, value #>> '{}' FROM jsonb_each(v_fieldmap) LOOP
              v_meta := v_meta || jsonb_build_object(v_field, jsonb_build_object('v', v_ver, 'd', 'server'));
            END LOOP;
          ELSE
            v_ver := COALESCE((v_old ->> 'os_version')::bigint, 0) + 1;
            v_meta := COALESCE(v_old -> 'os_field_meta', '{}'::jsonb);
            FOR v_col, v_field IN SELECT key, value #>> '{}' FROM jsonb_each(v_fieldmap) LOOP
              IF (v_old -> v_col) IS DISTINCT FROM (v_new -> v_col) THEN
                v_meta := v_meta || jsonb_build_object(v_field, jsonb_build_object('v', v_ver, 'd', 'server'));
                v_changed := true;
              END IF;
            END LOOP;
            IF NOT v_changed THEN
              -- Only columns that are not synced changed: not a change for devices.
              NEW.os_version := OLD.os_version;
              NEW.os_last_seq := OLD.os_last_seq;
              NEW.os_field_meta := OLD.os_field_meta;
              RETURN NEW;
            END IF;
          END IF;

          NEW.os_version := v_ver;
          NEW.os_field_meta := v_meta;
          NEW.os_last_seq := offlinesync_next_seq(v_project, v_scope);
          RETURN NEW;
        END
        $fn$;
        """
    )


def downgrade() -> None:
    op.execute("DROP FUNCTION offlinesync_track_change(); DROP FUNCTION offlinesync_next_seq(text, text);")
    op.execute("DROP TABLE sync_tombstones")
