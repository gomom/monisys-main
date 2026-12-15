#!/usr/bin/env bash
# One-shot: wait for db/auth/storage, apply supabase/migrations in order (tracked in
# supabase_migrations.schema_migrations, like the Supabase CLI), then create the initial
# company + admin. Safe to re-run: applied migrations are skipped, the seed is idempotent.
set -euo pipefail

log() { echo "[bootstrap] $*"; }
die() { echo "[bootstrap] ERROR: $*" >&2; exit 1; }

for v in POSTGRES_HOST POSTGRES_PORT POSTGRES_DB POSTGRES_PASSWORD AUTH_URL STORAGE_URL SERVICE_ROLE_KEY \
         COMPANY_NAME ADMIN_EMAIL ADMIN_PASSWORD; do
  [ -n "${!v:-}" ] || die "$v is not set (see deploy/.env)"
done
[[ "$ADMIN_EMAIL" =~ ^[^@[:space:]]+@[^@[:space:]]+$ ]] || die "ADMIN_EMAIL is not a valid email"
[ "${#ADMIN_PASSWORD}" -ge 12 ] || die "ADMIN_PASSWORD must be at least 12 characters"
[ "${#COMPANY_NAME}" -ge 1 ] && [ "${#COMPANY_NAME}" -le 120 ] || die "COMPANY_NAME must be 1-120 characters"

export PGHOST="$POSTGRES_HOST" PGPORT="$POSTGRES_PORT" PGDATABASE="$POSTGRES_DB" \
       PGUSER=supabase_admin PGPASSWORD="$POSTGRES_PASSWORD" PGCONNECT_TIMEOUT=10 \
       PGOPTIONS="-c client_min_messages=warning"
PSQL=(psql -X -v ON_ERROR_STOP=1 -q)

wait_for() { # description, command...
  local desc=$1; shift
  for i in $(seq 1 100); do
    if "$@" >/dev/null 2>&1; then log "$desc: ready"; return 0; fi
    [ "$i" -eq 1 ] && log "waiting for $desc ..."
    sleep 3
  done
  die "timed out waiting for $desc"
}

wait_for "database" pg_isready -h "$PGHOST" -p "$PGPORT"
# auth and storage create their own tables at startup; app migrations depend on them.
wait_for "auth service" curl -fsS --max-time 5 "$AUTH_URL/health"
wait_for "storage service" curl -fsS --max-time 5 "$STORAGE_URL/status"
wait_for "storage schema" "${PSQL[@]}" -tAc "select 1/(to_regclass('storage.objects') is not null)::int"

# ---- Migrations
"${PSQL[@]}" <<'SQL'
CREATE SCHEMA IF NOT EXISTS supabase_migrations;
CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (
  version text PRIMARY KEY,
  statements text[],
  name text
);
SQL

applied=0
for f in /bootstrap/migrations/*.sql; do
  base=$(basename "$f" .sql)
  version=${base%%_*}
  name=${base#*_}
  [[ "$version" =~ ^[0-9]{14}$ ]] || die "unexpected migration file name: $base"
  [[ "$name" =~ ^[A-Za-z0-9_-]+$ ]] || die "unexpected migration name: $name"
  exists=$("${PSQL[@]}" -tAc "select 1 from supabase_migrations.schema_migrations where version = '$version'")
  [ "$exists" = "1" ] && continue
  log "applying $base"
  record=$(mktemp)
  echo "INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('$version', '$name');" >"$record"
  # Migration + its history row commit together or not at all.
  "${PSQL[@]}" --single-transaction -f "$f" -f "$record" || { rm -f "$record"; die "migration $base failed"; }
  rm -f "$record"
  applied=$((applied + 1))
done
log "migrations: $applied applied, $(ls /bootstrap/migrations/*.sql | wc -l) total"

# ---- Admin user (GoTrue admin API hashes the password; never written to SQL)
existing=$("${PSQL[@]}" -tA -v email="$ADMIN_EMAIL" <<'SQL'
SELECT id FROM auth.users WHERE lower(email) = lower(:'email') LIMIT 1;
SQL
)
if [ -n "$existing" ]; then
  log "admin user $ADMIN_EMAIL already exists; password left unchanged"
else
  body=$(jq -n '{email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD, email_confirm: true}')
  resp=$(mktemp)
  code=$(printf '%s' "$body" | curl -sS --max-time 20 -o "$resp" -w '%{http_code}' \
    -X POST "$AUTH_URL/admin/users" \
    -H "Authorization: Bearer $SERVICE_ROLE_KEY" -H "apikey: $SERVICE_ROLE_KEY" \
    -H "Content-Type: application/json" --data-binary @-)
  if [ "$code" != "200" ] && [ "$code" != "201" ]; then
    msg=$(jq -r '.msg // .message // .error_description // .error // "unknown error"' "$resp" 2>/dev/null || echo "unreadable response")
    rm -f "$resp"
    die "creating admin user failed (HTTP $code): $msg"
  fi
  rm -f "$resp"
  log "admin user $ADMIN_EMAIL created"
fi

# ---- Company, license, roles, operator, branding, cron
"${PSQL[@]}" -v admin_email="$ADMIN_EMAIL" -v company_name="$COMPANY_NAME" -f /bootstrap/seed.sql

log "done. Sign in at ${SITE_URL:-your SITE_URL} as $ADMIN_EMAIL (password: ADMIN_PASSWORD in deploy/.env)"
