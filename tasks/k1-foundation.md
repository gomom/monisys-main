# K1 Foundation: implementation plan and log

**Source:** `tasks/kickidler-gap-analysis.md`, gaps G1, G2, G3 and G22 (scope part). Approved 2026-12-01.

## Rulings on the open decisions (section 7 of the analysis)
The user approved the plan without answering section 7, so these defaults apply. Each can be changed later without data loss.

| # | Decision | Ruling | Cost if wrong |
|---|---|---|---|
| 2 | Who are employees? | Monitored people are their own records (`employees`), separate from console users. `employees.user_id` is an optional link, used from K7 onwards. | Low: the link column already exists |
| 3 | Rating defaults | Seed 16 work categories with default ratings, plus a starter set of app and domain rules per company. Admins can edit or delete them. | Low: edit in the console |
| 4 | Week start and time zone | Company-level `timezone` (default `UTC`) and `week_start` (default 1, Monday). Employees can override the time zone. | Low: a setting |
| 5 | SMTP | Not needed in K1. | — |
| 6 | Order after K1 | K2 (dashboard) next, as in the roadmap. | — |

## Design rulings
- **Rollup key.** Rollups are keyed by agent identity (device and username), not by employee. Employees are resolved when the data is read, through `employee_identities`. Binding or rebinding an employee therefore never needs a recompute.
- **Categories and ratings.** These are resolved when the data is read too: `activity_items` caches the category per (app, domain), and the rating comes from `activity_categories`, with an optional department override. Changing a rating or rule shows up immediately and needs no recompute. When rules change, only the item catalogue is reclassified.
- **Time attribution from the agent event stream:**
  - `app_usage` starts a foreground-app segment and clears the domain.
  - `web_activity` with the `page_visit` action sets the domain. `active_time` records describe the past, so they are ignored.
  - `idle(state=idle, idle_seconds=N)` marks idle from `ts-N`. `idle(state=active, idle_duration=D)` marks idle from `ts-D` and active again at `ts`.
  - `lock` and `unlock` mark away time. Session `logout` marks off, `login` marks active.
  - Heartbeats change no state but split segments.
  - A segment ends at the next marker, capped at 300 s, so a silent agent counts as offline, not active.
- **Idle threshold.** This is the agent's `idle_threshold` (default 300 s). A server-side setting needs the agent-config channel, so it is deferred.
- **Hourly UTC buckets.** Daily figures in time zones with half-hour offsets (for example India) are approximate to the hour. Egypt is not affected.
- **Incremental job.** `pg_cron` runs it every 5 minutes. It uses an `events.created_at` watermark with a 2-minute overlap; recomputing is idempotent per (device, hour range), and an advisory lock prevents overlapping runs. The first run covers the last 31 days; older history needs `rollup_activity_backfill`.
- **Read scope:**
  - admin and analyst: the whole company
  - manager or viewer with a company-wide role: the whole company
  - manager or viewer with department-scoped roles: those departments and their sub-departments
  - auditor: no activity data
  - Activity from identities with no employee attached is visible only to company-wide readers.
  - Existing pages keep their current company-wide RLS on raw `events` (not changed in K1, so nothing breaks; flagged).
- **Deferred to the agent:**
  - an explicit live/history marker on web events
  - a domain on browser re-focus without a URL change. Today a browser re-focused without a URL change counts as browser time with no domain.

## Tasks
- [x] T1 Org: `companies.timezone/week_start`, `departments.parent_id` (same-company, acyclic, depth ≤ 8), `employees`, `employee_identities`, scope helpers, RLS and audit
- [x] T2 Ratings: `activity_categories`, `department_category_ratings`, default seed per company and for new companies
- [x] T3 Rollups: `activity_items`, `activity_hourly`, `rollup_device_range`, `run_activity_rollups`, backfill, cron job, retention type `activity_rollups`
- [x] T4 Read RPCs: `employee_activity_totals`, `list_unbound_identities`, `create_employees_from_identities`
- [x] T5 Console: Admin → Organization (departments tree, employees, identities, time zone) and Admin → Productivity ratings
- [x] T6 Tests: SQL fixture suite (`deploy/native/spike/80-smoke-k1.sh`), Vitest for the client helpers; lint, tsc, build


## Verification (2026-12-01, native spike database, not the live server)
| Check | Result |
|---|---|
| Migrations apply; re-applying both files is a no-op | 2 applied (44 total); re-apply exit 0, 0 errors |
| `deploy/native/spike/80-smoke-k1.sh` (fixtures, guards, attribution, scope, RLS, REST, audit, retention, cron) | 69/69, run twice (re-runnable) |
| `deploy/native/spike/70-smoke-roadmap.sh` (regression, Phases 1-3) | 57/57 |
| Lint / tsc / Vitest / build / deno check retention-run | 0 errors (8 old warnings) / 0 / 77/77 (11 new) / OK / OK |
| Browser (spike console) | Organization: employees with 7-day totals matching SQL, add employee, bind identity (normalised), duplicate binding refused with message, department tree, time zone saved. Ratings: categories with item counts, department override shown, rating change saved and audited with the acting user |

**Found during verification, fixed:**
- Same-second app switch and page visit were ordered randomly. App switches now apply first.
- The starter rule `word` matched "1Password". It is now `microsoft word` / `winword`.
- The retention delete now uses a TID scan.
- The spike's `pg_cron` failed every job, including the existing `cleanup-stale-sessions`, because jobs opened a password-less connection. The spike now sets `cron.use_background_workers = on`.

**Not done:**
- No Playwright e2e test.
- No load test at 200 employees × 31 days. That belongs to K2's exit criteria, where the dashboard queries are written.

## Live deployment (2026-12-01, approved by the user: "Back up and apply")
| Step | Result |
|---|---|
| Backup | `~/monisys-backups/20261201-061030/`: postgres.dump (pg_restore lists 69 data tables), roles.sql, storage.tgz, deploy.env, SHA256SUMS |
| Rehearsal | Both migrations plus seed, rollup run and checks, inside one transaction on the live PG15 database, then ROLLBACK: no errors; `employees` absent afterwards |
| Apply | `docker compose -p monisys run --rm bootstrap`: 2 applied, 44 total |
| Containers | functions and web rebuilt and restarted; PostgREST schema reloaded |
| Checks | anon gets 401 on `employees` and the totals RPC; admin RPCs work; the 2 real agent usernames appear as unassigned; audit chain intact; 20 categories seeded; cron job `activity-rollup` active; retention-run `success` with the new `activity_rollups` type (0 deleted); both new page bundles served (200); first cron rollup at 06:15 EET `succeeded`: 2 devices, 9 rows, 0 errors |

**Rollback:**
1. Stop the stack.
2. Restore `postgres.dump` with `pg_restore --clean --if-exists`, and `storage.tgz` into the storage volume.
3. Rebuild the previous images.

The migrations only add objects, plus the `companies`/`departments` columns and the replaced `retention_days_for`/`purge_expired_rows`.
