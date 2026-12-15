# K2 Dashboard and live monitoring: plan and log

**Source:** `tasks/kickidler-gap-analysis.md`, gaps G4 and G5, with the shared analytics components. Builds on K1 (`tasks/k1-foundation.md`).

**Exit criteria (from the roadmap):**
- The dashboard RPC answers in under 500 ms at 200 employees × 31 days (load-tested).
- A UI end-to-end test passes.

## Rulings
| Topic | Ruling | Cost if wrong |
|---|---|---|
| "Work-related" | Productive + neutral active time. Undefined and unproductive are not work-related; idle is never counted. The definition is shown in the KPI tooltip. | A label/definition change |
| Late starts, early departures, "scheduled hours only" | Not in K2: they need work schedules (K3). The dashboard shows no placeholder numbers for them. | K3 adds the cards |
| Where the dashboard lives | A new page, **Workforce** (`/workforce`). The existing dashboard (`/`) is unchanged until the new one is accepted. | A route change |
| Who sees it | Admin, manager, analyst and viewer, with the K1 department scope applied in the RPCs. Gated by the "Productivity Analytics" licence feature, like the current Productivity page. | — |
| Comparison | The previous period of the same length, immediately before. | — |
| Buckets | Hours for ranges up to 2 days, otherwise days; both in the company time zone. | — |
| "Pay attention" | Employees with at least 30 minutes of activity in both periods, ranked by the change in productive share (percentage points), plus the largest increases in unproductive time. | Tuning thresholds |
| Live monitoring | One row per device, with its resolved employee: <br>• **Online:** `devices.last_seen` within the last 3 minutes. <br>• **Online since:** the agent's reported session start. <br>• **Current activity:** app and website from the latest events, plus state (active / idle / locked). <br>• **Not shown:** window titles (data minimisation). <br>• **Refresh:** polling every 15 seconds, because the native deployment has no Realtime. | — |

## Tasks
- [x] T1 Migration `20261201100200_k2_dashboard.sql`: `dashboard_summary`, `live_status`, and a daily read model (`activity_subjects`, `activity_daily`) added after the first load test
- [x] T2 `85-smoke-k2.sh` (runs the K1 suite for fixtures, then values, scope, filters, validation, daily model, live status) and `86-load-k2.sh` (200 × 31 load test)
- [x] T3 `src/lib/analytics.ts` (periods in a time zone, previous period, bucket filling, response parsing) with Vitest
- [x] T4 Components in `src/components/analytics/*`, pages `WorkforcePage` and `LiveMonitoringPage`, routes, sidebar
- [x] T5 Playwright e2e test (`e2e/workforce.spec.ts`; runs against a deployed console with credentials from the environment), lint, tsc, build, browser check

## Rulings made during implementation
| Topic | Ruling | Cost if wrong |
|---|---|---|
| Daily read model | **Why:** the first load test took 4.3 s for 31 days. <br>**What:** `activity_daily` holds seconds per (local day, agent identity, app/site). The rollup job keeps it in step, and it is rebuilt for a company when its time zone changes (synchronous; seconds per million hourly rows). <br>**When it is used:** ranges of whole local days over 48 hours. Other ranges read hourly rows. Categories, ratings and employee binding are still resolved when data is read. | More storage; a slow time-zone save at very large scale |
| Agent identities as integers | `activity_subjects` gives each (device, username) an integer id, so grouping avoids text keys. | — |
| App and website rating label | The rating of the app's or site's most-used category in the current period, using company ratings. Totals still apply department overrides. | A label can differ from a department's view |
| Department ranking | Counts direct members only (sub-departments are separate rows). The department filter includes sub-departments. | — |
| Rankings | Productive time, productive share or unproductive time. The panel says the ratings follow company rules. | — |
| Spike Postgres | `jit = off` in the spike only, because its unpacked Postgres has no LLVM. An apt-installed PostgreSQL 16 ships it. | — |
| PL/pgSQL and parallel query | The dashboard runs as one `SELECT INTO`. Postgres will not parallelise it (the call has a row limit), so cost scales with rows per person per day. | See the load test |

## Verification (2026-12-01, native spike, not the live server)
| Check | Result |
|---|---|
| `85-smoke-k2.sh` (includes the K1 suite, 69/69) | **42/42**, run twice. Covers: <br>• exact values against hand-calculated fixtures <br>• hour and day buckets in the company time zone <br>• department filter with sub-departments; employee filter <br>• manager scope, auditor denial, cross-company isolation, validation <br>• "pay attention" <br>• daily model equal to hourly totals, and its rebuild on a time-zone change <br>• live status: online, offline, state, session start, app, site, today's time, scope <br>• REST and anonymous denial |
| `70-smoke-roadmap.sh` (regression) | 57/57 |
| `86-load-k2.sh`, **typical** (200 employees, 31 + 31 days, 620k hourly rows, 15 apps/sites per person-day) | Dashboard 31 days (admin): **456 ms median: PASS** (< 500 ms). <br>Department manager: 114 ms. <br>1 day: 131 ms. <br>live_status: 12 ms. |
| `86-load-k2.sh`, **heavy** (30 apps/sites per person-day) | Dashboard 31 days (admin): **721 ms: over target**. <br>Department manager: 267 ms. <br>1 day: 128 ms. |
| Before the daily model | 4,281 ms (same data, heavy) |
| Lint / tsc / Vitest / build | 0 errors (8 old warnings) / 0 / 97/97 (20 new) / OK |
| Playwright (`e2e/workforce.spec.ts` + smoke, local Chrome via `E2E_CHANNEL=chrome`) | 5/5. Covers: sign-in redirect, dashboard Day/Month with the hourly chart, Live page polling (two or more calls, all 200) |
| Browser (spike console) | Workforce Day view matches the SQL fixtures (2h 28m active, 5 people, 77% work-related, 70.3% productive, 9.2% idle). Live page flipped a device to Online / Active / "since 05:14" / Chrome on github.com within one 15-second refresh, without a reload. |

**Found and fixed during verification:**
- FULL JOIN on `IS NOT DISTINCT FROM` is not supported; the query now uses one subject key.
- Ranking order was not deterministic on ties.
- App rating labels were taken from the comparison period.
- Repeated y-axis labels at small values.
- The 31-day dashboard took 4.3 s. Fixed with the daily model, integer keys and a single grouping-sets pass.

**Known limits (not fixed):**
- **Heavy profile:** 30 different apps/sites per person per day for 200 people over 31 days takes about 0.7 s.
- **Ranges that are not whole days:** multi-day ranges that are not whole local days read hourly rows and take about 1.5 s. The console always sends whole days.
- **Organization page totals:** `employee_activity_totals` (K1) reads hourly rows: about 0.8 s for 31 days at 200 employees. The Organization page asks for 7 days.
- **Two "online" definitions:**
  - Sidebar count: `devices.status`, maintained by the existing cleanup job.
  - Live page: last check-in within 3 minutes.
  - The two can differ for up to a few minutes.

## Live deployment (2026-12-01, approved by the user: "Back up and deploy")
| Step | Result |
|---|---|
| Backup | `~/monisys-backups/20261201-065639/`: postgres.dump (pg_restore lists 77 data tables), roles.sql, storage.tgz, deploy.env, SHA256SUMS |
| Rehearsal on live data (one transaction, then ROLLBACK) | No errors. Daily totals = hourly totals; the rollup job, dashboard (as the live admin) and live status all returned data; `activity_daily` absent afterwards |
| Apply | `docker compose -p monisys run --rm bootstrap`: 1 applied, 45 total |
| Containers | web rebuilt and restarted; PostgREST schema reloaded. Functions unchanged in K2. |
| Checks | <br>• **Access:** anonymous calls get 401 on `dashboard_summary` and `live_status`. <br>• **Dashboard (admin, 7 whole days in the company zone, UTC):** daily path, 25 ms. <br>• **Live status:** 2 devices, 18 ms. <br>• **Data:** daily totals = hourly totals; audit chain intact. <br>• **Pages:** `/workforce` and `/live` and both bundles serve 200. <br>• **Cron:** `activity-rollup` succeeded at 07:00 EET, the first run after the deploy. |

**Not exercised on live:** the job's daily-model step on new agent events. No agent was online, so the 07:00 run processed 0 devices. It is covered by the spike suite (`85-smoke-k2.sh`: daily = hourly after the job, and rebuild on a time-zone change).
