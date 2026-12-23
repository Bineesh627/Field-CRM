#!/bin/sh
# Creates the migration identity: it owns the database and may create roles,
# but is not a superuser and cannot bypass row-level security.
set -e
psql -v ON_ERROR_STOP=1 -v password="$MIGRATOR_PASSWORD" --username "$POSTGRES_USER" --dbname postgres <<'SQL'
CREATE ROLE cf_migrator LOGIN CREATEROLE NOSUPERUSER NOBYPASSRLS PASSWORD :'password';
CREATE DATABASE core_field OWNER cf_migrator;
SQL
