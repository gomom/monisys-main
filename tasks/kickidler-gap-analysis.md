# KeepActive (formerly Kickidler) feature analysis and MoniSys implementation plan

**Date:** 2026-12-01
**Reference:** https://www.kickidler.com/live-tour (KeepActive 2.0, demo v2.1.0.623) plus the product-menu screenshot supplied
**Status:** approved 2026-12-01. K1 implemented and verified on the native spike (see `tasks/k1-foundation.md`); applied to the live server the same day after a backup. K2 (Workforce dashboard, Live monitoring) implemented and verified on the spike (see `tasks/k2-dashboard.md`); deployed to the live server the same day after a backup. K3 (work schedules, time & attendance, offline activity, time off) implemented and verified on the spike (see `tasks/k3-attendance.md`); deployed to the live server the same day after a backup. K4 (event rules, events report, email and webhook notifications) implemented and verified on the spike (see `tasks/k4-events.md`); deployed to the live server the same day after a backup (SMTP not configured there yet).

---

## 0. Method and access limits

| Source | What was examined |
|---|---|
| Live tour (interactive demo, synthetic data for 25 employees) | All 13 sections: Dashboard, Live monitoring, Time & attendance (Work time report / Timesheets / Offline activity tabs), Productivity analysis, Apps and websites, Activity history, Events report, Screenshots, Screen broadcasting, Video recording, Settings, System status, About |
| Settings sub-pages | Organization, Work schedules, Events and notifications, Data collection and storage |
| Marketing site (menu in the screenshot) | Section titles of "DLP features" and "Self-Monitoring" pages, plus product links (Keylogger, Remote access) |

**Limits:**
- **Settings pages not opened:** *User accounts*, *Productivity labeling*, *Report distribution*, *Mail server*, *Security* and *Branding* did not open from the demo's click targets. Only their one-line descriptions on the Settings index were read, so these are marked **inferred**.
- **Static demo:** buttons such as Export, Bind, Add tab and Save were not exercised; there is no live data or backend to observe.
- **Marketing pages:** only their headings were read. Features taken from them are marked **site** (claimed by the vendor, not seen working).

Legend: **V** = verified in the demo · **I** = inferred from labels or descriptions · **S** = claimed on the marketing site only.

---

## 1. Feature inventory

Each entry gives: purpose · roles · main function · UI · backend · data · API · security · dependencies.

### 1.1 Dashboard (V)
- **Purpose:** a one-screen health view of the workforce for a period.
- **Roles:** admin, manager (scoped to their departments).
- **Function:**
  - period picker: Day / Week / Month / Year / Custom, with day navigation
  - employee/department filter
  - "Scheduled hours only" toggle
  - KPI cards with change against the previous period: Work-related %, Productive %, Unproductive %, Late starts, Early departures
  - AI-usage gauge (% of time in AI tools)
  - 24-hour activity timeline, stacked Productive / Unproductive / Neutral / Undefined
  - productive and unproductive rankings (Employees / Departments tabs, paged)
  - Events ranking top 10
  - Categories top 5 with time and share
  - popular websites/apps with rating and time
  - **"Pay attention":** the metrics that changed most, per person
  - Export
- **UI:** card grid, donut/gauge, stacked area chart, ranked tables with change badges, segmented tabs.
- **Backend:** aggregation per period and per scope, comparison period, ranking queries.
- **Data:** per-employee hourly activity rollups by rating and category; events; schedules.
- **API:** `dashboard_summary(period, scope, scheduled_only)`.
- **Security:** tenant and department scope; managers see only their teams.
- **Depends on:** Employees, Ratings, Rollups, Schedules, Events.

### 1.2 Live monitoring (V)
- **Purpose:** who is working right now, and on what.
- **Roles:** admin, manager.
- **Function:**
  - one row per employee: department · role, Online/Offline "since …", current app/site, today's work-related time
  - employee selector
  - per-row actions (live view, history)
- **UI:** table with status pills and app icons; refreshes automatically.
- **Backend:** latest heartbeat and current-app state per device, plus today's total.
- **Data:** device presence, current activity.
- **API:** `live_status(scope)`, refreshed every 10–15 s by polling.
- **Security:** tenant/department scope.
- **Depends on:** Employees, agent heartbeats.

### 1.3 Time & attendance (V)
- **Purpose:** working hours, lateness and early leaving per schedule; timesheets for payroll and HR.
- **Roles:** admin, manager, HR.
- **Function:**
  - **Work time report:** per employee and period: First/Last activity, Time at work, Work-related, Productive, Unproductive, number of late starts and early departures; grouping by Day / Week / Month; KPI header
  - **Timesheets** tab (grid of days × employees) (I)
  - **Offline activity** tab: manual time claims for work done away from the PC, which a manager approves (V tab, I flow)
- **UI:** KPI strip, sortable paged table, grouping selector, export.
- **Backend:** schedule-aware day calculation (time zone, breaks, tolerance, exceptions).
- **Data:** schedules, schedule assignments, exceptions/time off, offline-activity requests, daily attendance rollup.
- **API:** `attendance_report(period, group_by, scope)`, CRUD for offline requests.
- **Security:** RLS by company/department; approvals audited.
- **Depends on:** Schedules, Employees, Rollups.

### 1.4 Productivity analysis (V)
- **Purpose:** how productive teams are, when, and how that is changing.
- **Roles:** admin, manager.
- **Function:**
  - totals with share and time: Productive, Unproductive, Idle, Neutral
  - activity timeline
  - **productivity heatmap** (hour × day, five levels, plus "most productive hour")
  - Pay attention (largest changes)
  - employee ranking and department ranking, switchable between productive / unproductive / neutral / idle
  - **comparison** of up to 8 employees or departments
- **UI:** heatmap grid, ranking tables, multi-select comparison chart.
- **Backend:** rollups by hour.
- **Data:** hourly rollups.
- **API:** `productivity_summary`, `productivity_heatmap`, `productivity_compare(ids[])`.
- **Depends on:** Ratings, Rollups.

### 1.5 Apps & websites (V)
- **Purpose:** which tools are used, and how they are rated.
- **Roles:** admin, manager; labelling is admin-only.
- **Function:**
  - AI-usage %
  - most popular app and site
  - **"Waiting for categorization"** queue (newly seen sites and apps)
  - top 10 categories with change
  - popular apps/sites with rating, time and change
  - Pay attention (usage changes)
  - full list filterable by category, rating, websites/apps and employee tree
  - categories: Email & Calendars, Office Suites, Business Chats, Video Conferencing, Project Management, DevOps & Terminals, Design, CRM/ERP, Professional Networks, Entertainment, Social Media, Shopping, Sports, AI Platforms, Cloud Storage, Development, Offline work, Idle
- **UI:** cards, category picker, filters, tables.
- **Backend:** catalogue of seen apps/domains, categorisation, per-category rollups.
- **Data:** app/domain catalogue, category, rating, per-department rating overrides ("custom rankings", I).
- **API:** `apps_summary`, `uncategorized_items`, `set_item_category`.
- **Depends on:** Classification, Rollups.

### 1.6 Activity history (V)
- **Purpose:** a per-day visual timeline for every employee.
- **Function:**
  - Gantt-style rows (employee × 24 h) coloured Productive / Unproductive / Neutral / Idle
  - filter by app/site
  - visible-range zoom
  - "Day details" tab
  - Export
- **Data:** activity intervals per employee.
- **API:** `activity_lanes(day, scope, app?)`.
- **Depends on:** Employees, intervals with durations.

### 1.7 Events report and event rules (V)
- **Purpose:** turn behaviour patterns into countable, alertable events.
- **Function:**
  - **17 rule types** in Settings, for example:
    - late start or early departure beyond a tolerance
    - inactivity over N minutes
    - unproductive time over N minutes per hour
    - continuous unproductive or productive activity over N minutes
    - AI tools, business chats or video meetings over N minutes per hour
    - restricted website visited; shopping or social media over N minutes
    - a specific app over N minutes
    - **incident keyword in a window title**
  - rule types: Work schedule · Time usage · App/website category · Website visit · App usage
  - rules are assigned to employees or departments
  - **notification settings** for employees and managers
  - the report shows total events, a daily chart, rating by event, rating by employee, Pay attention, and the full event log (time, employee, type, name, detail)
- **Data:** event rules, assignments, events (deduplicated), notification channels.
- **API:** rule CRUD, `events_report`, background evaluator.
- **Security:** admin-only rule management; notification contents minimised.
- **Depends on:** Rollups, Schedules, Classification, Alerting.

### 1.8 Screenshots (V)
- **Function:** per employee, by hour slot, multiple monitors ("Display 1/2"), filter by app/site and category, and the window title and URL with each shot.
- **MoniSys has:** screenshots, with audited viewing and policies (Phase 2 of the roadmap).

### 1.9 Screen broadcasting (V)
- **Function:** a live grid of employee screens (2–5 columns), tabs per team ("Main view", "Revenue", …, plus Add tab), and multiple monitors per employee.
- **Needs:** agent-side live capture and streaming, a relay, and viewer authorisation.
- **Privacy:** very high impact.

### 1.10 Video recording (V)
- **Function:** continuous screen video per session and monitor; a player with speeds from 0.5× to 8×, synchronised lists of the apps/sites and Events used during playback, and Export video.
- **Needs:** agent encoding, large storage, a retention calculator.
- **Privacy:** very high impact.

### 1.11 Settings (V for the index and four pages, I for the rest)
- **Organization:**
  - company tree (company → region → department → employees), company time zone
  - **employee records bound to agents:** agent ID, license type, login, computer, domain, last online, Bind/Bound
  - Sessions; Self-monitoring; Time, language & time zone
- **Productivity labeling (I):** categories, custom ratings, allowed idle interval.
- **Work schedules (V):**
  - several schedules assigned per role or employee
  - workdays, breaks (e.g. 13:00–13:30, flexible 15 min)
  - yearly calendar of workdays, days off and short days
  - exceptions and time off
  - a "Late starts and early departures" tab
- **Events and notifications (V):** see 1.7.
- **Report distribution (I):** scheduled e-mail reports.
- **User accounts (I):** console users.
- **Data collection and storage (V):** collection on/off and retention (30/90/180/365 days) per data type (Reports / Screenshots / Video), with a storage estimate.
- **Mail server (I):** SMTP.
- **Security (I):** HTTPS and certificate settings.
- **Branding (I):** corporate style.

### 1.12 System status (V)
Server uptime, hostname, OS and listen address · License (activated, expiring) · Database (size, pool) · Agents (connected, offline, collecting activity and screenshots) · Workers (running, failed, pending, heartbeat) · WebSocket clients · Network throughput · Screenshot storage (used/free, retention, last cleanup) · Recent events · auto-refresh every 30 s · Notifications and Diagnostics tabs.

### 1.13 About (V)
Version, server OS, database size, support contact, licence purchase link, user-manual link.

### 1.14 Self-monitoring (S)
Desktop timer in the system tray · personal daily activity dashboard · activity map in 5-minute intervals · offline-activity requests by the employee.

### 1.15 "DLP" catalogue (S)
**Live response and remote control:**
- screen, **webcam** and **microphone** monitoring, **real-time speech-to-text**
- process/window lists, monitoring pause/resume
- suspicious-event response, Telegram/VK Teams alerts, instant messages to users
- endpoint file search, **keyboard/mouse lock**, timed workstation lock
- **remote file browser**, **remote administration**

**Analytics and forensics:**
- AI summaries and AI file classification
- "encrypted forensic black box", **face recognition**
- risk scoring, global and template search, keystroke dynamics
- machine and CPU/GPU time
- physical access-control events

The site also advertises a **Keylogger** and **Remote access**.

---

## 2. UI/UX analysis

### 2.1 Screenshot (product mega-menu)
- **Layout:** a three-column mega-menu (Features / Solutions / Deployment) under a "Software version" strip (Time Tracking, DLP).
- **Value of the menu:** it describes product scope, not app UI. The useful information is the **feature taxonomy**: Live Monitoring, Live Screen Monitoring, Screen Video Recording, Screenshots, Time & Attendance, Activity History, Productivity Analysis, Dashboard, Apps & Websites, Self-Monitoring, Events Reports, DLP features. Plus deployment targets: Windows, Linux, macOS, On-Premise.
- **Visual style:** white background, green accent (#1a9a6c-like), simple line icons, 15–16 px text, generous row spacing.

### 2.2 Demo application UI

**Shell:**
- collapsed icon sidebar (about 56 px) that expands
- top bar: product-tour button, trial CTA, language selector, avatar
- page title, then a filter row, then content

**Filter row (reused on every analytics page):**
- period segmented control (Day / Week / Month / Year / Custom)
- date stepper (‹ Jul 31 ›)
- employee/department tree picker ("All employees")
- "Scheduled hours only" checkbox
- Export and refresh on the right

**Widgets:**
- **KPI cards:** big number, signed change in red or green, label
- **Gauge**
- **Stacked area timeline (24 h):** colour per rating (green productive, red unproductive, yellow neutral, grey undefined)
- **Heatmap** with a five-level legend
- **Ranked tables:** avatar, name, "Department · Title", value and change; paged in fives; tabs Employees / Departments
- **"Pay attention" cards**

**Data presentation:**
- durations as `HH:MM:SS` or `41h 53m`, percentages to one decimal
- every metric shows its change against the comparison period
- times in the company time zone

**Interaction patterns:**
- drill-down from rankings to people
- the employee tree is reused everywhere
- comparison limited to 8 items
- live pages refresh automatically

**Colours and typography:**
- warm light-grey background, white cards with 12–16 px radius
- dark-green primary buttons
- sans-serif (Inter-like): 28–32 px page titles, 14 px body

**Responsive behaviour:** the card grid reflows; tables scroll. Not tested at small widths.

### 2.3 UI specification for MoniSys (improve, do not copy)
- **Keep our identity:** the existing shadcn/ui design system and theme tokens (light and dark). No KeepActive branding, colours or copy.
- **Shared `<AnalyticsFilterBar>`:** period control, date stepper, `<OrgTreePicker>` (company → department → employee), scheduled-hours toggle, time-zone label, Export (audited, reusing `lib/export-csv.ts`).
- **Shared widgets** in `components/analytics/`: `KpiCard` (value, change, tooltip definition), `RatingTimeline` (Recharts stacked area), `Heatmap`, `RankingTable` (Employees/Departments tabs, paging), `ChangeList` ("Pay attention"), `CategoryBar`.
- **Accessibility:**
  - rating colours always paired with labels or patterns, never colour alone
  - every metric has a definition tooltip (what "work-related" means)
  - charts have keyboard focus and table fallbacks
- **Ethics in the UI:**
  - no "productivity score" ranking of people without visible rule definitions
  - rankings show the rule set used
  - evidence views carry the audited-view pattern already built

---

## 3. Current MoniSys system (verified in code, 2026-12-01)

- **Stack:**
  - **Console:** Vite + React 18 + TypeScript strict SPA, shadcn/ui, React Query, Recharts
  - **Backend:** Supabase-compatible stack (Postgres + RLS, GoTrue, PostgREST, Storage, Deno Edge Functions); Docker today, native systemd planned (ADR 0015)
  - **Agent:** Python, single-file Windows exe with installer
- **Auth and authorization:**
  - GoTrue
  - roles admin / manager / viewer / analyst / auditor
  - `has_any_role`, company RLS, department role assignments
  - platform admins
- **Already implemented:**
  - dashboard (stat cards, Live Activity, Top Apps, Device Status, Alerts, Smart Insights)
  - Sessions, Devices, Users
  - legacy Activity Timeline plus **Unified Timeline** (filters, durations, CSV)
  - File / USB / App & Web monitoring
  - Screenshots with audited evidence viewing
  - Alerts, Productivity (client-side aggregation of raw events), Reports (PDF/CSV)
  - admin: companies, users, invitations, **shifts** (per department: name, start/end, working days), role assignments, licences, branding, alert rules, app rules (productive/neutral/unproductive), activity and privacy rules, DLP policies, evidence and retention, audit log
  - retention job
- **Data model gaps relevant here:**
  - **No "employee" entity.** Monitored people are free-text `username` values on devices and events, and `profiles` are console users.
  - **No pre-aggregated activity.** Every analytics page scans raw `events` in the browser, which does not scale and has no schedule awareness.
  - Shifts have no breaks, tolerance, calendar exceptions, time off, per-employee assignment or time zone.
  - **No rule engine** beyond ingest-time alerts (USB connected, blacklisted app, file deleted).
- **Live updates:** some Realtime subscriptions (to be replaced by polling for the native deployment, task N6).

---

## 4. Gap analysis

Effort is for one experienced developer (d = working days). Priority: **C**ritical / **H**igh / **M**edium / **L**ow.

| # | Feature | Status | Required changes | Complexity | Depends on | Effort | Priority |
|---|---|---|---|---|---|---|---|
| G1 | **Employees and org tree** (monitored people bound to devices/agents, department hierarchy, title, time zone) | Missing | `employees` table, `employee_devices` binding (auto-match by device username, manual Bind), department `parent_id`, console Organization page | M | — | 4d | **C** |
| G2 | **Activity rollups** (hourly per employee × app/domain × category × rating; daily summary) | Missing | Rollup tables, incremental aggregation job (pg_cron SQL, idempotent per hour), back-fill | H | G1, G3 | 5d | **C** |
| G3 | **Productivity rating model** (category → rating, per-department overrides, "undefined" for unknown, idle threshold) | Partial (`app_rules`, `classification_rules`) | Rating on categories, department overrides, idle threshold setting, uncategorised-items catalogue | M | — | 3d | **C** |
| G4 | **Dashboard v2** (KPIs with change, AI usage, rating timeline, rankings, categories, popular apps, Pay attention, period and scope filters, export) | Partial | New widgets on RPCs over rollups; keep existing widgets available | M | G1–G3, G6 for late/early | 5d | **H** |
| G5 | **Live monitoring table** | Partial (Device Status widget, Live Activity) | `live_status` RPC (presence, current app, today's work-related time), 10–15 s polling page | L | G1, G2 | 2d | **H** |
| G6 | **Work schedules v2** (per employee or department, breaks, tolerance, yearly calendar, exceptions, time off, time zone) | Partial (shifts) | Extend `shifts` → schedules, assignments, calendar exceptions; migrate existing shifts | M | G1 | 4d | **H** |
| G7 | **Time & attendance** (work time report, grouping, timesheets, late/early counts) | Missing | Daily attendance rollup, report RPC, timesheet grid, export | M | G2, G6 | 4d | **H** |
| G8 | **Offline activity requests** (employee claims time, manager approves) | Missing | Table, RLS, approval flow; counted in attendance | M | G7, G12 for employee-side input | 2d | M |
| G9 | **Event rules engine** (17 rule types, assignment, events report, rankings) | Partial (ingest alerts, `alert_rules` JSON unused) | `event_rules`, `event_rule_assignments`, `activity_events`; evaluator job over rollups and intervals; events report page | H | G2, G3, G6 | 6d | **H** |
| G10 | **Notifications** (e-mail and webhook for events, per manager or employee) | Missing (roadmap Phase 8) | SMTP settings (secret stored server-side), webhook (HMAC, SSRF guard), deduplication and rate limits, delivery log | M | G9 | 4d | **H** |
| G11 | **Productivity analysis v2** (heatmap, most productive hour, rankings by metric, compare ≤ 8) | Partial (client-side) | RPCs over rollups; rebuild page on shared widgets | M | G2 | 4d | M |
| G12 | **Apps & websites v2** (categorisation queue, top categories, change analysis, AI-usage metric) | Partial | Catalogue page, queue, bulk categorise, stats RPCs | M | G2, G3 | 3d | M |
| G13 | **Activity history lanes** (24 h Gantt per employee) | Partial (Unified Timeline list) | Lanes RPC from intervals; canvas/SVG lane component | M | G1, G2 | 3d | M |
| G14 | **Report distribution** (scheduled e-mail PDF/CSV) | Missing | `report_schedules`, render job (server-side CSV, PDF later), audit of each delivery | M | G10 | 3d | M |
| G15 | **Data collection settings with storage estimate** | Partial (retention, screenshot policies) | Per-type collection toggles in the policy bundle; estimate from current volume | L | — | 1d | L |
| G16 | **System status page** (server, DB size, agents connected/offline, retention runs, storage, ingest errors) | Partial (Admin System Overview) | `system_status` RPC (platform admin), page with auto-refresh | L | — | 2d | M |
| G17 | **Self-monitoring portal** (employee sees own day and activity map, requests offline time) | Missing | `employee` console role, RLS "own data only", portal pages; agent tray timer (agent Phase 4) | M | G1, G2, G8 | 4d (+agent) | M |
| G18 | **Screenshots by hour slot, multi-monitor, filtered by app/category** | Partial | Monitor index from agent, hour-slot gallery, filters | L | agent | 2d | L |
| G19 | **Screen broadcasting (live view)** | Missing | Agent capture and stream (WebRTC or frequent frames), relay service, visible endpoint indicator, policy and audited viewing | Very H | agent Phase 4 | 15d+ | L (opt-in, later) |
| G20 | **Screen video recording and player** | Missing | Agent encoder, chunked upload, large storage, player synced with events, retention and estimate | Very H | agent Phase 4, storage | 15d+ | L (opt-in, later) |
| G21 | **Branding, SMTP, security (TLS) settings** | Partial (branding); SMTP and TLS missing | SMTP in G10; TLS is task T4 | — | — | — | (covered) |
| G22 | **Roles: HR, team lead, employee** | Partial (5 roles) | Add `employee`; managers scoped by department subtree | M | G1 | 2d | H |

### 4.1 Deliberately **excluded** (will not be implemented)
These conflict with the non-negotiables you set earlier (no covert surveillance, no keylogging, data minimisation) or carry legal risk disproportionate to any security value:

| Feature | Reason |
|---|---|
| Keylogger, keystroke dynamics | Captures passwords and personal communication; prohibited by your roadmap |
| Webcam, microphone, audio monitoring, real-time speech-to-text | Highly intrusive; unlawful in many jurisdictions without specific consent |
| Face recognition | Biometric data (special-category data under GDPR; Egypt's PDPL treats it as sensitive) |
| Remote keyboard/mouse lock, remote file browser, remote administration | Turns monitoring into remote control; a separate security product with its own threat model |
| Covert or hidden operation, "black box" | Against the transparency requirement |
| AI summaries of employee activity | Requires sending activity data to an external AI provider; possible later only with explicit approval and on-premise models |

G19 and G20 are **not excluded, but deferred and opt-in.** They need a visible on-screen indicator, a per-company policy that is off by default, audited viewing, and a short retention.

---

## 5. Proposed architecture

### 5.1 Principles
- **Extend the existing stack;** no new frameworks:
  - Postgres does the analytics heavy lifting (rollups, indexes, `pg_cron`)
  - PostgREST RPCs serve read APIs
  - Edge Functions handle anything needing secrets or external I/O (SMTP, webhooks, report rendering)
  - the existing inspector design (Python worker plus `pgmq`) is reused for the event evaluator if SQL becomes too heavy
- **Read models:** analytics pages **never scan raw events in the browser**. All analytics read pre-aggregated rollups through bounded, tenant-scoped RPCs (the same pattern as `get_activity_timeline`).
- **Idempotent jobs:** rollups are recomputed per (company, hour) and upserted, so re-runs and late-arriving agent data are safe.

### 5.2 Data model (new and changed)

| Table | Key columns | Notes |
|---|---|---|
| `employees` | id, company_id, full_name, email?, title, department_id, timezone, status, created_at | Monitored person (not necessarily a console user) |
| `employee_devices` | employee_id, device_id (unique), username (agent-reported), bound_at, bound_by | Auto-bind on first sight when `devices.username` matches `employees.login`; manual Bind/Unbind |
| `departments` (alter) | + parent_id, + manager_profile_ids? | Tree; a manager's scope is their subtree |
| `activity_catalog` | company_id, kind (app/domain), name, category, first_seen, last_seen, needs_review | Feeds the "waiting for categorisation" queue |
| `category_ratings` | company_id, category, rating (productive/neutral/unproductive), department_id? (override) | Rating model; unknown = undefined |
| `activity_hourly` | company_id, employee_id, hour (timestamptz), kind, name, category, rating, active_seconds, idle_seconds | PK (company, employee, hour, kind, name); monthly partitions |
| `attendance_daily` | company_id, employee_id, day (local date), first_activity, last_activity, at_work_s, work_related_s, productive_s, unproductive_s, idle_s, late_start, early_departure, schedule_id | Schedule- and time-zone-aware |
| `schedules`, `schedule_assignments`, `schedule_exceptions` | breaks, tolerance_min, workdays, calendar overrides (day off, short day), time off | `shifts` migrates into `schedules` (a view keeps compatibility) |
| `offline_activity_requests` | employee_id, start, end, reason, status, decided_by | Two-person approval as for pauses |
| `event_rules`, `event_rule_assignments`, `activity_events` | rule type, params (validated JSON schema), threshold, window; event: rule_id, employee_id, occurred_at, window, detail, dedup_key unique | 17 built-in templates seeded per company |
| `notification_channels`, `notification_deliveries` | SMTP/webhook (secrets server-side only), recipients by role/department; delivery status and retries | Shared with roadmap Phase 8 |
| `report_schedules` | report type, scope, period, cron, recipients, format | Rendering job in an Edge Function |

All new tables have:
- RLS by company
- the department-subtree scope for managers
- `audit_row_change` triggers on configuration tables
- indexes on (company_id, employee_id, hour/day)

### 5.3 Background services

| Job | Schedule | Implementation |
|---|---|---|
| `rollup_activity(hour)` | every 5 min (current and previous hour) plus nightly re-close | SQL function via `pg_cron`; idempotent upsert |
| `rollup_attendance(day)` | every 15 min for today; nightly for yesterday | SQL |
| `evaluate_event_rules` | every 5 min | SQL for time-usage, category and schedule rules; deduplicated by key |
| `deliver_notifications` | every minute | Edge Function (`notify-run`, cron-secret), SMTP and webhook with backoff |
| `run_report_schedules` | hourly | Edge Function, audited delivery |
| existing: `retention-run` | hourly | extended to the new tables |

### 5.4 APIs (PostgREST RPCs; all `SECURITY DEFINER` with explicit tenant, role and scope checks, bounded ranges ≤ 366 days, paged)
- `dashboard_summary(_from, _to, _scope jsonb, _scheduled_only)` → KPIs, changes, timeline, rankings, categories, popular items, changes list
- `live_status(_scope)`
- `attendance_report(_from, _to, _group_by, _scope, _page)`
- `productivity_summary` / `productivity_heatmap` / `productivity_compare(_ids)`
- `apps_summary`, `uncategorized_items`, `set_items_category(_items, _category)` (admin)
- `activity_lanes(_day, _scope, _filter)`
- `events_report(_from, _to, _scope, _rule_ids)`
- `system_status()` (platform admin)
- **Functions:** `notify-run`, `report-run`, `notification-test` (admin)

### 5.5 Frontend structure
- `src/components/analytics/*`: shared filter bar, org-tree picker, KPI card, rating timeline, heatmap, ranking table, change list
- `src/hooks/analytics/*`: one hook per RPC, with React Query
- **Pages (new or rebuilt):**
  - Dashboard v2
  - Live monitoring
  - Time & attendance (Work time / Timesheets / Offline activity)
  - Productivity
  - Apps & websites
  - Activity history
  - Events report
  - Settings → Organization, Work schedules, Event rules & notifications, Report distribution, System status
- Existing pages stay until their replacements are accepted.

### 5.6 Security and privacy
- **Least privilege:**
  - managers see their department subtree only, enforced in RLS and RPCs
  - the employee role sees only their own data
  - auditors read configuration only
- **Audit:** every export, report delivery, rule change and evidence view is recorded in `audit_events` (existing).
- **Secrets:** SMTP and webhook secrets live in server-side tables readable only by the service role; the console shows "set / not set".
- **Transparency:**
  - every metric shows its definition and the rule set used
  - employees can see their own data (G17)
  - categories and ratings are company-configurable, not hard-coded
- **No new personal-data types are collected:** all features above use data the agent already sends (apps, sites, idle, sessions, screenshots).

### 5.7 Deployment
- **Migrations** are forward-only and idempotent, applied by the existing bootstrap or `monisys-migrate`.
- **Backups:** the same pattern as before; back up first, apply to a copy, run the checks, then apply live.
- **New scheduled jobs:**
  - in-database: `pg_cron` (already installed)
  - HTTP jobs (`notify-run`, `report-run`): added to the existing systemd user/system timers alongside retention
- **New dependencies:** none for the console. Server-side PDF rendering (G14) starts with CSV; a PDF library choice is an open question.

---

## 6. Roadmap (phased, each phase ends in a tested, deployable state)

| Phase | Contents | Effort | Exit criteria |
|---|---|---|---|
| **K1 Foundation** | G1 employees and org tree, G3 rating model, G2 rollups (with back-fill), G22 role scope | ~12d | Rollups match raw-event totals in tests; managers see only their subtree (RLS tests) |
| **K2 Dashboard and live** | G4 Dashboard v2, G5 Live monitoring, shared analytics components | ~7d | Dashboard RPC < 500 ms at 200 employees × 31 days (load-tested); UI e2e test |
| **K3 Time and attendance** | G6 schedules v2 (migrating shifts), G7 attendance report and timesheets, G8 offline requests | ~10d | Late/early detection is correct across time zones and breaks (unit tests with fixtures) |
| **K4 Events and notifications** | G9 rule engine (17 templates), events report, G10 e-mail and webhook | ~10d | Each rule type is triggered by fixtures; deduplication; notification delivery against a local SMTP test server |
| **K5 Analysis pages** | G11 productivity v2, G12 apps and websites v2, G13 activity lanes | ~10d | Parity with the old pages, plus new views |
| **K6 Operations** | G14 report distribution, G16 system status, G15 collection settings | ~6d | A scheduled report is received; the status page reflects real services |
| **K7 Self-monitoring** | G17 employee portal (console); agent tray timer goes into the agent roadmap | ~4d | An employee account sees only their own data |
| **Later (opt-in)** | G19 live view, G20 video recording, G18 multi-monitor screenshots | 30d+ | Requires agent Phase 4 (service/helper split) and legal sign-off |

**Total for K1–K7:** about 60 developer-days.

**Testing in every phase:**
- Vitest for pure logic (rule evaluation, schedule maths)
- SQL fixture tests for RPCs and RLS (cross-tenant and cross-department denial)
- the native-spike smoke suite extended per feature
- Playwright end-to-end tests for each new page
- a load test of the rollup RPCs

---

## 7. Decisions needed before implementation
1. **Approve the scope:** K1–K7, with G19/G20 deferred and section 4.1 excluded.
2. **Who are "employees"?** Proposal: monitored people are separate from console users, with an optional link. Alternatively, every monitored person gets a console account.
3. **Rating defaults:** seed the category list from section 1.5 with default ratings, or start everything as *undefined* and let admins rate?
4. **Week start and default time zone** for reports (proposal: company time zone, week starting Monday; or Sunday or Saturday for Egypt).
5. **E-mail:** which SMTP server for notifications and reports, and is sending to managers' e-mail acceptable?
6. **Order:** start with K1 + K2 (foundation and dashboard), or K1 + K3 (attendance first, if HR is the main user)?
