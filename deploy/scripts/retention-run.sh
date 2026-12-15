#!/usr/bin/env bash
# Trigger one retention run (see docs/operations/retention.md). Used by the systemd timer.
# Reads CRON_SECRET from deploy/.env; the secret is passed via a 0600 header file, never on the
# command line (so it does not show up in `ps`). Exits non-zero when the run fails or is partial,
# so the timer's service shows as failed in `systemctl --user status`.
set -euo pipefail

DEPLOY_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="${ENV_FILE:-$DEPLOY_DIR/.env}"
[[ -r "$ENV_FILE" ]] || { echo "retention: cannot read $ENV_FILE" >&2; exit 1; }

read_env() { grep -E "^$1=" "$ENV_FILE" | tail -1 | cut -d= -f2- | tr -d '"'"'"; }
SECRET="$(read_env CRON_SECRET)"
PORT="$(read_env GATEWAY_PORT)"
API_URL="${RETENTION_API_URL:-http://127.0.0.1:${PORT:-8000}}"
[[ ${#SECRET} -ge 32 ]] || { echo "retention: CRON_SECRET missing or shorter than 32 characters" >&2; exit 1; }
[[ "$API_URL" =~ ^https?://[A-Za-z0-9.:-]+$ ]] || { echo "retention: invalid API URL" >&2; exit 1; }

tmp="$(umask 077 && mktemp -d "${XDG_RUNTIME_DIR:-/tmp}/monisys-retention.XXXXXX")"
trap 'rm -rf "$tmp"' EXIT
printf 'x-cron-secret: %s\n' "$SECRET" > "$tmp/headers"

code=$(curl -sS --max-time 120 --retry 2 --retry-delay 10 --retry-connrefused \
  -o "$tmp/body" -w '%{http_code}' -X POST -H @"$tmp/headers" \
  "$API_URL/functions/v1/retention-run") || { echo "retention: request failed (network)" >&2; exit 1; }

status=$(jq -r '.status // "unknown"' "$tmp/body" 2>/dev/null || echo "unparseable")
summary=$(jq -c '{run_id, status, counts, errors: (.errors // [] | .[:5])}' "$tmp/body" 2>/dev/null || echo "{}")
echo "retention: HTTP $code $summary"
[[ "$code" == "200" && "$status" == "success" ]] || exit 1
