#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 UncleJS
# Ensure the optional Forgejo role and database exist on imp-postgres. Baked
# into the imp-postgres image as /usr/local/bin/imp-ensure-forgejo-db and run
# by the imp-forgejo unit (ExecStartPre) on every start:
#
#   podman exec --user postgres -e FORGEJO__database__NAME -e FORGEJO__database__USER \
#     -e FORGEJO__database__PASSWD imp-postgres /usr/local/bin/imp-ensure-forgejo-db
#
# Idempotent, so it works on a fresh volume and on an existing one (initdb
# scripts run only once). It:
#   - creates role FORGEJO__database__USER (LOGIN, no superuser/CREATEDB/
#     CREATEROLE/REPLICATION/BYPASSRLS) if missing and (re)sets its password
#     and UTC zone,
#   - creates database FORGEJO__database__NAME owned by that role if missing
#     (UTF8), with schema public owned by it,
#   - revokes CONNECT/TEMPORARY from PUBLIC on the Forgejo database and on the
#     IMP database (IMP_DB_NAME), so neither role can open the other's database.
# Values are passed as psql variables (:"ident" / :'literal'), never
# interpolated into SQL text.
set -euo pipefail

FJ_DB="${FORGEJO__database__NAME:?FORGEJO__database__NAME must be set (see .env.forgejo.example)}"
FJ_USER="${FORGEJO__database__USER:?FORGEJO__database__USER must be set (see .env.forgejo.example)}"
: "${FORGEJO__database__PASSWD:?FORGEJO__database__PASSWD must be set (see .env.forgejo.example)}"
IMP_DB="${IMP_DB_NAME:-imp}"
IMP_USER="${IMP_DB_USER:-imp}"
SU="${POSTGRES_USER:-postgres}"
[[ "${FJ_DB}" != "${IMP_DB}" && "${FJ_USER}" != "${IMP_USER}" && "${FJ_USER}" != "${SU}" \
   && "${FJ_DB}" != "postgres" && "${FJ_DB}" != template* ]] \
  || { echo "imp-ensure-forgejo-db: Forgejo must use its own database and role, not the IMP, system or superuser ones" >&2; exit 1; }

# Wait for the final server: during first init the entrypoint runs a temporary
# server on the Unix socket only, so TCP readiness means init is done.
for _ in $(seq 1 90); do
  pg_isready -q -h 127.0.0.1 -U "${SU}" && break
  sleep 1
done
pg_isready -q -h 127.0.0.1 -U "${SU}" \
  || { echo "imp-ensure-forgejo-db: PostgreSQL not ready after 90s" >&2; exit 1; }

psql_su() {
  psql -v ON_ERROR_STOP=1 --no-psqlrc -q --username "${SU}" \
    -v user="${FJ_USER}" -v dbname="${FJ_DB}" -v impdb="${IMP_DB}" -v impuser="${IMP_USER}" \
    --set=pw="${FORGEJO__database__PASSWD}" "$@"
}

# Role and database (CREATE DATABASE cannot run in a transaction block or DO,
# hence \gexec on a generated statement).
psql_su --dbname postgres <<'SQL'
SELECT format('CREATE ROLE %I LOGIN', :'user')
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'user') \gexec
ALTER ROLE :"user" WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD :'pw';
ALTER ROLE :"user" SET timezone = 'UTC';
SELECT format('CREATE DATABASE %I OWNER %I ENCODING %L TEMPLATE template0', :'dbname', :'user', 'UTF8')
 WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = :'dbname') \gexec
REVOKE CONNECT, TEMPORARY ON DATABASE :"dbname" FROM PUBLIC;
GRANT CONNECT, TEMPORARY ON DATABASE :"dbname" TO :"user";
SELECT format('REVOKE CONNECT, TEMPORARY ON DATABASE %I FROM PUBLIC', :'impdb')
 WHERE EXISTS (SELECT 1 FROM pg_database WHERE datname = :'impdb') \gexec
SELECT format('GRANT CONNECT, TEMPORARY ON DATABASE %I TO %I', :'impdb', :'impuser')
 WHERE EXISTS (SELECT 1 FROM pg_database WHERE datname = :'impdb')
   AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'impuser') \gexec
SQL

# Schema public of the Forgejo database: owned by the Forgejo role, no CREATE
# for PUBLIC.
psql_su --dbname "${FJ_DB}" <<'SQL'
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
ALTER SCHEMA public OWNER TO :"user";
SQL

echo "imp-ensure-forgejo-db: role ${FJ_USER} and database ${FJ_DB} ready"
