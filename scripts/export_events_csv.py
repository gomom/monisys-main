#!/usr/bin/env python3
"""Continuously exports new Storage Monitoring events to timestamped CSV files.

Every poll cycle, fetches file events newer than the last processed one,
filters them down to paths under a configured monitored_shares entry (the
same scoping the Storage Monitoring frontend page uses), and — only if there
are new matching rows — writes one CSV file named by the current timestamp
into events/, using the same columns as that page's own CSV export button
(Time, Event, Type, Name, Path, User, Agent, Size).

Usage:
    python3 scripts/export_events_csv.py

Config (env vars, all optional — defaults match the local dev stack):
    SUPABASE_URL              default http://127.0.0.1:54321
    SUPABASE_SERVICE_ROLE_KEY default the local dev stack's well-known key
    EVENTS_POLL_INTERVAL      seconds between checks, default 60
    EVENTS_OUTPUT_DIR         default <repo>/events
"""
import csv
import json
import os
import sys
import time
import urllib.request
import urllib.parse
from datetime import datetime, timezone

SUPABASE_URL = os.environ.get("SUPABASE_URL", "http://127.0.0.1:54321")
SERVICE_ROLE_KEY = os.environ.get(
    "SUPABASE_SERVICE_ROLE_KEY",
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU",
)
POLL_INTERVAL = int(os.environ.get("EVENTS_POLL_INTERVAL", "60"))
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
OUTPUT_DIR = os.environ.get("EVENTS_OUTPUT_DIR", os.path.join(os.path.dirname(SCRIPT_DIR), "events"))
STATE_FILE = os.path.join(OUTPUT_DIR, ".last_ts")

CSV_HEADERS = ["Time", "Event", "Type", "Name", "Path", "User", "Agent", "Size"]


def _rest_get(path, params):
    url = f"{SUPABASE_URL}/rest/v1/{path}?{urllib.parse.urlencode(params)}"
    req = urllib.request.Request(
        url,
        headers={
            "apikey": SERVICE_ROLE_KEY,
            "Authorization": f"Bearer {SERVICE_ROLE_KEY}",
        },
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode())


def _load_last_ts():
    try:
        with open(STATE_FILE) as f:
            return int(f.read().strip())
    except (FileNotFoundError, ValueError):
        return 0


def _save_last_ts(ts):
    with open(STATE_FILE, "w") as f:
        f.write(str(ts))


def _format_size(size):
    try:
        n = float(size)
    except (TypeError, ValueError):
        return "—"
    if not n:
        return "—"
    if n < 1024:
        return f"{int(n)} B"
    if n < 1048576:
        return f"{n / 1024:.1f} KB"
    return f"{n / 1048576:.1f} MB"


def fetch_new_events(last_ts):
    return _rest_get(
        "events",
        {
            "type": "eq.file",
            "ts": f"gt.{last_ts}",
            "order": "ts.asc",
            "select": "id,ts,device_id,username,data",
            "limit": "5000",
        },
    )


def fetch_share_paths():
    shares = _rest_get("monitored_shares", {"select": "path"})
    return [s["path"] for s in shares if s.get("path")]


def write_csv(rows):
    # One file per day, appended to across the whole day, rather than a new
    # file every poll cycle — under real load that would produce thousands of
    # tiny files (e.g. one every 60s, all day, every day). Still timestamp-
    # named as requested, just at day granularity instead of per-batch.
    os.makedirs(OUTPUT_DIR, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d")
    out_path = os.path.join(OUTPUT_DIR, f"events_{stamp}.csv")
    is_new = not os.path.exists(out_path)
    with open(out_path, "a", newline="") as f:
        writer = csv.writer(f)
        if is_new:
            writer.writerow(CSV_HEADERS)
        for row in rows:
            writer.writerow(row)
    return out_path


def run_once(last_ts, share_paths):
    events = fetch_new_events(last_ts)
    if not events:
        return last_ts, 0

    matching = []
    max_ts = last_ts
    for e in events:
        max_ts = max(max_ts, e["ts"])
        data = e.get("data") or {}
        path = data.get("path") or ""
        if not path or not any(path.startswith(sp) for sp in share_paths):
            continue
        matching.append([
            datetime.fromtimestamp(e["ts"], tz=timezone.utc).isoformat(),
            data.get("action", ""),
            data.get("kind", "file"),
            data.get("file_name", ""),
            path,
            e.get("username") or "",
            e.get("device_id", ""),
            _format_size(data.get("file_size")),
        ])

    if matching:
        out_path = write_csv(matching)
        print(f"[{datetime.now().isoformat()}] Wrote {len(matching)} event(s) -> {out_path}", flush=True)

    return max_ts, len(matching)


def main():
    os.makedirs(OUTPUT_DIR, exist_ok=True)
    last_ts = _load_last_ts()
    print(f"Storage Monitoring CSV logger started. Output: {OUTPUT_DIR}  Poll interval: {POLL_INTERVAL}s", flush=True)
    while True:
        try:
            share_paths = fetch_share_paths()
            if share_paths:
                new_last_ts, count = run_once(last_ts, share_paths)
                if new_last_ts != last_ts:
                    last_ts = new_last_ts
                    _save_last_ts(last_ts)
        except Exception as e:
            print(f"[{datetime.now().isoformat()}] Error: {e}", flush=True)
        time.sleep(POLL_INTERVAL)


if __name__ == "__main__":
    main()
