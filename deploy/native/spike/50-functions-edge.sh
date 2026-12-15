#!/usr/bin/env bash
# Native Deno 2 functions router + native nginx edge (port of deploy/gateway, HTTP only here;
# TLS is task T4). Dependencies are cached into a private DENO_DIR first, then the router runs
# with --cached-only: proof that the VM needs no internet access at runtime.
. "$(dirname "$0")/env.sh"
FN_DIR="$REPO_ROOT/supabase/functions"
export DENO_DIR="$SPIKE_RUN/deno-dir"
DENO="$BIN/deno"

# Build step (CI in production): resolve and cache every remote import once.
for f in "$FN_DIR"/*/index.ts; do "$DENO" cache --quiet "$f"; done
"$DENO" cache --quiet "$(dirname "$0")/functions-router.ts"

start_bg functions env -i PATH="$PATH" DENO_DIR="$DENO_DIR" HOME="$SPIKE_RUN" \
  FUNCTIONS_DIR="$FN_DIR" FUNCTIONS_PORT=$FUNCTIONS_PORT \
  SUPABASE_URL="http://127.0.0.1:$EDGE_PORT" SUPABASE_ANON_KEY="$ANON_KEY" \
  SUPABASE_SERVICE_ROLE_KEY="$SERVICE_ROLE_KEY" JWT_SECRET="$JWT_SECRET" \
  CRON_SECRET="$CRON_SECRET" POLICY_SIGNING_KEY="$POLICY_SIGNING_KEY" POLICY_SIGNING_PUBLIC_KEY="$POLICY_SIGNING_PUBLIC_KEY" \
  SUPABASE_DB_URL="postgresql://postgres:$POSTGRES_PASSWORD@127.0.0.1:$PG_PORT/postgres" \
  SMTP_HOST="${SMTP_HOST:-}" SMTP_PORT="${SMTP_PORT:-}" SMTP_SECURITY="${SMTP_SECURITY:-}" SMTP_FROM="${SMTP_FROM:-}" \
  SMTP_USER="${SMTP_USER:-}" SMTP_PASSWORD="${SMTP_PASSWORD:-}" WEBHOOK_ALLOW_PRIVATE="${WEBHOOK_ALLOW_PRIVATE:-}" \
  SITE_URL="http://127.0.0.1:$EDGE_PORT" \
  "$DENO" run --cached-only --no-prompt \
    --allow-net=127.0.0.1 --allow-env --allow-read="$FN_DIR,$DENO_DIR,$(cd "$(dirname "$0")" && pwd)" \
    "$(dirname "$0")/functions-router.ts"
sleep 2; grep -m1 '^functions:' "$SPIKE_RUN/logs/functions.log" || true

NG="$SPIKE_RUN/nginx"; mkdir -p "$NG"/{tmp,conf}
cat > "$NG/conf/nginx.conf" <<EOF
# Spike port of deploy/gateway/default.conf.template for native services (no resolver needed:
# upstreams are fixed 127.0.0.1 ports). Realtime is intentionally absent (AD10).
worker_processes 1;
pid $NG/nginx.pid;
error_log $SPIKE_RUN/logs/nginx-error.log warn;
events { worker_connections 256; }
http {
  # Needed once nginx also serves the SPA (the Docker web container had its own nginx for this).
  include /etc/nginx/mime.types;
  default_type application/octet-stream;
  access_log $SPIKE_RUN/logs/nginx-access.log;
  client_body_temp_path $NG/tmp/body; proxy_temp_path $NG/tmp/proxy;
  fastcgi_temp_path $NG/tmp/fcgi; uwsgi_temp_path $NG/tmp/uwsgi; scgi_temp_path $NG/tmp/scgi;
  map \$http_origin \$cors_origin { default ""; "http://127.0.0.1:$EDGE_PORT" \$http_origin; }
  server {
    listen 127.0.0.1:$EDGE_PORT;
    proxy_http_version 1.1;
    proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto \$scheme;
    proxy_set_header X-Forwarded-Host \$host;
    client_max_body_size 1m;
    proxy_hide_header Access-Control-Allow-Origin;
    add_header Access-Control-Allow-Origin \$cors_origin always;
    add_header Access-Control-Allow-Methods "GET, POST, PUT, PATCH, DELETE, OPTIONS, HEAD" always;
    add_header Access-Control-Allow-Headers \$http_access_control_request_headers always;
    add_header Vary Origin always;
    if (\$request_method = OPTIONS) { return 204; }
    location = /health { default_type text/plain; return 200 "ok\n"; }
    location /auth/v1/      { proxy_pass http://127.0.0.1:$AUTH_PORT/; }
    location /rest/v1/      { proxy_pass http://127.0.0.1:$REST_PORT/; }
    location /storage/v1/   { proxy_pass http://127.0.0.1:$STORAGE_PORT/; client_max_body_size 50m; }
    location /functions/v1/ { proxy_pass http://127.0.0.1:$FUNCTIONS_PORT/; client_max_body_size 26m; }
    # Console SPA (built by 60-console.sh); unknown paths fall back to index.html.
    location / { root $SPIKE_RUN/web; try_files \$uri /index.html; }
  }
}
EOF
/usr/sbin/nginx -t -p "$NG" -c conf/nginx.conf -e "$SPIKE_RUN/logs/nginx-error.log" 2>&1 | tail -1
start_bg nginx /usr/sbin/nginx -p "$NG" -c conf/nginx.conf -e "$SPIKE_RUN/logs/nginx-error.log" -g 'daemon off;'
wait_http "http://127.0.0.1:$EDGE_PORT/health" "nginx edge"
