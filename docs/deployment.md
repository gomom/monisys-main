# Deploying MoniSys to another machine (Docker, on-prem)

This follows the same architecture the codebase is actually built and tested
against: the **Supabase CLI stack** (Postgres, Auth, Storage, Realtime, Studio,
Edge Functions, Kong — all as Docker containers managed by `npx supabase`) plus
the **frontend served via Docker Compose**. This is the model documented in the
repo's own `README.md` and `docs/local-postgres-migration.md`: an on-prem
deployment reachable over a LAN, not a generic cloud-SaaS writeup. The plain
Postgres/Express scaffold behind the `plain-postgres-api` Compose profile is
dormant and not wired to the frontend — don't deploy that path expecting it to work
(see `CLAUDE.md`).

If you'd rather use Supabase's hosted cloud instead of self-hosting, everything
in "Application setup" below still applies (`npm run supabase:reset` → same
migrations run against a hosted project via `supabase link`/`db push`); skip
the container-management steps and follow Supabase's own dashboard for secrets/URLs.

## 1. Prerequisites on the new machine

- Docker + Docker Compose plugin
- Node.js 20+ and npm (needed for `npx supabase` and the frontend build)
- A static LAN IP (or DNS name) for this machine — devices/agents on the network
  will point at it

```bash
docker --version
docker compose version
node --version   # 20+
```

## 2. Get the code and configure environment

```bash
git clone <your-repo-url> monisys && cd monisys   # or copy the working tree over
npm install
cp .env.local.example .env.local
```

You generally **don't need to edit `VITE_SUPABASE_URL`** in `.env.local` even
though it's baked in at Docker build time as `http://localhost:54321` — the
frontend has a runtime resolver (`src/lib/runtime-config.ts`) that rewrites
`localhost`/`127.0.0.1` API calls to whatever LAN hostname/IP the page was
actually opened from, in the browser, at request time. This is why the same
built image works both for someone on the server itself and for someone
opening `http://SERVER_LAN_IP:8080` from another desk. Leave the placeholder
as-is unless you have a reason to hardcode something else.

Do change, before going further:

- `VITE_SUPABASE_PUBLISHABLE_KEY` — only if `npm run supabase:status` (step 4)
  prints a different key than the example's.

## 3. Set a real agent API key (do this before first `supabase db reset`)

`supabase/functions/.env` currently contains:

```
AGENT_API_KEY=Ahmed@1985
```

`agent-ingest` falls back to this exact value if `AGENT_API_KEY` is unset —
that fallback exists for local dev convenience, not for a network-reachable
deployment. Generate a real one and set it in both places it's read from:

```bash
openssl rand -hex 32
```

- `supabase/functions/.env` → `AGENT_API_KEY=<value>` (used by the local CLI's
  edge runtime)
- Every agent's `config.json` → `"api_key": "<value>"` (must match exactly)

## 4. Start Supabase and apply migrations

```bash
npm run supabase:start
npm run supabase:reset
npm run supabase:status
```

`supabase:reset` replays every file in `supabase/migrations/` in order —
schema, RLS policies, RPCs, and the `service_role` grants fix (see
`CLAUDE.md` → *Known gotchas*). It also runs
`20260618141000_seed_local_admin.sql`, which creates a default login:

```
admin@monisys.io / Admin@123
```

**Change or remove this before exposing the deployment to anyone else** — log
in once and change the password from Settings, or edit/delete that migration
file before running `reset` if you don't want a seeded account at all.

`supabase:status` prints the real local `ANON_KEY`/`PUBLISHABLE_KEY` — if it
differs from `.env.local`'s value, update `VITE_SUPABASE_PUBLISHABLE_KEY` and
rebuild the frontend (next step).

## 5. Build and run the frontend container

```bash
docker compose --env-file .env.local up --build -d web
```

This builds `docker/frontend.Dockerfile` (bakes the `VITE_*` build args, then
serves the static build via `serve` on `:8080`) and starts it with
`restart: unless-stopped`.

## 6. Firewall

Open inbound TCP:

- `8080` — frontend (required, for every user's browser)
- `54321` — Supabase API/Kong (required — both browsers and agents call this
  directly; the frontend does not proxy it)
- `54323` — Supabase Studio (admin-only; consider leaving this closed to the
  general LAN and only reachable from the server itself or over SSH tunnel)
- `54324` — Inbucket (local dev mail catcher; leave closed once real SMTP is
  configured — see step 8)

## 7. Verify before rolling out agents

```bash
# from another machine on the LAN:
curl -s "http://SERVER_LAN_IP:54321/functions/v1/agent-ingest?action=check_update&version=0.0.0" \
  -H "x-api-key: <your AGENT_API_KEY>"
# expect JSON with latest_version, not a 401/500

# open in a browser from another machine:
http://SERVER_LAN_IP:8080
```

If `check_update` 500s, or a subsequent real event POST returns 200 but rows
never show up in `devices`/`events`, check the `service_role` grants gotcha in
`CLAUDE.md` first — it's the most likely cause and is easy to verify:

```bash
docker exec -i supabase_db_<project> psql -U postgres -d postgres -c \
  "select table_name, string_agg(privilege_type,',') from information_schema.role_table_grants \
   where table_schema='public' and grantee='service_role' group by 1 limit 5;"
# should show INSERT,SELECT,UPDATE,DELETE,... not just TRUNCATE,REFERENCES,TRIGGER
```
(container name is `supabase_db_<project_id>`, where `project_id` is `monisys`
per `supabase/config.toml` unless changed).

## 8. Production hardening checklist

- [ ] Real `AGENT_API_KEY` set (step 3), not the `Ahmed@1985` fallback
- [ ] Seeded `admin@monisys.io` password changed or account removed (step 4)
- [ ] Real SMTP configured for Supabase Auth emails (password reset, invites).
      The CLI stack defaults to Inbucket (`[inbucket]` in `supabase/config.toml`),
      a local catch-all that never actually delivers mail — fine for testing,
      not for real password-reset flows. Configure `[auth.email.smtp]` in
      `supabase/config.toml` with a real provider and re-run `supabase:start`.
- [ ] TLS in front of `:8080` and `:54321` if this deployment is reachable
      beyond a fully trusted LAN — the CLI stack serves plain HTTP. Put a
      reverse proxy (Caddy/Nginx/Traefik) in front of both, or restrict access
      via VPN/firewall instead.
- [ ] Postgres backups scheduled. The CLI-managed Postgres data lives in a
      Docker volume; there's no built-in backup job. Schedule `pg_dump`
      against `supabase_db_<project>` (or snapshot the volume) on a cron.
- [ ] Stale-data cleanup wired up. `cleanup-stale-sessions` and
      `purge-old-data` edge functions exist but nothing calls them on a
      schedule (`pg_cron`/`pg_net` are enabled but unused — see `CLAUDE.md`).
      Either add a `cron.schedule(...)` job that calls them via `pg_net`, or
      hit them from an external cron with an admin bearer token.
- [ ] Docker configured to start on boot (`systemctl enable docker`) so the
      `restart: unless-stopped` containers actually come back after a host
      reboot — this covers both the `web` container and the Supabase CLI's
      own containers.
- [ ] Screenshot/Storage growth monitored — screenshots accumulate in the
      `screenshots` Storage bucket indefinitely without the cleanup above.

## 9. Roll out agents to endpoint machines

For each OS, copy the matching folder (`agent/linux/`, `agent/macos/`,
`agent/windows/`) to the target machine and follow its `README.md`. In each
copy's `config.json`, set:

```json
{
  "server_url": "http://SERVER_LAN_IP:54321/functions/v1/agent-ingest",
  "api_key": "<the AGENT_API_KEY from step 3>",
  "device_id": "<unique per machine>"
}
```

`company_id` can stay `""` for a single-company deployment (the server
auto-assigns the one existing company); set it explicitly if this deployment
hosts more than one company.

The Chrome extension (`extension/`) is loaded independently per browser
(`chrome://extensions` → Load unpacked) and is not part of this Docker
deployment. Its popup (`extension/popup.js`) defaults `ingestUrl` to a
hardcoded hosted Supabase project (`ppulzyvcplmaykutsybj.supabase.co`) —
after loading the extension, open its popup and set `Ingest URL` to
`http://SERVER_LAN_IP:54321/functions/v1/agent-ingest`, `API Key` to the same
`AGENT_API_KEY` from step 3, and a `Device ID`, then Save.
