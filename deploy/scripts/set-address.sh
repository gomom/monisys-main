#!/usr/bin/env bash
# Sets the public addresses of this deployment (Settings → Server address explains when to use it):
#   SITE_URL          the console address (auth email links, allowed browser origin)
#   API_EXTERNAL_URL  the address agents send their data to
# Backs up .env first (mode 600), replaces both lines atomically, then restarts the services that
# read them. Agents must then be pointed at the new API address (monisys-agent --configure ...).
#
#   ./scripts/set-address.sh --site http://gomgom.local:3080 --api http://gomgom.local:8000 [--dry-run] [--no-restart]
#
# Options: --env FILE (default .env), --project NAME (compose project, default monisys).
set -euo pipefail
cd "$(dirname "$0")/.."

SITE="" API="" ENV_FILE=".env" PROJECT="monisys" DRY=0 RESTART=1
usage() { sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'; exit "${1:-0}"; }
while [ $# -gt 0 ]; do
  case "$1" in
    --site) SITE="${2:-}"; shift 2 ;;
    --api) API="${2:-}"; shift 2 ;;
    --env) ENV_FILE="${2:-}"; shift 2 ;;
    --project) PROJECT="${2:-}"; shift 2 ;;
    --dry-run) DRY=1; shift ;;
    --no-restart) RESTART=0; shift ;;
    -h|--help) usage 0 ;;
    *) echo "unknown option: $1" >&2; usage 2 ;;
  esac
done

# http(s)://host[:port] only: a name of letters, digits, dots and dashes, or an IPv4 address.
valid_url() {
  printf '%s' "$1" | grep -Eq '^https?://([A-Za-z0-9]([A-Za-z0-9-]{0,62})?)(\.[A-Za-z0-9]([A-Za-z0-9-]{0,62})?)*(:[0-9]{1,5})?/?$'
}
[ -n "$SITE" ] && [ -n "$API" ] || { echo "both --site and --api are required" >&2; usage 2; }
for u in "$SITE" "$API"; do
  valid_url "$u" || { echo "not a valid address: $u (expected http(s)://name[:port])" >&2; exit 2; }
  port=$(printf '%s' "$u" | sed -nE 's#^https?://[^:/]+:([0-9]+)/?$#\1#p')
  if [ -n "$port" ] && { [ "$port" -lt 1 ] || [ "$port" -gt 65535 ]; }; then echo "port out of range in $u" >&2; exit 2; fi
done
SITE="${SITE%/}"; API="${API%/}"
printf '%s' "$PROJECT" | grep -Eq '^[a-z0-9][a-z0-9_-]{0,62}$' || { echo "invalid --project" >&2; exit 2; }
[ -f "$ENV_FILE" ] || { echo "$ENV_FILE not found (run from the deploy folder, or pass --env)" >&2; exit 1; }

current() { grep -E "^$1=" "$ENV_FILE" | head -n1 | cut -d= -f2- || true; }
echo "SITE_URL:         $(current SITE_URL) -> $SITE"
echo "API_EXTERNAL_URL: $(current API_EXTERNAL_URL) -> $API"
if [ "$DRY" = 1 ]; then echo "dry run: nothing changed"; exit 0; fi

umask 077
backup="$ENV_FILE.bak-$(date +%Y%m%d-%H%M%S)"
cp -p "$ENV_FILE" "$backup" && chmod 600 "$backup"
tmp=$(mktemp "$ENV_FILE.XXXXXX")
trap 'rm -f "$tmp"' EXIT
# Replace the two keys (or append them); every other line is copied unchanged.
awk -v site="$SITE" -v api="$API" '
  /^SITE_URL=/ { if (!s) print "SITE_URL=" site; s=1; next }
  /^API_EXTERNAL_URL=/ { if (!a) print "API_EXTERNAL_URL=" api; a=1; next }
  { print }
  END { if (!s) print "SITE_URL=" site; if (!a) print "API_EXTERNAL_URL=" api }
' "$ENV_FILE" > "$tmp"
chmod 600 "$tmp"
mv "$tmp" "$ENV_FILE"
trap - EXIT
echo "saved; previous file kept as $backup"

if [ "$RESTART" = 1 ]; then
  command -v docker >/dev/null || { echo "docker not found: restart auth, gateway, functions and web yourself" >&2; exit 1; }
  docker compose -p "$PROJECT" --env-file "$ENV_FILE" up -d --no-deps auth gateway functions web
  echo "restarted auth, gateway, functions and web"
fi
echo "next: point each agent at $API (monisys-agent --configure --server-url $API --api-key <key>)"
