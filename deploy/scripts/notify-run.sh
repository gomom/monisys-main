#!/usr/bin/env bash
# Trigger one notification run (see docs/operations/notifications.md). Used by the systemd timer
# every minute. Reads CRON_SECRET from deploy/.env; the secret is passed via a 0600 header file,
# never on the command line. Exits non-zero when the run fails, so the timer shows as failed.
set -euo pipefail

DEPLOY_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="${ENV_FILE:-$DEPLOY_DIR/.env}"
[[ -r "$ENV_FILE" ]] || { echo "notify: cannot read $ENV_FILE" >&2; exit 1; }

read_env() { grep -E "^$1=" "$ENV_FILE" | tail -1 | cut -d= -f2- | tr -d '"'"'"; }
SECRET="$(read_env CRON_SECRET)"
PORT="$(read_env GATEWAY_PORT)"
API_URL="${NOTIFY_API_URL:-http://127.0.0.1:${PORT:-8000}}"
[[ ${#SECRET} -ge 32 ]] || { echo "notify: CRON_SECRET missing or shorter than 32 characters" >&2; exit 1; }
[[ "$API_URL" =~ ^https?://[A-Za-z0-9.:-]+$ ]] || { echo "notify: invalid API URL" >&2; exit 1; }

tmp="$(umask 077 && mktemp -d "${XDG_RUNTIME_DIR:-/tmp}/monisys-notify.XXXXXX")"
trap 'rm -rf "$tmp"' EXIT
printf 'x-cron-secret: %s\n' "$SECRET" > "$tmp/headers"

code=$(curl -sS --max-time 70 -o "$tmp/body" -w '%{http_code}' -X POST -H @"$tmp/headers" \
  "$API_URL/functions/v1/notify-run") || { echo "notify: request failed (network)" >&2; exit 1; }
summary=$(jq -c '{claimed, sent, failed, errors: (.errors // [] | .[:3])}' "$tmp/body" 2>/dev/null || echo "{}")
# Quiet when there was nothing to do; one line otherwise (journald).
[[ "$(jq -r '.claimed // 0' "$tmp/body" 2>/dev/null)" == "0" && "$code" == "200" ]] || echo "notify: HTTP $code $summary"
[[ "$code" == "200" ]] || exit 1
