#!/bin/sh
# Runs once when the PostgreSQL volume is first created (docker-entrypoint-initdb.d).
# Creates a dedicated NON-superuser role that owns the OfflineSync database: row-level security applies to
# it, which the server checks at startup.
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" <<SQL
CREATE ROLE offlinesync LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '${OFFLINESYNC_DB_PASSWORD}';
CREATE DATABASE offlinesync OWNER offlinesync;
SQL
