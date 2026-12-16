#!/usr/bin/env bash
# Runs once on first container start. Creates the test database and the least-privilege
# runtime role `hr_app` (no DDL; table grants come from migrations).
set -euo pipefail

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -v app_pw="$HR_APP_DB_PASSWORD" <<'SQL'
CREATE ROLE hr_app LOGIN PASSWORD :'app_pw';
CREATE DATABASE hr_assistant_test OWNER hr_migrator;
SQL

for db in hr_assistant_dev hr_assistant_test; do
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$db" <<SQL
REVOKE ALL ON DATABASE $db FROM PUBLIC;
GRANT CONNECT ON DATABASE $db TO hr_app;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
SQL
done
