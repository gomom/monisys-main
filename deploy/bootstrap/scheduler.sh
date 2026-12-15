#!/usr/bin/env bash
# Calls the server's two timed functions: notify-run every minute, retention-run every hour (first
# after 5 minutes). Replaces the host's systemd timers in the install package. A failed run is
# logged and tried again next time. The secret goes through a private header file, never argv.
set -uo pipefail

die() { echo "[scheduler] ERROR: $*" >&2; exit 1; }
API_URL="${API_URL:-http://gateway:8000}"
[[ "$API_URL" =~ ^https?://[A-Za-z0-9.:-]+$ ]] || die "invalid API_URL"
[[ "${CRON_SECRET:-}" =~ ^[A-Za-z0-9._-]{32,}$ ]] || die "CRON_SECRET is missing or shorter than 32 characters (see .env)"

tmp="$(umask 077 && mktemp -d)" || die "cannot create a temporary folder"
trap 'rm -rf "$tmp"; exit 0' TERM INT
( umask 077; printf 'x-cron-secret: %s\n' "$CRON_SECRET" > "$tmp/headers" ) || die "cannot write the header file"
unset CRON_SECRET

run() { # function, timeout: prints one line only when there is something to say
  local code summary
  code=$(curl -sS --max-time "$2" -o "$tmp/body" -w '%{http_code}' -X POST -H @"$tmp/headers" "$API_URL/functions/v1/$1" 2>"$tmp/err") \
    || { echo "[scheduler] $1 failed: $(head -c 200 "$tmp/err")" >&2; return; }
  summary=$(jq -c 'with_entries(select(.key | IN("status", "claimed", "sent", "failed", "counts", "errors", "error")))' "$tmp/body" 2>/dev/null || echo '{}')
  if [[ "$code" != 200 ]]; then echo "[scheduler] $1: HTTP $code $summary" >&2
  elif [[ "$1" == retention-run || "$(jq -r '.claimed // 0' "$tmp/body" 2>/dev/null)" != 0 ]]; then echo "[scheduler] $1: $summary"; fi
}

# Sleep in the background, so a stop request is handled at once.
pause() { sleep "$1" & wait $!; }
echo "[scheduler] started"
pause 30
next_retention=$((SECONDS + 270))
while :; do
  start=$SECONDS
  run notify-run 70
  if (( SECONDS >= next_retention )); then run retention-run 120; next_retention=$((SECONDS + 3600)); fi
  left=$(( 60 - (SECONDS - start) )); (( left < 1 )) && left=1
  pause "$left"
done
