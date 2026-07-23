# MoniSys Agent — Linux

Best-effort Linux port of the macOS/Windows monitoring agents. Same event model and
wire format (posts to the `agent-ingest` Supabase edge function), with these
platform-specific implementations:

| Feature | Implementation |
|---|---|
| Idle detection | `xprintidle` (X11), falls back to `loginctl` (systemd-logind) `IdleSinceHint` |
| Session / lock detection | `loginctl show-session` (`Name`, `LockedHint`) |
| USB device enumeration | `/sys/bus/usb/devices` (no external tool needed) |
| USB volume ejection | `udisksctl` (falls back to `umount`) |
| Active app / window | `xdotool` (preferred) or `xprop`, requires a running X11 session |
| Web activity / search queries | Read from browser history DBs (Chrome, Chromium, Brave, Edge, Firefox) — there is no cross-browser "active tab" API on Linux, so unlike macOS/Windows this agent does not track URLs in real time |
| Screenshots | `PIL.ImageGrab` — requires an active X11 session (`DISPLAY` set); on Wayland this generally requires an XWayland session |
| Installed/removed apps | `.desktop` entry diff in `/usr/share/applications` and `~/.local/share/applications`, plus package-manager process detection (apt/dpkg/snap/flatpak/dnf/yum/rpm/pacman/zypper) |

## Optional system packages

For full fidelity, install (Debian/Ubuntu names shown):

```bash
sudo apt install xdotool x11-utils udisks2 lsof
```

- `xdotool` — active window detection (app usage tracking)
- `x11-utils` (provides `xprop`) — fallback for active window detection
- `udisksctl` from `udisks2` — clean USB eject (usually already present on GNOME/KDE desktops)
- `lsof` — browser-download attribution

Without these, the agent degrades gracefully (same philosophy as the macOS/Windows
agents when a platform API is unavailable): heartbeat, file watching, USB
connect/disconnect, and browser-history-based web activity keep working regardless.

## Setup

Edit `config.json`:

- `server_url` — point at your Supabase instance's `agent-ingest` function, e.g.
  `http://SERVER_LAN_IP:54321/functions/v1/agent-ingest` (use the machine's actual
  LAN address, not `localhost`, unless the agent runs on the same host as Supabase).
- `api_key` — must match the `AGENT_API_KEY` secret configured on the server
  (defaults to `Ahmed@1985` for local/on-prem dev stacks, per the repo README).
- `company_id` — leave `""` for single-company deployments (the server assigns the
  first company automatically); set explicitly for multi-company deployments.
- `device_id` — set to something unique per machine (e.g. hostname).
- `username` — `"auto"` resolves the active local session's user via `loginctl`.

### Check-in frequency (`heartbeat_interval`, `activity_check_interval`, `send_interval`)

The heartbeat ping runs on its own background thread, independent from
everything else, so you can space it out (e.g. to 15 minutes) to cut down on
server chatter without slowing down USB blocklist enforcement or activity
sampling:

- `heartbeat_interval` (default `900` = 15 min) — how often the "device is
  online" heartbeat is sent. This is the only thing this setting controls.
- `activity_check_interval` (default `60`) — how often app usage, web
  activity, USB devices, and screenshots are sampled. Unaffected by
  `heartbeat_interval`.
- `send_interval` (default `15`) — how often queued events (file changes,
  idle/lock transitions, session changes, etc.) get flushed to the server,
  regardless of `batch_size`. Without this, low-traffic events could sit
  queued for a long time waiting for 10 events to accumulate.
- `idle_check_interval` (default `15`) — separately governs idle/lock
  polling; this is what detects sleep/wake (see below) and isn't affected by
  `heartbeat_interval` either.

**Sleep/wake:** there's no explicit "the machine went to sleep" event —
instead, while the machine is suspended the agent process is simply paused.
On wake, the next `idle_check_interval` tick calls `xprintidle`/`loginctl`
again, which reports the *entire* suspended duration as idle time. That
crosses `idle_threshold` (default 300s) immediately, so an `idle` transition
event fires within one `idle_check_interval` of waking (and an `active`
transition once the user returns) — reported to the server on the next
`send_interval` flush, not gated behind the 15-minute heartbeat.

## Run

### Quick start (foreground)

```bash
python3 agent.py
```

Requires `pip install -r requirements.txt` first (or the `apt` package
equivalents — see below). Stop with Ctrl+C; this flushes any queued events
before exiting.

### One-command background start

```bash
./run.sh
```

This installs `requirements.txt` (creates `.venv/` if `python3-venv` is
available, falls back to `pip3 install --user`, and if neither works prints
the exact `apt-get install python3-<pkg>` fallback command to run — same as
the "Optional system packages" section below), then starts the agent
detached in the background, logging to `logs/agent.log` and tracking its PID
in `agent.pid`.

```bash
./stop.sh      # sends SIGINT so the agent flushes queued events before exiting
```

`run.sh`/`stop.sh` are meant for a quick background start (survives your SSH
session ending, does **not** survive a reboot). For a deployment that should
come back automatically after a reboot or crash, install it as a systemd
service instead:

### Run as a systemd service (persistent, survives reboot)

Install as a **user service**, not a system-wide root service — idle
detection (`xprintidle`), active-window detection (`xdotool`/`xprop`), and
screenshots (`PIL.ImageGrab`) all need to reach the logged-in user's X11
session, which a root system service running before login doesn't have
access to.

1. Install requirements once (creates `.venv/`):
   ```bash
   cd agent/linux
   python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
   ```
   (or the `apt` package fallback from "Optional system packages" above if
   `venv` isn't available)

2. Create `~/.config/systemd/user/monisys-agent.service`:
   ```ini
   [Unit]
   Description=MoniSys monitoring agent
   After=graphical-session.target

   [Service]
   Type=simple
   WorkingDirectory=%h/monisys/agent/linux
   ExecStart=%h/monisys/agent/linux/.venv/bin/python3 -u agent.py
   Restart=on-failure
   RestartSec=10

   [Install]
   WantedBy=default.target
   ```
   Adjust `WorkingDirectory`/`ExecStart` to the actual path this repo is
   checked out to on this machine.

3. Enable it, and make it start at boot even before this user logs in
   interactively (`enable-linger`) so it survives logout/reboot:
   ```bash
   systemctl --user daemon-reload
   systemctl --user enable --now monisys-agent.service
   loginctl enable-linger "$USER"
   ```

4. Manage it:
   ```bash
   systemctl --user status monisys-agent.service
   systemctl --user restart monisys-agent.service
   systemctl --user stop monisys-agent.service     # sends SIGTERM, not SIGINT —
   # events queued at that instant may be lost (bounded by send_interval, default 15s)
   journalctl --user -u monisys-agent.service -f
   ```
