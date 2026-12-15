#!/usr/bin/env bash
# TEST ONLY: start a separate copy of the stack (compose project "monisys-test") on 127.0.0.1
# with its own secrets and volumes, apply all migrations and serve the current console.
#   TEST_STACK_DIR=/path/to/empty/dir deploy/test-stack/up.sh
# Ports: API 28080, console 28081, Postgres 55432. Notifications go to host.docker.internal
# (the host's docker0 address), where deploy/native/spike/test-receivers.mjs can listen.
set -euo pipefail
: "${TEST_STACK_DIR:?set TEST_STACK_DIR}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
mkdir -p "$TEST_STACK_DIR"; chmod 700 "$TEST_STACK_DIR"
ENV="$TEST_STACK_DIR/.env"
if [[ ! -f "$ENV" ]]; then
  ( umask 077; cp "$ROOT/deploy/.env.example" "$ENV" )
  setv() { if grep -qE "^$1=" "$ENV"; then sed -i "s|^$1=.*|$1=$2|" "$ENV"; else echo "$1=$2" >> "$ENV"; fi; }
  setv PUBLIC_BIND_ADDR 127.0.0.1; setv INTERNAL_BIND_ADDR 127.0.0.1
  setv GATEWAY_PORT 28080; setv WEB_PORT 28081; setv DB_PUBLISHED_PORT 55432; setv AUTH_PUBLISHED_PORT 29999
  setv REST_PUBLISHED_PORT 23001; setv REALTIME_PUBLISHED_PORT 24000; setv STORAGE_PUBLISHED_PORT 25000; setv FUNCTIONS_PUBLISHED_PORT 29000
  setv SITE_URL http://127.0.0.1:28081; setv API_EXTERNAL_URL http://127.0.0.1:28080; setv CORS_EXTRA_ORIGIN -
  setv COMPANY_NAME "Spike Co"; setv ADMIN_EMAIL admin@spike.local
  setv SMTP_HOST host.docker.internal; setv SMTP_PORT 2525; setv SMTP_SECURITY none; setv SMTP_ADMIN_EMAIL monisys@spike.example.com
  setv WEBHOOK_ALLOW_PRIVATE true
  ENV_FILE="$ENV" bash "$ROOT/deploy/scripts/generate-secrets.sh" >/dev/null
fi
# Functions as the image lays them out (copied, so re-running this script picks up changes).
rm -rf "$TEST_STACK_DIR/functions"; mkdir -p "$TEST_STACK_DIR/functions"
cp -r "$ROOT/supabase/functions/." "$TEST_STACK_DIR/functions/"
cp -r "$ROOT/deploy/functions/main" "$TEST_STACK_DIR/functions/main"
# Console bundle with placeholders (the web container substitutes them at start).
html="$TEST_STACK_DIR/web-html"
( cd "$ROOT" && VITE_SUPABASE_URL=__MONISYS_API_URL__ VITE_SUPABASE_PUBLISHABLE_KEY=__MONISYS_ANON_KEY__ VITE_SUPABASE_PROJECT_ID=self-hosted \
    node node_modules/vite/bin/vite.js build --configLoader runner --outDir "$html" --emptyOutDir --logLevel warn )
dc() { TEST_STACK_DIR="$TEST_STACK_DIR" docker compose -p monisys-test --env-file "$ENV" -f "$ROOT/deploy/docker-compose.yml" -f "$ROOT/deploy/test-stack/compose.test.yml" "$@"; }
dc up -d --no-build db auth rest storage functions gateway web realtime
dc run --rm --no-deps bootstrap | grep -E "applying|migrations:|ERROR|done" || true
dc restart functions >/dev/null   # pick up code mounted after the first start
echo "test stack up: API http://127.0.0.1:28080, console http://127.0.0.1:28081 (env: $ENV)"
