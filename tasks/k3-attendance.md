# K3 Work schedules, time & attendance: plan and log

**Source:** `tasks/kickidler-gap-analysis.md`, gaps G6, G7 and G8. Builds on K1 and K2.

**Exit criteria (from the roadmap):** late-start and early-departure detection is correct across time zones and breaks, shown by tests with fixtures.
**Added target:** the 31-day attendance report for 200 employees answers in under 2 s.

## Rulings
| Topic | Ruling | Cost if wrong |
|---|---|---|
| Schedules model | New `work_schedules` (days, start/end, breaks, late/early tolerances, one default per company) with `work_schedule_assignments` (employee or department, valid from/to). <br>**Which schedule applies:** employee assignment, then the nearest department up the tree, then the company default. <br>**Existing `shifts`:** copied into it once. The old Shift Management page keeps working, with a notice that attendance uses Work Schedules. | Two places to edit until the old page is retired |
| Attendance day | A local calendar day in the employee's time zone (the employee's, else the company's; schedules have no zone of their own, so activity and shift times always use the same zone), shifted by a company-wide **attendance day start** (whole hour, default 00:00). Night-shift companies set e.g. 12:00 so a 22:00–06:00 shift is one attendance day. | One value per company |
| Overnight shifts | Supported: end ≤ start means the shift ends the next day. Start and end must lie within the attendance day. | — |
| First / last activity | Exact to the second. The rollup job now also stores the first and last active second per hour (`activity_bounds`). <br>History before K3 is rebuilt for the last 35 days by the migration; older days show times only to the hour. | Older days less precise |
| Late start / early departure | **Late:** first activity after start + late tolerance. **Early:** last activity before end − early tolerance. <br>Both apply only on expected workdays, and only once the scheduled end has passed (early) or the start has passed (late). <br>Breaks reduce scheduled hours; activity during breaks still counts. | — |
| Expected workday | (Schedule weekday or calendar "workday") and not a calendar holiday and not time off. <br>**Short days:** the calendar overrides the end time. <br>**Absent:** an expected workday whose start has passed, with no activity and no approved offline time. | — |
| Offline activity | Admins and managers (in scope) record time worked away from the computer. Another admin or manager approves or rejects it (two-person rule, as for monitoring pauses). <br>**When approved:** it counts as work-related time. Employee self-service requests come with K7. | — |
| Time off | Admins (and managers in scope) record vacation, sick, business trip or other days per employee. | — |
| Dashboard late/early cards | Added to Workforce (deferred from K2), from the same computation. | — |

## Tasks
- [x] T1 Migration `20261201100300_k3_schedules.sql`: schedules, breaks, assignments, calendar, time off, offline activity, attendance day start, shifts copy, RLS and audit
- [x] T2 Migration `20261201100400_k3_attendance.sql`: `activity_bounds` in the rollup, `attendance_days` RPC, `attendance_counts` for the dashboard, offline approve/reject RPCs, 35-day bounds rebuild
- [x] T3 `deploy/native/spike/87-smoke-k3.sh`: time zones, breaks, overnight shift, holidays/short days/time off, tolerance edges, offline approval rules, scope. Timing added to `86-load-k2.sh`.
- [x] T4 Console: Admin → Work Schedules; Attendance page (Work time report, Timesheets, Offline activity, Time off); Workforce late/early cards
- [x] T5 Vitest (grouping, schedule form validation), Playwright, lint, tsc, build, browser check

## Rulings made during implementation
| Topic | Ruling | Cost if wrong |
|---|---|---|
| Schedule time zone | Removed: schedules use the employee's (else the company's) time zone, the same zone that maps activity to days. | Per-schedule zones would need a new column |
| Mixed day and night shifts | One company-wide attendance day start must lie outside every shift (for example 07:00 for 09–17 and 22–06). <br>Schedule saves and day-start changes that break this are refused with a message. | Companies whose shifts cover all 24 hours need a per-schedule day start |
| Short days | Company calendar entries apply to every schedule. | — |
| `attendance_counts` | Calls `attendance_days(..., _with_totals => false)`, skipping the activity sums (2.4 s → 1.1 s). | — |
| History older than 35 days | Gets whole-hour first/last activity from the hourly rollups. Otherwise those workdays would show as absent. | Late/early on older days only to the hour |
| Offline activity | Recorded only for the past 62 days. It cannot be edited: delete it while pending and record it again. | — |
| Making a schedule the default | Two requests (clear the old default, set the new one), not atomic. If the second fails, the company has no default until it is saved again; the error is shown. | Brief window without a default |
| Average first/last activity (team KPIs) | Averages across everyone in view, night shifts included. Per-employee rows are unaffected. | Mixed teams' averages are less meaningful |

## Verification (2026-12-01, native spike, not the live server)
| Check | Result |
|---|---|
| `87-smoke-k3.sh` | **49/49**, run several times. Hand-calculated cases: <br>• Cairo day shift with a lunch break, at the 15-minute tolerance edge (on time) <br>• late 20 minutes and early 30 minutes <br>• holiday; short day with break (4h30, 13:50 not early) <br>• absence; weekend <br>• department schedule inherited from the parent department (late 12 minutes against a 10-minute tolerance; Sunday–Thursday week) <br>• time off on a short day <br>• night shift 22:00–06:00 as one attendance day (early 20 minutes) <br>• Asia/Tokyo employee (late 30 minutes in their zone) <br>• approved offline meeting covering a late computer start; pending offline time not counted <br>• weekly counts (3 late, 2 early, 12 absent) <br>Also covers: schedule, break and assignment validation; two-person approval and audit; manager scope; auditor denial; cross-company isolation; whole-hour bounds for old history. |
| Regression | K2 suite (includes K1) 42/42; roadmap 57/57 |
| Load (200 employees, 31 days, typical profile) | `attendance_days` admin **1.35 s** (target < 2 s), department manager 126 ms. <br>`attendance_counts` (31 + 31 days) 1.14 s. <br>Dashboard still 465 ms. |
| Migrations | Apply on the spike (47 total); re-applying both files: exit 0, no errors |
| Lint / tsc / Vitest / build | 0 errors (8 old warnings) / 0 / 110/110 (13 new: grouping, night-shift averages, schedule validation mirroring the server, local time → UTC incl. a DST gap) / OK |
| Playwright (local Chrome) | 8/8, including `e2e/attendance.spec.ts`. It checks the report's late-start count (3) against the fixture week, the timesheet, offline and time-off tabs, and schedule validation in the dialog. |
| Browser | Timesheet showed every fixture case exactly. Work Schedules showed night shift "+1 day" and scheduled hours net of breaks. A bad break was refused in the dialog; a valid schedule saved. |

**Found and fixed during verification:**
- A malformed break gave a raw cast error; breaks are now validated first with a clear message.
- The legacy shift copy could create overlapping department assignments.
- Old history would have shown as absent.
- Checkboxes without accessible names (here and on two K1/K2 pages).
- Test-harness issues (`pipefail` with an empty `grep`; cleanup order).

**Known limits:**
- **Employee self-service:** employees cannot request offline time or time off themselves yet (K7).
- **Leave balances:** time off has no balances or approval flow; it is recorded by admins or managers.
- **Old Shift Management page:** still editable but not used by attendance (a notice says so).

## Live deployment (2026-12-01, approved by the user: "Back up and deploy")
| Step | Result |
|---|---|
| Backup | `~/monisys-backups/20261201-072807/`: postgres.dump (pg_restore lists 79 data tables), roles.sql, storage.tgz, deploy.env, SHA256SUMS |
| Rehearsal on live data (one transaction, then ROLLBACK) | No errors with both migrations, a test default schedule, `attendance_days`, `attendance_counts` and the dashboard as the live admin. Bounds rebuilt for recent history; daily = hourly. `work_schedules` absent afterwards. |
| Apply | `docker compose -p monisys run --rm bootstrap`: 2 applied, 47 total. Live had 0 legacy shifts, so nothing was copied. |
| Containers | web rebuilt and restarted; PostgREST schema reloaded |
| Checks | <br>• **Anonymous access:** 401 on `attendance_days`, `attendance_counts`, `decide_offline_activity`, `work_schedules`, `offline_activities` and `employee_time_off`. <br>• **Admin calls:** `attendance_days` 13 ms; `attendance_counts` 34 ms. <br>• **Data:** 3 bounds rows; daily = hourly; audit chain intact. <br>• **Pages:** `/attendance`, `/admin/schedules` and their bundles serve 200. <br>• **Cron:** `activity-rollup` succeeded at 07:30 EET, the first run after the deploy. |

**Not exercised on live:** real attendance values. Live has no employees bound yet and no schedules, so every report is empty. The computation is covered by `87-smoke-k3.sh` on the spike.
