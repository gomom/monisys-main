# Scheduled reports and system status (K6)

## What runs
| Job | Where | Schedule |
|---|---|---|
| `public.queue_due_reports()` | `pg_cron` job `report-schedules` | every 15 minutes |
| `public.purge_report_runs()` | `pg_cron` job `report-runs-retention` | daily 03:23; keeps the Alerts retention |
| `notify-run` Edge Function (same timer as notifications) | systemd user timer `monisys-notify` | every minute |

No new service or timer: reports reuse the notification sender and its SMTP settings (see `notifications.md`).

## How a scheduled report is sent
1. **Queue.** Admins create schedules in Admin → Report Distribution: report type, frequency, local send hour, optional department, 1–20 recipients.
   Every 15 minutes `queue_due_reports()` creates one run per enabled schedule once the send hour has passed in the company time zone.
2. **Period.** Each run covers the last complete period:
   - daily: yesterday;
   - weekly: the previous company week (`companies.week_start`);
   - monthly: the previous month.

   The unique key (schedule, period) means a period is never queued twice, even if the job runs late or twice.
3. **Build.** `notify-run` claims up to 5 runs per minute (`claim_report_runs`), which builds the CSV in the database (`report_csv`):
   - UTF-8 with BOM;
   - cells starting with `= + - @` are prefixed with `'`;
   - at most 5,000 rows; larger reports are cut and the email says so.
4. **Send.** One email per run with the CSV attached. Recipients are not listed in the To header.
5. **Record.** `complete_report_run` marks the run sent and writes the audit entry `report.delivered` (run, period, row count, number of recipients; never addresses or content).
   Failures retry after 1, 2, 4, 8 and 16 minutes; the 6th is final.

"Send now" queues the latest complete period immediately (delivered by the next `notify-run`, within a minute).

## Report contents
| Report | One row per | Columns |
|---|---|---|
| Workforce summary | employee with activity | department; active, productive, neutral, unproductive, undefined and idle hours; productive share |
| Attendance | employee in scope | workdays, present days, late starts and minutes, early departures and minutes, absences, time-off days, average first/last activity, at-work/active/offline hours |
| Events | event | local time, employee, department, rule, type, severity, minutes, detail (category/app/domain/keyword) |

Reports are company-wide or limited to one department and its sub-departments, whoever created the schedule.
Only company admins can create, see or send schedules; managers and auditors cannot. Window titles and URLs are never included.

## System status (Admin → System Status)
Company admins see, for their company:
- **Agents:** online (seen in the last 3 minutes), seen today, silent over 7 days, versions.
- **Activity processing:** rollup watermark, delay and errors.
- **Event rules:** enabled rules and rules with errors.
- **Queues:** notification and report queues (waiting, sent, failed).
- **Retention and storage:** last retention run, screenshot storage, license.
- **Background jobs:** every pg_cron job (shared by all companies) with its last result and failures in 24 hours.

The database size and PostgreSQL version are shown to platform admins only.

**Storage estimate:** for each data type (agent events, hourly rollups, audit log, sessions, alerts, screenshots) the page shows:
- rows (or files) and size now;
- the daily average over the last 7 days;
- the retention period;
- the expected size once retention is reached (daily average × retention days).

Table sizes are estimates: the table's size times this company's share of its rows. Screenshot sizes are exact (storage metadata).

## Checking health
```sql
select s.name, r.period_from, r.status, r.attempts, r.last_error
from public.report_runs r join public.report_schedules s on s.id = r.schedule_id
order by r.id desc limit 20;
select jobname, schedule, active from cron.job order by 1;
```

## Known limits
- **Format:** CSV only; no PDF yet.
- **Send time:** reports are queued within 15 minutes after the send hour and sent within the next minute.
- **Collection switches:** per-data-type collection switches are not part of K6. Screenshots can be switched off with screenshot policies; the other collectors need the agent configuration channel.
- **Projection:** the storage projection is linear (last 7 days); it does not anticipate growth in agents.
- **Online status:** "online" means a check-in in the last 3 minutes everywhere: System Status, Live Monitoring and the console counters.
  The `cleanup-stale-sessions` job also resets `devices.status`, at most 5 minutes late.
