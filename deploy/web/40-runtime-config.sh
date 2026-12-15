#!/bin/sh
# Inject the public API URL and anon key into the built bundle at container start, so one
# image works for any deployment. Fails closed: the container exits if either is missing.
set -eu

: "${API_EXTERNAL_URL:?API_EXTERNAL_URL is required}"
: "${ANON_KEY:?ANON_KEY is required}"

# "same-origin": the console calls its own origin and nginx.conf proxies the API paths to the
# gateway. Otherwise an absolute URL of the gateway.
case "$API_EXTERNAL_URL" in
  same-origin|http://*|https://*) ;;
  *) echo "API_EXTERNAL_URL must be same-origin or start with http:// or https://" >&2; exit 1 ;;
esac
# Values go into JS string literals and a sed expression: allow only URL/JWT characters.
printf '%s' "$API_EXTERNAL_URL" | grep -Eq '^[A-Za-z0-9:/._-]+$' || { echo "API_EXTERNAL_URL has invalid characters" >&2; exit 1; }
printf '%s' "$ANON_KEY" | grep -Eq '^[A-Za-z0-9._-]+$' || { echo "ANON_KEY has invalid characters" >&2; exit 1; }

api_url=${API_EXTERNAL_URL%/}
html=/usr/share/nginx/html
# Idempotent across restarts: keep pristine copies and always render from them.
# (BusyBox grep: use -E alternation, no --include)
for f in $(grep -rlE '__MONISYS_(API_URL|ANON_KEY)__' "$html" 2>/dev/null || true); do
  case "$f" in *.js|*.html) [ -f "$f.orig" ] || cp "$f" "$f.orig" ;; esac
done
if [ -z "$(find "$html" -name '*.orig' | head -n1)" ]; then
  echo "runtime config: no placeholders found in $html (wrong build?)" >&2
  exit 1
fi
for orig in $(find "$html" -name '*.orig'); do
  sed -e "s|__MONISYS_API_URL__|$api_url|g" -e "s|__MONISYS_ANON_KEY__|$ANON_KEY|g" "$orig" > "${orig%.orig}"
done
echo "runtime config: API at $api_url"
