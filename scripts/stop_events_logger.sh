#!/usr/bin/env bash
# Stops the CSV logger started by run_events_logger.sh.
set -uo pipefail
cd "$(dirname "$0")"

PIDFILE="events_logger.pid"

if [ ! -f "$PIDFILE" ]; then
    echo "No $PIDFILE found — is the logger running via run_events_logger.sh?"
    exit 1
fi

PID="$(cat "$PIDFILE")"
if kill -0 "$PID" 2>/dev/null; then
    kill "$PID"
    echo "Stopped PID $PID."
else
    echo "PID $PID not running."
fi
rm -f "$PIDFILE"
