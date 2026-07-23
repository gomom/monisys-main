# MoniSys Agent — Windows

Full-featured Windows monitoring agent (idle via `GetLastInputInfo`, active
window/app via `win32gui`/`win32process`, USB via WMI, screenshots via
`PIL.ImageGrab`). Posts to the `agent-ingest` Supabase edge function.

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
- `username` — `"auto"` resolves the active logged-in user.

### Check-in frequency (`heartbeat_interval`, `send_interval`)

The Windows agent already runs its heartbeat on a dedicated background thread
(`_heartbeat_worker`), separate from app/web/USB/screenshot collection (those
run every ~1s loop tick, governed by their own `idle_check_interval` /
`usb_check_interval` / `session_check_interval`). So you can space out the
heartbeat (e.g. to 15 minutes) purely by raising `heartbeat_interval` — it
won't slow down USB blocklist enforcement or activity sampling:

- `heartbeat_interval` (default `900` = 15 min) — how often the "device is
  online" heartbeat is sent.
- `send_interval` (default `15`) — how often queued events flush to the
  server regardless of `batch_size`, so low-traffic events (idle/lock/session/
  file changes) don't sit queued waiting for 10 events to accumulate.

**Sleep/wake:** there's no explicit "the machine went to sleep" event —
instead, while Windows is asleep the agent process is simply paused. On wake,
the next idle check calls `GetLastInputInfo` again, which reports the *entire*
suspended duration as idle time. That crosses `idle_threshold` (default 300s)
immediately, so an `idle` transition event fires within one
`idle_check_interval` of waking (and an `active` transition once the user
returns) — reported to the server on the next `send_interval` flush, not
gated behind the 15-minute heartbeat.

## Run

### Quick start (foreground)

```powershell
cd agent\windows
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
python .venv\Scripts\pywin32_postinstall.py -install   # pywin32 needs this once per environment
python agent.py
```

Stop with Ctrl+C; this flushes any queued events before exiting.

### One-command background start

```powershell
powershell -ExecutionPolicy Bypass -File run.ps1
```

Installs `requirements.txt` into `.venv\` (falls back to the system
`python -m pip` if venv creation fails), runs the `pywin32` post-install step,
then starts the agent detached (hidden window) in the background, logging to
`logs\agent.log` and tracking its PID in `agent.pid`.

```powershell
powershell -ExecutionPolicy Bypass -File stop.ps1
```

**Note:** unlike the Linux/macOS `stop.sh`, `stop.ps1` does a hard
`Stop-Process` — Windows doesn't deliver a real Ctrl+C to a detached
background process without extra native-API plumbing, so the agent's
finally-block flush does not run here. Any events queued at that instant may
be lost, bounded by `send_interval` (default 15s).

`run.ps1`/`stop.ps1` are meant for a quick background start (survives your
terminal closing, does **not** survive a reboot/logoff). For a deployment
that should come back automatically, register it as a Scheduled Task:

### Run as a Scheduled Task (persistent, survives reboot)

Use a **Task Scheduler** task that runs "at log on", not a Windows Service —
a Session-0 service has no desktop/GUI access, which breaks active-window
detection (`win32gui`) and screenshot capture (`PIL.ImageGrab`).

1. Install requirements once:
   ```powershell
   cd agent\windows
   python -m venv .venv
   .venv\Scripts\pip.exe install -r requirements.txt
   .venv\Scripts\python.exe .venv\Scripts\pywin32_postinstall.py -install
   ```

2. Create the task (run as the user who'll be logged in, so it has desktop
   access — adjust the path to wherever this repo is checked out):
   ```powershell
   $action = New-ScheduledTaskAction -Execute "C:\monisys\agent\windows\.venv\Scripts\python.exe" `
       -Argument "-u agent.py" -WorkingDirectory "C:\monisys\agent\windows"
   $trigger = New-ScheduledTaskTrigger -AtLogOn
   $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
   Register-ScheduledTask -TaskName "MoniSys Agent" -Action $action -Trigger $trigger -Settings $settings
   ```

3. Manage it:
   ```powershell
   Start-ScheduledTask -TaskName "MoniSys Agent"      # start now without logging off/on
   Get-ScheduledTaskInfo -TaskName "MoniSys Agent"     # status
   Stop-ScheduledTask -TaskName "MoniSys Agent"        # hard stop, same caveat as stop.ps1
   Unregister-ScheduledTask -TaskName "MoniSys Agent" -Confirm:$false   # remove
   ```

Run `Register-ScheduledTask` from an elevated PowerShell if you want the task
visible/manageable for all users; a per-user task registered without
elevation works fine for a single-user machine.
