# Storage monitoring

Console page: `/storage-monitoring` (feature "File Activity"; monitoring roles read, admins configure).
Schema: `supabase/migrations/20261202100000_storage_monitoring.sql`. Client contract: `src/lib/storage-monitoring/contract.ts`.

## What is live and what is not

| Piece | State |
|---|---|
| Targets CRUD, pause/resume, remove, version conflicts | Live (RLS: admin writes, audited by `audit_row_change`) |
| Ingest API | Live: `storage-ingest` edge function (agent key, device must belong to the key's company, 1 MB body, 500 events, 120 req/min per device best effort) |
| Health / heartbeat | Live from endpoint agent ≥ 4.1.0 (`src/docs/*-agent.py`) for `endpoint_sensor` targets, every 60 s. Targets with another source assigned to an endpoint report `SOURCE_UNSUPPORTED` (error) |
| Events | Live for `endpoint_sensor` targets: create / modify / delete / rename, `observed`, attribution `reported` (agent's logged-on user). Permission, read and copy events are not produced by the endpoint agent |
| Overflow / unsupported mounts | `NOTIFY_OVERFLOW` on dropped notifications (macOS FSEvents drop flags, Windows empty read, full local buffer; best effort). `NOTIFY_UNSUPPORTED` (degraded) on NFS mounts |
| Connection test | Live for endpoint targets: path exists, list permission (+ change notifications on NFS). Tests not picked up within 2 min show as expired |
| Retention | Scheduled: `retention-run` calls `purge_storage_events()` (per-target `retention_days`, default 180) |
| Server-audit collectors, reconciliation scanner, copy inference, policy evaluation | **Not implemented** (see below). Targets using `server_audit` / `reconciliation` stay "Awaiting sensor" or show `SOURCE_UNSUPPORTED` |
| SIEM forwarding | Flag only; no forwarder |

Demo mode for UI work: `VITE_STORAGE_MONITORING_MOCK=true bun run dev` (dev builds only; banner shown; production bundles exclude the mock).

## storage-ingest API

`POST /functions/v1/storage-ingest`, header `x-api-key: msk_…`, JSON body `{ "action", "device_id", "agent_version"?, … }`. The company comes from the key; a `company_id` in the body is rejected. The device must already exist in `devices` for that company (the agent registers it through `agent-ingest`), otherwise 403. Licence must be valid and include File Activity (402).

| action | body | result |
|---|---|---|
| `config` | — | `{ targets[] }`: enabled targets with `sensor_device_id` = device |
| `heartbeat` | `statuses[] {target_id, health, errors[] {code, message, at}}` (≤ 200, ≤ 20 errors) | upserts `storage_target_status`; `last_heartbeat_at` is server time; `healthy` with errors is stored as `degraded`. Targets not assigned to the device (or paused) are listed in `rejected` |
| `events` | `events[]` (≤ 500): `id` (agent UUID, idempotency key), `target_id`, `occurred_at` (ISO with zone, ≤ 1 h in the future), `event_source`, `operation`, `operation_basis`, `object_path`, `object_kind`, `dest_path`, `actor`, `actor_kind`, `attribution`, `result`, `trace_id`, `correlation_id`, `details` | inserts `storage_events` (`on conflict (id) do nothing`, so retries are safe); bumps `last_event_at`. Unknown fields, honesty violations, a source different from the target's, a category not enabled on the target, `details` > 8 KB, string values > 1024 chars or content-like keys (`content`, `body`, `data`, `preview`, `base64`, …) reject that event. Policy fields are never taken from the sensor |
| `claim_tests` | — | up to 5 pending tests for the device requested in the last 2 min, atomically set to `running`; config reduced to the fields a sensor needs |
| `complete_test` | `test_id`, `status` (`passed` iff every check ok), `checks[] {name, ok, detail}` (≤ 20) | `running` → `passed`/`failed`; 409 if the test is not running or not this device's |

Validation lives in `supabase/functions/_shared/storage-validation.ts` (tests: `src/test/storageIngest.test.ts`).

## Sensor / collector contract (service role)

1. **Config pull**: read enabled `storage_targets` where `sensor_device_id` = own device id.
2. **Heartbeat** (≤ 60 s): upsert `storage_target_status` (`health`, `last_heartbeat_at`, `errors[]` with `{code,message,at}`; codes in `src/lib/storage-monitoring/health.ts`). The console marks a target stale after 5 min (reconciliation: 2 × interval + 5 min).
3. **Events**: insert `storage_events`. Database constraints enforce honesty:
   - `copy` ⇒ `operation_basis = 'inferred'`
   - `reconciliation` ⇒ `attribution = 'unknown'`
   - `attribution = 'verified'` only from `server_audit`
   - never put file contents in `details` (≤ 8 KB metadata)
4. **Tests**: poll `storage_target_tests` with `status = 'pending'` for own device → `running` → `passed|failed` with `checks[] {name, ok, detail}`.
5. **Credentials**: resolve `credential_ref` from the host's secret store. The database never holds secrets.

Sensors and collectors use the `storage-ingest` actions above; they never write the tables directly.

## Remaining backend work

- Server-audit collectors: Windows Security log 4663/5145 (SACLs required), Samba `vfs_full_audit`, Linux `auditd` on the NFS server, NetApp FPolicy/audit. SID/UID → account resolution. They can use `storage-ingest` as a registered collector device.
- Reconciliation scanner: snapshot diff keyed by file ID/inode; rename inference; ACL diff.
- Copy inference: correlate read + create by size/hash within a time window; always `inferred`.
- Permission/ownership events from endpoints (watchdog reports attribute changes as modifications).
- Policy evaluation of storage events against `dlp_policies` (ingest stores `policy_match = false`).
- Per-device credentials: today any holder of the company agent key can act as any registered device of that company (same limitation as `agent-ingest`).
- Durable rate limiting (current limiter is per edge isolate).
- Two users logged on to one device each run an agent with the same `device_id`: both watch the same targets and events are duplicated (different ids).
