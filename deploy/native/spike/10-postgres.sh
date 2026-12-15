#!/usr/bin/env bash
# Native PostgreSQL 16 with Supabase's roles/schemas, pg_cron, pgmq and pgjwt.
. "$(dirname "$0")/env.sh"

EXT="$PGSHARE/extension"
# pgmq >= 1.x is pure SQL: control file + one SQL script per version.
PGMQ_VER=$(sed -n "s/^default_version = '\(.*\)'/\1/p" "$SPIKE_DL/pgmq/pgmq-extension/pgmq.control")
cp "$SPIKE_DL/pgmq/pgmq-extension/pgmq.control" "$EXT/"
cp "$SPIKE_DL/pgmq/pgmq-extension/sql/pgmq.sql" "$EXT/pgmq--$PGMQ_VER.sql"
cp "$SPIKE_DL/ext/pgjwt.control" "$SPIKE_DL/ext/pgjwt--0.2.0.sql" "$EXT/"
# SPIKE ONLY: one migration does CREATE EXTENSION pg_net but never calls it. Task N2 removes
# that line; until then an empty placeholder lets the migration chain run unchanged.
printf "comment = 'spike placeholder: pg_net is unused by Monisys'\ndefault_version = '0.0'\nrelocatable = true\n" > "$EXT/pg_net.control"
echo "create schema if not exists net; -- placeholder: Supabase event trigger grants usage on it" > "$EXT/pg_net--0.0.sql"

DATA="$SPIKE_RUN/pgdata"
if [[ ! -d "$DATA" ]]; then
  "$PGBIN/initdb" -D "$DATA" -U supabase_admin -E UTF8 --locale=C.UTF-8 \
    --auth-local=scram-sha-256 --auth-host=scram-sha-256 \
    --pwfile=<(printf '%s' "$POSTGRES_PASSWORD") >"$SPIKE_RUN/logs/initdb.log"
  cat >>"$DATA/postgresql.conf" <<EOF
listen_addresses = '127.0.0.1'
port = $PG_PORT
unix_socket_directories = ''   # TCP only (the spike's run path exceeds the 107-byte socket limit)
shared_preload_libraries = 'pg_cron'
cron.database_name = 'postgres'
# Run jobs in background workers: no libpq connection, so no password needed (scram everywhere).
cron.use_background_workers = on
max_worker_processes = 16
# The spike unpacks Postgres without libLLVM, so JIT would fail on large analytics queries.
# (An apt-installed postgresql-16 brings LLVM; JIT then works.)
jit = off
password_encryption = 'scram-sha-256'
EOF
  FRESH=1
fi

"$PGBIN/pg_ctl" -D "$DATA" -l "$SPIKE_RUN/logs/postgres.log" -w status >/dev/null 2>&1 \
  || "$PGBIN/pg_ctl" -D "$DATA" -l "$SPIKE_RUN/logs/postgres.log" -w start >/dev/null
echo "postgres: up on 127.0.0.1:$PG_PORT ($("$PGBIN/postgres" --version))"

if [[ "${FRESH:-0}" == 1 ]]; then
  # The Supabase image creates 'postgres' before its init scripts run; mirror its attributes.
  psql_admin -c "create role postgres login createrole createdb replication bypassrls"
  for f in "$SPIKE_DL"/init/0000000000000*.sql; do psql_admin -f "$f"; done
  # The image then applies supabase/postgres migrations/db/migrations (ownership hand-over to
  # supabase_auth_admin / supabase_storage_admin, grants, timeouts). Apply the same files, only
  # their "migrate:up" part, one transaction each. Skipped: extensions Monisys does not use and
  # that are not installed natively (would fail, or break sessions in the safeupdate case).
  SKIP='safeupdate-postgrest|pg_graphql|create_pgsodium_and_vault|pgsodium_mask_role|pgbouncer_ownership'
  for f in "$SPIKE_DL"/sbmig/*.sql; do
    if [[ "$(basename "$f")" =~ $SKIP ]]; then echo "skip   $(basename "$f")"; continue; fi
    awk '/^-- *migrate:down/{exit} {print}' "$f" | psql_admin -1 -f - >/dev/null \
      && echo "ok     $(basename "$f")" || { echo "FAILED $(basename "$f")"; exit 1; }
  done
  # Same effect as deploy/db/init/99-roles.sql and 99-jwt.sql in the Docker image.
  psql_admin -v pw="$POSTGRES_PASSWORD" -v jwt="$JWT_SECRET" <<'SQL'
select format('alter role %I with login password %L', rolname, :'pw') from pg_roles
 where rolname in ('postgres','authenticator','supabase_auth_admin','supabase_storage_admin','supabase_functions_admin')
\gexec
alter database postgres set "app.settings.jwt_secret" to :'jwt';
alter database postgres set "app.settings.jwt_exp" to '3600';
SQL
  echo "postgres: supabase roles/schemas bootstrapped"
fi
psql_admin -tAc "select 'roles: '||string_agg(rolname, ',' order by rolname) from pg_roles where rolname in ('anon','authenticated','service_role','authenticator','supabase_auth_admin','supabase_storage_admin')"
psql_admin -tAc "select 'available: '||string_agg(name||' '||default_version, ', ') from pg_available_extensions where name in ('pg_cron','pgmq','pgjwt','pgcrypto','uuid-ossp')"
