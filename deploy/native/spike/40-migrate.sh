#!/usr/bin/env bash
# Apply the Monisys migrations + seed with the existing deploy/bootstrap/bootstrap.sh, unchanged
# except for its hard-coded /bootstrap paths (task N2 makes that a BOOTSTRAP_DIR variable).
. "$(dirname "$0")/env.sh"
command -v jq >/dev/null || { echo "jq is required"; exit 1; }

B="$SPIKE_RUN/bootstrap"
rm -rf "$B"; mkdir -p "$B/migrations"
cp "$REPO_ROOT"/supabase/migrations/*.sql "$B/migrations/"
cp "$REPO_ROOT/deploy/bootstrap/seed.sql" "$B/"
sed "s#/bootstrap/#$B/#g" "$REPO_ROOT/deploy/bootstrap/bootstrap.sh" > "$B/bootstrap.sh"

env PATH="$PGBIN:$PATH" LD_LIBRARY_PATH="$LD_LIBRARY_PATH" \
  POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=$PG_PORT POSTGRES_DB=postgres POSTGRES_PASSWORD="$POSTGRES_PASSWORD" \
  AUTH_URL="http://127.0.0.1:$AUTH_PORT" STORAGE_URL="http://127.0.0.1:$STORAGE_PORT" \
  SERVICE_ROLE_KEY="$SERVICE_ROLE_KEY" SITE_URL="http://127.0.0.1:$EDGE_PORT" \
  COMPANY_NAME="Spike Co" ADMIN_EMAIL="admin@spike.local" ADMIN_PASSWORD="$ADMIN_PASSWORD" \
  bash "$B/bootstrap.sh"
