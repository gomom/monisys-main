# Multi-company profiles (log)

How it works: `docs/operations/companies-and-subscriptions.md`.

## Rulings
| Topic | Ruling | Cost if wrong |
|---|---|---|
| Default company | The oldest one. Rows without a company go to their device's company, else to the default. | — |
| Who creates companies | Only the platform operator. | — |
| Operator and other companies' data | Manages subscriptions and administrators; does not see the data. | — |
| People per company | One company each. | A person in two companies needs two accounts. |
| Uninvited sign-ups | Visible only to the default company's administrators. | — |

## Holes found and closed
- A device id could pass for another company's screenshot folder.
- The operator could read other companies' audit entries.
- Branding and logos were shared by all companies.
- Device ids were unique across the installation, so two companies could collide.

## Verified (test stack)
- `98-smoke-multi-company.sh`: **92/92**. Includes a sweep of 51 tables (read, change, delete, move across companies, as four kinds of user) and the migration of a single-company database. A deliberately leaky policy was caught.
- `e2e/companies.spec.ts` passed.

## Found, not handled
- An approved person without a company can still create one through `setup_company`.
- A default-company administrator can suspend the platform operator, which now also removes the operator's rights through the API. Undo it in SQL or from another administrator of that company.
- A suspended person can still sign in (the console shows them the "no access" page) and read their own profile and roles.
- `has_role`, `get_user_company_id`, `has_scoped_access` and `get_user_department_ids` can be called without signing in, for any user id. They only leak whether a known id has a role or company.

## Suspended people (closed)
A suspended, denied or pending person kept their roles: `has_role()`, `get_user_company_id()` and `is_platform_admin()` ignored `profiles.status`. Wider than first noted: a suspended administrator could also change roles, invite people, edit settings and branding, and delete their own profile; a suspended operator could change subscriptions.
- Fix: `20261206150000_approved_profiles_only.sql`. Anything but `approved` now gives no company, role or operator rights. They cannot edit their own profile, so they cannot approve themself.
- Edge functions needed no change: `admin-create-user`, `evidence-url` and `policy-simulate` check the status; `notify-status` and `server-info` use `has_any_role`; the others use an agent key, the cron secret or the service key.
- `99-smoke-suspended-users.sh`: failed before the migration, **98/98** after. All 17 other suites pass.
- In the install ZIP since 1.1.1. Live since 2026-12-07.

## Live deployment of 1.1.1 (2026-12-07, approved by the user: "Back up and deploy")
Covers device subscriptions, multi-company profiles and the suspended-people fix.

| Step | Result |
|---|---|
| Backup | `/home/gomgom/monisys-backups/20261207-070703/`: postgres.dump (101 data tables), roles.sql, storage.tgz, deploy.env, SHA256SUMS (verified) |
| Rehearsal on live data (one transaction, rolled back) | All three migrations applied; Aroma became the default company; every row count unchanged. |
| Apply | `functions` stopped, bootstrap: 3 applied, 62 total; then `functions` and `web` 1.1.1 started. 26 seconds. |
| Kept as it was | The source-built compose file, ports, `.env` and host timers; `db` and `gateway` (no changes in them). |
| Roll back | Images `monisys/{web,functions,bootstrap}:before-1.1.1` **and** the database backup: the old `agent-ingest` cannot store data after the migration. |
| Checks | Pages, sign-in service and API return 200 at 127.0.0.1, gomgom.local and 192.168.100.7; anonymous calls are refused (401); both timers ran successfully; the administrator still sees 2 devices, 213 events and 20 screenshots; no errors in the logs. |

## Keys could not be created on http:// (fixed 2026-12-07)
- **Cause:** browsers remove `crypto.subtle` and `navigator.clipboard` on `http://<IP>` pages. Creating an agent or license key failed with "Cannot read properties of undefined (reading 'digest')", and Copy buttons did nothing. Tests ran on `localhost`, where both exist.
- **Fix:** `src/lib/sha256.ts` (plain JavaScript) and `src/lib/clipboard.ts` (fallback), used everywhere. Web image only; no database change.
- **Tests:** `src/test/security.test.ts`, `e2e/plain-http.spec.ts` (opens the console under a non-localhost name). Vitest 333/333, Playwright 32 passed, 3 skipped.
- Affects 1.1.2 and older. Live since 2026-12-07 (web image only): backup `~/monisys-backups/20261207-170121/`, roll back with `monisys/web:before-http-keys`. In `release/monisys-1.1.3.zip`; clean install test 41/41.
