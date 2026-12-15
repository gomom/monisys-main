# Self-monitoring and the employee role (K7)

## What employees get
An account linked to an employee record opens **My activity** (`/me`). It shows only that person's own data:

| Tab | Content |
|---|---|
| Day | At work (first to last activity), active and idle time, productive share, schedule with late/early; a 5-minute activity map; applications and websites with category and rating |
| Period | One row per day for up to 93 days, with totals |
| Offline time | Request offline work (meetings, calls, field work); withdraw while pending; see the decision |
| Time off | Days off recorded by a manager or administrator |

Employees never see window titles, page addresses, screenshots, events or anyone else's data.
The figures are the same ones managers see (Time & Attendance, Activity History).

## Setting up an employee account
1. **Invite.** Admin → Invitations, role **Employee** (or Admin → Users / Role Assignments for an existing account).
2. **Link.** Admin → Organization → Employees, "Console account" under the employee's name.
   Only approved accounts of the same company can be linked, and an account can be linked to one employee only.
3. **Sign in.** The person lands on My activity; other pages redirect there.

A staff account (admin, manager, …) that is also linked keeps its staff access and gets My activity in the sidebar.
The console asks for confirmation before linking such an account.

## Access rules (enforced in the database)
- **Staff-only tables:** raw monitoring data (`events`, `alerts`, `sessions`, `devices`, `usb_events`), the app/site list (`activity_items`) and colleagues' profiles.
  Reading them needs an approved account with a monitoring role (admin, manager, viewer or analyst): `can_view_monitoring()`.
  Since K8, auditors see the audit log, DLP policies, configuration and colleagues' names only. Accounts with only the Employee role, with no role, or not yet approved see nothing.
- **Analytics:** existing analytics functions (dashboard, attendance, activity history, events report, system status) already refuse accounts without a staff scope.
- **Portal functions:** `my_profile()`, `my_day(day)` and `my_period(from, to)` take no employee parameter. They resolve the caller through `employees.user_id` (approved profile, active employee) and check the license.
- **Offline time:** an employee may insert entries only for their own record; entries start pending.
  A manager or admin decides; nobody can decide an entry they recorded or one about themselves.
- **Unchanged:** configuration (departments, categories, schedules, retention and screenshot policies, monitoring pauses) stays readable by all members, for transparency.

## Checking
```sql
-- accounts linked for self-monitoring
select e.full_name, p.email, array_agg(ur.role) as roles
from public.employees e join public.profiles p on p.user_id = e.user_id
left join public.user_roles ur on ur.user_id = e.user_id
group by 1, 2;
```

## Known limits
- **Tray timer:** the desktop tray timer (Kickidler's self-monitoring widget) needs the agent and is in the agent roadmap.
