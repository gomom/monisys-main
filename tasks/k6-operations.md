# K6 Operations: plan and log

**Source:** `tasks/kickidler-gap-analysis.md`, gaps G14, G15 and G16.

**Exit criteria (from the roadmap):** a scheduled report is received; the status page reflects real services.

## Rulings
| Topic | Ruling | Cost if wrong |
|---|---|---|
| Report types | **Workforce summary:** per employee, active / productive / neutral / unproductive / idle time and productive share. **Attendance:** per employee, workdays, presence, late and early counts with minutes, absences, time off, average first/last activity. **Events:** one row per event. | More types later |
| Format | CSV attached to an email (UTF-8 with BOM so Excel opens Arabic text correctly). A PDF is not built server-side yet. | PDF later |
| Schedules | Daily (yesterday), weekly (previous company week) or monthly (previous month). Sent at a chosen local hour (company time zone). <br>Optional department filter; up to 20 recipients. | — |
| Scheduling | `pg_cron` runs `queue_due_reports()` every 15 minutes. It creates one run per schedule and period (unique), so the same period is never sent twice. <br>"Send now" queues the latest complete period. | — |
| Building and sending | **Building:** CSV is built in SQL (`report_csv`) by internal, unscoped functions. Reports are company-wide or limited to a chosen department, regardless of who created the schedule (admin-only feature). <br>**Sending:** `notify-run` (already on a one-minute timer) also sends due report runs: same SMTP settings, same retry and backoff. <br>**Audit:** each delivery writes `report.delivered`. | — |
| Size | At most 5,000 rows per report; larger reports are truncated and say so. | — |
| System status | **Who sees it:** company admins. **What it shows:** agents online/offline (last check-in), rollup job freshness and errors, event rules with errors, notification and report queues, last retention run, background job results (pg_cron), and screenshot storage used. <br>Database size is shown to platform admins only. | — |
| Storage estimate | Per data type: rows or bytes now, average per day over the last 7 days, retention days, and the projected steady state (daily average × retention). | Linear projection only |
| Collection on/off per data type | Not in K6. Screenshots can already be switched off (screenshot policies); the other collectors need the agent configuration channel (agent roadmap). | — |

## Tasks
- [x] T1 Migration `20261201100800_k6_operations.sql`
- [x] T2 `notify-run`: report runs, CSV attachment (`_shared/smtp.ts` multipart)
- [x] T3 `deploy/native/spike/90-smoke-k6.sh` and regression
- [x] T4 Console: Admin → Report Distribution, Admin → System Status
- [x] T5 Tests, build, browser check, docs (`docs/operations/reports-and-status.md`)

## Status (2026-12-01): implemented and verified on the Docker test stack; deployed live
**Verified:**
- Migration applied twice to the test stack (idempotent).
- `90-smoke-k6.sh`: 63/63, run twice. It covers:
  - validation and access;
  - report periods;
  - the queue job (idempotent, send hour, disabled schedules);
  - CSV content for all three reports (BOM, quoting, formula guard, department filter, truncation);
  - delivery through `notify-run` to the SMTP sink (the attachment is byte-identical to `report_csv`);
  - audit, retry/backoff and final failure;
  - system status and storage estimate access and shape.
- Regression on the same stack: K1 69/69, K2 42/42, K3 49/49, K4 54/54, K5 36/36.
- Exit criterion "a scheduled report is received": a monthly schedule was queued by the `report-schedules` pg_cron job at 12:00 and delivered by `notify-run` to the local SMTP sink with its CSV attachment.
- Exit criterion "the status page reflects real services": System Status shows the live pg_cron jobs and their results, the rollup watermark, agents by last check-in, queues and storage.
- Vitest 149/149 (new: `src/test/operations.test.ts` and report attachment tests in `src/test/notify.test.ts`); tsc clean; full-repo ESLint 0 errors (8 existing warnings).
- Production build OK.
- Browser check of both pages: create with validation, Send now, delivery, history.
- Playwright `e2e/operations.spec.ts` 3/3 against the test stack.

**Rulings made during the work:**
- **Row totals:** the storage estimate's whole-table row count uses planner statistics (`reltuples`), not `count(*)`. Cost if wrong: the size estimate is off until the next `ANALYZE`.
- **Moving a schedule:** moving a schedule to another company is refused by the guard trigger, before RLS.

**Not done:**
- SMTP is still not configured on the live server, so reports would queue and fail there until it is.

## Live deployment (2026-12-01, K5 and K6 together, approved by the user: "Back up and deploy")
| Step | Result |
|---|---|
| Backup | `~/monisys-backups/20261201-121343/`: postgres.dump (pg_restore lists 90 data tables), roles.sql, storage.tgz, deploy.env, SHA256SUMS |
| Rehearsal on live data (one transaction, then ROLLBACK) | Both migrations, plus the following as the live admin, all with no errors:<br>• `run_activity_rollups()`<br>• `system_status`, `storage_estimate`<br>• `productivity_heatmap`, `apps_websites`, `activity_lanes`, `dashboard_summary`<br>• three test schedules queued and built by `report_csv`<br>Afterwards the tables and cron jobs were absent. |
| Apply | `docker compose -p monisys run --rm bootstrap`: 2 applied, 51 total. New pg_cron jobs `report-schedules` (*/15) and `report-runs-retention` (03:23). |
| Containers | functions (new `notify-run`) and web rebuilt and restarted; compose config valid; PostgREST schema reloaded |
| Checks | • **Anonymous access:** 401 on `report_schedules`, `report_runs`, `system_status`, `storage_estimate`, `send_report_now`, `report_csv`, `claim_report_runs`, `complete_report_run`, `queue_due_reports`, `productivity_heatmap`, `activity_lanes`, and `notify-run` without the secret.<br>• **Pages:** `/admin/reports`, `/admin/system-status`, `/productivity-analysis`, `/apps-websites`, `/activity-history` serve 200.<br>• **Jobs:** first runs after the deploy (12:15 EET) succeeded: `activity-rollup` on the new segment code with 0 errors, `report-schedules`, `event-rules`, and the `monisys-notify` timer (exit 0).<br>• **Data:** audit chain intact. |

**Not exercised on live:**
- Real report delivery, because SMTP is not configured.
- A browser sign-in, because it would need the production admin password.
