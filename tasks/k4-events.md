# K4 Event rules and notifications: plan and log

**Source:** `tasks/kickidler-gap-analysis.md`, gaps G9 and G10. Builds on K1–K3.

**Exit criteria (from the roadmap):**
- Each rule type is triggered by fixtures.
- Deduplication works.
- Notification delivery is tested against a local SMTP test server.

## Rule types (14)
KeepActive's 17 templates map onto these. Its "AI tools / business chats / video meetings / shopping / social media / terminal over N minutes" are one **category** rule with a category parameter.

| Type | Fires when | Period (dedup key) | Source |
|---|---|---|---|
| `late_start` | Workday start later than schedule + tolerance + N min | attendance day | K3 attendance |
| `early_departure` | Left earlier than end − tolerance − N min | attendance day | K3 attendance |
| `absence` | Workday with no presence | attendance day | K3 attendance |
| `overtime` | At work ≥ scheduled + N min | attendance day | K3 attendance |
| `unproductive_day` | Unproductive time ≥ N min in a day | attendance day | hourly rollups |
| `low_productive_day` | Productive time < N min on a day with presence | attendance day | hourly rollups + attendance |
| `category_day` | Time in category C ≥ N min in a day | attendance day | hourly rollups |
| `app_day` | Time in an app containing text A ≥ N min in a day | attendance day | hourly rollups |
| `unproductive_hour` | Unproductive ≥ N min within one clock hour | hour | hourly rollups |
| `category_hour` | Category C ≥ N min within one hour | hour | hourly rollups |
| `app_hour` | App containing A ≥ N min within one hour | hour | hourly rollups |
| `site_visit` | Any active time on domain D (or its subdomains) | hour | hourly rollups |
| `inactivity` | One idle stretch ≥ N min | start of the stretch | agent idle events |
| `title_keyword` | Window or page title contains keyword K | hour | agent events (titles are already privacy-filtered at ingest) |

## Rulings
| Topic | Ruling | Cost if wrong |
|---|---|---|
| Who is evaluated | Bound employees only. A rule targets the whole company, or chosen departments (with sub-departments) and employees. | Unbound activity raises no events |
| When rules run | `pg_cron` every 5 minutes, after rollups. <br>**Hour rules:** run on hours that ended at least 10 minutes ago. <br>**Day rules:** run once the attendance day plus 2 hours has passed. <br>**Event-based rules:** run on events up to 5 minutes ago. <br>**History:** a new rule starts from its creation time. Rules only look back at most 7 days, so a paused job cannot flood. | No historical backfill of events |
| Deduplication | Unique (rule, employee, period key). Re-running the evaluator never creates duplicates. | — |
| Event details | Minimal: minutes, category, app, domain, or the keyword that matched — never a full title or URL. | Less context in alerts |
| Channels | **Email:** up to 20 addresses, optionally plus the managers whose departments cover the employee. **Webhook:** JSON signed with HMAC-SHA256 (`X-Monisys-Signature: t=<unix>,v1=<hex>`). | — |
| Secrets | **SMTP:** the server, user and password live in the deployment `.env` (`SMTP_*`), never in the database; the console only shows whether SMTP is configured. <br>**Webhook secrets:** a per-channel secret the browser cannot read. It is shown once, when created or rotated (an audited action). | SMTP is per deployment, not per company |
| Webhook safety | HTTPS only, unless `WEBHOOK_ALLOW_PRIVATE=true`. <br>DNS answers are checked, and private, loopback and link-local addresses are refused unless that flag is set. <br>No redirects; 10-second timeout. | LAN receivers need the flag |
| Delivery | `notify-run` function, triggered every minute by a system timer, like retention. <br>**Batching:** one email per channel per run, listing up to 50 events. <br>**Rate limit:** at most 20 emails per channel per hour; the rest wait. <br>**Retries:** exponential backoff (1, 2, 4, 8, 16 min); `failed` after 6 attempts. A crashed send is reclaimed after 10 minutes. | — |
| Retention | Events and deliveries follow the Alerts retention setting. | — |

## Tasks
- [x] T1 Migration `20261201100500_k4_events.sql`: rules, targets, events, channels, deliveries, RLS and audit, admin RPCs (rotate secret, test send), report RPC, service RPCs (claim, complete), retention
- [x] T2 Migration `20261201100600_k4_evaluator.sql`: internal attendance function, `evaluate_event_rules()`, cron
- [x] T3 `supabase/functions/notify-run` + `_shared/smtp.ts`, `_shared/webhook.ts`, `_shared/notify.ts` (pure, Vitest), timer script
- [x] T4 `deploy/native/spike/88-smoke-k4.sh`: each rule type from fixtures, dedup, scope; delivery against a local SMTP sink and webhook receiver (signature checked), retries, rate limit
- [x] T5 Console: Admin → Event Rules (rules, channels, delivery log); Events report page
- [x] T6 Vitest, Playwright, lint, tsc, build, deno check, browser check, docs

## Rulings made during implementation
| Topic | Ruling | Cost if wrong |
|---|---|---|
| Email batching | Batches group by channel **and recipient list**. With "notify managers" the recipients depend on each employee's department; batching by channel alone would have sent Ops events to the wrong managers. | — |
| Day-rule timestamps | Attendance-based events use the scheduled start (or first activity); category/app day events use the start of the attendance day. | Display only |
| `attendance_days` | Split into `attendance_days_core` (no access checks; used by the evaluator) and the public wrapper (access checks, 500-employee limit). K3 results unchanged (49/49). | — |
| SMTP variables | Reuses the deployment's existing `SMTP_HOST`/`PORT`/`USER`/`PASS`/`ADMIN_EMAIL` (also used by auth) plus a new `SMTP_SECURITY`. | — |
| Event detail | Stores minutes, category, app (lower-case), domain or keyword only. Titles redacted by privacy rules are never matched. | — |

## Verification (2026-12-01, native spike, not the live server)
| Check | Result |
|---|---|
| `88-smoke-k4.sh` | **54/54**, run several times. <br>**Rule types:** all 14 fire from fixtures with hand-calculated values (late 20 min; early 60; absence only for the targeted department, on each absent weekday; overtime 150; unproductive 40/day and 40/hour; low productive; AI category 30; Excel 630 for Cara, not 290 for Amira; Chrome 60 in the 10:00 hour only; youtube.com once; idle 40 from 11:30 with no event at the 45-minute threshold; case-insensitive keyword with no title stored). <br>**Behaviour:** deduplication on re-evaluation; deliveries queued once; disabled rules skipped. <br>**Validation:** parameters, unknown keys and categories, cross-company channels. <br>**Access:** manager scope, viewer, tenant isolation; secret column unreadable; secret returned once. <br>**Delivery via notify-run:** to a local SMTP sink and webhook receiver (`deploy/native/spike/test-receivers.mjs`): 2 emails with correct recipients (managers only for Ops), content in Cairo time without titles, HMAC signature verified with openssl. <br>**Failures:** failing webhook backs off, then fails on the 6th attempt; no double send; test message delivered and audited; rate limit holds the 21st email; 401 without or with a wrong cron secret; notify-status admin only. |
| Regression | K3 49/49; K2 (includes K1) 42/42; roadmap 57/57 |
| Unit (Vitest) | 132/132, including 16 for SMTP, webhook and content and 6 for the rule catalogue. SMTP cases: STARTTLS + AUTH PLAIN; refuses credentials without TLS; missing STARTTLS; 550 recipient with code; timeout; header and command injection blocked; dot-stuffing; env validation. Webhook cases: private-address detection (v4/v6/mapped); https-only policy; HMAC. |
| Deno check | 9/9 functions |
| Migrations | Apply on the spike (49 total); re-applying both K4 files: exit 0, no errors; `event-rules` cron job ran and succeeded |
| Lint / tsc / build | 0 errors (8 old warnings) / 0 / OK |
| Playwright (local Chrome) | 11/11, including `e2e/events.spec.ts`: report total for the fixture week (14), rule dialog validation, channel email status |
| Browser | Events report: 14 events with correct descriptions and no titles or URLs. Admin page: rules with conditions and status; channels with "Email is configured; sent from …" from the server. |

**Found and fixed during verification:**
- PL/pgSQL ends an `IF` condition at the first `THEN`, so a CASE inside it broke.
- The hour-rule query grouped by a nonexistent column position.
- The internal attendance call had the 500-employee limit.
- Wrong recipients when mixing departments in one email.
- A leftover draft function, and notice spam from the temp table.

**Known limits:** see `docs/operations/notifications.md`.

## Live deployment (2026-12-01, approved by the user: "Back up and deploy")
| Step | Result |
|---|---|
| Backup | `~/monisys-backups/20261201-075421/`: postgres.dump (pg_restore lists 85 data tables), roles.sql, storage.tgz, deploy.env, SHA256SUMS |
| Rehearsal on live data (one transaction, then ROLLBACK) | No errors with both migrations, a test rule, `evaluate_event_rules` (1 rule, 0 errors), claim, `events_report` and `attendance_days` as the live admin. `event_rules` absent afterwards. |
| Apply | `docker compose -p monisys run --rm bootstrap`: 2 applied, 49 total |
| Containers | functions (new `notify-run`, `notify-status`; SMTP and webhook env from `.env`) and web rebuilt and restarted; compose config valid; PostgREST schema reloaded |
| Timer | `~/.config/systemd/user/monisys-notify.{service,timer}` installed and enabled (every minute); first run exit 0 |
| Checks | <br>• **Anonymous access:** 401 on `events_report`, `rotate_webhook_secret`, `send_test_notification`, `claim_notification_deliveries` (service only), the four new tables, `notify-run` without the secret, and `notify-status`. <br>• **Secret column:** `webhook_secret` unreadable by the admin role. <br>• **Data:** attendance unaffected; audit chain intact. <br>• **Pages:** `/events`, `/admin/event-rules` and their bundles serve 200. <br>• **Cron:** `event-rules` and `activity-rollup` succeeded at 08:00 EET, the first run after the deploy. |

**Not configured on live:** SMTP (`SMTP_HOST` is empty). Email deliveries would fail after retries until it is set; webhooks work without it.
**Not exercised on live:** real events. There are no bound employees and no rules yet. Delivery is covered by `88-smoke-k4.sh` on the spike.
