# Retention job and evidence governance: operations

## What runs
`POST /functions/v1/retention-run` with header `x-cron-secret: $CRON_SECRET`. The secret must be at least 32 characters; without it the endpoint returns 401.

Each run is idempotent and time-boxed to about 50 s; whatever is left is picked up by the next run. It does the following:

1. **Screenshots past their deadline.** The deadline is `retention_until` set at ingest from the screenshot policy, otherwise the company's `screenshots` retention.
   - Storage objects are **deleted first**, then their rows.
   - A failed object delete keeps the row, so the next run retries it.
2. **Rows past retention** for events, usb_events, alerts, closed sessions and audit_events. Audit retention is at least 365 days.
   Storage monitoring events (`storage_events`) are purged by `purge_storage_events()`: each target's `retention_days`, otherwise 180 days; events of removed targets use 180.
3. **Records:**
   - one row in `retention_runs` (status `success`, `partial` or `failed`, with counts and errors)
   - one `retention.run` audit row (no per-row audit spam)

Defaults when a company sets nothing:

| Data | Days |
|---|---|
| events | 180 |
| screenshots | 30 |
| usb_events | 365 |
| alerts | 365 |
| sessions | 365 |
| audit_events | 730 |
| storage_events | 180 (per target `retention_days` overrides) |

## Schedule it (hourly)
**Native VM (systemd):** `/etc/systemd/system/monisys-retention.service`
```ini
[Unit]
Description=MoniSys retention run
After=network-online.target

[Service]
Type=oneshot
EnvironmentFile=/etc/monisys/retention.env   # CRON_SECRET=..., API_URL=https://api.example.internal (mode 0600)
ExecStart=/usr/bin/curl -fsS --max-time 90 -X POST -H "x-cron-secret: ${CRON_SECRET}" ${API_URL}/functions/v1/retention-run
```
`/etc/systemd/system/monisys-retention.timer`
```ini
[Unit]
Description=Hourly MoniSys retention

[Timer]
OnCalendar=hourly
RandomizedDelaySec=300
Persistent=true

[Install]
WantedBy=timers.target
```
```bash
sudo systemctl daemon-reload && sudo systemctl enable --now monisys-retention.timer
```

**Current Docker host (installed 2026-11-30):** a systemd **user** timer for user `gomgom`:
- `~/.config/systemd/user/monisys-retention.{service,timer}`, hourly, with up to 5 minutes of random delay, catching up missed runs
- it runs `deploy/scripts/retention-run.sh`, which reads `CRON_SECRET` from `deploy/.env` and sends it via a 0600 header file (never on the command line)
- the script exits non-zero on a failed or partial run
```bash
systemctl --user list-timers monisys-retention.timer       # next run
journalctl --user -u monisys-retention.service -n 20         # results (no secrets logged)
systemctl --user start monisys-retention.service             # run now
systemctl --user disable --now monisys-retention.timer       # stop scheduling
```
A user timer runs only while that user has a session. To keep it running after logout or a reboot without login, enable lingering:
```bash
loginctl enable-linger gomgom
```
On the native production VM, use the system units above instead.

**Check:**
- `select * from retention_runs order by id desc limit 5;` (as a platform admin), or the `retention.run` rows in the console's Audit Log.
- Alert when no `success`/`partial` run has happened in 2 hours (task T29).

## Deletion caveats
- Deleting from Postgres frees space only after `VACUUM`; storage files are removed at once.
- **Backups still contain deleted data** until they age out. Align backup retention (task T28) with the shortest data retention you promise.
- Privacy rules and screenshot policies apply to **new** data only. Existing rows are not rewritten. Lower the retention if older data must go sooner.

## Evidence access model (Phase 2)
- **Who can see screenshots:**
  - screenshot rows: admin, manager and analyst of the same company
  - image bytes: only through `evidence-url`, which needs a stated purpose (10–500 characters), returns a 60-second link, and audits every view, download or denial
  - browsers have no direct read access to the `screenshots` bucket
- **Roles:** `auditor` sees the audit log and configuration, never evidence. `viewer` no longer sees screenshots (compatibility change).
- **Blur:** a `blur` screenshot policy is a contract the agent must meet; the server refuses unblurred images under it. No current agent blurs, so enabling blur stops screenshots for that scope until agents support it.

## Assumptions (settings, not legal advice)
These controls support minimisation, purpose limitation and accountability. Whether a configuration is lawful depends on your jurisdiction, contracts and employee notices.

Typical expectations:
- monitored staff are informed
- retention is the shortest period that serves the documented purpose
- evidence access is limited and logged

Confirm with counsel before production rollout.
