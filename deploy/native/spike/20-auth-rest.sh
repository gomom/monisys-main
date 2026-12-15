#!/usr/bin/env bash
# Native GoTrue (v2.177.0 release binary) and PostgREST (v12.2.12 static binary).
# Environment mirrors deploy/docker-compose.yml so behaviour matches the Docker stack.
. "$(dirname "$0")/env.sh"
DBURL="127.0.0.1:$PG_PORT/postgres"
EXTERNAL="http://127.0.0.1:$EDGE_PORT"

# GoTrue reads ./migrations relative to its working directory and runs them on start.
( cd "$BIN" && env -i PATH="$PATH" \
  GOTRUE_API_HOST=127.0.0.1 GOTRUE_API_PORT=$AUTH_PORT \
  API_EXTERNAL_URL="$EXTERNAL/auth/v1" \
  GOTRUE_DB_DRIVER=postgres \
  GOTRUE_DB_DATABASE_URL="postgres://supabase_auth_admin:$POSTGRES_PASSWORD@$DBURL" \
  GOTRUE_SITE_URL="$EXTERNAL" GOTRUE_URI_ALLOW_LIST="$EXTERNAL/**" \
  GOTRUE_DISABLE_SIGNUP=true \
  GOTRUE_JWT_ADMIN_ROLES=service_role GOTRUE_JWT_AUD=authenticated \
  GOTRUE_JWT_DEFAULT_GROUP_NAME=authenticated GOTRUE_JWT_EXP=3600 \
  GOTRUE_JWT_SECRET="$JWT_SECRET" \
  GOTRUE_EXTERNAL_EMAIL_ENABLED=true GOTRUE_EXTERNAL_PHONE_ENABLED=false \
  GOTRUE_MAILER_AUTOCONFIRM=true \
  GOTRUE_MFA_TOTP_ENROLL_ENABLED=true GOTRUE_MFA_TOTP_VERIFY_ENABLED=true \
  bash -c "$(declare -f start_bg); SPIKE_RUN='$SPIKE_RUN' start_bg auth ./auth" )
wait_http "http://127.0.0.1:$AUTH_PORT/health" "gotrue"

start_bg rest env -i PATH="$PATH" \
  PGRST_SERVER_HOST=127.0.0.1 PGRST_SERVER_PORT=$REST_PORT \
  PGRST_DB_URI="postgres://authenticator:$POSTGRES_PASSWORD@$DBURL" \
  PGRST_DB_SCHEMAS=public,storage PGRST_DB_ANON_ROLE=anon \
  PGRST_JWT_SECRET="$JWT_SECRET" PGRST_DB_USE_LEGACY_GUCS=false \
  PGRST_APP_SETTINGS_JWT_SECRET="$JWT_SECRET" PGRST_APP_SETTINGS_JWT_EXP=3600 \
  "$BIN/postgrest"
wait_http "http://127.0.0.1:$REST_PORT/" "postgrest"
psql_admin -tAc "select 'gotrue migrations applied: '||count(*) from auth.schema_migrations"
