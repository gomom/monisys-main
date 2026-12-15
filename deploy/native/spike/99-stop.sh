#!/usr/bin/env bash
# Stop every spike process (data stays in $SPIKE_RUN; delete that directory to reset).
. "$(dirname "$0")/env.sh"
for name in nginx functions storage rest auth; do
  pidf="$SPIKE_RUN/pids/$name"
  if [[ -f "$pidf" ]] && kill -0 "$(cat "$pidf")" 2>/dev/null; then kill "$(cat "$pidf")" && echo "stopped $name"; fi
  rm -f "$pidf"
done
"$PGBIN/pg_ctl" -D "$SPIKE_RUN/pgdata" -m fast stop >/dev/null 2>&1 && echo "stopped postgres" || true
