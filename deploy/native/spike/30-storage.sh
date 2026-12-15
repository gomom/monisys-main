#!/usr/bin/env bash
# Native Supabase Storage API v1.25.7, built from source (npm ci && npm run build),
# file backend on local disk. Environment mirrors deploy/docker-compose.yml.
. "$(dirname "$0")/env.sh"
SRC="$SPIKE_DL/storage"
[[ -f "$SRC/dist/start/server.js" ]] || { echo "build first: cd $SRC && npm ci && npm run build"; exit 1; }

( cd "$SRC" && start_bg storage env -i PATH="$PATH" NODE_ENV=production \
  SERVER_HOST=127.0.0.1 SERVER_PORT=$STORAGE_PORT SERVER_ADMIN_PORT=$((STORAGE_PORT + 1)) \
  ANON_KEY="$ANON_KEY" SERVICE_KEY="$SERVICE_ROLE_KEY" \
  POSTGREST_URL="http://127.0.0.1:$REST_PORT" PGRST_JWT_SECRET="$JWT_SECRET" \
  DATABASE_URL="postgres://supabase_storage_admin:$POSTGRES_PASSWORD@127.0.0.1:$PG_PORT/postgres" \
  FILE_SIZE_LIMIT=52428800 STORAGE_BACKEND=file FILE_STORAGE_BACKEND_PATH="$SPIKE_RUN/storage" \
  TENANT_ID=stub REGION=stub GLOBAL_S3_BUCKET=stub ENABLE_IMAGE_TRANSFORMATION=false \
  node dist/start/server.js )
wait_http "http://127.0.0.1:$STORAGE_PORT/status" "storage"
psql_admin -tAc "select 'storage migrations applied: '||count(*) from storage.migrations"
