# Home dashboard redesign (2026-12-06)

**Request:** a more professional dashboard with the same functions as the reference screenshot. The approved mockup is the design canvas "MoniSys Dashboard Redesign".

## What changed
- **Home page:** `/` is now the analytics dashboard (`src/pages/WorkforcePage.tsx`, title "Dashboard"). `/workforce` still opens it.
  - Plans without Productivity Analytics keep the classic page as home (`HomeRoute` in `src/App.tsx`).
- **Classic page:** the old device dashboard (`src/pages/Index.tsx`) is now "Overview (classic)" at `/overview`, linked at the end of the Overview menu group.
- **Layout** (sections in `src/components/analytics/dashboardSections.tsx`):
  1. **Key figures:** Active time, Work-related, Productive, Unproductive, Idle and Online now. Online now is live, from `live_status`, for the selected department (`src/hooks/useOnlineNow.ts`).
  2. **Activity:** activity over time, next to Attendance (late, early, absent; from `attendance_counts`) and AI tools (share, change in points, the top tools from category `ai_platforms`).
  3. **Rankings and events:** "Most productive" and "Most unproductive" side by side by share of active time, with one Departments/Employees switch. Rows need at least 15 minutes of activity; nobody with 0% unproductive time is listed. Next to them, Top events (top 8 rules from `events_report`, with a View all link).
  4. **Usage:** Categories as bars, then "Most used apps and websites" (apps and websites together: category, rating, time, change).
  5. **Needs attention:** the biggest changes, each card naming the person and department.
- **Rating colours:** now theme tokens (`--rating-*` in `src/index.css`, light and dark): dark green, slate, orange, light grey. They differ in lightness, not only hue.
- **Wording:** "Undefined" is now "Not rated" everywhere.
- **Helpers:** `rankShares`, `topUsage`, `aiBreakdown` and `barPercent` in `src/lib/analytics.ts`, with tests in `src/test/dashboardHome.test.ts`.

**Left out on purpose (no data behind them):**
- "People" per app: the dashboard summary does not count users per app.
- "Scheduled hours only": the summary has no such filter.

Both would need server work first.

## Verification (test stack)
- **Unit tests:** Vitest 299/299 (new: `dashboardHome.test.ts`, navigation entries). tsc clean; ESLint 0 errors (8 existing warnings); build OK.
- **Playwright:** 24 passed, 3 employee-only tests skipped. The new test "home page is the dashboard with all sections" covers every section, the Departments/Employees switch, and `/overview`.
- **Browser at 1440 px:** every section renders with the K1 fixtures; the narrow width stacks.

## Live deployment (2026-12-06, approved by the user: "Back up and deploy")
| Step | Result |
|---|---|
| Backup | `~/monisys-backups/20261206-151419/`: postgres.dump (101 data tables), roles.sql, storage.tgz, deploy.env, SHA256SUMS |
| Scope check | Live and the repo both have 56 migrations, so there was no database change. The only source files changed since the live web build (2026-12-02 14:50) are this redesign's. |
| Web | Rebuilt and restarted ("API at same-origin"). Previous image kept as `monisys/web:before-dashboard-redesign`. |
| Checks | • **Pages:** `/`, `/overview`, `/workforce` and auth health return 200 at `127.0.0.1:3080` and at the server's new LAN address `192.168.8.137:3080`. The address changed again; the same-origin setup kept the console working.<br>• **Bundle:** contains the new dashboard and the rating colour tokens.<br>• **Data calls**, as the live admin: `dashboard_summary`, `live_status` (2 agents) and `events_report` all answer. |

## "Show latest activity" (2026-12-07, live)
- **Why:** the dashboard opens on the current week, so it was empty on a Monday with no agent reporting since 1 December.
- **What:** the empty state has a button that asks `dashboard_summary` for the last 12 months (same filters and permissions) and goes to the most recent day with recorded time; a custom range becomes that week. No database change.
- **Verified:** Vitest 332/332; Playwright 30 passed, 3 skipped (new test in `e2e/workforce.spec.ts`).
- **Deployed:** web image only. Backup `~/monisys-backups/20261207-075325/`; roll back with `monisys/web:before-latest-activity`. In `release/monisys-1.1.2.zip` (not in 1.1.1).
- **1.1.2 package:** `release/monisys-1.1.2.zip`, clean install test: 41 passed, 0 failed (2026-12-07).
