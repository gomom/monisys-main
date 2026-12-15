#!/usr/bin/env bash
# Build the existing console against the native edge and let nginx serve it (no repo changes:
# output goes to $SPIKE_RUN/web; process env overrides .env for VITE_* variables).
. "$(dirname "$0")/env.sh"
cd "$REPO_ROOT"
VITE_SUPABASE_URL="http://127.0.0.1:$EDGE_PORT" VITE_SUPABASE_PUBLISHABLE_KEY="$ANON_KEY" \
  node node_modules/vite/bin/vite.js build --configLoader runner --assetsDir static --outDir "$SPIKE_RUN/web" --emptyOutDir --logLevel warn
grep -rqF "127.0.0.1:$EDGE_PORT" "$SPIKE_RUN/web/static" && echo "console: built for http://127.0.0.1:$EDGE_PORT"
kill -HUP "$(cat "$SPIKE_RUN/nginx/nginx.pid")"   # reload config
sleep 1; wait_http "http://127.0.0.1:$EDGE_PORT/login" "console"
