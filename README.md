# MoniSys

This repository currently contains:

- A Vite/React frontend originally wired to Supabase
- Supabase SQL migrations and edge functions from the original backend
- A local Supabase configuration for running the backend on your machine
- An optional legacy Docker Compose + PostgreSQL + API scaffold

## Local Supabase quick start

This is the recommended local path because the frontend already uses `@supabase/supabase-js`, Supabase Auth, Storage, Realtime, RPC, and Edge Functions.

1. Start the local Supabase stack:

   ```bash
   npm run supabase:start
   ```

2. If Supabase prints a different `anon key`, update `VITE_SUPABASE_PUBLISHABLE_KEY` in `.env.local`.

3. Reset/apply the local database migrations:

   ```bash
   npm run supabase:reset
   ```

4. Start the frontend container:

   ```bash
   docker compose --env-file .env.local up --build web
   ```

5. Open:

   - frontend: `http://localhost:8080`
   - Supabase API: `http://localhost:54321`
   - Supabase Studio: `http://localhost:54323`
   - local email inbox: `http://localhost:54324`

## Access from another machine on your network

On the server machine, keep Supabase and the frontend container running:

```bash
npm run supabase:start
docker compose --env-file .env.local up --build -d web
```

From another computer on the same network, open:

```text
http://SERVER_LAN_IP:8080
```

For example:

```text
http://192.168.1.50:8080
```

Do not use `http://localhost:8080` from another computer. On that computer, `localhost` means itself, not the MoniSys server. The frontend automatically rewrites local Supabase API calls from `localhost:54321` to `SERVER_LAN_IP:54321` when opened over the network.

Make sure the server firewall allows inbound TCP ports:

- `8080` for the web app
- `54321` for the local Supabase API
- optional `54323` for Supabase Studio
- optional `54324` for the local email inbox

Useful commands:

```bash
npm run supabase:status
npm run supabase:stop
```

The local agent ingest Edge Function reads `AGENT_API_KEY` when deployed with secrets. For this local/on-prem development stack it also accepts the fallback key `Ahmed@1985`. Each endpoint agent's `config.json` must send the same value as `api_key`.

## Endpoint agents (Windows / macOS / Linux)

Self-contained per-OS packages live in `agent/windows/`, `agent/macos/`, and
`agent/linux/` — each has its own `agent.py`, `config.json` template,
`requirements.txt`, and `README.md` with full setup instructions.

Quick background start (installs requirements, then runs the agent detached):

```bash
# Linux / macOS
cd agent/linux   # or agent/macos
./run.sh
./stop.sh        # graceful stop (flushes queued events)
```

```powershell
# Windows
cd agent\windows
powershell -ExecutionPolicy Bypass -File run.ps1
powershell -ExecutionPolicy Bypass -File stop.ps1
```

For a deployment that should survive a reboot, each `README.md` also covers
installing the agent as a persistent background service (systemd on Linux,
launchd on macOS, Scheduled Task on Windows).

For a full on-prem multi-machine rollout (server + endpoints), see
`docs/deployment.md`.

## Storage Monitoring CSV event logger

`scripts/export_events_csv.py` polls this server's own Supabase API for new
file events under any configured network share (Storage Monitoring page) and
writes them to timestamped CSV files in `events/` at the repo root, matching
that page's own CSV export format:

```bash
cd scripts
./run_events_logger.sh
./stop_events_logger.sh
```

## Local files

- `docker-compose.yml`
- `docker/frontend.Dockerfile`
- `.env.local.example`
- `supabase/config.toml`
- `supabase/migrations/`
- `supabase/functions/`
- `docs/local-postgres-migration.md`
- `docs/deployment.md`
- `agent/linux/`, `agent/macos/`, `agent/windows/`

## Optional plain Postgres API scaffold

The previous Express/Postgres migration scaffold is still available behind a Compose profile:

```bash
docker compose --env-file .env.local --profile plain-postgres-api up --build
```

That path is for a future full backend rewrite. For running this project locally today, use local Supabase.
