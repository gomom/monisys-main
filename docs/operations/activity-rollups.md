# Activity rollups (K1)

Hourly activity summaries feed every analytics page from K2 onwards. They are derived from the agent
event stream; the raw `events` stay the source of truth.

## What runs
| Item | Where | Schedule |
|---|---|---|
| `public.run_activity_rollups()` | `pg_cron` job `activity-rollup` | every 5 minutes |
| Retention of `activity_hourly` | `retention-run` (data type `activity_rollups`, default 400 days) | hourly, with the other types |

The job recomputes, per device, the UTC hours touched by events that arrived since its watermark
(with a 2-minute overlap and the hour before). Recomputing is idempotent. An advisory lock makes a second
concurrent run return `{"skipped": "another rollup is running"}` instead of waiting.

`pg_cron` must run jobs in background workers (`cron.use_background_workers = on`, `max_worker_processes >= 16`),
so jobs never need a password-based libpq connection. The Docker stack's Supabase image already works;
the native Postgres role must set both (`deploy/native/spike/10-postgres.sh` does).

## Daily model (K2)
`activity_daily` holds seconds per local day (company time zone), agent identity (`activity_subjects`) and app/site.
- **Maintenance:** `rollup_device_range` keeps it in step (whole local days around each recomputed range).
- **Time-zone change:** changing the company time zone rebuilds it for that company in the same transaction (`rebuild_activity_daily`).
- **Who reads it:** dashboards over whole local days longer than 48 hours. Shorter or partial ranges read `activity_hourly`.
- **Retention:** follows `activity_rollups`.

To rebuild by hand (for example after writing hourly rows directly):
```sql
select public.rebuild_activity_daily('<company uuid>');
```

## First and last activity (K3)
`activity_bounds` stores the first and last active second per hour and identity. It is written by the same job and used by Time & Attendance for first/last activity, late starts and early departures.
- **Days before K3:** the K3 migration rebuilt the last 35 days exactly. Older hours got whole-hour bounds.
- **Retention:** follows `activity_rollups`.

## Checking health
```sql
select watermark, last_run_at, last_result from public.activity_rollup_state;   -- errors[] lists failed devices
select status, return_message, start_time from cron.job_run_details d
  join cron.job j using (jobid) where j.jobname = 'activity-rollup' order by runid desc limit 5;
```
Healthy: `last_run_at` within the last 5 minutes and `errors` empty. A device in `errors` keeps its previous
rollups; fix the cause, then rebuild it with the backfill below. The console shows the last refresh under
Admin > Organization > Time zone & week.

## Rebuilding history
The first run covers the last 31 days. For older data, or after correcting events:
```sql
select public.rollup_activity_backfill('<company uuid>', '2026-01-01', '2026-06-30');  -- <= 366 days, 7-day chunks
```
Run it as `supabase_admin` (or the service role). It waits for the incremental job instead of skipping.

## How time is attributed
- `app_usage` starts a foreground-app segment and clears the website.
- A `web_activity` page visit sets the website, if its browser is the foreground app. History-sourced visits from
  another browser are ignored. `active_time` records describe the past and do not switch the site.
- `idle` (state `idle`) starts idle time retroactively at `ts - idle_seconds`; `idle` (state `active`), `unlock` and session `login` end it.
- `lock` is away time and a session `logout` is off. Neither is counted.
- Heartbeats only split segments. A segment lasts at most 300 s past its last event, so a stopped agent counts as offline.

Categories and ratings are resolved when data is read: changing a rule, rating or employee binding changes past
figures immediately, with no recompute.

## Known limits
- Hours are UTC. Daily totals for zones with half-hour offsets are approximate to the hour.
- Returning to a browser tab without a URL change counts as browser time with no website. An agent change is needed
  to report the current URL on refocus.
- The idle threshold is the agent's `idle_threshold` (default 300 s); a server-side setting needs the agent configuration channel.
- Existing pages still read raw `events` with company-wide RLS. The department scope applies to the new RPCs only.
- Performance (200 employees, 31 days, see `tasks/k2-dashboard.md`):
  - 15 apps/sites per person per day: ~0.45 s
  - 30 per person per day: ~0.7 s
