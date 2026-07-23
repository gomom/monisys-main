# MoniSys Agent — macOS

Full-featured macOS monitoring agent (idle via `ioreg`, session/lock via console-user
+ CGSession checks, active app/browser tab via AppleScript, USB via
`system_profiler`/`diskutil`). Posts to the `agent-ingest` Supabase edge function.

## Setup

Edit `config.json`:

- `server_url` — point at your Supabase instance's `agent-ingest` function, e.g.
  `http://SERVER_LAN_IP:54321/functions/v1/agent-ingest` (use the machine's actual
  LAN address, not `localhost`, unless the agent runs on the same host as Supabase).
- `api_key` — must match the `AGENT_API_KEY` secret configured on the server
  (defaults to `Ahmed@1985` for local/on-prem dev stacks, per the repo README).
- `company_id` — leave `""` for single-company deployments (the server assigns the
  first company automatically); set explicitly for multi-company deployments.
- `device_id` — set to something unique per machine.
- `username` — `"auto"` resolves the console user even when the agent runs as root
  (e.g. via `launchd`).

### Check-in frequency (`heartbeat_interval`, `activity_check_interval`, `send_interval`)

The heartbeat ping runs on its own background thread, independent from
everything else, so you can space it out (e.g. to 15 minutes) to cut down on
server chatter without slowing down USB blocklist enforcement or activity
sampling:

- `heartbeat_interval` (default `900` = 15 min) — how often the "device is
  online" heartbeat is sent. This is the only thing this setting controls.
- `activity_check_interval` (default `60`) — how often app usage, web/browser
  tab, USB devices, and screenshots are sampled. Unaffected by
  `heartbeat_interval`.
- `send_interval` (default `15`) — how often queued events (file changes,
  idle/lock transitions, session changes, etc.) get flushed to the server,
  regardless of `batch_size`. Without this, low-traffic events could sit
  queued for a long time waiting for 10 events to accumulate.
- `idle_check_interval` (default `15`) — separately governs idle/lock
  polling; this is what detects sleep/wake (see below) and isn't affected by
  `heartbeat_interval` either.

**Sleep/wake:** there's no explicit "the machine went to sleep" event —
instead, while the Mac is asleep the agent process is simply paused. On wake,
the next `idle_check_interval` tick calls `ioreg`/`CGSession` again, which
reports the *entire* suspended duration as idle time. That crosses
`idle_threshold` (default 300s) immediately, so an `idle` transition event
fires within one `idle_check_interval` of waking (and an `active` transition
once the user returns) — reported to the server on the next `send_interval`
flush, not gated behind the 15-minute heartbeat.

## Run

### Quick start (foreground)

```bash
python3 agent.py
```

Requires `pip install -r requirements.txt` first. The first screenshot
capture will prompt for Screen Recording permission (System Settings →
Privacy & Security → Screen Recording) — grant it to your terminal (or the
packaged binary) and restart the agent. Stop with Ctrl+C; this flushes any
queued events before exiting.

### One-command background start

```bash
./run.sh
```

Installs `requirements.txt` (creates `.venv/`, falls back to
`pip3 install --user`), then starts the agent detached in the background,
logging to `logs/agent.log` and tracking its PID in `agent.pid`.

```bash
./stop.sh      # sends SIGINT so the agent flushes queued events before exiting
```

`run.sh`/`stop.sh` are meant for a quick background start (survives your
terminal closing, does **not** survive a reboot/logout). For a deployment
that should come back automatically, install it as a launchd LaunchAgent:

### Run as a launchd service (persistent, survives reboot/logout)

Use a **LaunchAgent** (per-user, runs inside the user's GUI session), not a
LaunchDaemon (system-wide, runs as root with no GUI session) — AppleScript
(active app/browser tab) and screenshot capture both need the logged-in
user's session.

1. Install requirements once (creates `.venv/`):
   ```bash
   cd agent/macos
   python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
   ```

2. Create `~/Library/LaunchAgents/com.monisys.agent.plist`:
   ```xml
   <?xml version="1.0" encoding="UTF-8"?>
   <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN"
     "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
   <plist version="1.0">
   <dict>
     <key>Label</key><string>com.monisys.agent</string>
     <key>ProgramArguments</key>
     <array>
       <string>/Users/YOUR_USER/monisys/agent/macos/.venv/bin/python3</string>
       <string>-u</string>
       <string>agent.py</string>
     </array>
     <key>WorkingDirectory</key><string>/Users/YOUR_USER/monisys/agent/macos</string>
     <key>RunAtLoad</key><true/>
     <key>KeepAlive</key><true/>
     <key>StandardOutPath</key><string>/Users/YOUR_USER/monisys/agent/macos/logs/agent.log</string>
     <key>StandardErrorPath</key><string>/Users/YOUR_USER/monisys/agent/macos/logs/agent.log</string>
   </dict>
   </plist>
   ```
   Replace `/Users/YOUR_USER/monisys/...` with the actual checkout path on
   this machine, and create the `logs/` directory first (`mkdir -p logs`).

3. Load and start it:
   ```bash
   launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.monisys.agent.plist
   ```
   (On very old macOS versions without `bootstrap`, use
   `launchctl load ~/Library/LaunchAgents/com.monisys.agent.plist` instead.)

4. Manage it:
   ```bash
   launchctl print gui/$(id -u)/com.monisys.agent   # status
   launchctl kickstart -k gui/$(id -u)/com.monisys.agent   # restart
   launchctl bootout gui/$(id -u) ~/Library/LaunchAgents/com.monisys.agent.plist   # stop + unload
   ```
   `KeepAlive` means launchd restarts it automatically if it exits; `bootout`
   sends a hard stop (not SIGINT), so events queued at that instant may be
   lost (bounded by `send_interval`, default 15s).
