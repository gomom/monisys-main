#!/usr/bin/env bash
# Stops the agent started by run.sh. Uses SIGINT (not SIGTERM/kill -9) so the
# agent's finally-block flushes any queued events before exiting.
set -uo pipefail
cd "$(dirname "$0")"

PIDFILE="agent.pid"

if [ ! -f "$PIDFILE" ]; then
    echo "No $PIDFILE found — is the agent running via run.sh?"
    exit 1
fi

PID="$(cat "$PIDFILE")"
if kill -0 "$PID" 2>/dev/null; then
    kill -INT "$PID"
    echo "Sent stop signal to PID $PID, waiting for it to flush and exit..."
    for _ in $(seq 1 10); do
        kill -0 "$PID" 2>/dev/null || break
        sleep 1
    done
    if kill -0 "$PID" 2>/dev/null; then
        echo "Still running after 10s — check logs/agent.log."
    else
        echo "Stopped."
        rm -f "$PIDFILE"
    fi
else
    echo "PID $PID not running. Removing stale pidfile."
    rm -f "$PIDFILE"
fi
