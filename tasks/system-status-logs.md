# Agent reliability + System Status / Log System — plan

Date: 2026-12-09. Scope: `monisys-agent` (Python, v4.5/4.6) and `monisys-main` (Supabase + React).
Agent paths are relative to `~/Music/monisys-agent/`; web paths to `~/Documents/monisys-main/`.

Everything in Part 1 comes from reading the code; none of it has been measured on a real device yet.
Each item lists how to confirm it on a machine before fixing it. Figures marked *est.* are estimates.

---

## Part 1 — Why agents go offline and why they use too much CPU, memory and disk

### 1.0 How the agent loop works

`MonitoringAgent.run()` (`monisys_agent/agent.py:1091`) is **one thread** that both collects data and sends it.
Each pass runs whichever collectors are due, then `send_events()` (sync HTTP), then `self._stop.wait(5)`.
Watchdog file observers run in their own threads and call `add_event()`.
Online = a check-in within the last 3 min (`docs/operations/reports-and-status.md`), so the main thread can stall for at most about 2 min before the dashboard shows the device offline.

### 1.1 Disconnects ("goes offline after a while")

| # | Root cause | Where | How to confirm | Fix |
|---|---|---|---|---|
| D1 | **Scheduling uses the wall clock.** `now = time.time()`, and every interval check is `now - last_x >= interval`. If the clock steps **backward** (NTP correction after sleep, VM resume, manual change, a bad RTC on a domain PC), every delta goes negative. No heartbeats or sends happen until the clock catches up with the old value, which can take minutes to hours. | `agent.py:1104-1149` | `agent.log` has a gap in `[OK] Sent` lines with no errors around it. Windows: Event Viewer → System, *Kernel-General* ID 1 (time changed). macOS: `log show --last 1d --predicate 'process == "timed"'`. Repro: start the agent, then `date -s "-10 min"`. | Use `time.monotonic()` for every interval and keep `time.time()` only for event `ts`. Unit test: fake clock steps back 1 h, heartbeat still fires within 60 s. |
| D2 | **Sending blocks the collect loop.** `send_events()` defaults to 3 attempts × (30 s `request_timeout` + 10 s `retry_delay`), i.e. **up to ~120 s per pass**. The next pass retries the same way. A firewall that silently drops packets, a VPN going down or a captive portal turns that into back-to-back stalls, so no heartbeat gets collected either. `timeout=30` is per socket operation, not total, so a slow server can hold the request longer. | `agent.py:1058-1088`, `1148-1151` | Look for `[Retry n/3] ... ConnectTimeout/ReadTimeout` lines. Time between loop passes > 60 s (add a log of each pass's duration, see 1.4). Repro: block the server IP with a DROP rule (not REJECT). | Move sending to a **sender thread** with a bounded queue. Use `timeout=(5, 20)` (connect, read). Retry with exponential backoff plus jitter, capped at 5 min, and never block the collector. Give heartbeats a priority lane so they are never stuck behind a large batch. |
| D3 | **Batches get too large, then are dropped or time out.** Screenshots are carried as base64 in the event list. After the device has been offline, a batch can hold up to `max_events_buffer` (500) events, including dozens of screenshots. The server caps a batch at 20 screenshots, 5 MB per image and 25 MB per body (`supabase/functions/_shared/validation.ts:95`). Over those limits it answers 400/413, and the agent then **drops the whole batch, heartbeats included** (`agent.py:1077`). On a slow uplink a 10–25 MB POST hits the read timeout, the agent retries, and the cycle repeats. | `agent.py:1062-1088` | Look for `[DROP] server rejected the batch` lines. In the server log: `screenshots exceed` / `Payload too large`. | Split batches on the client by **bytes and screenshot count** (≤ 4 MB, ≤ 5 screenshots), and send heartbeats in their own small POST. |
| D4 | **Auth or license refusals look like a disconnect.** The API key never expires, but the server returns 401 (key rotated or deleted), 402 (license lapsed, or device over quota via `deviceRefusal`), 403 (`company_id` mismatch after a config edit) or 409 (device registered to another company). The agent `break`s, keeps the events and retries **every send interval, forever**, and the only trace is `[ERR] 402` in a local file. The server writes nothing an admin can see. | `agent.py:1080`; `agent-ingest/index.ts:58-85,185` | Agent log: `[ERR] 401/402/403/409`. Server: these responses are not recorded anywhere today, which is the gap the Log System closes (see 2.6). | Agent: add an `auth_blocked` state, back off to 15 min, show it in the setup window/tray, and keep collecting with a bounded buffer. Server: write a `warn` log row for every refusal, with device_id, code and a key fingerprint (never the key). |
| D5 | **Sleep, standby and OS throttling.** Windows Modern Standby cuts network access and suspends or throttles user processes. Windows 11 puts background processes in *Efficiency mode* (EcoQoS: lower clocks, coarser timers). The macOS session agent runs with `ProcessType=Background` (`macos/app/com.monisys.agent.session.plist`), so timers are coalesced and CPU is throttled. App Nap applies when it has a GUI process. After resume the clock may also step (see D1). | plists; Windows HKCU Run autostart | Windows: `powercfg /sleepstudy`, `powercfg /requests`, Event IDs Kernel-Power 42/107, Power-Troubleshooter 1. Task Manager → Details → *Efficiency mode* column. macOS: `pmset -g log \| grep -E "Sleep\|Wake\|DarkWake"`, Activity Monitor → *App Nap* column, `log show --predicate 'subsystem == "com.apple.launchd"'`. | Detect resume as `(wall Δ − monotonic Δ) > 30 s`, then send a heartbeat immediately and write an `info` log row `agent.resumed` with the sleep length. On the server, show *asleep* separately from *offline*: the last heartbeat before the gap is followed by `agent.resumed`. Don't fight throttling; just make sure the agent does nothing expensive while idle or locked (see R1). |
| D6 | **A call that never returns freezes the loop.** Windows USB scan uses WMI (`platforms/windows.py:256-305`) with **no timeout**. WMI can hang for minutes when the `winmgmt` service is busy or corrupted. On macOS, every `osascript` call blocks for up to its 5 s timeout while an Automation consent prompt is pending, and that happens many times per minute (see R4). `system_profiler SPUSBDataType` takes up to 10 s every 60 s. | as listed | `py-spy dump --pid <pid>` while the device shows offline: the main thread sits in `scan_usb_devices` / `subprocess.run`. A loop watchdog (1.4) catches this automatically. | Run slow collectors in a worker pool with `future.result(timeout=…)` and skip that collector for the pass if it times out. On Windows, replace the WMI USB scan with SetupAPI/registry calls or `WM_DEVICECHANGE` notifications. |
| D7 | **Crash and restart backoff.** If `agent.run()` raises within 10 min of starting, the runner doubles its backoff up to **300 s** (`runner.py:174-179`), so a crash at startup becomes 5 min offline per cycle. Memory growth (R5) can also lead to an OS kill (macOS jetsam, or Windows when commit is exhausted). | `runner.py` | `agent.log`: `agent crashed` + traceback, then `restarting in 300s`. macOS: `log show --predicate 'eventMessage contains "jetsam"'`. | Cap backoff at 60 s for the first 3 restarts. Write the crash to the Log System (error + stack). Include RSS in the heartbeat (1.4). |

### 1.2 Excessive CPU, memory and disk use

| # | Root cause | Where | Cost (*est.*) | How to confirm | Fix |
|---|---|---|---|---|---|
| R1 | **Three full process-table scans every 5 s**, two of them with `open_files`. `psutil.process_iter(["name", "open_files", ...])` **prefetches `open_files` for every process before** the name filter runs. `open_files` is psutil's most expensive call: Windows walks the system handle table, macOS calls `proc_pidinfo` for each file descriptor. Then `collect_installer_activity` does a third scan for `exe` + `cmdline`. | `agent.py:808-855, 873-925, 965-996`; loop `1136-1140` | With browsers open: tens to hundreds of ms per scan × 3 scans per 5 s ≈ **3–15 % of one core, continuously**. | `py-spy top --pid <pid>`: `psutil` / `_psutil_windows.proc_open_files` at the top. Windows: Process Explorer → Threads. | Iterate with `["name"]` only, and call `proc.open_files()` only for processes whose name matches. Keep a pid→name cache. Raise the interval to 15–30 s. Skip these scans entirely while the user is idle or the screen is locked. Merge the three scans into one pass. |
| R2 | **Browser history DBs are copied every minute.** `_collect_web_from_history` runs `shutil.copy2` on **every profile's** `History` / `places.sqlite` / `History.db` every 60 s, whether or not it changed. On Windows, `get_browser_url` copies again whenever the file changed, which is every 10 s while browsing, because `collect_search_queries` calls it (`platforms/windows.py:195-228`). Defender (or other antivirus) then scans each new file in `%TEMP%`, and that `MsMpEng` CPU gets blamed on the agent. **Correctness bug:** only the main file is copied. Firefox's `places.sqlite` runs in WAL mode, so recent visits that are still in `-wal` are missed. | `agent.py:676-715` | Chrome `History` is often 20–200 MB. 3 profiles × 50 MB/min ≈ **150 MB/min read + write ≈ 200 GB/day of SSD writes**. | Windows: Process Monitor, filter `Path contains _monisys_`. macOS: `sudo fs_usage -w -f filesys <pid> \| grep _monisys`. Check the size of the History file. | Skip a DB when its `(mtime, size)` hasn't changed since the last read. Copy the `-wal` file too, if present. Query `WHERE id > last_seen_id` instead of `LIMIT 15`. Share one copy between the URL lookup and the history scan. |
| R3 | **Installed apps are listed every 5 s.** Windows opens every subkey of 3 Uninstall hives (hundreds of keys), and macOS lists `/Applications`. | `agent.py:998`; `windows.py:352` | Small CPU cost, but constant registry I/O. | py-spy shows `installed_apps`. | Run every 5 min. On Windows, optionally use `RegNotifyChangeKeyValue`. |
| R4 | **macOS spawns many short-lived processes.** Every 10 s: `pgrep` + `osascript` for each running browser (search check). Every 60 s: `osascript` again for the active app, URL and title, plus `system_profiler SPUSBDataType` (0.5–3 s of CPU) and `diskutil`. Every 15 s: `ioreg` ×2, `stat`, `pgrep`. | `platforms/macos.py:87-140` | *est.* 20–40 spawns/min, each `osascript` 30–80 ms of CPU, plus `system_profiler`. | `sudo execsnoop` or `eslogger exec`, filtered by parent pid. | Use native APIs through pyobjc (check it's in `macos/requirements.in`): `NSWorkspace.frontmostApplication`, `CGEventSourceSecondsSinceLastEventType` for idle, `CGSessionCopyCurrentDictionary` for lock state, IOKit/DiskArbitration notifications for USB. Ask browsers for the URL only when the frontmost app is a browser. |
| R5 | **Memory leaks / unbounded growth.** `_upload_mtimes` is never pruned (`agent.py:876,915`), unlike `_known_uploads`. `_web_time_tracker` keeps one entry per domain forever (`649-661`). `_history_seen_ids` trims with `set(list(seen)[-200:])`, but sets have no order, so it keeps an arbitrary 200 and **re-sends old visits** (duplicate events). The event buffer holds base64 screenshots (100–400 KB each with several monitors at q60), up to 500 events. While offline that can reach **~100–200 MB RSS**, and the `json=` serialization in `requests` makes a second full copy at send time. | as listed | RSS grows steadily over days of uptime. Grows faster while offline. | `psutil.Process().memory_info().rss` in each heartbeat (1.4). `tracemalloc` snapshot diff behind a debug flag. macOS `vmmap --summary <pid>`; Windows Private Bytes in perfmon. | Prune `_upload_mtimes` together with `_known_uploads`, and expire `_web_time_tracker` entries after 1 h. Track seen visit ids as a high-water mark (`last_id`), not a set. **Spool screenshots to disk** (bounded dir, e.g. 200 MB, oldest deleted first) and keep only the path in the queue. Cap the queue in bytes, not events. |
| R6 | **A file burst in Downloads triggers a full process scan per file.** `on_created` in Downloads calls `_is_browser_download`, which does a full `process_iter(["name","open_files"])` (Windows) or runs `lsof` (macOS) **for each file**. Unzipping 1,000 files into Downloads means 1,000 scans and minutes at 100 % of one core. OneDrive-synced Documents/Desktop folders produce constant event floods, and each event costs a `stat` + `fnmatch`. | `agent.py:181-199, 239-248` | Spiky, minutes long. | Repro: extract a large zip into Downloads while running `py-spy top`. | Only check for a browser when the file just stopped being `.crdownload`/`.part`, which `on_moved` already handles. Otherwise cache the browser→open-files snapshot for 5 s. Rate-limit file events per directory. |
| R7 | **A new TCP/TLS connection for every request.** Module-level `requests.post/get` are used for each send (60 s), the blocklist fetch (60 s) and the update check. | `agent.py:587, 1035, 1059` | Small CPU cost; more load on proxies and the gateway. | Watch `netstat`/`nettop` for new connections each minute. | Use one `requests.Session` with an `HTTPAdapter(pool_maxsize=2)` and recreate it after network errors. |
| R8 | **Silent event loss.** `add_event` pops the oldest event when the buffer is full and logs nothing (`agent.py:494`). It's not a resource problem, but it hides the effect of D2–D4. | | | | Count dropped events by type and report the count in the heartbeat and the Log System. |

### 1.3 Diagnostic commands by OS

| Need | Windows | macOS |
|---|---|---|
| Live CPU by function | `py-spy top --pid N` | `py-spy top --pid N` (sudo), `sample N 10` |
| Stuck thread | `py-spy dump --pid N` | same |
| Memory | perfmon *Private Bytes*, *Handle Count*; `Get-Process monisys-agent \| select CPU,WS,PM,Handles` | `vmmap --summary N`, `footprint N` |
| Disk I/O | Process Monitor (filter by process name), Resource Monitor → Disk | `sudo fs_usage -w -f filesys N` |
| Network / timeouts | `Test-NetConnection host -Port 443`, `pktmon` | `nettop -p N`, `nc -vz host 443` |
| Sleep / throttling | `powercfg /sleepstudy`, Task Manager *Efficiency mode* | `pmset -g log`, Activity Monitor *App Nap* |
| Agent's own log | `%LOCALAPPDATA%\MoniSys\logs\agent.log` | `~/Library/Logs/MoniSys/agent.log`, `/Library/Logs/MoniSys/daemon.log` |

### 1.4 Self-instrumentation to add to the agent (feeds Part 2)

Add these fields to the `heartbeat` data every 60 s (`agent.py:928`), computed with psutil on the agent's own process:

| Field | Meaning |
|---|---|
| `agent_rss_mb`, `agent_cpu_pct` (5 min avg), `agent_threads`, `agent_handles` / `agent_fds` | resource footprint |
| `loop_max_ms`, `loop_p95_ms` | duration of the collect passes since the last heartbeat |
| `collector_ms` | `{name: max ms}` for collectors > 500 ms |
| `queue_events`, `queue_bytes`, `dropped_events` | backlog and loss |
| `send_fail_streak`, `last_send_ok_ts`, `last_http_status` | connectivity |
| `clock_jump_s`, `resumed_after_s` | D1 / D5 evidence |

**Loop watchdog:** a daemon thread checks a `last_pass_start` monotonic stamp. If a pass runs over 30 s, it captures the main thread's stack from `sys._current_frames()` and logs it as a `warn` with module `agent.loop` (see 2.6). Capture it once per stall, not repeatedly.

### 1.5 Phase 0 — agent fix order

Ordered by (impact on offline/CPU complaints) ÷ effort:

1. D1 monotonic scheduling (small change, removes a whole class of "offline" reports).
2. D2/D3 sender thread, `(5,20)` timeouts, byte-limited batches, separate heartbeat POST.
3. R1 process scan rewrite + idle/locked skip.
4. R2 history stat-gating + WAL copy; R3 interval.
5. R5 bounded state + screenshot spool.
6. 1.4 metrics + loop watchdog; R8 drop counter.
7. D4 `auth_blocked` state; D6 collector timeouts; R4 macOS native APIs (largest change, do last).

**Status 2026-12-09:**
- Done in `monisys-agent`: items 1–6, D6 (time-limited workers for USB/app/web/search collectors), D7 backoff, and the D4 backoff/logging. Tests are in `tests/test_reliability.py`.
- Not done: R4 (macOS native APIs); showing `auth_blocked` in the setup window or tray; a per-directory rate limit on file events (R6 only caches the browser lookup).
- Verified on Linux only. Windows and macOS builds have not been run.

Tests (`tests/test_core.py`): clock steps backward and the heartbeat still fires; a blocked sender doesn't stop collectors; `_upload_mtimes` / `_web_time_tracker` stay bounded after 10k inserts; a backlog with 30 screenshots is split into batches within server limits; a fake 402 leads to `auth_blocked` with 15 min backoff.

---

## Part 2 — System Status page with a Log System sub-page

### 2.0 Starting point

- `/admin/system-status` already exists (`src/pages/admin/AdminSystemStatus.tsx`), backed by RPCs `system_status` and `storage_estimate`. It shows agent counts, rollups, event rules, queues, retention and pg_cron jobs.
- `audit_events` is the append-only, hash-chained table for **who did what** (security/compliance). It is the wrong place for debug logs: it can't be updated, every insert pays for the hash chain, its retention is compliance-driven, and debug volume would drown real audit records. **Keep them separate.** Admin actions *on* logs (export, delete, debug toggle) go **to** `audit_events`.
- Server-side errors today go only to `console.error` in edge function containers (`agent-ingest/index.ts:438,453`). Postgres runs with `log_min_messages=fatal` (`deploy/docker-compose.yml`), which hides DB warnings and errors.
- `TabbedPage` (`src/components/layout/TabbedPage.tsx`) already provides tabs with the selected view kept in `?view=`.

### 2.1 Page structure

Convert `AdminSystemStatus` to `TabbedPage`, still at `/admin/system-status`:

| View (`?view=`) | Who | Content |
|---|---|---|
| `overview` (default) | company admin, platform admin | the current cards, jobs and storage, unchanged |
| `agents` | company admin, platform admin | per-device health table from the 1.4 metrics |
| `logs` | admin, auditor (read); admin (export); platform admin (delete) | the Log System |

### 2.2 Data model

Migration `supabase/migrations/20261212100000_system_logs.sql`. It is forward-only and idempotent (`IF NOT EXISTS`, `CREATE OR REPLACE`).

```sql
CREATE TABLE IF NOT EXISTS public.system_logs (
  id             bigint GENERATED ALWAYS AS IDENTITY,
  occurred_at    timestamptz NOT NULL,                 -- source clock
  received_at    timestamptz NOT NULL DEFAULT now(),   -- server clock (skew detection)
  company_id     uuid,                                 -- NULL = platform-wide (cron, infra); no FK, outlives company
  severity       smallint NOT NULL CHECK (severity IN (10,20,30,40,50)), -- debug/info/warn/error/critical
  source         text NOT NULL CHECK (source IN ('agent','edge','db','web','cron','infra')),
  module         text NOT NULL CHECK (module ~ '^[a-z][a-z0-9_.-]{0,63}$'),
  event          text CHECK (event IS NULL OR event ~ '^[a-z][a-z0-9_]*(\.[a-z0-9_]+){1,3}$'),
  message        text NOT NULL CHECK (length(message) BETWEEN 1 AND 2000),
  stack          text CHECK (stack IS NULL OR length(stack) <= 16000),
  correlation_id uuid,
  device_id      text CHECK (device_id IS NULL OR length(device_id) <= 128),
  agent_version  text CHECK (agent_version IS NULL OR length(agent_version) <= 64),
  actor_id       uuid,                                 -- web source only
  context        jsonb NOT NULL DEFAULT '{}'
                 CHECK (jsonb_typeof(context) = 'object' AND pg_column_size(context) <= 8192),
  fingerprint    text NOT NULL,                        -- sha1(source|module|event|normalized message)
  repeat_count   integer NOT NULL DEFAULT 1 CHECK (repeat_count >= 1),
  search         tsvector GENERATED ALWAYS AS
                 (to_tsvector('simple', module || ' ' || coalesce(event,'') || ' ' || message)) STORED,
  PRIMARY KEY (occurred_at, id)
) PARTITION BY RANGE (occurred_at);
```

- **Partitioning:** daily partitions. A pg_cron job `system-logs-partitions` (daily 00:05) creates the partitions for today+7 days and drops partitions older than 90 days. Dropping a partition costs nothing; `DELETE` at debug volume does not scale. There's also a `DEFAULT` partition so inserts with odd timestamps never fail, and the job raises a `warn` when it has rows.
- **Retention by severity** (stored in the existing retention settings, shown in Admin → Evidence & Retention): debug 3 d, info 14 d, warn 30 d, error and critical 90 d. Partition drops enforce 90 d. A batched `purge_system_logs()` added to `retention-run`'s `ROW_TYPES` loop deletes debug and info rows past their windows.
- **Indexes** (created on the parent, inherited by partitions):
  - `(company_id, occurred_at DESC, id DESC)` — the default listing
  - `(company_id, severity, occurred_at DESC) WHERE severity >= 30`
  - `(correlation_id) WHERE correlation_id IS NOT NULL`
  - `(company_id, device_id, occurred_at DESC) WHERE device_id IS NOT NULL`
  - `(company_id, module, occurred_at DESC)`
  - `GIN (search)`
- **Privileges:** `REVOKE ALL` from anon, authenticated and service_role. There is no direct table access: reads go through SECURITY DEFINER RPCs (2.4), and writes through `log_write()` (service_role only) or `log_client_event()` (authenticated, restricted).
- **RLS:** enabled, with a SELECT policy matching `audit_events`: `is_platform_admin() OR (company_id = get_user_company_id(auth.uid()) AND has_any_role('{admin,auditor}'))`. This is defense in depth under the RPCs.
- **Clock skew:** reject `occurred_at > now() + 24h` and `< now() - 30d`, the same rule as events (`futureSkewSeconds`). The UI marks rows where `|occurred_at - received_at| > 5 min`.
- **Dedup:** `log_write()` merges a row into an existing one with the same `(company_id, fingerprint, device_id)` inside a 60 s window: `repeat_count += n`, and `context.last_at` is updated. This is the only UPDATE allowed. It runs under a per-fingerprint advisory lock so concurrent writers don't race.

**Redaction (required, enforced in writer code on both sides, with tests):** strip `x-api-key` values, `Bearer …`, JWTs (`eyJ[\w-]+\.[\w-]+\.[\w-]+`), `password=…`, email addresses, and the server URL's query string. Never log window titles, URLs, screenshot data or file contents; these are monitoring data, not diagnostics. Identify a key only by `key_fp = sha256(key)[:8]`. One shared regex list in `_shared/redact.ts`, mirrored in `monisys_agent/redact.py`, with the same test vectors in both repos.

### 2.3 Write paths

| Source | Mechanism | Notes |
|---|---|---|
| **Edge functions** | New `supabase/functions/_shared/log.ts`: `withRequestLog(handler, {module})` wraps `Deno.serve` handlers. It reads `x-correlation-id` (accepted only if it's a valid UUID, otherwise `crypto.randomUUID()`), buffers rows during the request, flushes once at the end with a single `rpc('log_write', {rows})`, and echoes `x-correlation-id` in the response. | The logger must never throw. If the flush fails, it falls back to `console.error` (without the row contents). Max 50 rows per request. |
| **Agents** | Add an optional `logs: LogRow[]` (≤ 100 per request, ≤ 256 KB) to the **existing** agent-ingest POST, so there's no new endpoint or connection. Validate it separately from `events`. Logs bypass plan filtering, monitoring pauses and privacy rules because they're operational data, but they still pass redaction. | Server-side rate limit: 120 rows per device per minute. Excess rows are counted, and one `warn` row `ingest.logs_dropped` records the count. Logs sent while the license is invalid (402) are lost; that's accepted, and the server writes its own refusal row instead (2.6). |
| **Agent (Python)** | `RemoteLogHandler(logging.Handler)` keeps a bounded `deque` (500 rows / 256 KB, oldest dropped and counted). Default level WARNING. The sender thread (D2) drains it into the `logs` field. Replace the ~30 `print()` calls in `agent.py` with `log.<level>` calls, using module names `agent.sender`, `agent.collector.<name>`, `agent.platform`, `agent.loop`, `agent.runner`. | Each send batch gets a UUID `x-correlation-id`, which is reused on its retries, so one upload can be traced across agent and server. |
| **Remote debug level** | `rpc set_device_log_level(_device_id, _level, _minutes)` (admin only, 15–1440 min, audited as `device.log_level_set`). Stored on `devices` (`log_level`, `log_level_until`). Returned in the existing `get_blocklist` GET response as `log_level`, which the agent already polls every 60 s. | It expires automatically, so a forgotten DEBUG setting can't flood the table. |
| **Database / cron** | `log_write()` is callable from plpgsql jobs inside `EXCEPTION` blocks. `import_cron_failures()` (pg_cron, every minute) copies new `cron.job_run_details` rows with `status='failed'` into `system_logs` (source `cron`), tracking a `runid` watermark in a one-row state table. | A log row written inside a transaction that later rolls back is lost. That's why cron failures are imported after the fact rather than logged in-line. |
| **Web app** | Add `src/lib/client-log.ts`, a React `ErrorBoundary` at the app root, and `window` `error` / `unhandledrejection` handlers. Supabase calls that fail with a network error or a 5xx call `rpc log_client_event(...)`, warn and above only. | Server-side: `company_id` and `actor_id` are taken from `auth.uid()`, never from the client. Limit: 30 rows per user per minute (count in the last minute on `(actor_id, received_at)`). Message ≤ 500 chars, stack ≤ 8 KB. |
| **Infra (optional, phase 4)** | A Vector sidecar tails the Docker logs of gateway, auth, rest, realtime and storage, filters level ≥ warn, and POSTs to a new `log-ingest-infra` edge function with a shared secret (`company_id` NULL). Set Postgres `log_min_messages=warning` and `log_min_duration_statement=1000`, and ship those the same way. | Platform admins only. |

### 2.4 API (PostgREST RPCs + one edge function)

All RPCs are SECURITY DEFINER with `SET search_path = public` and start with an explicit role check that fails closed (`RAISE EXCEPTION ... USING ERRCODE='42501'`). Company admins and auditors are always forced to `company_id = get_user_company_id(auth.uid())`. Only platform admins see rows with `company_id IS NULL` and can pass `_company_id`. Execute is revoked from PUBLIC and anon and granted to authenticated.

| Endpoint | Params | Returns | Rules |
|---|---|---|---|
| `POST /rest/v1/rpc/system_logs_query` | `_from`, `_to` (required, range ≤ 31 d), `_severities smallint[]`, `_sources text[]`, `_modules text[]`, `_device_id`, `_correlation_id`, `_q` (≤ 200 chars, `websearch_to_tsquery('simple', _q)`), `_group boolean`, `_cursor jsonb {occurred_at,id}`, `_since_id bigint` (tail mode), `_limit` 1–500 (default 100), `_company_id` (platform admin) | `{rows: [...], next_cursor, truncated}` | Keyset pagination only, no OFFSET. `statement_timeout` of 5 s inside the function. `_group` returns one row per fingerprint with `count`, `first_at`, `last_at`. |
| `POST /rest/v1/rpc/system_logs_facets` | `_from`, `_to`, same filters minus the facet itself | `{by_severity, by_source, top_modules[20], top_devices[20], histogram: [{bucket, sev10..sev50}]}` | Bucket size: 1 min for ranges ≤ 2 h, 15 min for ≤ 2 d, 1 h for ≤ 7 d, 6 h beyond that. |
| `POST /rest/v1/rpc/system_logs_delete` | `_before timestamptz`, `_max_severity smallint`, `_reason text` (10–500 chars), `_company_id` | `{deleted}` | **Platform admin only.** Never deletes error/critical rows younger than 7 d. Batched (10k rows per call). Writes the audit event `system_logs.deleted` (filters, count, reason). |
| `POST /rest/v1/rpc/set_device_log_level` | `_device_id`, `_level`, `_minutes` | `{until}` | Company admin, own company's devices only. Audited. |
| `POST /rest/v1/rpc/agent_health` | `_sort` (`rss`, `cpu`, `loop`, `backlog`, `fails`, `last_seen`), `_limit` ≤ 500 | rows: device, user, version, last_seen, latest 1.4 metrics, flags | Reads the latest heartbeat for each device. Add a `device_health` table that agent-ingest upserts on each heartbeat, so this doesn't scan `events`. |
| `GET /functions/v1/system-logs-export` | same filters as `system_logs_query` + `format=csv\|ndjson` | streamed file | JWT required, admin role. Max 100k rows, read in keyset chunks of 2k. For CSV, cells starting with `= + - @` get a `'` prefix (same rule as `report_csv`). Writes the audit event `system_logs.exported` (filter shape and row count, never contents). |
| `POST /rest/v1/rpc/log_client_event` | `_severity` (30–50), `_module`, `_message`, `_stack`, `_correlation_id`, `_context` | `void` | See 2.3. |
| `log_write(rows jsonb)` | internal | `{inserted, merged, rejected}` | **service_role only**. Validates each row, redacts, dedups, and rejects the whole batch only on malformed JSON. |

Extend `system_status` with a `logs` block for the overview card: errors and criticals in the last hour and the last 24 h, the top 3 error fingerprints, the newest critical row, and an `agents_unhealthy` count from `device_health`.

**Live updates:** poll `system_logs_query(_since_id = max id seen)` every 5 s instead of using Supabase Realtime. Realtime `postgres_changes` checks RLS for every subscriber on every row, which is expensive at log volume. It also needs `publish_via_partition_root` on the publication. Polling is bounded and easier to reason about.

### 2.5 UI — Logs view

Files: `src/pages/admin/system-status/LogsView.tsx`, `AgentsHealthView.tsx`, `src/lib/system-logs.ts` (zod schemas, severity map, filter↔URL codec), `src/hooks/useSystemLogs.ts`.

- **Toolbar**
  - Time range: presets 15 m / 1 h / 24 h / 7 d / custom (≤ 31 d), shown in the company time zone.
  - Severity toggle chips with counts from facets. Default: warn and above.
  - Source select; module multi-select (from facets); device combobox; correlation-ID field (UUID check).
  - Search box: 300 ms debounce, at least 2 characters.
  - Live toggle.
  - Group repeats toggle.
  - Export menu (CSV / NDJSON, admin only).
  - "Clear view" sets the start time to *now* locally. It's non-destructive and kept in the URL.
  - "Delete logs…" (platform admin only) opens a dialog: before date, max severity, reason, and the user must type `DELETE`.
- **Histogram:** stacked bars by severity (recharts, already a dependency). Click a bar to zoom the range to it, drag to select a range.
- **Table:** time (ms precision, with a ⚠ when clock skew > 5 min), severity badge (icon + text, not color alone), source, module, device, a one-line message, ×N for repeats, and a correlation chip (click to filter by it).
  - Older rows load via "Load older" (keyset). At most 1,000 rows are kept rendered; beyond that, older rows are dropped from the top.
- **Expanded row:**
  - full message, stack in monospace with a copy button, pretty-printed `context`
  - "Same correlation ID" (filters to it)
  - "±5 min on this device"
  - "Set debug logging for this device (1 h)"
- **Live mode:** polls every 5 s. It pauses when `document.visibilityState === 'hidden'`, when a row is expanded, or when the user has scrolled away from the top, and shows "N new rows" to jump back. It stops after 30 min of no interaction.
- **URL state:** every filter lives in query params, so a pasted link reproduces the exact view for post-mortems.
- **Errors:** RPC `error.message` is shown in a toast or inline (CLAUDE.md convention), with a Retry button. Empty state: "No log entries match these filters".
- **Agents view:** a sortable table built from `agent_health`. It flags RSS > 300 MB, CPU > 15 % (5 min avg), `loop_max_ms` > 30 000, `queue_events` > 200, `send_fail_streak` ≥ 3, `clock_jump_s` ≠ 0 and an outdated version. Clicking a row opens the Logs view filtered to that device for the last 24 h.

### 2.6 Where to emit log entries

| Component | Module | What | Severity |
|---|---|---|---|
| `runner.py` | `agent.runner` | start (version, pid, config path); config invalid / reloaded; crash (stack); restart backoff | info / error |
| sender (new) | `agent.sender` | HTTP failure (status, error class, attempt, batch events/bytes, correlation id); entering or leaving `auth_blocked`; batch dropped (400/413, counts per type); recovered after N failures | warn / error / info |
| `add_event` | `agent.buffer` | events dropped because the buffer is full (counts per type, once a minute) | warn |
| loop watchdog | `agent.loop` | a pass over 30 s, with the main thread's stack | warn |
| collector wrapper | `agent.collector.<name>` | exception (once per fingerprint per hour, with stack); duration over 2 s | error / warn |
| platforms | `agent.platform` | WMI / osascript timeout; missing macOS permission (Screen Recording, Automation, Accessibility), once per run; eject failed | warn |
| resource self-check | `agent.resources` | RSS > 300 MB or CPU > 25 % over 5 min (include top `collector_ms`) | warn |
| power | `agent.power` | resume detected (`resumed_after_s`); clock jump (`clock_jump_s`) | info / warn |
| file observer | `agent.watch` | a watch path can't be added; observer thread died; USB volume watcher failed | warn |
| `mac/daemon.py` | `agent.mac.daemon` | registration result; IPC error; upload failure; queue size over the limit | info / warn |
| `agent-ingest` | `edge.ingest` | 401 (with `key_fp`), 402 (`license_inactive` / device quota), 403 mismatch, 409 device conflict, 400 (validation message), partial failure (currently line 438), screenshot storage failure, request > 5 s | warn / error |
| `storage-ingest`, `policy-bundle`, `evidence-url` | `edge.<fn>` | refusals, validation errors, unhandled exceptions | warn / error |
| `notify-run` | `edge.notify` | SMTP failure (host and code, never addresses); run that exhausted its retries | error |
| `retention-run` | `edge.retention` | its `errors[]`, counts purged per type | info / error |
| `cleanup-stale-sessions` | `edge.sessions` | number of devices reset to offline | info |
| `admin-create-user` | `edge.admin` | failure outcome (no email) | warn |
| pg_cron | `cron.<jobname>` | imported failures | error |
| rollups / event evaluator / `queue_due_reports` | `db.rollups`, `db.rules`, `db.reports` | per-rule errors, watermark stalled > 15 min | error / warn |
| web app | `web.<route>` | ErrorBoundary crash, unhandled rejection, 5xx/network RPC failure, session refresh failure | error / warn |

### 2.7 Delivery phases and acceptance

| Phase | Deliverable | Done when |
|---|---|---|
| 0 | Agent fixes (1.5) | Unit tests pass. On a test device: agent CPU < 2 % average while idle, no `_monisys_*` temp writes while history is unchanged, RSS flat over 24 h, online state survives a 10 min clock step back and a DROP firewall rule (offline only for the time the rule is active). |
| 1 | `system_logs` migration, `log_write`, partitions + retention jobs, `_shared/log.ts`, `_shared/redact.ts`, agent-ingest refusal logging | A 402 device appears as a row within 1 s. Redaction tests pass. A partition drop removes a day in < 1 s. |
| 2 | Agent `RemoteLogHandler` + `logs` field + `device_health` upsert + remote log level | A forced collector exception on a test agent appears in `system_logs` with stack and correlation id. A DEBUG toggle expires on time. |
| 3 | `TabbedPage` conversion, Logs + Agents views, query/facets/export/delete RPCs, `system_status.logs` block | `e2e/system-logs.spec.ts` covers: filter by severity/module/search; URL round-trip; live tail picks up a new row; export audited; company admin can't see another company's or platform-wide rows (RLS test); auditor can read but not export. |
| 4 | Web client error capture; optional infra log shipping | An ErrorBoundary crash is visible in Logs with route and actor. |
| 5 | Server-side coverage (all edge functions, pg_cron failures, rollup and rule errors); log retention per company | A failing pg_cron job shows up in Logs within a minute; a refused request to any edge function writes one row; a company's shortened log period is applied by the hourly purge. |
| 6 | Container log shipping (`deploy/logship`, `log-ingest-infra`), Postgres slow statements and server errors | A slow statement, a statement timeout and a database restart on the test stack appear in Logs as source Infrastructure, visible to platform admins only; literals and query strings never leave the host. |
| 7 | macOS agent log rows through the daemon, USB rules and log level via the daemon, R4 native readings | A session's and the daemon's warnings reach Logs from a Mac; a debug level set in the console reaches the session agent; the session agent starts no process for the front app, idle time or lock state. |

**Phase 1 status 2026-12-12: done, verified on the local test stack only.**
- Files: `supabase/migrations/20261212100000_system_logs.sql`, `supabase/functions/_shared/log.ts`, `_shared/redact.ts`, `_shared/redact-vectors.json`, `agent-ingest/index.ts` (refusal logging), `_shared/http.ts` (CORS allows and exposes `x-correlation-id`), `src/test/systemLogs.test.ts` (31 tests).
- Acceptance: a 402 device's row was in `system_logs` 0.099 s after the request, with the echoed correlation ID. All 15 redaction vectors pass in both TypeScript and `public.log_redact`. Detaching and dropping a day holding 120k rows took 3.7 ms.
- Different from 2.2 / 2.3 above:
  - Partitions live in schema `log_partitions` (no API role can use it). A partition read by name would otherwise skip the parent's RLS. Each one also gets `REVOKE ALL` and RLS with no policy.
  - Partitions cover today − 30 … today + 7 (UTC), not only today … + 7, so every timestamp `log_write` accepts already has a partition. Maintenance runs every 6 h, not daily.
  - Retention is a pg_cron job (`system-logs-retention`, hourly, 50k rows a run) with fixed windows (debug 3 d, info 14 d, warn 30 d). It is not in `retention-run` or the Evidence & Retention settings yet; making it configurable belongs with phase 3's UI.
  - `log_write` redacts again in SQL (`log_redact`) as a last line, and merges rows in lock-key order so concurrent writers can't deadlock. Fingerprint = md5, not sha1 (no pgcrypto needed).
- Not done in phase 1 (listed in 2.3 / 2.6): logging in the other edge functions, `import_cron_failures()`, and db/rollup error rows.
- Edge cases: unauthenticated 401s write platform-wide rows. Repeats merge to about one row a minute per message, but every bad request still costs one small write. The 8 kB context cap replaces an oversized context with `{"_truncated": true}` instead of trimming it.

**Phase 2 status 2026-12-12: done, verified on the local test stack and with the agent running from source on Linux.** Shipped in agent 4.6.2 (Windows installer tested under Wine, 15/15; macOS app staged, `.pkg` still needs a Mac).
- Server: `supabase/migrations/20261212110000_agent_logs.sql` (`device_health`, `device_log_levels`, `set_device_log_level`, `agent_log_quota`, `log_write_agent`, updated `log_redact`), `_shared/agent-logs.ts`, `agent-ingest` (`logs` field, health upsert, new GET poll), `src/test/agentLogs.test.ts`.
- Agent: `monisys_agent/redact.py`, `monisys_agent/remotelog.py`, `agent.py` (33 `print` calls now go to loggers `monisys.<module>`; log rows ride along with each batch; heartbeat reports `log_rows_pending`, `log_rows_failed`, `log_level`), `platforms/*.py`, `runtime.py` (local file stays at INFO), `mac/session.py`, `tests/test_remotelog.py` (20 tests), `tests/redact_vectors.json` (copy of the server's vectors).
- Acceptance: a forced collector exception reached `system_logs` with stack and correlation ID. A DEBUG override set through `set_device_log_level` reached the agent on its next poll and ended 3.6 s after its end time (poll interval 5 s in the test; 60 s by default, so up to about a minute late in the field).
- Found and fixed along the way:
  - **No server answered the agent's `GET ?action=get_blocklist` poll** (agent-ingest returned 405), so USB blocklist rules set in the console never reached any agent. agent-ingest now answers it with the blocklist and the log level. **Deploying this turns USB blocking on** for every company that has rules in `usb_blocked_devices`.
  - The email redaction rule was quadratic in JavaScript and Python (0.6–0.9 s on a 30 kB stack trace); it is now bounded to RFC lengths in all three implementations, with a speed test on both sides.
  - Home folders (`C:\Users\<name>`, `/Users/<name>`, `/home/<name>`) are now redacted, since tracebacks carry them.
- Different from 2.3 above: the log level lives in its own table `device_log_levels` (managers may update `devices` directly, which would bypass the audit). Rate limiting is a counter table per device and minute, not a count over `system_logs`. Agent rows always get `source = agent`; a module not under `agent.` becomes `agent.unknown`.
- Not done: the macOS session agent does not send log rows (its daemon forwards events only; `SEND_LOGS = False`). `check_update` still has no server endpoint (now 400 instead of 405).
- Edge cases: logs written before a later step fails with 500 are written again when the agent retries the batch (merged by the 60 s dedup when close in time). The agent's 500-row buffer is lost if the process exits.

**Phase 3 status 2026-12-12: done, verified on the local test stack** (console build served by the test stack's web container; nothing deployed elsewhere).
- Server: `supabase/migrations/20261212120000_system_logs_read.sql`: `system_logs_query` (keyset pages, grouped mode, `_since_id` tail), `system_logs_facets`, `system_logs_export`, `system_logs_delete`, `agent_health`, `system_logs_summary`, plus internal helpers (`_system_logs_scope`, `_agent_health_flags`, ...). 38 role and behaviour checks (admin, auditor, manager, employee, no user, another company's admin, platform admin) pass in a rolled-back transaction. On 300k rows: pages 3-37 ms, 7-day facets and grouping under 200 ms.
- Console: `AdminSystemStatus` is now a `TabbedPage` (Overview / Agents / Logs) under `src/components/system-status/`; `src/lib/system-logs.ts` (schemas, URL codec, ranges, tail merging, export formats), `src/hooks/useSystemLogs.ts`. `PageView` gained `roles`, so auditors get the Logs tab only; the route and `GOVERNANCE_PATHS` let auditors in, and their sidebar has "System logs". Overview has a Logs card.
- Tests: `src/test/systemLogsView.test.ts` (24), `e2e/system-logs.spec.ts` (6: sign-in gate; severity/module/search filters and URL round-trip; live tail; export file + audit event; company admin sees neither platform-wide nor another company's rows and is refused direct table, other-company and delete calls; auditor reads but cannot export or open Agents). All 6 pass against the test stack, three runs in a row.
- Different from 2.4 / 2.5 above:
  - Export is an audited, paged RPC (2,000 rows a page, 100k cap); the console builds the CSV/NDJSON file. No `system-logs-export` edge function. The audit event is written on the first page.
  - The overview card reads `system_logs_summary`; `system_status` is unchanged.
  - No 5 s `statement_timeout` inside the functions (Postgres would not apply it to the running statement); the `authenticated` role's 8 s limit applies.
  - Histogram: click a bar to zoom; drag-to-select is not done.
  - Custom range inputs are in the browser's time zone; the table and chart use the company's.
- Not done: retention windows in the Evidence & Retention settings (still fixed: debug 3 d, info 14 d, warn 30 d); `log_client_event` and web error capture (phase 4).
- Found: the 60 s dedup merges messages that differ only in numbers or hex IDs (by design), so a search for an ID that only appeared in a merged repeat finds nothing; the row shows the first message and `×N`. The e2e markers use letters for this reason.
- Edge cases: the live tail asks for rows with a higher id, so a repeat count that grows on a row already shown updates only on Refresh. A platform admin without the `admin` or `auditor` role cannot open the page. Live mode stops after 30 min without input.

**Phase 4 status 2026-12-12: web console errors done, verified on the local test stack; infra log shipping not done.**
- Server: `supabase/migrations/20261212130000_client_logs.sql`: `log_client_event` (signed-in, approved users with a company only; warn/error/critical only; company and user from the session; server time; module must match `web(.part){0,4}` else `web.unknown`; context over 2 KB replaced; 30 rows a minute per user in `client_log_quota`, then one `web.logs_dropped` row). 13 SQL checks pass in a rolled-back transaction.
- Console: `src/lib/client-log.ts` (redaction with the shared `redact.ts` before anything leaves the browser; per-tab limit 10 a minute; same error once a minute; never throws and never reports its own failures; query strings never sent). `src/components/ErrorBoundary.tsx`: one boundary outside the providers, one per route that resets on navigation; the fallback shows the entry's correlation ID as the reference. `main.tsx` installs `window` error / unhandledrejection handlers and the sender. `fetchWithTimeout` reports 5xx answers (error) and requests with no answer (warning, skipped while offline) for every Supabase call. Log details show the user and the page.
- Crash check: `sessionStorage["monisys:crash-test"]` makes the next render in that tab throw once. It affects only that tab and reports under that user.
- Tests: `src/test/clientLog.test.tsx` (15), `e2e/client-errors.spec.ts` (2: crash with reference, found by correlation ID with route `/reports`, module `web.reports` and the user; one fake 503 and an unhandled rejection reported). Both specs together pass 8/8, twice.
- Fixed in phase 3 code: histogram buckets now start on whole multiples of the bucket size (UTC), so a bar labelled 14:45 holds 14:45:00-14:45:59 (they started at the range start before).
- Not done: Vector or other shipping of container logs (Kong, GoTrue, PostgREST, edge runtime) into `system_logs`; logging in edge functions other than `agent-ingest`; importing failed pg_cron runs; retention settings in Evidence & Retention.
- Edge cases: an error that happens before sign-in, or on the login page, is not stored (the server refuses users without a session). Errors in a tab that stays offline are dropped, not queued. The per-tab limit resets on reload.

**Phase 5 status 2026-12-12: done, verified on the local test stack** (functions and console served by the test stack; nothing deployed elsewhere).
- Edge functions: all 11 run inside `withRequestLog` (modules `edge.ingest`, `edge.storage`, `edge.policy`, `edge.evidence`, `edge.simulate`, `edge.admin`, `edge.notify`, `edge.retention`, `edge.sessions`, `edge.status`, `edge.server-info`), with the company set where the function knows it. New in `_shared/log.ts`: when a handler logged nothing at warn or above, a refused response (400/401/402/403/409/413/422/429) writes one warn row and a 5xx one error row, with the response's own `error` text (redacted); 404, 405 and OPTIONS are not logged. `_shared/log-client.ts` holds the service-role log client. Specific rows: notify-run channel and report failures (channel / schedule name and error, never recipients), retention-run summary (info) and errors, stale-session cleanup count, admin-create-user failure and a critical row if rolling back a half-created user fails, stacks for unhandled exceptions.
- Database: `supabase/migrations/20261212140000_job_logs_retention.sql`. `import_job_failures()` runs every minute (pg_cron `job-failures-import`): failed `cron.job_run_details` rows as `cron.<job>` errors (watermark held below runs still in progress, up to 6 h; 200 a minute), new activity rollup errors (`db.rollups`, company taken from the message), a rollup watermark over 15 min behind (`rollups.stalled`, at most hourly), failed event rules (`db.rules`, with the rule's company). It also deletes `cron.job_run_details` older than 14 days once a day (pg_cron never does). Starts after the history present when the migration runs.
- Retention: data types `logs_debug` (1-30, default 3), `logs_info` (1-90, 14), `logs_warn` (1-90, 30), `logs_error` (7-90, 90; errors and critical) in `retention_policies`, enforced by a constraint and by `retention_change_preview`. Defaults and bounds live in `retention_default_days()` / `retention_bounds()`, now also used by `retention_days_for` and the change guard. `purge_system_logs` applies each company's period; rows without a company use the defaults. Shortening asks for a reason as for other data. UI: a "System logs" group in Screenshots & retention.
- Tests: SQL 24 checks (import watermark with running and stuck runs, rollups, rules, privileges; bounds, preview, reason guard, other company refused, per-company purge). `src/test/edgeRequestStatus.test.ts` (8). `e2e/log-retention.spec.ts` (limit, reason dialog, stored value, cleanup). All three e2e specs together pass 9/9, twice; unit tests 427 pass. On the test stack: a refused request to each of the 11 functions wrote exactly one row; a real failing pg_cron job appeared in Logs within a minute; a real retention run wrote its summary.
- Fixed in earlier phase code: `agent-ingest` read `license.plan` in a branch where its type was `never` (no runtime effect; type-check only). The phase 3 SQL test counted audit rows by time, so an export from another test could fail it; it now counts rows it created.
- Not done: Vector or other shipping of container logs; slow statements from Postgres (`log_min_duration_statement`).
- Edge cases: an unauthenticated scanner hitting a function writes warn rows (merged as repeats within 60 s, but still one row a minute per function). Rows from edge functions that do not know the company (refusals before sign-in, cron-triggered jobs) are visible to platform admins only. A cron failure older than 29 days when first seen is skipped (log_write accepts 30 days back).

**Phase 6 status 2026-12-12: done, verified on the local test stack.** Replaces the Vector sidecar of 2.3 (no Vector or Fluent Bit image was available without a new download; `python:3.12-slim` was).
- `deploy/logship/logship.py` (Python standard library, image `monisys/logship`): reads Docker's json-file logs of its own compose project read-only from `${DOCKER_ROOT_DIR:-/var/lib/docker}/containers` (no Docker socket; read-only root, all capabilities dropped, 128 MB), finds its project from its own container, skips itself and `bootstrap`. Per-service parsers: GoTrue JSON, storage pino, realtime Elixir levels, nginx access 5xx and error-log lines (gateway, web), PostgREST connection errors, edge-runtime limits and worker failures (function output is not shipped: functions log themselves), Postgres. Merges repeats, at most 600 rows a minute (then one `infra.logs_dropped` row), retries with backoff, keeps offsets in the `logship-state` volume (a restart neither resends nor skips; containers present at the first start are read from their end, later ones from the start). Query strings and SQL literals are removed before sending. Without `INFRA_LOG_SECRET` it logs one line and stays idle.
- `supabase/functions/log-ingest-infra` + `_shared/infra-logs.ts`: header `x-infra-log-secret` = `INFRA_LOG_SECRET` (32+; 503 when unset, 401 when wrong); at most 200 rows / 512 KB; warn or worse only; module `infra.<service>[.<part>]`; source forced to `infra`, company / device / actor / correlation never taken from the body; times outside the last day stored with the server's time and the original in context.
- Postgres (`db` command in both compose files): `log_min_messages=error`, `log_min_error_statement=panic` (no statement text for failed requests), `log_error_verbosity=terse`, `log_min_duration_statement=1000`, `log_parameter_max_length=0`, `log_line_prefix` with `%e`. Shipped: slow statements (`infra.db.slow`, literals replaced by `?`, first line only), PANIC (critical), FATAL (error; 57P01-57P03 shutdown as warn), WARNING, and ERROR only for server-side SQLSTATEs (classes 53, 54, 57, 58, XX; 40P01, 55P03). Request errors (permissions, constraints, input) are not shipped.
- Compose (dev and package): every service now has json-file rotation (5 x 10 MB); `INFRA_LOG_SECRET` for functions and logship; generated by `generate-secrets.sh`, required by `install.sh`; `logship` added to the package images. `deploy/package/README.md`: update step for older `.env` files, troubleshooting line.
- Tests: `deploy/logship/test_logship.py` (15, Python unittest: parsers, literals, batching, rotation and partial lines, discovery, sending). `src/test/infraLogs.test.ts` (7). SQL: platform admin sees infra rows, company admin none. On the test stack: a 1.2 s query arrived as a slow statement with its literals stripped; a statement timeout, two failed logins and the DB restart (realtime, PostgREST, Postgres) arrived; a shipper restart resent nothing; the endpoint refused a wrong secret, bad rows, and ignored a spoofed company. All earlier suites still pass (434 unit tests, SQL 38 / 13 / 24, console e2e).
- Found by the shipper on its first day: after a database restart, GoTrue's first request on a pooled connection fails once with 500 "Database error querying schema" (57P01), then recovers. Not fixed (GoTrue behaviour); it now shows in Logs.
- Not done: multi-line log entries (only the first line of a multi-line statement or stack is shipped); Docker Desktop and rootless Docker (other data folders: set `DOCKER_ROOT_DIR`; Docker Desktop's VM is not reachable). Lines read but not yet delivered when the shipper stops are lost (offsets are saved after each flush). The raw container logs on the host now also hold slow statements with their literals, as Postgres writes them.

**Phase 7 status 2026-12-12: done in the agent source, tested on Linux and live against the local test stack; not yet run on a Mac, not built (still 4.6.2).**
- Log rows: the session agent sends its rows with its events to the daemon (`op: events`, field `logs`; at most 100 rows / 200 KB, else 400). The daemon adds its own warnings and errors (module `agent.daemon`) in the room left and sends both with the events; its rows are kept and resent when the server refuses. The daemon's own rows only travel with a send (forwarded events or login events): a Mac with nobody signed in sends them with the next login.
- Settings poll: the daemon asks `GET get_blocklist` every 60 s with its key and keeps the last answer when a poll fails (logged once per change). `status` carries `remote` {usb_blocklist, log_level, log_level_remaining_s counted down}; the session agent's `fetch_usb_blocklist` reads it, so **USB blocking now applies on Macs** (ejected as the signed-in user) and the console's debug level reaches the Mac.
- R4: `monisys_agent/mac/native.py` reads CoreGraphics / CoreFoundation through ctypes: front app (CGWindowList, owner of the first layer-0 window; window titles are not read, no permission needed), idle time (CGEventSource, HID state), lock state (CGSessionCopyCurrentDictionary: locked, or another user in front). The console user comes from `os.stat("/dev/console")`. Process names for the browser and screen-saver checks come from one psutil listing per 3 s (was one `pgrep` per browser per check); each running browser is asked once per 2 s for URL and title together (was twice). Every reading falls back to the old command when the frameworks do not answer. `selftest` fails on a Mac whose frameworks cannot be loaded, and prints the readings in a signed-in session.
- Tests: 15 new (pure readings, fallbacks, caching, only running browsers of this user, rows and refusals through the daemon, poll countdown, session reads rules from the daemon); 104 pass, three runs. Live on the test stack: a daemon registered with a throwaway key; a session row (token redacted) and a daemon row arrived as source agent; `set_device_log_level(debug, 15)` reached the daemon's handler within one poll. Key revoked, device removed.
- Not verified: the ctypes calls themselves (need a Mac: run `selftest` there before release; a wrong signature would crash the session agent, which launchd restarts). Not done: the update check (no server endpoint).

### 2.8 Edge cases found and intentionally not handled

- Agent logs sent while the license is invalid (402) are dropped. The server-side refusal row is the only record.
- Log rows written inside a transaction that later rolls back are lost. Cron failures are covered by the import job; other in-transaction failures are not.
- Clock skew on the agent is flagged in the UI but not corrected. Rows are sorted by `occurred_at`, so a skewed device's rows can appear out of order.
- The dedup window (60 s) undercounts distinct occurrences that happen faster than the advisory lock can serialize them. Only `repeat_count` accuracy is affected.
- The 100k-row export cap means a full 90-day export of a noisy company needs several exports with narrower ranges.
- Infra/container logs (phase 4) are platform-wide only. Company admins never see them.
