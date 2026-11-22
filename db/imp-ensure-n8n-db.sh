#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 UncleJS
# Ensure the optional n8n role and database exist on imp-postgres. Baked into
# the imp-postgres image as /usr/local/bin/imp-ensure-n8n-db and run by the
# imp-n8n unit (ExecStartPre) on every start:
#
#   podman exec --user postgres -e DB_POSTGRESDB_DATABASE -e DB_POSTGRESDB_USER \
#     -e DB_POSTGRESDB_PASSWORD imp-postgres /usr/local/bin/imp-ensure-n8n-db
#
# Idempotent, so it works on a fresh volume and on an existing one (initdb
# scripts run only once). It:
#   - creates role DB_POSTGRESDB_USER (LOGIN, no superuser/CREATEDB/CREATEROLE/
#     REPLICATION/BYPASSRLS) if missing and (re)sets its password and UTC zone,
#   - creates database DB_POSTGRESDB_DATABASE owned by that role if missing,
#     with schema public owned by it,
#   - revokes CONNECT/TEMPORARY from PUBLIC on the n8n database and on the IMP
#     database (IMP_DB_NAME), so neither role can open the other's database.
# Values are passed as psql variables (:"ident" / :'literal'), never
# interpolated into SQL text.
set -euo pipefail

N8N_DB="${DB_POSTGRESDB_DATABASE:?DB_POSTGRESDB_DATABASE must be set (see .env.n8n.example)}"
N8N_USER="${DB_POSTGRESDB_USER:?DB_POSTGRESDB_USER must be set (see .env.n8n.example)}"
: "${DB_POSTGRESDB_PASSWORD:?DB_POSTGRESDB_PASSWORD must be set (see .env.n8n.example)}"
IMP_DB="${IMP_DB_NAME:-imp}"
IMP_USER="${IMP_DB_USER:-imp}"
[[ "${N8N_DB}" != "${IMP_DB}" && "${N8N_USER}" != "${IMP_USER}" && "${N8N_USER}" != "${POSTGRES_USER:-postgres}" ]] \
  || { echo "imp-ensure-n8n-db: n8n must use its own database and role, not the IMP or superuser ones" >&2; exit 1; }

# Wait for the final server: during first init the entrypoint runs a temporary
# server on the Unix socket only, so TCP readiness means init is done.
for _ in $(seq 1 90); do
  pg_isready -q -h 127.0.0.1 -U "${POSTGRES_USER:-postgres}" && break
  sleep 1
done
pg_isready -q -h 127.0.0.1 -U "${POSTGRES_USER:-postgres}" \
  || { echo "imp-ensure-n8n-db: PostgreSQL not ready after 90s" >&2; exit 1; }

psql_su() {
  psql -v ON_ERROR_STOP=1 --no-psqlrc -q --username "${POSTGRES_USER:-postgres}" \
    -v user="${N8N_USER}" -v dbname="${N8N_DB}" -v impdb="${IMP_DB}" -v impuser="${IMP_USER}" \
    --set=pw="${DB_POSTGRESDB_PASSWORD}" "$@"
}

# Role and database (CREATE DATABASE cannot run in a transaction block or DO,
# hence \gexec on a generated statement).
psql_su --dbname postgres <<'SQL'
SELECT format('CREATE ROLE %I LOGIN', :'user')
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'user') \gexec
ALTER ROLE :"user" WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD :'pw';
ALTER ROLE :"user" SET timezone = 'UTC';
SELECT format('CREATE DATABASE %I OWNER %I', :'dbname', :'user')
 WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = :'dbname') \gexec
REVOKE CONNECT, TEMPORARY ON DATABASE :"dbname" FROM PUBLIC;
GRANT CONNECT, TEMPORARY ON DATABASE :"dbname" TO :"user";
SELECT format('REVOKE CONNECT, TEMPORARY ON DATABASE %I FROM PUBLIC', :'impdb')
 WHERE EXISTS (SELECT 1 FROM pg_database WHERE datname = :'impdb') \gexec
SELECT format('GRANT CONNECT, TEMPORARY ON DATABASE %I TO %I', :'impdb', :'impuser')
 WHERE EXISTS (SELECT 1 FROM pg_database WHERE datname = :'impdb')
   AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'impuser') \gexec
SQL

# Schema public of the n8n database: owned by the n8n role, no CREATE for PUBLIC.
psql_su --dbname "${N8N_DB}" <<'SQL'
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
ALTER SCHEMA public OWNER TO :"user";
SQL

echo "imp-ensure-n8n-db: role ${N8N_USER} and database ${N8N_DB} ready"
