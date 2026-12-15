# K8 Open items from K1–K7: plan and log

**Chosen by the user (2026-12-01):** "Close open items". The Kickidler roadmap ends at K7; K8 closes what K1–K7 left open.

## Scope
| Item | Source | Decision |
|---|---|---|
| Auditor access to raw monitoring data | K7 ruling (left open) | Follow the roadmap (section 5.6, "auditors read configuration only"): auditors lose raw-data read access and keep audit log, DLP policies and configuration. |
| "Devices online" counter disagrees with System Status / Live Monitoring | K6 known limit | One definition everywhere: a device is online when it checked in during the last 3 minutes. |
| K5 leftovers | `tasks/k5-analysis.md` | Browser check of Productivity Analysis, Apps & Websites and Activity History; Playwright e2e; operations docs. |
| Per-data-type collection switches | K6 deferred | **Not in K8.** The agent has only local switches (`monitor_screenshots`, `monitor_usb`, `monitor_files` in its config file) and does not fetch server settings. `policy-bundle` exists on the server, but no agent consumes it. A console switch would change nothing on endpoints, so none is built. Moves to the agent roadmap. |
| Live `.env` URLs point to an old IP | K5/K6 deploy | Left as is (user's decision). |
| SMTP on live; employees and schedules on live | K4–K7 | User actions, not code. |

## Rulings
| Topic | Ruling | Cost if wrong |
|---|---|---|
| Auditor | `can_view_monitoring()` = admin, manager, viewer, analyst. <br>Auditor-only accounts see the governance pages only (Audit Log, DLP Policies); monitoring routes redirect to the audit log. <br>Checked on live: no auditor accounts, so nobody loses access there. | An auditor who needs raw data must also get a viewer role |
| Online status | **Server:** the existing `cleanup-stale-sessions` job (every 5 minutes) also marks devices offline after 3 minutes without a check-in; the agent sets them online again on its next upload. <br>**Console:** the counters and badges that read `devices.status` compute "online" from `last_seen` instead, so they don't wait for the job. | — |

## Tasks
- [x] T1 Migration `20261201101100_k8_open_items.sql` (auditor gate, device status in the cleanup job)
- [x] T2 `deploy/native/spike/92-smoke-k8.sh`; regression K1–K7
- [x] T3 Console: role helpers, auditor routing and sidebar, shared `isDeviceOnline`
- [x] T4 K5 leftovers: e2e for the three pages, browser check, `docs/operations/analysis.md`
- [x] T5 Vitest, lint, tsc, build, docs

## Status (2026-12-01): implemented and verified on the Docker test stack; deployed live
**Verified:**
- **Migration:** applied by the real bootstrap on the test stack (54 total) and re-applied by hand twice, without errors.
- **`92-smoke-k8.sh`: 16/16.**
  - **Auditor scope:** auditors read 0 rows from the six raw tables while admin and manager are unchanged. Auditors still read the audit log, DLP policies (same count as admin), colleagues' names and departments; screenshots and analytics are still refused.
  - **Cleanup job:** devices not seen for 3 minutes or never seen go offline, fresh ones stay online. Sessions are still marked idle and counted. The job stays service-only and on its 5-minute schedule.
- **Regression on the same stack:** core 14/14, edge 9/9, roadmap 57/57, K1 69/69, K2 42/42, K3 49/49, K4 54/54, K5 36/36, K6 63/63, K7 53/53. K7's auditor expectation was changed to the K8 rule.
- **Vitest 161/161** (new `src/test/access.test.ts`: role routing, device online window); tsc clean; ESLint 0 errors (8 existing warnings); production build OK.
- **Playwright 22/22** with admin and employee credentials, including the new `e2e/analysis.spec.ts` (4/4; Alice's lane on the fixture day shows 1h 4m active).
- **Browser:**
  - **Auditor:** lands on the audit log; `/events` redirects there; the sidebar shows only Audit Log and DLP Policies; actor emails resolve.
  - **Admin:** the three K5 pages render; Activity History lanes match the fixtures; the sidebar counter follows the 3-minute rule (it shows the same "0 online" as System Status).

**Found and fixed:**
- On Activity History the sidebar also highlighted "Activity Timeline" (`/activity-history` starts with `/activity`). It now matches whole path segments.

**Test hygiene (no product change):**
- K6's smoke parks report runs that the cron job queued during the test, as K4's already does.

**Not done:** nothing in scope. Collection switches stay on the agent roadmap (see Scope).

## Live deployment (2026-12-01, approved by the user: "Back up and deploy")
| Step | Result |
|---|---|
| Backup | `~/monisys-backups/20261201-155626/`: postgres.dump (pg_restore lists 92 data tables), roles.sql, storage.tgz, deploy.env, SHA256SUMS |
| Rehearsal on live data (one transaction, then ROLLBACK) | **Found:** both live devices were stored as "online", though last seen 25,254 and 788 minutes earlier. The migration and a cleanup run set both offline. Admin reads were unchanged (213 events, 2 devices, 2 profiles). The rollback restored the old function. |
| Apply | `docker compose -p monisys run --rm bootstrap`: 1 applied, 54 total |
| Containers | web rebuilt and restarted (functions unchanged in K8); compose config valid; PostgREST schema reloaded |
| Checks | • **Anonymous access:** empty results on events, devices, profiles, sessions, alerts and usb_events.<br>• **Admin:** reads unchanged.<br>• **Gate:** no longer includes auditor.<br>• **Data:** audit chain intact (0 broken links).<br>• **Pages:** `/`, `/admin/audit`, `/activity-history` and `/me` serve 200.<br>• **Jobs:** the 16:00 EET `cleanup-stale-sessions` run succeeded and set both stale devices offline; the rollup, event rules, report schedules and the notify timer all succeeded. |
