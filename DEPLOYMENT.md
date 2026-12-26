# MoniSys self-hosted deployment

This guide runs MoniSys on your own servers (instead of hosted Supabase) and installs the desktop agent on Windows and macOS. Read it in order: **1. account and company**, **2. Docker deployment**, **3. agent**.

```
deploy/                 Docker Compose stack (this guide, part 1 + 2)
  docker-compose.yml    every component as its own service
  .env.example          all settings; copy to .env
  scripts/generate-secrets.sh
  db/ gateway/ web/ functions/ bootstrap/ caddy/   images and config
agent/                  agent packaging (part 3)
.github/workflows/agent-build.yml   builds Windows + macOS installers
```

## Choices made (change them if they don't fit)

- **Backend:** the official Supabase server components (Postgres, GoTrue auth, PostgREST, Realtime, Storage, Edge Runtime), because the app is built on them. Studio, analytics, the image proxy and the connection pooler are left out to keep the stack small.
- **Gateway:** nginx instead of Kong. It does path routing and CORS; each service still checks its own JWTs and keys.
- **Signup:** self-signup is **off** (`DISABLE_SIGNUP=true`), and admins create users in the app. Invitation and password-reset emails need SMTP; configure it before enabling signup.
- **Aroma's license:** Enterprise, active, no expiry, 9999 seats. The admin is also the **platform operator**, so they can manage licenses for any other companies.
- **Ports:** web on 3000, API gateway on 8000, all other services bound to `127.0.0.1` unless you split hosts.
- **Agent packaging:** PyInstaller folder build. Windows gets an Inno Setup installer; macOS gets a `.pkg` with a LaunchAgent. Python 3.12, built on GitHub Actions because PyInstaller cannot cross-compile.
- **Cleanup job:** stale sessions are cleaned every 5 minutes by `pg_cron` inside the database, so no external cron caller is needed.

---

## 1. Initial account and company

The one-shot **`bootstrap`** service does all initial setup. It runs automatically with `docker compose up`, and you can re-run it at any time without changing existing data:

1. Waits for the database, auth and storage.
2. Applies every file in `supabase/migrations/` in order, recording each in `supabase_migrations.schema_migrations` (the same table the Supabase CLI uses). Each migration runs in its own transaction.
3. Creates the admin user through the auth admin API, so the password is hashed by GoTrue and never written to SQL.
4. Creates the company **`COMPANY_NAME`** (default `Aroma`), sets its license to Enterprise and active, approves the admin into it as `admin`, makes the admin a platform operator, and names the branding after the company.

**Settings in `deploy/.env`**

```ini
COMPANY_NAME=Aroma
ADMIN_EMAIL=admin@aroma.local      # change to a real address if you want password resets
ADMIN_PASSWORD=                    # generate-secrets.sh fills a random 20-character password
```

**Signing in as admin**

- Open `SITE_URL` (default http://localhost:3000).
- Sign in with `ADMIN_EMAIL` and the `ADMIN_PASSWORD` value from `deploy/.env`.
- The bootstrap log repeats where to sign in: `docker compose logs bootstrap`.

**Notes**

- The password is set only when the user is first created. Changing `ADMIN_PASSWORD` later does nothing. To reset it:
  ```bash
  cd deploy && set -a && . ./.env && set +a
  ID=$(docker compose exec -T db psql -U supabase_admin -d postgres -tAc "select id from auth.users where email='$ADMIN_EMAIL'")
  jq -n --arg p 'NEW-PASSWORD-HERE' '{password:$p}' | curl -s -X PUT "$API_EXTERNAL_URL/auth/v1/admin/users/$ID" \
    -H "Authorization: Bearer $SERVICE_ROLE_KEY" -H "apikey: $SERVICE_ROLE_KEY" -H "Content-Type: application/json" --data-binary @-
  ```
- Re-running the bootstrap never downgrades the license. It only upgrades Aroma's license while it is still the automatic trial.
- After signing in, go to **Admin → API Docs** to create an agent key for part 3.

---

## 2. Docker deployment

> **Installing on another server?** Use the ready-made package instead of building there: `deploy/package/build.sh` makes `release/monisys-<version>.zip` (all images, compose file, installer, README). The server then needs only Docker.

### Requirements

- Linux host(s) with Docker Engine 24+ and the Compose plugin v2.20+.
- `openssl` (for `generate-secrets.sh`).
- About 2 GB RAM for the whole stack on one host.
- Internet access while building the images; none afterwards (the edge functions' dependencies are baked into the `functions` image).

### Single host (quick start)

```bash
cd deploy
cp .env.example .env
./scripts/generate-secrets.sh        # fills POSTGRES_PASSWORD, JWT_SECRET, keys, ADMIN_PASSWORD
# edit .env: SITE_URL / API_EXTERNAL_URL = how users' browsers and agents reach this host
docker compose up -d --build
docker compose logs -f bootstrap     # wait for "[bootstrap] done"
```

Use the **same `.env` on every machine**: the secrets must match everywhere. Keep it private (mode 600, never commit it).

Use a stable name for `SITE_URL` / `API_EXTERNAL_URL` (e.g. `http://<hostname>.local:…` or a reserved IP), not a DHCP address: agents stop reporting when it changes. To change it later: `./scripts/set-address.sh --site … --api … [--dry-run]` (backs up `.env`, restarts the services that use it), then re-point the agents. See `docs/operations/server-address.md` and Admin → Settings → Server address.

### Services, ports, and who must reach them

| Service | Purpose | Container port | Host port (env) | Must be reachable from |
|---|---|---|---|---|
| `web` | React UI (nginx) | 80 | `WEB_PORT` = 3000, **public** | users' browsers |
| `gateway` | API entry point `/auth /rest /realtime /storage /functions` | 8000 | `GATEWAY_PORT` = 8000, **public** | browsers, desktop agents, `functions` host |
| `db` | Postgres 15 (Supabase image) | 5432 | `DB_PUBLISHED_PORT` = 5432 | auth, rest, realtime, storage, functions, bootstrap |
| `auth` | GoTrue | 9999 | `AUTH_PUBLISHED_PORT` = 9999 | gateway, bootstrap |
| `rest` | PostgREST | 3000 | `REST_PUBLISHED_PORT` = 3001 | gateway, storage |
| `realtime` | live updates (websocket) | 4000 | `REALTIME_PUBLISHED_PORT` = 4000 | gateway |
| `storage` | screenshots and logos (files in a volume) | 5000 | `STORAGE_PUBLISHED_PORT` = 5000 | gateway, bootstrap |
| `functions` | edge functions (agent-ingest, admin-create-user, cleanup) | 9000 | `FUNCTIONS_PUBLISHED_PORT` = 9000 | gateway |
| `bootstrap` | one-shot migrations + seed | none | none | (connects out to db, auth, storage) |

- **Public ports** bind to `PUBLIC_BIND_ADDR` (default `0.0.0.0`).
- **Internal ports** bind to `INTERNAL_BIND_ADDR` (default `127.0.0.1`, so other machines can't reach them).
- No service has a hardcoded address for another. They find each other only through these `.env` values:

| Variable | Used by | Single-host default |
|---|---|---|
| `POSTGRES_HOST`, `POSTGRES_PORT` | auth, rest, realtime, storage, functions, bootstrap | `db`, `5432` |
| `AUTH_URL` | gateway, bootstrap | `http://auth:9999` |
| `REST_URL` | gateway, storage | `http://rest:3000` |
| `REALTIME_URL` | gateway | `http://realtime:4000` |
| `STORAGE_URL` | gateway, bootstrap | `http://storage:5000` |
| `FUNCTIONS_URL` | gateway | `http://functions:9000` |
| `GATEWAY_INTERNAL_URL` | functions (they call auth, rest and storage through it) | `http://gateway:8000` |
| `API_EXTERNAL_URL` | auth (email links), agents (`server_url`) | `http://localhost:8000` |
| `WEB_API_URL` | web: the API URL the console uses. Unset = `same-origin`: the web container proxies `/auth`, `/rest`, `/realtime`, `/storage` and `/functions` to `gateway:8000`, so the console works at any address (localhost, IP, host name) and keeps working when the server's IP changes. Set it to the gateway's public URL only when the web container cannot reach `gateway:8000` (gateway on another host). | `same-origin` |
| `SITE_URL` | auth (redirects), gateway (allowed browser origin) | `http://localhost:3000` |

### Running a service on its own host

On each machine:

1. Copy the repository, or at least `deploy/`, `supabase/`, `src/`, the root build files and `.dockerignore`.
2. Copy the shared `deploy/.env`.
3. Set that host's values:
   - `INTERNAL_BIND_ADDR` = the host's **private** IP, so other machines can reach its published ports.
   - The `*_URL` and `POSTGRES_HOST` values for every service this host talks to, written as `http://<other-host-ip>:<published port>`.
4. Start **only** that service. `--no-deps` stops Compose from also starting its dependencies locally:
   ```bash
   docker compose up -d --build --no-deps <service>
   ```

**Example: three machines**

| Host | Runs | Key `.env` values |
|---|---|---|
| `10.0.0.10` data | `db` | `INTERNAL_BIND_ADDR=10.0.0.10` |
| `10.0.0.20` services | `auth rest realtime storage functions` | `INTERNAL_BIND_ADDR=10.0.0.20`, `POSTGRES_HOST=10.0.0.10`, `REST_URL=http://10.0.0.20:3001`, `GATEWAY_INTERNAL_URL=http://10.0.0.30:8000` |
| `10.0.0.30` edge | `gateway web` (+ `caddy`) | `AUTH_URL=http://10.0.0.20:9999`, `REST_URL=http://10.0.0.20:3001`, `REALTIME_URL=http://10.0.0.20:4000`, `STORAGE_URL=http://10.0.0.20:5000`, `FUNCTIONS_URL=http://10.0.0.20:9000`, `SITE_URL`/`API_EXTERNAL_URL` = public URLs |

```bash
# 10.0.0.10
docker compose up -d --build --no-deps db
# 10.0.0.20
docker compose up -d --no-deps auth rest realtime storage
docker compose up -d --build --no-deps functions
# 10.0.0.30
docker compose up -d --build --no-deps gateway web
# run setup once, from any host with the shared .env (container needs real host IPs, not 127.0.0.1)
docker compose run --rm --no-deps -e POSTGRES_HOST=10.0.0.10 \
  -e AUTH_URL=http://10.0.0.20:9999 -e STORAGE_URL=http://10.0.0.20:5000 bootstrap
```

Firewall the internal ports to your private network. Postgres must only be reachable by the services that need it.

### HTTPS (strongly recommended)

Without TLS, passwords, agent keys and screenshots travel in clear text. On the edge host, with two DNS names pointing at it and ports 80/443 open:

```ini
WEB_DOMAIN=monitor.example.com
API_DOMAIN=api.monitor.example.com
SITE_URL=https://monitor.example.com
API_EXTERNAL_URL=https://api.monitor.example.com
PUBLIC_BIND_ADDR=127.0.0.1          # only Caddy is exposed
```

```bash
docker compose --profile tls up -d caddy
docker compose up -d web auth gateway   # pick up the new URLs
```

Caddy obtains and renews Let's Encrypt certificates. If you already have a reverse proxy, point it at web `:3000` and gateway `:8000` instead.

### Operations

- **Logs:** `docker compose logs -f <service>`.
- **Upgrade the app:** pull the new code, then:
  ```bash
  docker compose up -d --build
  docker compose run --rm bootstrap   # applies new migrations
  ```
- **Back up the database:**
  ```bash
  docker compose exec -T db pg_dump -U supabase_admin -d postgres -Fc > monisys-$(date +%F).dump
  ```
  Also back up the screenshots. `--xattrs` is required: without it, restored screenshots do not open.
  ```bash
  docker run --rm -u 0 --entrypoint tar -v monisys_storage-data:/v:ro monisys/logship:latest cz --xattrs --xattrs-include='user.*' -C /v . > monisys-screenshots-$(date +%F).tgz
  ```
  To restore them, into a stopped stack:
  ```bash
  docker run --rm -i -u 0 --entrypoint tar -v monisys_storage-data:/v monisys/logship:latest xz --xattrs --xattrs-include='user.*' -C /v < monisys-screenshots-DATE.tgz
  ```
- **Reset everything** (deletes all data): `docker compose down -v`.
- **Changing `JWT_SECRET`:** it signs `ANON_KEY` and `SERVICE_ROLE_KEY`. Clear all three, re-run `generate-secrets.sh`, then restart every service. Everyone is signed out.

---

## 3. Desktop agent (Windows and macOS)

### How it is packaged

- **The agent:** the agent logic is `src/docs/windows-agent.py` and `src/docs/macos-agent.py`, the same files the app offers for download. `agent/launcher.py` wraps them for installed use:
  - fixed config location
  - validation and defaults
  - log file
  - one instance per user
  - automatic restart after a crash
- **Bundling:** PyInstaller packs Python 3.12 and every dependency (pinned in `agent/requirements-*.txt`) into a folder, so the target machine needs **nothing** preinstalled.
- **Windows:** `MoniSysAgent-Setup-x.y.z.exe` (Inno Setup).
  - Installs to `C:\Program Files\MoniSys Agent`.
  - Writes the config to `C:\ProgramData\MoniSys\config.json`, which users can read but only admins can change.
  - Starts the agent at every user's logon (HKLM Run key). It runs in the user's desktop session, because a Windows service couldn't see windows or take screenshots.
- **macOS:** `MoniSysAgent-x.y.z-<arch>.pkg`.
  - Installs to `/Library/Application Support/MoniSys/agent`.
  - Adds a LaunchAgent, `/Library/LaunchAgents/com.monisys.agent.plist`, that runs in every user's login session and restarts the agent if it crashes.
  - There's one package per CPU type (`arm64`, `x86_64`).

### Build

**Option A: GitHub Actions (recommended; you don't need a Windows or Mac build machine)**

1. Push the repository to GitHub.
2. Under **Actions → Build agent installers → Run workflow**, or push a tag like `agent-v1.0.0`.
3. Download the artifacts: `monisys-agent-windows-x64`, `monisys-agent-macos-arm64` and `monisys-agent-macos-x86_64`.

**Option B: local builds**

- **Windows 10/11 x64.** Needs Python 3.12 x64 from python.org; for the installer, also Inno Setup 6.3+ (`winget install JRSoftware.InnoSetup`).
  ```powershell
  cd agent
  powershell -ExecutionPolicy Bypass -File build_windows.ps1
  # -> agent\dist\MoniSysAgent-Setup-1.0.0.exe
  ```
- **macOS 12+.** Needs Python 3.12 and the Xcode command line tools.
  ```bash
  cd agent
  ./build_macos.sh
  # -> agent/dist/MoniSysAgent-1.0.0-<arch>.pkg
  ```

The version comes from `agent/VERSION`. For Mac distribution without Gatekeeper warnings, set `MACOS_APP_SIGN_ID` and `MACOS_PKG_SIGN_ID` (Developer ID certificates) before building, then notarize the `.pkg` with `xcrun notarytool`.

### Configure: connecting the agent to the server

The agent needs exactly two values. Everything else has defaults.

| Setting | Value |
|---|---|
| `server_url` | `API_EXTERNAL_URL` (e.g. `https://api.monitor.example.com`). The launcher appends `/functions/v1/agent-ingest`. |
| `api_key` | An agent key from **Admin → API Docs → Create key** (`msk_…`). It decides which company the data belongs to. |

- `device_id` defaults to a stable machine id (`win-…` or `mac-…`) and `username` to the logged-in user.
- `file_watch_paths` defaults to the user's Documents, Desktop and Downloads; `~` and `%VAR%` are expanded per user.
- Other options (screenshot interval, quality, which monitors are on) are shown in `agent/config.example.json`.

### Install on Windows

- **Interactive:** run `MoniSysAgent-Setup-x.y.z.exe` as an administrator and enter the API URL and agent key when asked. The agent starts at the end of setup and at every logon.
- **Silent** (Intune, GPO, SCCM):
  ```bat
  MoniSysAgent-Setup-1.0.0.exe /VERYSILENT /SUPPRESSMSGBOXES /SERVERURL=https://api.monitor.example.com /APIKEY=msk_...
  ```
- **Upgrades** keep the existing config unless you pass `/SERVERURL` and `/APIKEY` again.
- **Uninstall** from Settings → Apps → MoniSys Agent.

### Install on macOS

1. Install the package for the Mac's CPU:
   ```bash
   sudo installer -pkg MoniSysAgent-1.0.0-arm64.pkg -target /
   ```
2. Configure it, either:
   - **Ship the config with the pkg:** put a `monisys-agent.json` (same format as `config.example.json`) next to the `.pkg` and it's installed automatically. This also works for MDM deployments that copy both files.
   - **Or configure afterwards:**
     ```bash
     sudo "/Library/Application Support/MoniSys/agent/monisys-agent" --configure \
          --server-url https://api.monitor.example.com --api-key msk_...
     # then, as the logged-in user (not sudo): load and (re)start the agent
     launchctl bootstrap gui/$(id -u) /Library/LaunchAgents/com.monisys.agent.plist 2>/dev/null
     launchctl kickstart -k gui/$(id -u)/com.monisys.agent
     ```
3. **Grant permissions** (macOS requires the user or MDM to grant these; no installer can):
   - **Screen Recording** for `monisys-agent` (screenshots).
   - **Automation** prompts for System Events and browsers (window titles and URLs).
   - With MDM, deploy a PPPC profile for `com.monisys.agent`.
4. **Uninstall:** `sudo bash agent/macos/uninstall.sh`.

### Verify an installed agent

```bash
# Windows: "C:\Program Files\MoniSys Agent\monisys-agent.exe" --check
# macOS:
"/Library/Application Support/MoniSys/agent/monisys-agent" --check
```

`--check` validates the config and sends an empty batch. It reports the server's verdict:

| Result | Meaning |
|---|---|
| `OK` | Connected |
| `401` | Wrong or revoked key |
| `402` | Company license inactive, or its device limit is reached (the message says which) |

Logs:

- **Windows:** `%LOCALAPPDATA%\MoniSys\logs\agent.log`
- **macOS:** `~/Library/Logs/MoniSys/agent.log`

The device appears under **Devices** in the web app within about a minute.

---

## Known limitations

- **Data migration:** this is a fresh database. Moving data from the hosted Supabase project is not covered: use `pg_dump`/`pg_restore` for the `public` schema and copy the storage objects.
- **Single point of failure:** Postgres runs as one instance. For high availability, use a managed Postgres and point `POSTGRES_HOST` at it.
- **Email:** without SMTP there are no password-reset or invitation emails. Admins reset passwords as shown in part 1.
- **Login-page branding:** the branding row can only be read by signed-in users, so the login page uses default colours.
- **Agent screenshots on macOS** need the Screen Recording permission on each Mac, or a PPPC/MDM profile.
- **Agent signing:** Windows builds are unsigned unless you add an Authenticode step, so SmartScreen may warn on first run.
