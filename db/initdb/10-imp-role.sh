#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 UncleJS
# First-init script for the imp-postgres container. The official image runs it
# as the postgres superuser, once, when the data volume is empty.
#
# Creates the app role IMP_DB_USER (no superuser, no CREATEDB/CREATEROLE) with
# IMP_DB_PASSWORD, the database IMP_DB_NAME owned by that role, sets the role's
# session time zone to UTC, and hands it schema public of that database while
# PUBLIC loses CREATE on it. PUBLIC also loses CONNECT and TEMPORARY on the
# database (only the app role keeps them), so other roles on this server (the
# optional n8n and Forgejo ones) cannot open it, also before their ensure
# scripts first run. Values are passed as psql variables, so they are quoted
# by psql (:"ident" / :'literal'), never interpolated into SQL text.
#
# Runs only on first init. An existing install applies the database grants
# once by hand (with the configured database and role names):
#   podman exec imp-postgres psql -U postgres -v ON_ERROR_STOP=1 \
#     -c 'REVOKE CONNECT, TEMPORARY ON DATABASE imp FROM PUBLIC' \
#     -c 'GRANT CONNECT, TEMPORARY ON DATABASE imp TO imp'
#
# Changing IMP_DB_PASSWORD later needs an ALTER ROLE or a fresh volume
# (./scripts/uninstall.sh --purge).
set -euo pipefail

: "${IMP_DB_USER:?IMP_DB_USER must be set (see .env.example)}"
: "${IMP_DB_PASSWORD:?IMP_DB_PASSWORD must be set (see .env.example)}"
: "${IMP_DB_NAME:?IMP_DB_NAME must be set (see .env.example)}"

psql_su() {
  psql -v ON_ERROR_STOP=1 --no-psqlrc --username "${POSTGRES_USER:-postgres}" \
    -v user="${IMP_DB_USER}" -v dbname="${IMP_DB_NAME}" --set=pw="${IMP_DB_PASSWORD}" "$@"
}

# Role and database (CREATE DATABASE cannot run inside a transaction block).
psql_su --dbname postgres <<'SQL'
CREATE ROLE :"user" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD :'pw';
ALTER ROLE :"user" SET timezone = 'UTC';
CREATE DATABASE :"dbname" OWNER :"user";
REVOKE CONNECT, TEMPORARY ON DATABASE :"dbname" FROM PUBLIC;
GRANT CONNECT, TEMPORARY ON DATABASE :"dbname" TO :"user";
SQL

# Schema public of the app database: owned by the app role, no CREATE for PUBLIC.
psql_su --dbname "${IMP_DB_NAME}" <<'SQL'
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
ALTER SCHEMA public OWNER TO :"user";
SQL

echo "imp-role: created role and database (owner ${IMP_DB_USER}, db ${IMP_DB_NAME})"
