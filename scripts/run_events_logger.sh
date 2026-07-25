#!/usr/bin/env bash
# One-command background start for the Storage Monitoring CSV event logger.
# Usage: ./run_events_logger.sh
# Stdlib only (urllib/csv/json) — no pip install needed.
set -uo pipefail
cd "$(dirname "$0")"

PIDFILE="events_logger.pid"
LOGDIR="logs"
LOGFILE="$LOGDIR/events_logger.log"
mkdir -p "$LOGDIR"

if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE" 2>/dev/null)" 2>/dev/null; then
    echo "Events logger already running (PID $(cat "$PIDFILE")). Run ./stop_events_logger.sh first to restart."
    exit 0
fi

echo "Starting Storage Monitoring CSV logger in background..."
nohup python3 -u export_events_csv.py > "$LOGFILE" 2>&1 &
echo $! > "$PIDFILE"
sleep 1

if kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
    echo "Started (PID $(cat "$PIDFILE")). Logs: $LOGFILE  Output: ../events/"
else
    echo "Failed to start — check $LOGFILE"
    exit 1
fi
