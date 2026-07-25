# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

MoniSys is an employee monitoring / endpoint-visibility system: a Vite/React dashboard backed by Supabase, fed by Python desktop agents (Windows/macOS/Linux) and a Chrome extension that report device activity, screenshots, file/USB events, app & web usage, and session state.

## Commands

```bash
npm run dev              # Vite dev server on :8080
npm run build             # production build
npm run lint              # eslint .
npm test                  # vitest run (single run)
npm run test:watch        # vitest watch mode
npx vitest run path/to/file.test.ts   # run a single test file
npx vitest run -t "test name"         # run tests matching a name

npm run supabase:start    # start local Supabase stack (CLI, Docker-based)
npm run supabase:stop
npm run supabase:status   # -o env, prints local anon key etc.
npm run supabase:reset    # reset/replay migrations in supabase/migrations
```

Full production/on-prem deployment steps (new machine, Docker-based, hardening checklist): `docs/deployment.md`.

Agent development (see `agent/{linux,macos,windows}/README.md` for full per-OS setup): each package is self-contained — `cd agent/<os> && pip install -r requirements.txt && python3 agent.py` (reads `config.json` from the cwd), or `./run.sh` (Linux/macOS) / `run.ps1` (Windows) to install requirements + start detached in the background (`logs/agent.log`, `agent.pid`), with a matching `stop.sh`/`stop.ps1`. On a minimal Linux box without `pip`/`venv` available, install the Debian package equivalents instead: `apt-get install python3-requests python3-psutil python3-pil python3-watchdog`. A quick local round-trip test: point `config.json`'s `server_url` at `http://127.0.0.1:54321/functions/v1/agent-ingest` (local Supabase must be running), run the agent, stop it with `SIGINT`/Ctrl+C (not `SIGTERM`/`timeout` — the batch flush only happens in the `finally` block, which a hard kill skips), then check `select * from devices/events` for the new rows.

**`run.sh`'s SIGINT gotcha (already fixed, but relevant if touching it again):** bash ignores `SIGINT` for background (`&`) jobs launched from a non-interactive script, and Python inherits and keeps that ignored disposition (`SIG_IGN`) rather than installing its normal `KeyboardInterrupt` handler — so a naive `nohup python3 agent.py &` makes `stop.sh`'s `kill -INT` a no-op forever. The fix is launching via a subshell that resets the trap before exec'ing: `( trap - INT TERM; exec python3 -u agent.py ) &`. Also always pass `-u` (unbuffered) when redirecting the agent's stdout to a log file, or `print()` output sits in Python's block-buffer and the log file appears empty for a long time.

Local full-stack run (the supported path — see README.md):
```bash
npm run supabase:start
npm run supabase:reset
docker compose --env-file .env.local up --build web
```
Frontend on `:8080`, Supabase API on `:54321`, Studio on `:54323`, mail inbox (inbucket) on `:54324`.

There is no Cursor/Copilot rules file in this repo.

## Architecture

### Frontend is Supabase-native, not API-mediated

This is a Lovable-generated frontend that talks to Supabase directly from the browser — there is no application backend in the primary path. Pages and hooks call `supabase.from(...)`, `supabase.storage`, `supabase.functions.invoke`, and `supabase.auth` directly.

- `src/integrations/supabase/client.ts` — Supabase client bootstrap; `src/integrations/supabase/types.ts` is the generated DB type file.
- `src/lib/runtime-config.ts` — resolves `VITE_SUPABASE_URL` at runtime so that opening the app from another machine's LAN IP rewrites `localhost:54321` references to the server's LAN IP (needed because agents/browsers on other machines can't resolve `localhost` as the server). Don't hardcode `localhost` API URLs elsewhere; use this resolver.
- `src/hooks/useAuth.tsx` — auth/session/profile/roles context. Profile fetch is deliberately wrapped in `setTimeout(..., 0)` inside the `onAuthStateChange` callback to avoid a Supabase auth deadlock — don't "simplify" that away.
- `src/hooks/useSupabaseData.ts` — the central data-fetching module (react-query + Supabase queries) for devices, events, file/USB activity, etc. It also owns event-type normalization (`normalizeFileEventAction`, `normalizeUsbTransferAction`) because agents/extension send inconsistent action naming across versions (`created` vs `file_created`, `usb_copy_to` vs `usb_copied`, etc.) — always route new action-type handling through the alias maps here rather than comparing raw strings.
- `src/hooks/useBranding.tsx` — fetches a `branding` table row and injects CSS custom properties (light/dark) at runtime for white-labeling; falls back to `defaults` if no row exists.
- `src/pages/DevicesPage.tsx` — "Add Device" lets an admin/manager pre-register a `device_id` (with an optional department) before any agent has connected; `isAwaitingCheckIn()` shows a distinct "Awaiting Check-in" badge instead of "Offline" for a device that's never actually had a `last_seen`. A small tag icon marks any device whose `registration_source` is `'manual'`. See the `agent-ingest` entry above for how a real check-in reconciles with a pre-registered row.
- `src/pages/SettingsPage.tsx` — every field here is now backed by the `settings` table (`useSettings()` in `useSupabaseData.ts`) via one "Save Settings" button, not per-section saves. Draft state is hydrated once from the loaded row (`hydrated` flag) so a background refetch never clobbers in-progress edits; `isDirty` gates the Save button via a JSON-string snapshot comparison rather than a deep-equality library. Only `roles.includes("admin")` can edit (matches the "Admins can manage settings" RLS policy exactly — managers/viewers can view via the separate company-scoped SELECT policy but inputs render `disabled`); the route itself is still plain `ProtectedRoute`, not `AdminRoute`, so that view access keeps working. Client-side range validation mirrors the DB `CHECK` constraints (screenshot interval 30–3600s, retention 1–730 days, idle threshold 1–1440min) so a rejected save surfaces immediately instead of round-tripping to Postgres first.

Routing/authorization gates in `src/App.tsx`:
- `ProtectedRoute` — requires session + loaded profile; also redirects based on `profile.status` (`pending`/`denied`/`suspended`) and sends users without a `company_id` to `/setup`.
- `AdminRoute` — requires `"admin"` in `roles` (from `user_roles` table).
- License/plan gating exists as data in `src/lib/license-config.ts` (`PLAN_FEATURES`, `isLicenseValid`, `isPlanFeatureEnabled`) but as of now nothing outside that file consumes it — it is not yet wired into route guards or the sidebar.

### Supabase backend lives in this repo

- `supabase/migrations/*.sql` — schema, RLS policies, RPCs (`setup_company`, `cleanup_stale_sessions`, etc.). Migrations rely on Supabase-specific features (`auth.users` FKs, `auth.uid()`, `storage.*`) and are not portable to plain Postgres as-is.
- `supabase/functions/*` (Deno edge functions):
  - `agent-ingest` — the most important one. Single endpoint that desktop agents/extension POST batched events to. It authenticates via `x-api-key` (`AGENT_API_KEY` env, falling back to a hardcoded local dev key), does session lifecycle management (login/logout/lock/unlock plus a heartbeat-based fallback when agents don't send explicit session events), uploads screenshots to Storage, splits out USB events, normalizes event type names, and derives alerts (blacklisted app, "danger" app/site, bulk file delete, USB file transfer, idle) — auto-adding newly detected danger apps/sites into `app_rules`. Also serves `?action=check_update` (agent version/update check) and `?action=get_blocklist` (USB device blocklist) as GET endpoints on the same function. `verify_jwt = false` for this function in `supabase/config.toml` since agents authenticate via the API key, not a Supabase JWT.
    Per-company `settings` row gates some of this: `screenshot_capture_enabled` (false → any screenshot event is dropped entirely, no upload/no `screenshots` row/no `events` row, regardless of what an individual agent's local `config.json` has it doing) and `alert_rules` (`{usb, idle, blacklist, bulk_file}`, missing key or missing row both mean "on" — only an explicit `false` suppresses that alert type; "danger app/site" and "USB file transfer" alerts have no toggle and always fire). The idle alert is synthesized server-side from `idle_start`/`idle_end` events already in every batch — compared against `idle_alert_threshold_minutes` — no agent-side change was needed for it.
    Device registration: on each request it looks up the `devices` row for the incoming `device_id` first. If one already exists (whether pre-registered from the UI or seen before), it **updates** that row and resolves `company_id` as payload → existing row's `company_id` → (only for a truly new device) an arbitrary company via `.limit(1).single()` — a payload that omits `company_id` can never silently move an existing device to a different company. If no row exists, it **inserts** one with `registration_source: 'auto'`. `registration_source`/`registered_by` are only ever set on that insert path and are never touched by later updates, so a device an admin pre-registered stays flagged `'manual'` forever even after the agent connects.
  - `admin-create-user`, `audit-log`, `cleanup-stale-sessions`, `purge-old-data` — smaller single-purpose functions invoked via `supabase.functions.invoke(...)` from the frontend (see `src/lib/audit-log.ts` for the pattern).

### Data producers (outside the web app)

- **File "opened" events are global; "modified"/"created"/"deleted" only fire inside `file_watch_paths`.** `collect_file_opens()` scans all running processes' open file handles/cmdline args system-wide regardless of location, so a file gets flagged `opened` no matter where it lives — but real change events only come from the `watchdog` `Observer`, which is only scheduled on `file_watch_paths` (plus the auto-included Documents/Desktop/Downloads). A file edited outside those folders (e.g. in the agent's own install directory) will show recurring `opened` events forever but never `modified`/`created`/`deleted`, which reads as "file activity isn't updating" even though the agent is working correctly — the fix is adding the folder to `file_watch_paths` (and restarting), not a code change.

- `agent/{linux,macos,windows}/` — the canonical, actively-maintained per-OS monitoring agents, each a self-contained package (`agent.py` + `config.json` template + `requirements.txt` + `README.md`). All three POST the same event shapes to the `agent-ingest` function. macOS and Windows use real platform APIs (AppleScript/`ioreg`/`system_profiler`; `win32gui`/`wmi`/`ctypes.windll`) for idle/session/lock/USB/active-app detection. **Linux has no OS-native "active browser tab" API equivalent to AppleScript** — its web-activity/search-query events come only from periodically reading browser history DBs, not real-time polling; idle/lock/session use `xprintidle`/`loginctl`; USB enumeration reads `/sys/bus/usb/devices` directly (no extra dependency). See each README for optional system packages.
- On all three, the heartbeat ping runs on its own background thread (`_heartbeat_worker`), decoupled from app/web/USB/screenshot sampling and from event flushing — so `heartbeat_interval` (default 900s/15min) can be tuned independently without slowing anything else down. macOS/Linux additionally use `activity_check_interval` (default 60s, governs app/web/USB/screenshot sampling — Windows samples these every ~1s loop tick instead, no separate key) and `send_interval` (default 15s, flushes queued events on a timer instead of only at `batch_size`). There's no explicit sleep/wake event on any platform — on wake, the next idle check reports the whole suspended duration as idle time, which crosses `idle_threshold` immediately and fires an `idle`→`active` transition within one `idle_check_interval`.
- `agent/agent.py`, `agent/macos-agent.py`, `agent/config.json`, `agent/config01.json` (top-level, outside the per-OS dirs) are now **superseded duplicates** left over from before the `agent/{linux,macos,windows}/` split — `agent/agent.py` is actually the macOS agent despite its name. Don't edit them; they're kept only until someone confirms it's safe to delete.
- `src/docs/macos-agent.py` and `src/docs/windows-agent.py` are imported with `?raw` into `DocsPage.tsx`/agent-download flows so users can view/download agent source from the UI. **These are separate copies, not symlinks** — they can drift from `agent/macos/agent.py` / `agent/windows/agent.py`. When updating agent behavior, check whether the `src/docs` copy needs the same change (or update `DocsPage.tsx` to import from `agent/{macos,windows}/agent.py` directly to eliminate the duplication).
- `extension/` — a Manifest V3 Chrome extension (`MoniSys Browser Monitor`) that tracks browsing/tab activity, uploads, downloads, and search queries independently of the desktop agents.

### Plain-Postgres scaffold (not the active path)

`docker-compose.yml`, `docker/api.Dockerfile`, `docker/postgres/init/001-core.sql`, and `api/src/server.js` are a dormant Express+Postgres scaffold behind the `plain-postgres-api` Docker Compose profile, intended as a future replacement for Supabase. It is not wired to the frontend today (the frontend still uses `supabase-js` throughout). See `docs/local-postgres-migration.md` for the intended migration plan and the specific files that would need to change (`useAuth.tsx`, `useSupabaseData.ts`, storage upload components, realtime pages) if that migration is ever picked up. Don't assume this API is live — check which path a task actually targets before routing new features through it.

### Realtime

Several pages subscribe to Supabase Realtime (`postgres_changes`) directly: `AppMonitoringPage.tsx`, `StorageActivityPage.tsx`, `UsbActivityPage.tsx`, `useDeviceStatus.ts`. If migrating any of these off Supabase, realtime is the last thing to convert (polling first).

### UI stack

React + TypeScript + Vite, shadcn/ui (Radix primitives) in `src/components/ui`, Tailwind (`tailwind.config.ts`, theming via CSS vars overridden by `useBranding`), `next-themes` for dark mode, `@tanstack/react-query` for all server state, `react-hook-form` + `zod` for forms, `recharts` for charts, `jspdf`/`jspdf-autotable` for PDF export (see `src/components/admin/CompanyPdfExport.tsx`, `src/components/reports/UserInsightsReport.tsx`).

Path alias `@/*` → `src/*` (configured in `vite.config.ts`, `vitest.config.ts`, and `tsconfig.json`).

### Testing

Vitest + Testing Library + jsdom (`vitest.config.ts`, `src/test/setup.ts`). Test files live alongside source under `src/**/*.{test,spec}.{ts,tsx}`; currently minimal coverage. Playwright is configured via the `lovable-agent-playwright-config` package (`playwright.config.ts`, `playwright-fixture.ts`) but no e2e specs exist yet.

### Environment

`.env.local` / `.env.local.example` hold `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_SUPABASE_PROJECT_ID`, and the plain-Postgres-profile Postgres/pgAdmin credentials. The local agent-ingest key fallback (`Ahmed@1985`) is documented in README.md as intentional for the on-prem/local dev stack — the deployed `AGENT_API_KEY` secret overrides it.

### Known gotchas

- **Agents open `config.json` without an explicit encoding — a UTF-8 BOM crashes them on startup, before a single request is sent.** All three agents' `MonitoringAgent.__init__` originally did `with open(config_path) as f:`, which on Windows uses the OS's ANSI codepage, not UTF-8. If `config.json` was ever saved with a UTF-8 BOM — which Windows PowerShell 5.1's `Out-File -Encoding utf8` adds by default, and which the `DocsPage.tsx` config-creation snippet uses — the agent crashes immediately with `json.decoder.JSONDecodeError: Expecting value: line 1 column 1 (char 0)`, before `run()` ever starts (so no device/session/event ever gets created, and nothing in the logs beyond `agent_error.log` hints at why). Fixed by opening with `encoding="utf-8-sig"` (transparently strips a BOM if present, behaves like plain `utf-8` otherwise) in `agent/{windows,macos,linux}/agent.py` and the `src/docs/*.py` mirrors — `agent/agent.py` and `agent/macos-agent.py` are the superseded top-level duplicates and were deliberately left alone. If a user reports "agent ran once then went silent" with nothing new in `devices`/`events`/`sessions`, check `agent_error.log` for this exact traceback before looking anywhere else.
- **RLS policies don't imply the base GRANT — this bites `authenticated` too, not just `service_role`.** `devices` had "Admins can update devices" / "Admins can delete devices" RLS policies for years, but `20260618172000_grant_authenticated_more.sql` only ever granted `authenticated` plain `SELECT` on it — so those policies, and the "delete device" button in `DeviceDetailsDialog.tsx`, silently failed with `permission denied for table devices` for every user, admins included. `20260723140000_add_device_registration.sql` adds `GRANT INSERT, UPDATE, DELETE ON public.devices TO authenticated` alongside a new INSERT policy (device pre-registration, see below) — the same audit is worth doing for any other table where an UPDATE/DELETE policy exists without a matching `GRANT` in the `*_grant_authenticated_*` migrations. `settings` had the exact same bug (RLS existed, `authenticated` had zero grants at all beyond REFERENCES/TRIGGER/TRUNCATE) — fixed in `20260725120000_expand_settings.sql`. Before trusting that a `FOR ALL`/`FOR UPDATE`/`FOR DELETE` policy on some table actually works, check `information_schema.role_table_grants` for that table/role, don't just read the migration that created the policy.
- **`service_role` needs explicit table grants.** Every `supabase/migrations/*.sql` file that creates a table only grants `authenticated`/RLS policies — none granted `service_role` anything, so on a from-scratch `supabase db reset` the edge functions (which all connect as `service_role`) had `TRUNCATE`/`REFERENCES`/`TRIGGER`/`MAINTAIN` on every table but no `SELECT`/`INSERT`/`UPDATE`/`DELETE`. `service_role` bypasses RLS but *not* table-level GRANTs, so every edge-function write failed silently (functions generally don't check/surface the resulting Postgres error). Fixed in `supabase/migrations/20260722180000_grant_service_role_all.sql`, which also sets `ALTER DEFAULT PRIVILEGES` so future tables get it automatically — keep that migration, and if `devices`/`events`/etc. stay empty despite the agent logging a successful `[OK] Sent N events`, check `service_role` grants first.
- **`DocsPage.tsx` has three different ways to produce a Windows/macOS `config.json`** (a static PowerShell heredoc walkthrough, "Download config.json" buttons, and the `ConfigGenerator` component) that can drift out of sync — the static PowerShell walkthrough was missing `company_id` entirely (causing devices to land under an arbitrary company via the `agent-ingest` fallback described above) and had a quoting bug where `.ToLower()` landed inside the string literal instead of being called on it, producing device IDs like `win-None.ToLower()`. Both fixed, but if you touch one of the three config-generation paths, check the other two for the same drift.
- **`pg_cron`/`pg_net` are enabled but unused.** Migrations `CREATE EXTENSION pg_cron`/`pg_net` but no `cron.schedule(...)` job exists anywhere. `cleanup-stale-sessions` and `purge-old-data` edge functions require an authenticated user Bearer token (they're meant to be triggered from the UI, e.g. an admin Settings action) and nothing invokes them on a timer. In a long-running deployment, stale sessions/old data won't self-clean unless something (a `cron.schedule` + `pg_net` HTTP call, or an external cron hitting the function) is added.
- **Never call `storage.getPublicUrl()` from inside an edge function on the CLI stack.** `agent-ingest` used to build `screenshots.image_url` with `supabase.storage.from(...).getPublicUrl(...)`, which bakes in `Deno.env.get("SUPABASE_URL")` — inside the edge-runtime container that's the internal Docker service address (`http://kong:8000`), unreachable from any browser, so every screenshot rendered blank/broken. Fixed by storing a bucket-relative path (`image_url: fileName`) instead, and resolving it client-side against the browser-reachable `SUPABASE_URL` via `resolveScreenshotUrl()` in `src/lib/runtime-config.ts` — applied at every render site (`ScreenshotsPage.tsx`, `SessionsPage.tsx`, `NLETimeline.tsx`, `ActivityPage.tsx`, `CompanyPdfExport.tsx`). `supabase/migrations/20260723000000_fix_screenshot_urls.sql` normalizes pre-existing bad rows to the same relative-path format. If any new feature needs a Storage public URL, always build it client-side (or store a relative path) — never trust a URL an edge function computed for itself.
