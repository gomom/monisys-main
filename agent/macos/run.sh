#!/usr/bin/env bash
# One-command install + background start for the MoniSys macOS agent.
# Usage: ./run.sh          (or via launchd, see README.md)
set -uo pipefail
cd "$(dirname "$0")"

PIDFILE="agent.pid"
LOGDIR="logs"
LOGFILE="$LOGDIR/agent.log"
mkdir -p "$LOGDIR"

if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE" 2>/dev/null)" 2>/dev/null; then
    echo "Agent already running (PID $(cat "$PIDFILE")). Run ./stop.sh first to restart."
    exit 0
fi

echo "Installing requirements..."
INSTALLED=0

if [ ! -d ".venv" ]; then
    python3 -m venv .venv 2>/dev/null || true
fi

if [ -d ".venv" ] && [ ! -f ".venv/bin/pip" ]; then
    # Partial/broken venv — don't keep it around.
    rm -rf .venv
fi

if [ -d ".venv" ] && [ -f ".venv/bin/pip" ]; then
    if .venv/bin/pip install -q -r requirements.txt; then
        PYTHON=".venv/bin/python3"
        INSTALLED=1
    fi
fi

if [ "$INSTALLED" -eq 0 ]; then
    echo "venv unavailable or install failed — trying pip3 --user instead."
    if command -v pip3 >/dev/null && pip3 install -q --user -r requirements.txt; then
        PYTHON="python3"
        INSTALLED=1
    fi
fi

if [ "$INSTALLED" -eq 0 ]; then
    echo "pip install failed. Make sure Xcode Command Line Tools + a python3 with"
    echo "pip are installed (e.g. 'brew install python3'), then re-run this script."
    PYTHON="python3"
fi

echo "Starting agent in background..."
# Run in a subshell that resets SIGINT/SIGTERM to their default disposition
# before exec'ing python: bash ignores SIGINT for background (`&`) jobs launched
# from a non-interactive script, and that ignored disposition is otherwise
# inherited by the child process — which would silently defeat stop.sh's
# graceful SIGINT shutdown (agent.py relies on catching KeyboardInterrupt).
( trap - INT TERM; exec "$PYTHON" -u agent.py ) >> "$LOGFILE" 2>&1 &
echo $! > "$PIDFILE"
disown
sleep 1

if kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
    echo "Agent started (PID $(cat "$PIDFILE")). Logs: $LOGFILE"
    echo "Note: the first screenshot attempt will need Screen Recording permission"
    echo "granted to this terminal/Python in System Settings, then a restart."
else
    echo "Agent failed to start — check $LOGFILE"
    exit 1
fi
