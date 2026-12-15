#!/bin/bash
# Removes the MoniSys agent: sudo bash uninstall.sh
set -euo pipefail
[ "$(id -u)" -eq 0 ] || { echo "run with sudo" >&2; exit 1; }
LABEL=com.monisys.agent
for uid in $(ps -axo uid=,comm= | awk '/loginwindow/ {print $1}' | sort -u); do
  launchctl bootout "gui/$uid/$LABEL" 2>/dev/null || true
done
rm -f "/Library/LaunchAgents/$LABEL.plist"
rm -rf "/Library/Application Support/MoniSys"
pkgutil --forget com.monisys.agent 2>/dev/null || true
echo "MoniSys agent removed (per-user logs remain in ~/Library/Logs/MoniSys)."
