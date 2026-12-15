# Stable server address (Settings Phase 3)

Agents send their data to the address in their config (`server_url`). If the server's IP changes, agents keep sending to the old one and go silent. The console survives an IP change (it uses the address it was opened at); agents do not.

**Admin → Settings → System → Server address** (`/admin/server-address`) shows:
- **Status:** whether the configured agent address is an IP (fragile), and whether agents use an address other than the configured one.
- **Addresses:** where you opened the console, `SITE_URL` and `API_EXTERNAL_URL` from the server's `.env`.
- **Where agents send their data:** each address agents used for their last upload, how many agents, the last upload, and whether it matches the server.
- **Make the address stable:** a name field, a reachability test from your browser, and the two commands below.

## Pick a stable address (in this order of effort)
1. **The server's local name**, `<hostname>.local` (mDNS). No router change: Linux servers with Avahi announce it; Windows 10+, macOS and Linux with nss-mdns resolve it. It does not cross subnets or VPNs. `hostnamectl --static` shows the name.
2. **A fixed IP from the router** (a DHCP reservation for the server's network card).
3. **A company DNS name**, ideally with HTTPS (see Security).

"Test from this computer" proves only that *your* computer reaches `<address>/health`. A firewall that blocks only the agents' machines is not detected.

## Change the server's address
On the server, from the `deploy` folder:

```bash
./scripts/set-address.sh --site http://gomgom.local:3080 --api http://gomgom.local:8000 --dry-run
./scripts/set-address.sh --site http://gomgom.local:3080 --api http://gomgom.local:8000
```

- Validates both URLs (`http(s)://name[:port]`, nothing else).
- Backs up `.env` as `.env.bak-<timestamp>` (mode 600), sets `SITE_URL` and `API_EXTERNAL_URL` (adds them if missing).
- Restarts `auth gateway functions web` (`--no-restart` skips it; `--env` and `--project` pick another `.env` or compose project).
- Undo: copy the backup over `.env` and run the script again, or restart those services.

The console never runs this script.

## Re-point each agent (once, by hand, with admin rights)
```bash
monisys-agent --configure --server-url http://gomgom.local:8000 --api-key <this agent's key>
```
Or edit `server_url` in the agent config: Windows `C:\ProgramData\MoniSys\config.json`, macOS `/Library/Application Support/MoniSys/config.json`, Linux `/etc/monisys/config.json`. After its next upload (about a minute) the page shows the new address. Agents cannot fetch a new address on their own yet.

## How it works (for developers)
- **Recording:** `agent-ingest` stores the host each upload was sent to in `devices.server_host`, from `X-Forwarded-Host` (else `Host`), via `serverHostFrom()` in `supabase/functions/_shared/serverHost.ts`. Anything that is not a host name or IP (optional port) is stored as NULL; a database CHECK enforces the same.
- **Port:** the nginx gateway forwards `$host`, which drops the port, so the stored value is the host name only (`gomgom.local`, `192.168.8.137`). The comparison with `API_EXTERNAL_URL` uses the host name only.
- **Behind a proxy** that rewrites `Host`, the stored value is the proxy's name.
- **Overview:** `settings_overview()` returns `address.agents_by_host` (host, agents, last upload) for the caller's company.
- **Configured addresses:** the `server-info` function (admins only) returns `SITE_URL` and `API_EXTERNAL_URL` without credentials, query or fragment. The `functions` container gets `API_EXTERNAL_URL` from compose.
- **Tests:** `deploy/native/spike/95-smoke-server-address.sh`, `src/test/serverAddress.test.ts`, `src/test/apiUrl.test.ts` (`serverHostFrom`).
