# K7 Self-monitoring: plan and log

**Source:** `tasks/kickidler-gap-analysis.md`, gaps G17 (employee portal) and G22 (employee role). The agent tray timer belongs to the agent roadmap, not K7.

**Exit criterion (from the roadmap):** an employee account sees only its own data.

## Finding that shapes K7
Several tables are readable by **any approved company member, whatever the role**:
- raw activity: `events`, `alerts`, `sessions`, `devices`, `usb_events`;
- `activity_items` (the company's app and site list);
- `profiles` (colleagues' emails).

`get_user_company_id()` also ignores the approval status, so a *pending invited* user (an invitation sent while no seat was free) can read them through the API.
Adding an employee role on top of this would show employees everyone's raw activity. K7 closes it first.

## Rulings
| Topic | Ruling | Cost if wrong |
|---|---|---|
| Raw-data read access | Reading the tables above (`profiles` beyond one's own row) requires `can_view_monitoring()`: an approved profile **and** a staff role (admin, manager, viewer, analyst or auditor) in the same company. <br>Existing staff roles keep exactly what they had. Accounts with no role, with only the employee role, or pending lose access (fail closed). <br>Checked on live: 2 approved users, both admins, so nobody there loses access. | A role-less account that relied on raw pages stops seeing them (none on live) |
| Auditors | Keep their current raw-data read access. The roadmap says "auditors read configuration only"; narrowing that is a separate decision, not made silently here. | Auditors still read raw events until decided |
| Configuration tables | Departments, categories, work schedules, retention and screenshot policies, monitoring pauses stay readable by all members: they explain how monitoring works (transparency). | — |
| Employee role | New `employee` value in `app_role`, in its own migration (the new value cannot be used in the same transaction). It grants nothing on staff data. The portal works for **any** account linked to an employee record (`employees.user_id`), so a linked manager also sees their own page. | — |
| Linking | Admins link a console account to an employee in Organization → Employees (same company, approved, one account per employee, existing unique index). Unlinked or archived employees and unapproved profiles get "not linked". Recommended flow: invite with the Employee role, then link. | — |
| Own data only | All portal reads go through SECURITY DEFINER functions keyed on `my_employee_id()`; none takes an employee id. Content: app, site, category, rating and times only. **No window titles, URLs, screenshots or events.** | — |
| Day view | `my_day(day)`: attendance figures from `attendance_days_core` (same numbers as Time & Attendance), plus segments from the Activity History core (same as lanes). Activity History is split into an internal core plus the existing access-checked wrapper (as K4 did for attendance); covered by re-running K5. | Regression risk in lanes; covered by tests |
| Activity map | 5-minute slots built in the browser from the day's segments; a slot takes the state with the most seconds (active by rating, idle, or none). | Display only |
| Period view | `my_period(from, to)`: one row per day, at most 93 days. | — |
| Offline requests | Employees create their own pending entries (existing table and guard: no future start, at most 62 days back, no overlap) and may delete them while pending. A manager or admin decides with the existing two-person rule. New: nobody can decide an entry about themselves. | — |
| Time off | Employees read their own time off. | — |
| Console | Accounts without a staff role see only "My activity" (`/me`); other routes redirect there. Staff accounts that are linked get "My activity" in the sidebar too. | — |
| Audit | Requests and deletions are audited by the existing triggers. Viewing one's own data is not audited. | — |

## Tasks
- [x] T1 Migrations `20261201100900_k7_employee_role.sql` (enum value) and `20261201101000_k7_self_monitoring.sql` (access tightening, `my_*` functions, lanes core, policies, decision rule)
- [x] T2 `deploy/native/spike/91-smoke-k7.sh` and regression K1–K6
- [x] T3 Console: My activity page, route and sidebar gating, employee link in Organization, Employee role in invitations, users and role assignment (also accepted by `admin-create-user`)
- [x] T4 Vitest, Playwright, lint, tsc, build, browser check, docs (`docs/operations/self-monitoring.md`)

## Status (2026-12-01): implemented and verified on the Docker test stack; deployed live
**Verified:**
- **Migrations:** applied by the real bootstrap on the test stack (53 total; the enum migration in its own transaction); the main K7 file also re-applied by hand without errors.
- **`91-smoke-k7.sh`: 53/53**, run several times.
  - **Raw data:** for each of the six tables, admin, viewer, manager and auditor read exactly what they read before; employee, role-less and pending accounts read 0 rows. Profiles, employees, screenshots, identities, audit and events are limited to self.
  - **Analytics:** employees are refused by dashboard, lanes, totals, attendance and system status.
  - **Portal:** `my_day` totals and segments are identical to the admin's Activity History, and its attendance figures equal `attendance_days`. Payload has no titles or URLs.
  - **Linking:** not-linked, suspended and archived accounts are refused; no employee parameter exists on user-callable `my_*` functions.
  - **Offline:** own requests, audited, not for others, overlap and future rejected, cannot approve, edit or delete once approved, withdraw while pending, the manager approves, approved time counts.
  - **Decisions:** nobody decides on their own entry.
  - **Time off:** own only; **cross-company:** isolated.
- **Regression on the same stack:** core 14/14, edge 9/9, roadmap 57/57, K1 69/69, K2 42/42, K3 49/49, K4 54/54, K5 36/36 (Activity History now on the shared core), K6 63/63.
- **Vitest 156/156**: new `src/test/selfMonitoring.test.ts`; the role list is updated in `security.test.ts`. tsc clean.
- **Playwright:**
  - `e2e/self-monitoring.spec.ts` 4/4 as an employee: lands on /me; `/`, `/events`, `/attendance`, `/admin`, `/screenshots` redirect; the day shows 1h 4m; raw-table responses are empty.
  - Full suite as admin: 15 passed, 3 employee-only skipped.
- **Browser:**
  - Employee: only "My activity" in the sidebar; the fixture day matches (active 1h 4m, idle 15m, productive 31%); the activity map and app list are right; an offline request was sent and listed as waiting.
  - Admin: the console-account picker in Organization.

**Rulings made during the work:**
- **Test isolation:** K4's smoke now parks report runs queued by other tests before counting mail. A schedule left on the test stack made it count a report email.
- **Test-stack config:** `env.docker.sh` now sets the direct service ports, so the core smoke also runs on the Docker test stack.

**Not done:**
- Live has no employee records or employee accounts yet, so the portal is not exercised there; nothing changes for the two admins.

## Live deployment (2026-12-01, approved by the user: "Back up and deploy")
| Step | Result |
|---|---|
| Backup | `~/monisys-backups/20261201-144420/`: postgres.dump (pg_restore lists 92 data tables), roles.sql, storage.tgz, deploy.env, SHA256SUMS |
| Rehearsal on live data (one transaction, then ROLLBACK) | Both migrations ran with no errors. As the live admin, row counts in events, devices, profiles, sessions, alerts and activity_items were identical before and after (213 events, 2 devices). Activity History, dashboard and a rollup run all worked; `my_profile()` returns NULL for the unlinked admin. Afterwards the enum value and the functions were absent. |
| Apply | `docker compose -p monisys run --rm bootstrap`: 2 applied, 53 total |
| Containers | functions (role validation accepts `employee`) and web rebuilt and restarted; compose config valid; PostgREST schema reloaded |
| Checks | • **Anonymous access:** 401 on `my_profile`, `my_day`, `my_period`, `my_employee_id`, `can_view_monitoring`, `offline_activities`. Empty results for events, devices, profiles, sessions, alerts and usb_events; `activity_items` refused.<br>• **Admin:** still reads all 213 events and both profiles.<br>• **Data:** audit chain intact (0 broken links).<br>• **Pages:** `/me`, `/admin/organization` and `/` serve 200.<br>• **Jobs:** 14:45 EET runs succeeded (rollup with 0 errors, report-schedules, event-rules, cleanup). |
| Note | One `notify-run` call returned 502 at 14:45:07, while the functions container was being replaced. The next run (14:46) and every run since succeeded. |
