# MoniSys roadmap: assessment and implementation plan (2026-11-30)

Ledger: `tasks/roadmap-ledger.md`. Wider design: `tasks/plan.md` (native, no-Docker deployment).

## Assessment (verified against code and live schema, not docs)

| Roadmap item | State | Evidence |
|---|---|---|
| Activity timeline | **Partial.** `/activity` shows raw recent events (`limit(500)`, unscoped beyond RLS); no blocks, no durations, filters or CSV | `src/pages/ActivityPage.tsx:132` |
| App/web categories | **Partial.** `app_rules(app_name, category)` exact app names only; no domain rules, no priority | table `app_rules` |
| Privacy filters before persistence | **Missing.** Ingest stores `data` as sent (window titles, URLs, search queries, file paths) | `agent-ingest/index.ts` events insert |
| Event payloads | Types: `app_usage{app_name}` (no duration; switch-based), `web_activity{url,domain,title,duration_seconds,start,browser}`, `search_query{query,engine}`, `idle{idle_seconds,state}`, `session`, `lock`/`unlock`, `file{action,path,file_name,file_size,…}`, `usb{action,reason}`, `app_install`, `screenshot`, `heartbeat{system}`. `ts` = Unix seconds UTC | `~/Music/monisys-agent/monisys_agent/agent.py` |
| Event indexes | Single-column only (`ts`, `device_id`, `type`, `company_id`); no composite for tenant + time | `pg_indexes` |
| Audit log of sensitive actions | **Missing** (only GoTrue's own auth audit) | — |
| Screenshot access control | Any company member (incl. viewer) can read rows **and** storage objects directly; the console uses the stored *path* as an `<img src>`, so private screenshots do not render | storage policy "Company members can read own screenshot files"; `ScreenshotsPage.tsx:278` |
| Screenshot policy / pause / retention | Only `settings.screenshot_interval` + `settings.data_retention_days` (not enforced anywhere) | `cron.job` has only session cleanup |
| Roles | `app_role` = admin, manager, viewer; `has_role()` is not company-scoped (company comes from `profiles`) | enum + functions |
| Policy engine / signed bundles | **Missing.** `app_rules`, `usb_blocked_devices`, `settings.alert_rules` | — |
| Agent service split, queue, per-device identity | **Missing.** Python agent in the user session, in-memory buffer, company-wide key | `~/Music/monisys-agent` |
| Removable media / file events | **Partial.** Detect + reactive eject on macOS; Windows detection; ingest stores `usb_events.status` as `active` without OS confirmation | ingest USB block |
| DLP inspection / incidents | **Missing** | — |
| Reports | **Partial.** `ReportsPage`, `ProductivityPage` (client-side aggregation) | — |
| Alerting | **Partial.** `alerts` rows only; no email or webhook | — |
| Deployment | Docker today; native direction proven (ADR 0015) | `deploy/native/spike/` |

## Scope of this session (dependency order)

1. **Phase 1, timeline (server + console):**
   - classification rules (app and domain)
   - privacy rules applied **in ingest before insert**
   - composite indexes
   - bounded, keyset-paginated `get_activity_timeline` RPC (invoker rights, so RLS applies)
   - `/timeline` page with filters, search, explicit timezone and audited CSV export
2. **Phase 2, evidence governance:**
   - `analyst`/`auditor` roles
   - append-only, hash-chained `audit_events`
   - `evidence-url` function: the only way to view a screenshot; checks role + purpose and writes an audit row
   - screenshot policies (company/department/device, schedule, interval, retention, blur flag) **enforced server-side at ingest**
   - monitoring pauses (request, approve, honoured by ingest)
   - per-type retention plus a `retention-run` function that deletes storage objects before rows and records partial failures
3. **Phase 3, policy engine (server):**
   - `dlp_policies` with validation (TypeScript, shared), change history, two-person approval for `block`/`quarantine`
   - simulation over recent events
   - an Ed25519-signed bundle endpoint for agents
   - documented agent-compatible subset

**Not done this session** (each needs OS test machines, signing certificates or a new service):
- Phase 4: agent service/helper split, encrypted queue, per-device identity, signed updates
- Phase 5: OS-confirmed USB enforcement
- Phase 6: inspector service and incidents
- Phase 7: reports
- Phase 8: email/webhook alerting and TLS edge

They remain in `tasks/todo.md` (T8–T31).

## Migrations (forward-only, idempotent where possible)

| File | Content |
|---|---|
| `20261130100000_roles_analyst_auditor.sql` | enum values (separate file: new enum values cannot be used in the same transaction) |
| `20261130100100_audit_events.sql` | table, hash chain, `log_audit_event()`, service variant, RLS |
| `20261130100200_activity_timeline.sql` | rules tables, indexes, `classify_activity()`, `get_activity_timeline()` |
| `20261130100300_evidence_governance.sql` | screenshot policies, pauses, retention, tightened screenshot RLS, purge helpers |
| `20261130100400_policy_engine.sql` | `dlp_policies`, history, approvals, bundles |

## Security and privacy impact (compatibility changes)

- **Viewers lose screenshot access.** Screenshots can be viewed only by **admin, manager and analyst**, through `evidence-url`, with a stated purpose. Direct storage reads by browsers are removed. Viewer accounts lose screenshot access.
- **Privacy rules can change stored data.** Window titles, URLs and search queries matching a company's privacy rules are **redacted or dropped before they are stored**. Existing rows are unchanged.
- **Ingest can now drop screenshots.** Screenshots outside the company screenshot policy, or during an approved pause, are dropped at ingest. The response reports this as `skipped_by_policy`.

## Deployment steps

1. **Apply the migrations:** run the bootstrap/`monisys-migrate` step.
2. **Deploy the functions:** `evidence-url`, `retention-run`, `policy-bundle`, `policy-simulate`, plus the updated `agent-ingest`.
3. **Set the new secrets** in the functions environment:
   - `CRON_SECRET` (for `retention-run`)
   - `POLICY_SIGNING_KEY`: an Ed25519 PKCS#8 key, base64. Never in the database, the client or logs.
4. **Schedule `retention-run`:** a systemd timer on the native VM, or cron on the Docker host. Units are in `docs/operations/retention.md`.

## Not verified

No tests, type-checks, builds or migrations were run, because the user said to run nothing unless asked. Runtime verification is still outstanding.

---

## Implementation log (2026-11-30)

### Phase 1: unified timeline (done: server and console)
- **Migration `20261130100200_activity_timeline.sql`:**
  - `classification_rules` (app/domain → category, priority) and `privacy_rules` (redact/exclude)
  - company-scoped RLS, admin-only writes, change auditing
  - composite indexes on `events`
  - `get_activity_timeline` (range ≤ 31 days, ≤ 500 rows, keyset on `(event_ts, id)`, durations `reported` / `derived` (≤ 15 min) / `unknown` / `instant`, never zero by default), plus `list_activity_categories`
- **Ingest:** privacy rules applied **before persistence**, failing closed if the rules cannot be read. Response field `redacted_events`.
- **Console:**
  - `/timeline` (`TimelinePage.tsx`): filters, search, explicit display time zone, "Load more", CSV export that is audited first (formula-injection safe)
  - `/admin/activity-rules`

### Phase 2: evidence governance (done: server and console; agent blur and visible pause UI are Phase 4)
- **Migrations `100000` + `100100`:**
  - `analyst` and `auditor` roles
  - append-only hash-chained `audit_events`, with `log_audit_event` (fixed client-side actions only), `log_audit_event_service`, `verify_audit_chain`, and row-change auditing on security tables
- **Migration `100300`:**
  - screenshot policies (scope, schedule, time zone, interval, blur, retention)
  - monitoring pauses (two-person approval)
  - per-type retention with defaults
  - `retention_runs`
  - screenshot `redaction` / `policy_id` / `retention_until`
  - screenshot access limited to admin/manager/analyst; bucket SELECT for browsers removed
  - service-only helpers `screenshot_decision`, `expired_screenshots`, `purge_expired_rows`, `delete_screenshot_rows`
- **Functions:**
  - `evidence-url`: role + purpose check, 60-second link, audit of every outcome
  - `retention-run`: objects first, then rows, partial-failure safe, one summary audit row
  - ingest enforces pauses and screenshot policy per event time, failing closed
- **Console:**
  - `/admin/evidence`
  - `/admin/audit` (verify chain, audited export)
  - `EvidenceImage` on the Screenshots and Sessions pages
- **Docs:** `docs/operations/retention.md`

### Phase 3: policy engine (done: server and console; agents do not consume bundles yet)
- **Migration `100400`:**
  - `dlp_policies` with database-side validation of conditions and enforceability (block = removable media only; quarantine = removable-media files; `require_approval` rejected)
  - version bump on material change
  - two-person approval for block/quarantine (`approve_dlp_policy` with optimistic version check)
  - `dlp_policy_history`, `policy_bundles`
  - `devices.policy_version/policy_status`
- **`_shared/policy.ts`:** validation, signals, evaluator (first match by priority), canonical JSON.
- **Functions:**
  - `policy-bundle`: per-device bundle with Ed25519 signature, version and expiry inside the signed payload, ETag/304, explicit 503 `unavailable`, public-key endpoint, key self-test
  - `policy-simulate`: bounded, audited
- **Agents:** ingest accepts `policy_version` / `policy_status`.
- **Console:** `/admin/policies` (editor, approve, retire, history, simulate).
- **Docs:** `docs/policy-agent-subset.md`
- **Secrets:** `generate-secrets.sh` creates the signing key pair; compose passes it to functions.

### Not done
| Phase | Remaining |
|---|---|
| 4 | Agent service/helper split, encrypted queue, per-device identity, signed updates, bundle verification in the agent |
| 5 | OS-confirmed USB enforcement |
| 6 | Inspection service and incidents |
| 7 | Reports |
| 8 | Email/webhook alerting, TLS edge, monitoring |

See `tasks/todo.md` (T8–T31) and the ledger's deferred minors.

### Verification status
**Nothing was executed.** No migrations were applied, and no lint, type-check, build or tests were run, per instruction. Before deploying:
1. `bun run lint && bun run test && bun run build`
2. Apply the migrations to a **copy** of the database first.

### Verification run (2026-11-30, after user approval)
| Check | Result |
|---|---|
| ESLint | 0 errors (8 pre-existing warnings in generated `src/components/ui/*` and `useAuth.tsx`) |
| `tsc -p tsconfig.app.json` | 0 errors |
| Vitest | 66/66 passed |
| Vite production build | OK (all new pages bundled) |
| `deno check` | 7/7 Edge Functions |
| Migrations on test copy (native spike DB) | 5/5 applied (42 total); each also re-runs cleanly |
| Smoke: core / edge / roadmap | 14/14, 9/9, 57/57 (`deploy/native/spike/70-smoke-roadmap.sh`) |
| Browser | timeline, policies, audit, evidence, activity rules, screenshots (audited view recorded with its purpose) |

**Bugs found and fixed by verification:**
- **Block/quarantine policies without removable media were accepted.** A NULL CHECK result counts as passing; the check is now null-safe and the constraints are named.
- **Stale-version approval hung.** PostgREST retried SQLSTATE 40001; the code is now PT409, returned as HTTP 409.
- **The audit log grew by one row per agent upload** (`agent_keys.last_used_at` changes). Bookkeeping timestamps are now excluded.
- **Type errors:** a missing `title` prop on 5 pages, and the client type in `retention-run`.

**Still not verified:**
- Migrations against a dump of the live Docker database (PG15 → PG16 move, task N7).
- Real JPEG rendering in the evidence viewer (the test images are fake bytes; the link and audit path were verified).
- Viewer, analyst and auditor role paths end to end (no such test users exist).
- The Docker edge-runtime path for the new functions (tested on native Deno only).

**Build note:** `node_modules` is owned by root, so the Vite and Vitest configs only load with `--configLoader runner`. Run `sudo chown -R $USER node_modules`, or reinstall as your user.
