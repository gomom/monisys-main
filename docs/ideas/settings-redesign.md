# MoniSys Settings redesign

*Idea-refine session, 2026-12-01. Benchmark: the Kickidler Settings page (10 task cards). Today: `src/pages/admin/AdminPanel.tsx` has 21 cards in 4 groups.*

## Problem Statement
How might we let any admin find, understand and safely change a setting in one or two clicks, when today 21 overlapping cards hide it and nothing shows what is broken?

## Where MoniSys stands today
| Kickidler card | MoniSys today |
|---|---|
| Organization | Organization & Employees, plus Companies (platform) |
| Productivity labeling | 3 cards: App & Website Categories, Productivity Ratings, Activity & Privacy Rules |
| Work schedules | Work Schedules, plus Shift Management (legacy) |
| Events and notifications | 2 cards: Event Rules, Alert Rules |
| Report distribution | Report Distribution |
| User accounts | 3 cards: Users & Roles, Role Assignments, Invitations |
| Data collection and storage | Evidence & Retention, plus System Status |
| Mail server | none: SMTP lives only in `.env`; the status shows only on the Event Rules page |
| Security | none: TLS is a Caddy profile; DLP Policies and Audit Log are separate cards |
| Branding | Branding |

## Recommended Direction

### Phase 1: Settings home
**Cards:**
- Replace the 21 cards with 10 task cards modelled on the Kickidler page.
- **Live status on every card**, from one `settings_overview()` call. Examples: "Email not configured", "2 agents silent", "Retention 30 d", "1 rule failing".
- **Merges:**
  - Users & access: users, invitations, role assignments.
  - Productivity labeling: categories, ratings, privacy rules.
  - Events & notifications: event rules, with alert rules as a tab.
  - Data collection & storage: evidence and retention, plus the storage estimate.
- **Removed:** legacy Shifts.
- **New read-only cards:** Mail server and Security.
- **Platform items** (Companies, Licenses, global Branding) move into their own section, visible to platform operators only.

**Around the cards:**
- **Setup checklist:** fresh installs see one, built from the same status.
- **Search:** indexes individual settings, with synonyms, and deep-links to the field.
- **Navigation:** settings pages get side navigation and breadcrumbs.
- **Old URLs:** every old `/admin/*` route redirects to its new tab.

### Phase 2: Safe changes
- **Risk levels:** each setting gets a risk level (low, medium or high).
- **Confirmations, high risk only.** These changes need a confirmation that states the consequence (for example "deletes 4,210 screenshots tonight") plus a reason, and the reason goes to the existing audit chain:
  - shorten retention;
  - change or remove roles;
  - edit privacy rules;
  - publish a DLP policy;
  - archive or delete.
- **Change feed:** each card shows its last three changes from the audit log.

## Key Assumptions to Validate
- [ ] **Admins mis-predict where settings live today.** Test: 8 find-the-setting tasks with 3 users, on the old and new layouts; count wrong first clicks.
- [ ] **One status RPC stays fast.** Test: `settings_overview()` under 300 ms at 200 employees (`deploy/native/spike/86-load-k2.sh`).
- [ ] **The confirmations target only rare actions.** Test: count, from `audit_events`, how often each high-risk action happens. Anything over about one a day per admin is too frequent to confirm.
- [ ] **Old URLs keep working.** Test: e2e visits every old `/admin/*` route and lands on the right tab.

## MVP Scope
**In:**
- the 10-card home with status badges;
- the merged, tabbed pages;
- redirects for the old routes;
- the read-only Mail server and Security cards;
- settings search (a static registry);
- the Platform section split.

**Out until after the MVP:**
- risk levels and confirmations (Phase 2);
- the per-card change feed;
- a manager view.

## Not Doing (and Why)
- **No settings hub (settings only next to their data):** it kills the overview and auditing. Gear shortcuts on data pages may come later, in addition to the hub.
- **A manager settings view:** only one or two useful cards; managers already record time off in Attendance.
- **Storing SMTP or TLS secrets in the database:** K4 ruled that secrets stay in `.env`. The cards show status and steps only.
- **Confirming every change:** confirmation fatigue. Only the destructive few get one.
- **Trial or tour banners in the header:** no value inside settings. Show the license notice only near expiry.

## Open Questions
- Should Productivity labeling become one page, or keep ratings and privacy rules as separate tabs? Privacy rules decide what is *stored*, which is a different risk from rating.
- Is the Alert Rules page still used, or does it retire like Shifts?
- Which audit actions count as "high risk"? A proposed list is above; it needs confirmation.

---

## Phase 1 status (2026-12-01): built, verified and deployed live

**Built:**
- **Settings home (`/admin`):** 10 task cards in three fixed groups (People & time, Monitoring, System).
  - **Status:** each card shows a live status line from `settings_overview()` (new migration `20261201101200_settings_overview.sql`). The status uses icon plus text, not colour alone.
  - **Checklist:** 5 first-run steps, which the viewer can hide.
  - **Search:** settings search with synonyms; Enter opens the first result.
  - **Footer:** License, Agent API reference, System overview and legacy Shifts. Companies is shown to platform operators only.
- **Card pages:** a card's pages show as tabs on each page (e.g. Users & access: Users | Invitations | Role assignments), with a breadcrumb back to Settings. Routes are unchanged, so old links keep working.
- **New read-only pages:**
  - Mail server (`/admin/mail-server`): SMTP status from `notify-status` and the `.env` steps.
  - Security (`/admin/security`): protocol, console and API address, license, admins, HTTPS steps.
- **Sidebar:** "Admin" became "Settings". Managers get "Screenshots & retention" (`/admin/evidence`), their real settings.
- **Consistency:** pages lost the "Admin —" title prefix; their back links say "Back to Settings".

**Defects found and fixed:**
- **`/admin/alert-rules` saved nothing:** the rules lived in browser memory only, and nothing read them. Its route now forwards to Event Rules, which does the job.
- **`/settings` ("Platform configuration") saved nothing:** its screenshot switch and app blacklist lived in browser state only, yet admins and managers saw it in the sidebar. Its route now forwards admins to the Settings home and others to Evidence & retention.

**Rulings (deviations from the plan above):**
- **Side navigation:** sibling tabs plus a breadcrumb instead of a second left-hand navigation. The app already has a left sidebar; two would be cramped. Cost if wrong: a full settings menu needs one more click (via the breadcrumb).
- **Search links:** search links to the page (and its tab), not the exact field. Field anchors would need ids in every page. Cost if wrong: a little scrolling on long pages.
- **Card order:** fixed; status never reorders cards, so people keep their muscle memory.
- **Productivity labeling:** one card with three tabs. App & website rules stays as a tab because `item_category()` still uses it as a fallback.

**Verification:**
- `deploy/native/spike/93-smoke-settings.sh` 11/11: counts match the tables, per-company isolation, managers, auditors and anonymous callers refused, the function is read-only. Execution about 17 ms on the fixtures.
- Vitest: `src/test/settingsRegistry.test.ts` (cards, routes, search, status, checklist); whole suite green.
- Playwright: `e2e/settings.spec.ts` 4/4; full suite 23 passed, 3 employee-only skipped.
- Browser: home, search to Mail server, tabs on Invitations, Security page, both redirects.

**Removed (owner confirmed, 2026-12-01):** the unused `src/pages/SettingsPage.tsx` and `src/pages/admin/AdminAlertRules.tsx`. Their routes still forward; tsc, Vitest 179/179, ESLint 0 errors and the build pass after removal.

### Live deployment (2026-12-01, approved by the user: "Back up and deploy")
| Step | Result |
|---|---|
| Backup | `~/monisys-backups/20261201-195559/`: postgres.dump (92 data tables), roles.sql, storage.tgz, deploy.env, SHA256SUMS |
| Rehearsal on live data (one transaction, then ROLLBACK) | `settings_overview()` returned the live numbers in 2.6 ms; afterwards the function was absent |
| Apply | bootstrap: 1 applied, 55 total |
| Web | rebuilt and restarted ("API at same-origin"); previous image kept as `monisys/web:before-settings-home` |
| Checks | • **Anonymous:** `settings_overview` returns 401.<br>• **Pages:** `/login`, `/admin`, `/admin/mail-server`, `/admin/security`, `/settings` and `/admin/alert-rules` serve 200 at `192.168.26.36:3080` (the two old routes forward in the browser).<br>• **Sign-in:** a wrong-password login reaches the auth server (400).<br>• **Admin:** the status call works.<br>• **Data:** audit chain intact (0 broken links). |

**What the live Settings home will show today:**
- Organization: no employees yet; 1 unassigned identity.
- Work schedules: no work schedule yet.
- Data collection & storage: 1 agent silent over 7 days.
- Mail server: email not configured.
- Security: console served over HTTP.
- Checklist: 1 of 5 done (agent connected).

---

## Phase 2 status (2026-12-06): built, verified and deployed live
See `tasks/settings-phase2.md` (rulings, verification) and `docs/operations/safe-changes.md` (what admins see).

## Phase 3 status (2026-12-06): built, verified and deployed live
Stable server address. See `tasks/settings-phase3.md` and `docs/operations/server-address.md`.

## Phase 4 status (2026-12-06): built, verified and deployed live
Change history and undo. See `tasks/settings-phase4.md` and `docs/operations/settings-history.md`.
