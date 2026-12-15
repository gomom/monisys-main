# Settings Phase 2: safe changes (plan and log)

**Source:** `docs/ideas/settings-redesign.md`, Phase 2. **Started:** 2026-12-06 ("Start Settings Phase 2").

## Rulings
| Topic | Ruling | Cost if wrong |
|---|---|---|
| Which changes are high risk | **Reason required, enforced in the database:**<br>• shortening a retention period (more data deleted at the next run);<br>• any change to roles (grant, change, remove);<br>• weakening a privacy rule (disable, edit its match or action, delete);<br>• deleting an employee or a department;<br>• suspending, denying or deleting an approved user;<br>• retiring a DLP policy (enforcement stops).<br>Everything else saves with plain feedback, so no confirmation fatigue. | A change a team considers risky is not prompted. Easy to add a guard. |
| DLP publish (approve) | The console shows the consequence and asks for a reason, which is recorded. The database does not *require* it: approval is already a two-person step inside an RPC. | Reasonless approvals through the API stay possible, still two-person. |
| How the reason travels | With the change itself, as the request header `x-change-reason` (base64 UTF-8, so Arabic text survives), read in the same transaction. SQL callers (tests, jobs) may set `monisys.change_reason`. | — |
| Where it is stored | `audit_events.purpose`, written by the existing hash-chained row trigger. | — |
| Who is exempt | Changes not made as a console user (service role, jobs, SECURITY DEFINER functions, sign-up). Those paths have their own checks and audit. | A future definer RPC could skip the prompt; reviewed per RPC. |
| Reason rules | 5–500 characters after trimming; shown in the audit log. Never ask for personal data in it. | — |
| Consequence text | Concrete where the data allows it:<br>• retention: how many rows or screenshots are deleted now (`retention_change_preview`);<br>• deleting an employee: their activity becomes unassigned;<br>• deleting a department: N employees lose it, and scoped roles are removed.<br>Otherwise a plain sentence of what stops or changes. | — |
| Change feed | Each Settings card shows its last three changes (who, what, when, reason) from `audit_events`. Admins can read it already, so no new server code is needed. | — |

## Tasks
- [x] T1 Migration `20261206100000_settings_safe_changes.sql`: `change_reason()`, audit trigger writes it, guards, `retention_change_preview()`
- [x] T2 `ConfirmChangeDialog` + `withReason()`, wired into every high-risk action listed above
- [x] T3 Recent changes on Settings cards
- [x] T4 Smoke `94-smoke-safe-changes.sh`, regression, Vitest, Playwright, browser check, docs (`docs/operations/safe-changes.md`)

## Status (2026-12-06): implemented, verified and deployed live
**Console:**
- **Wired:** the reason dialog (or a reason field in an existing dialog) is in Evidence & retention (with the deletion preview), Role assignments, Users (role change, suspend, delete), Activity & privacy rules, Organization (employee and department delete), Companies and legacy Shifts (department delete), and DLP policies (retire, approve).
- **Settings home:** "Recent changes" (what, who, when, reason) on each card, and a "High impact" tag in search results.

**Fixed in passing:** `AdminUsers` ignored errors from its two role deletes (role change, user delete). A failed delete could leave stale or duplicate roles; both are now checked.

**Verified:**
- **Migration:** applied by the real bootstrap on the test stack (57 total) and re-applied by hand twice, without errors.
- **`94-smoke-safe-changes.sh`: 31/31**, run several times. Covers each guard without and with a reason, the reason in the audit log (Arabic too), reasons that are too short or malformed, the service exemption, lengthening and upserts, a removed override, the preview (counts, refusals, a longer period deleting nothing), and reasons stored on ordinary changes.
- **Regression:** core 14, edge 9, roadmap 57, K1 69, K2 42, K3 49, K4 54, K5 36, K6 63, K7 53, K8 16, Settings 11: all pass.
  - K6's storage estimate first failed because the new smoke left a 90-day retention override behind. Both scripts now reset retention: test hygiene, not product.
- **Vitest 306/306** (new `changeReason.test.ts`; recent-changes tests in `settingsRegistry.test.ts`); tsc clean; ESLint 0 errors.
- **Playwright 26 passed** (new `e2e/safe-changes.spec.ts`: a reason is required to delete an employee, the reason appears in the card's recent changes, and cancel changes nothing); 3 employee-only tests skipped.
- **Browser:** the "Shorten retention?" dialog shows the period change, the deletion count and that it cannot be undone; the button stays disabled without a reason. Cancelled without saving.

**What changes on live:** the next role change, user suspension, retention shortening and so on asks for a reason.

## Live deployment (2026-12-06, approved by the user: "Back up and deploy")
| Step | Result |
|---|---|
| Backup | `~/monisys-backups/20261206-154358/`: postgres.dump (101 data tables), roles.sql, storage.tgz, deploy.env, SHA256SUMS |
| Scope check | Only this migration was pending (56 live, 57 in the repo). Every source file changed since the live web build belongs to this phase. |
| Rehearsal on live data (one transaction, then ROLLBACK) | **Worked:** the guard refused a role delete without a reason; the reason header was read; the retention preview answered; afterwards the functions and triggers were absent.<br>**Found:** an update that changes nothing was refused too. Fixed before applying (the guard now ignores unchanged rows), with a new smoke check; safe-changes 32/32, K7 and K8 green on the test stack. |
| Apply | bootstrap: 1 applied, 57 total |
| Web | rebuilt and restarted ("API at same-origin"); previous image kept as `monisys/web:before-safe-changes` |
| Checks | • **Pages:** `/`, `/admin` and auth health return 200 at `127.0.0.1:3080` and `192.168.8.137:3080`.<br>• **Anonymous:** `retention_change_preview` returns 401.<br>• **Guards:** as the live admin, a role delete without a reason was refused (inside a rolled-back savepoint); all 7 guard triggers are present.<br>• **Data:** audit chain intact (0 broken links).<br>• **Bundle:** contains the reason dialog. |
