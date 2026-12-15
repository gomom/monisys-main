# Settings Phase 3: stable server address (plan and log)

**Chosen by the user (2026-12-06):** "Stable server address". **Why:** the server's LAN address keeps changing: 192.168.100.7, then 172.20.8.225, 192.168.26.36, now 192.168.8.137. Agents keep sending to the old address, and the live devices went silent (last seen 17 days and 13 hours ago). The console survives since the same-origin fix; agents do not.

**What exists already:** this host runs `avahi-daemon` and announces **`GomGom.local`** on the LAN (it resolves to 192.168.8.169, the USB Ethernet interface; Wi-Fi is .137). Windows 10+, macOS and Linux (with nss-mdns) resolve `.local` names with no router change. This is the cheapest stable address.

## Rulings
| Topic | Ruling | Cost if wrong |
|---|---|---|
| What the software does | **Show:** the address each agent actually uses. **Compare:** it with the configured address. **Test:** reachability from the admin's browser. **Change:** the server's configured address with one script. Network changes (static IP, router reservation, DNS records) stay with the owner; the page gives exact steps. | — |
| Which address an agent uses | `agent-ingest` records the host each upload was sent to (`devices.server_host`, from the gateway's `X-Forwarded-Host`). Validated as a host name or IP with an optional port; anything else is stored as NULL. | Behind a proxy that rewrites Host, the value shows the proxy's name. |
| Port in the recorded address | **Host name only.** The gateway and web nginx forward `$host`, which drops the port. Kept as is: the comparison already uses the host name, and changing the proxies' `Host` handling would touch every API request. Found by the smoke test. | An agent on the right host but wrong port shows as matching. |
| Configured addresses | A new admin-only function `server-info` returns `SITE_URL` and `API_EXTERNAL_URL` from the server's environment (`functions` gains `API_EXTERNAL_URL`). Not secret; read-only. | — |
| Recommendation order | 1. **`<hostname>.local`** (mDNS, works now). 2. **Router DHCP reservation** (keeps the IP). 3. **Company DNS name + HTTPS** (see Security). An IP-literal agent address is flagged as fragile. | mDNS does not cross subnets or VPNs; the page says so. |
| Reachability test | From the admin's browser, `fetch(<address>/health, {mode: "no-cors"})`: an opaque answer means reachable, a network error means not. It proves "reachable from this computer", which is stated as such. | A firewall that only blocks agents' machines is not detected. |
| Changing the server's address | `deploy/scripts/set-address.sh`: validates, backs up `.env` (mode 600), sets `SITE_URL` and `API_EXTERNAL_URL`, restarts auth, gateway, functions and web. `--dry-run` shows the change. Never run by the console. | — |
| Re-pointing agents | Per agent: `monisys-agent --configure --server-url <new> --api-key <key>` (admin rights), or edit `server_url` in the config file (paths per OS from `agent/launcher.py`). The agent itself cannot fetch a new address yet; that needs the agent roadmap. | Agents must be touched once, by hand. |

## Tasks
- [x] T1 Migration: `devices.server_host`; `settings_overview` gains agents grouped by the host they use
- [x] T2 `agent-ingest` records the host; new function `server-info`; compose passes `API_EXTERNAL_URL` to functions
- [x] T3 Console: Settings card "Server address" (System) + page `/admin/server-address`; search entries
- [x] T4 `deploy/scripts/set-address.sh` (dry run, backup, validation)
- [x] T5 Unit, smoke (ingest records the host; overview groups), e2e, browser check, docs

## Status (2026-12-06): implemented, verified and deployed live
**Built:** migration `20261206110000_server_address.sql`; `agent-ingest` records the host; new admin-only function `server-info`; compose passes `API_EXTERNAL_URL` to functions; Settings card "Server address" (System), page `/admin/server-address` and a search entry; `deploy/scripts/set-address.sh`; docs `docs/operations/server-address.md` and a note in `DEPLOYMENT.md`.

**Verified:**
- **Migration:** applied by the real bootstrap on the test stack (58 total), after two manual re-applies, without errors.
- **`95-smoke-server-address.sh`: 13/13.** Uploads via the gateway and the web proxy record the host; a later upload updates it; invalid hosts are refused by the CHECK; the overview groups agents by host; `server-info` gives 401 without a token, 403 for a manager, and the addresses for an admin.
  - First run: 5 failures, because the proxies drop the port. Ruled as "host name only" (see Rulings) and the expectations changed.
- **Regression:** core 14, edge 9, roadmap 57, K1 69, K2 42, K3 49, K4 54, K5 36, K6 63, K7 53, K8 16, Settings 11, safe changes 32: all pass.
- **`set-address.sh`** on scratch copies of `.env`: dry run, bad input refused, apply (backup mode 600), keys appended when missing.
- **Vitest 313/313**; tsc clean; ESLint 0 errors (8 old warnings).
- **Playwright 27 passed**, 3 skipped (new: the page shows the addresses, refuses a bad name and builds both commands; Settings home expects 11 cards).
- **Browser (test stack):** the page renders with 0 console errors; it flags the IP address; "Test from this computer" reports success for a reachable name and a clear failure for an unknown one.

**Live deploy needs:** the migration (bootstrap), the functions image (`agent-ingest`, `server-info`, `API_EXTERNAL_URL` in compose) and the web image. Agents that upload after the deploy show their address; until then they appear as "not reported yet". Changing the live address (`set-address.sh`) and re-pointing agents is a separate decision.

## Live deployment (2026-12-06, approved by the user: "Back up and deploy")
| Step | Result |
|---|---|
| Backup | `~/monisys-backups/20261206-161258/`: postgres.dump (101 data tables), roles.sql, storage.tgz, deploy.env, SHA256SUMS |
| Scope check | Only this migration was pending (57 live, 58 in the repo). Every source file changed since the live web build belongs to this phase. |
| Rehearsal on live data (one transaction, then rolled back) | The migration applied; the overview grouped the 2 live devices by host; the CHECK refused an invalid host; afterwards the column was absent. |
| Apply | bootstrap: 1 applied, 58 total; PostgREST schema reloaded |
| Functions and web | Both rebuilt and restarted. The functions container now has `API_EXTERNAL_URL`. Web: "API at same-origin". Previous images kept as `monisys/web:before-server-address` and `monisys/functions:before-server-address`. |
| Checks | • **Pages:** `/`, `/admin`, `/admin/server-address` and auth health return 200 on every host address (127.0.0.1, 192.168.8.137, 192.168.8.169).<br>• **`gomgom.local`:** the console (`:3080`) and the agent address (`:8000/health`) both answer 200 from this host.<br>• **`server-info`:** 401 without a token, 200 with both addresses as the live admin.<br>• **`agent-ingest`:** answers (401 without an agent key). No test upload was sent to live.<br>• **Overview:** the 2 live devices show as "not reported yet" until their next upload.<br>• **Bundle:** contains the new page. |

**Still open (owner's decision):** live `SITE_URL` / `API_EXTERNAL_URL` still point at an old IP, and both agents are silent. Next: `./scripts/set-address.sh --site http://gomgom.local:3080 --api http://gomgom.local:8000`, then re-point each agent.
