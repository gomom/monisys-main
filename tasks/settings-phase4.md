# Settings Phase 4: change history and undo (plan and log)

**Chosen by the user (2026-12-06):** "Change history and undo". A settings history page you can filter by card, person and date, plus a one-click revert for simple settings. Each revert asks for a reason and is audited.

**What exists already:**
- Every settings table has the `audit_row_change` trigger. It writes to `audit_events`, which is hash-chained and holds the reason from Phase 2.
- **The gap:** an entry records only *which* columns changed, never the values. Nothing can be undone from that.

## Rulings
| Topic | Ruling | Cost if wrong |
|---|---|---|
| Which settings can be undone | Configuration tables with no personal data or secrets:<br>• `retention_policies`, `screenshot_policies`;<br>• `work_schedules`, `work_calendar_days`;<br>• `activity_categories`, `department_category_ratings`, `classification_rules`, `privacy_rules`;<br>• `event_rules`. | Other changes are listed but cannot be undone from here. |
| Not undoable | • **Personal data:** users, roles, employees, departments, identities.<br>• **Secrets or recipients:** notification channels, report schedules (email recipients), agent keys.<br>• **Own approval flow:** DLP policies (two-person).<br>• **Platform:** licenses, branding, companies. | An admin redoes these by hand. |
| Recording values | For the tables above only, the audit trigger also stores the row's key and the **before and after values of the changed columns**:<br>• insert: the after values;<br>• delete: the whole row, so it can be restored.<br>Bookkeeping columns are skipped (`created_at`, `updated_at`, `created_by`, `updated_by`, `evaluated_*`, `last_run_at`, `last_error`). The audit log's "never field values" rule gets this narrow exception, documented in the migration. | Admins and auditors can read these configuration values in the audit log; company members can already read most of them in the tables. |
| Size | Values are stored only when `details` stays within its 8 KB limit; otherwise the entry is marked `values_omitted` and cannot be undone. The trigger never fails a change because of this. | A very large schedule or rule cannot be undone. |
| Older entries | Changes made before this phase have no values, so the page offers no undo for them and says why. | — |
| How undo works | A new RPC, `revert_setting_change(audit_id, reason)`:<br>• runs as the caller (SECURITY INVOKER), so RLS and the Phase 2 guards apply;<br>• needs an approved admin of the entry's company (fail closed);<br>• reason of 5–500 characters, always required (also for low-risk settings);<br>• locks the row first. | — |
| Undo per kind of change | • **Changed:** sets those columns back.<br>• **Added:** deletes the row.<br>• **Removed:** inserts the stored row again, with the same id. | — |
| Conflicts and double clicks | The check compares the row **as it is now** with what the entry set. The undo is refused with hint `revert_conflict` when the row differs (changed again since), was deleted, or (for a removal) exists again. The same check makes a second click harmless. Undoing an undo is allowed: it is an ordinary change. An older change can be undone once the setting is back at the value it set (found by the smoke test; kept, since the result is still exactly the recorded "before"). | Undoing an older change means first undoing the newer ones, newest first. |
| Conflict error code | `P0001` with hint `revert_conflict` (HTTP 400). First built with `40001` (serialization failure); the browser check showed PostgREST retries that code without end, so the undo spun forever. A smoke check now calls the RPC over HTTP. | — |
| Audit of an undo | It writes normal audit entries (with values). Their details carry `reverts: <audit id>`, and the reason goes to `purpose`. | — |
| History page | `/admin/settings-history` (admins).<br>• **Filters:** card, person and date range. Pages of 50, newest first, with "Load more".<br>• **Each entry:** what, field changes ("Retention days: 30 → 90"), who, when, reason, and Undo when possible.<br>• **Reached from:** the Settings home ("Change history"), each card's recent changes ("All changes"), and search. Not a 12th card. | Auditors keep using the Audit log page. |

## Tasks
- [x] T1 Migration: the trigger records values for the undoable tables; `revert_setting_change()`
- [x] T2 Console: `src/lib/settingsHistory.ts` (wording, field changes, can-undo); page `/admin/settings-history`; links and search
- [x] T3 Smoke `96-smoke-settings-history.sh`: values recorded or omitted, undo of change/add/remove, conflicts, double undo, non-admin refused, reason required, guards still apply, hash chain intact
- [x] T4 Regression, Vitest, tsc, lint, Playwright, browser check, docs (`docs/operations/settings-history.md`)

## Status (2026-12-06): implemented, verified and deployed live
**Built:**
- **Migration** `20261206120000_settings_history_undo.sql`: `setting_undo_key()`, `setting_undo_skip()`, the extended `audit_row_change`, and `revert_setting_change()`.
- **Console:** `src/lib/settingsHistory.ts`; page `/admin/settings-history`, with a breadcrumb.
- **Links:** "Change history" in the Settings home footer, "All changes" on each card's recent changes, and a search entry ("undo", "history").
- **Docs:** `docs/operations/settings-history.md`.

**Verified:**
- **Migration:** applied by the real bootstrap on the test stack (59 total) and re-applied by hand several times, without errors.
- **`96-smoke-settings-history.sh`: 26/26.**
  - **Recording:** values recorded for additions and changes; changed columns only; other tables unchanged; the size fallback; bookkeeping-only updates store no values.
  - **Refusals:** no reason or a short one; manager or auditor; another company; unknown entry.
  - **Undo:** a change, an addition and a removal (same id back).
  - **Conflicts:** double clicks, an older change over a newer one, undoing an undo, a conflict over HTTP returning 400.
  - **Not undoable:** roles, values omitted, old entries.
  - **Integrity:** the reason setting does not leak; the audit chain verifies.
  - Two of my first expectations were wrong; the ruling above records that conflicts follow the current value.
- **Regression:** core 14, edge 9, roadmap 57, K1 69, K2 42, K3 49, K4 54, K5 36, K6 63, K7 53, K8 16, Settings 11, safe changes 32, server address 13: all pass.
- **Vitest 325/325** (new `settingsHistory.test.ts`); tsc clean; ESLint 0 errors (8 old warnings).
- **Playwright 28 passed**, 3 skipped. The new `e2e/settings-history.spec.ts` covers:
  - add a holiday;
  - find it in Change history;
  - Undo stays disabled without a reason;
  - after undo: "undo of #", the reason, "Already undone";
  - the card filter.
- **Browser:** page renders with 0 console errors. A conflicting undo shows "This setting was removed since…" after one request (found and fixed the retry loop above).

**Live deploy needs:** the migration (bootstrap) and the web image. No function changes. Entries made before the deploy cannot be undone; changes made after it can.

## Live deployment (2026-12-06, approved by the user: "Back up and deploy")
| Step | Result |
|---|---|
| Backup | `~/monisys-backups/20261206-164600/`: postgres.dump (101 data tables), roles.sql, storage.tgz, deploy.env, SHA256SUMS (verified) |
| Scope check | Only this migration was pending (58 live, 59 in the repo). Every source file changed since the live web build belongs to this phase. |
| Rehearsal on live data (one transaction, then rolled back) | The migration applied. As the live admin, adding a screenshot retention override recorded its values. Undo removed it, stored the reason and the `reverts` link, and cleared the reason setting. Audit chain intact. After the rollback the function was absent. |
| Apply | bootstrap: 1 applied, 59 total; PostgREST schema reloaded |
| Web | Rebuilt and restarted ("API at same-origin"). Previous image kept as `monisys/web:before-settings-history`. |
| Checks | • **Pages:** `/`, `/admin`, `/admin/settings-history` and auth health return 200 at 127.0.0.1, 192.168.8.137 and gomgom.local.<br>• **`revert_setting_change`:** anonymous 401. As the live admin, a pre-deploy entry is refused with 400 `revert_unsupported`, and nothing changed.<br>• **History query** as the admin: 200.<br>• **Triggers:** the audit trigger is on all 9 undoable tables.<br>• **Audit chain:** intact (0 broken links).<br>• **Bundle:** contains the new page. |
