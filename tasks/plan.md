# Implementation Plan: Monisys DLP

**Date:** 2026-11-30 (revised the same day: no Docker or containers on the VM; native systemd services)
**Inputs:**
- `MONISYS-DLP-DESIGN.md` (architecture rationale, written earlier today *without* the server source)
- `MONISYS-VM-DEPLOYMENT.md` (VM-native runbook, also from earlier today)
- The actual code and running stack in this repo, reviewed for this plan:
  - `deploy/`
  - `supabase/`
  - `src/`
  - `agent/`
  - the agent package in `~/Music/monisys-agent`

**Task list:** `tasks/todo.md`. Each task there has acceptance criteria, verification steps and dependencies.

> **How to read this.** **Part 1 (Server)** and **Part 2 (Agent)** are each written to be read and acted on on their own. Both share the **Assumptions** and **Architecture Decisions** sections below. Legal and privacy considerations, the phase index, the risks and the open questions come after the two parts.
>
> **Relationship to the earlier docs.** Where this plan conflicts with `MONISYS-DLP-DESIGN.md` or `MONISYS-VM-DEPLOYMENT.md`, this plan wins. Those docs assumed no server code existed and proposed a rebuild. This plan builds on the system that is already running, moving it from Docker to native services. `MONISYS-VM-DEPLOYMENT.md` is still useful for its systemd hardening conventions, firewall matrix and pgBackRest steps. Their component rationale, sizing maths (DLP design §5), channel and hook research (§8) and legal section (§12) remain valid and are referenced instead of repeated.

---

## Assumptions (labelled; correct any that are wrong)

| # | Assumption | Effect if wrong |
|---|---|---|
| A1 | The **self-hosted stack in this repo** (today Docker Compose in `deploy/`; moving to native services, A2) becomes the single production system. The hosted Supabase project `ppulzyvcplmaykutsybj` is retired or kept only as a demo. | The two environments drift. That has already happened: the hosted project is missing migrations, including the admin-escalation fix. |
| A2 | **No Docker or containers on the VM (decided 2026-11-30).** Every server component runs as a native systemd service on **Ubuntu Server 24.04 LTS**, provisioned by Ansible. Developers and CI are assumed to have no Docker either (Q1b), so they use a dev VM built by the same playbook. | If Docker is allowed in dev or CI only, `deploy/docker-compose.yml` can stay as a developer convenience. |
| A3 | Fleet is **≤ 200 endpoints** at first, mostly Windows, with some macOS. Linux endpoints are few but required. | Sizing tables scale linearly; recompute disk with DLP design §5. |
| A4 | **Company-owned devices only**, managed by the company. MDM (Intune/Jamf) may not exist yet. | Without MDM, a silent macOS install is impossible (see Part 2 §2.8). |
| A5 | Small team: 2–3 engineers, comfortable with TypeScript and Python. No kernel or driver experience yet. | Kernel hooks (minifilter, Endpoint Security, eBPF) are therefore Phase 3+ and need hiring or a contractor. |
| A6 | Multi-company (MSP-style) operation stays: `companies`, `licenses`, RLS by `company_id`. | Single-tenant would simplify RLS but nothing else changes. |
| A7 | The organisation is likely in **Egypt** (UTC+2, Aroma Studios), with possible EU or other staff. | This determines which privacy law applies. Counsel must confirm. |
| A8 | "Complete DLP" means **content-aware detection plus local blocking on key channels**, not only activity monitoring. Network-content inspection (TLS interception) is out of the MVP. | See Part 2 §2.3. |

---

## Architecture Decisions

> **Revised 2026-11-30: no Docker or containers on the VM** (Q1 answered). Every server component runs as a native systemd service. The *architecture* (Supabase-compatible APIs) is kept; only how it runs changes.

| ID | Decision | Rationale |
|---|---|---|
| **AD1** | **Keep the Supabase-compatible architecture and run each component natively; do not rebuild.** Components: Postgres + GoTrue + PostgREST + Storage API + Deno functions. Reject the FastAPI/Keycloak/MinIO rebuild proposed in `MONISYS-VM-DEPLOYMENT.md`. | The console talks to these APIs through `supabase-js`: about 73 table queries, 5 RPCs, 5 storage calls, auth, and 1 function call. A rebuild rewrites all of that plus auth (estimated 4–6 weeks) before any DLP value. Every kept component ships as a native artifact: PostgREST is a static binary, GoTrue a Go binary, Storage API a Node app, and Deno a single binary. |
| **AD2** | **Provision with Ansible:** one idempotent role per component; systemd units with sandboxing; one non-login service user per component. Everything listens on `127.0.0.1` except nginx on 443. The MVP is one VM, and the roles are written so Postgres can move to its own VM by changing the inventory. | Reproducible builds without containers. The same playbook builds dev, staging and production. |
| **AD3** | **Postgres 16 from the PGDG apt repo with `pg_cron` and `pgmq`** (PGDG package if available, otherwise a PGXN build). Vendor Supabase's role and schema bootstrap SQL into the repo. **Drop `pg_net`**: its only use is cron calling a function over HTTP, which becomes a direct SQL call. `pgmq` is the job queue; there is no Redis in the MVP. | Supabase's Postgres image is container-only. Checking the migrations shows that only `pg_cron` and `pg_net` (plus standard contrib) are actually required. |
| **AD4** | **One new service, `monisys-inspector`:** Python 3.12 virtualenv plus systemd, with `MemoryMax`. It runs Presidio, Tika (separate `monisys-tika` service on OpenJDK 21) and regex rules. It consumes `pgmq` and writes classifications and incidents. | Content inspection is CPU- and memory-heavy and Python-native. The ingest function only validates, stores and enqueues. |
| **AD5** | **Event tables use native declarative partitioning (monthly)**, with partitions created and dropped by `pg_cron`. | No extension lock-in (TimescaleDB is not needed). Retention becomes "drop partition". |
| **AD6** | **Agent identity is per device.** A one-time enrollment token is exchanged for a per-device secret, stored hashed on the server and in the OS keystore on the endpoint, sent over TLS with a pinned CA. **mTLS is Phase 3.** | Today there is a bearer key per *company*. Per-device credentials fix revocation and blast radius now. |
| **AD7** | **Policies are versioned rows compiled into Ed25519-signed bundles.** The private key is a root-owned file passed only to `monisys-functions` via systemd `LoadCredential=`. The `supabase_vault` extension is not available natively. Agents pin the public key. | Tamper-proof even if transport is compromised. One rule model, evaluated in both the agent and the inspector. |
| **AD8** | **One agent codebase** (Python `monisys_agent`) on all three OSes for the MVP: a privileged service plus a per-user session helper. **A Go core with native hook modules is Phase 3.** | Unchanged by the Docker decision (see Part 2). |
| **AD9** | **One native nginx is the only network listener.** It terminates TLS, serves the console's static files, and routes `/auth`, `/rest`, `/storage`, `/functions` (a port of today's `deploy/gateway` config). Certificates come from an **offline internal CA** (`step` CLI) for the LAN, **certbot** for a public domain, or a customer certificate. Plain HTTP is refused except with the lab flag. Caddy is dropped. | Natively, one proxy is enough. It replaces three containers (caddy, gateway, web). |
| **AD10** | **Drop Supabase Realtime.** The console's live views (4 files, 14 subscriptions) switch to React Query polling every 10–15 s. **Phase 3 option:** a Server-Sent Events endpoint in `monisys-functions` fed by Postgres `LISTEN/NOTIFY`. | Realtime is an Elixir/Erlang release, the hardest component to run and patch natively. A 10–15 s refresh is acceptable for DLP triage. |
| **AD11** | **Edge Functions run on native Deno 2 inside one router process**, `monisys-functions` (`deno serve`), mapping `/functions/v1/<name>` to each function's handler. Dependencies are pinned in `deno.lock` and **vendored into `DENO_DIR` at build time**, so the VM needs no internet access at runtime. | Keeps the function code unchanged. Supabase's `edge-runtime` is distributed for containers. |
| **AD12** | **Migrations run through the existing `deploy/bootstrap/bootstrap.sh`** (bash + psql + curl, already tracks applied versions). It is installed as `monisys-migrate`, a systemd oneshot that Ansible runs on every deploy. | Reuses working code. |
| **AD13** | **Cut over from the current Docker stack by dump and restore** onto the native stack, with **identical GoTrue, PostgREST and Storage API versions** (v2.177.0 / v12.2.12 / v1.25.7) so their schemas match. The Docker stack is kept stopped for 2 weeks as a rollback, then removed. | Version parity removes schema-migration risk from the cutover. |

---

# PART 1 — SERVER (Linux VM, native services, no containers)

## 1.1 Current state (what is actually running)

| Area | State today | Evidence |
|---|---|---|
| Deployment | 9 **Docker** containers via `deploy/docker-compose.yml`: db, auth, rest, realtime, storage, functions, gateway (nginx), web, bootstrap. Optional `caddy` is **off**. **Docker is not allowed on the target VM**, so all of this must move to native services (Phase A). | `docker compose -p monisys ps` |
| Database | Postgres 15 (Supabase image). About 20 public tables: `events`, `devices`, `sessions`, `screenshots`, `usb_events`, `alerts`, `app_rules`, `usb_blocked_devices`, `agent_keys`, `licenses`, `companies`, `profiles`, `user_roles`, … `events` is **not partitioned**. Extensions actually used by migrations: `pg_cron` and `pg_net`. | `pg_class`, migration grep |
| Ingest | `supabase/functions/agent-ingest` (Deno). Validates payloads, checks the license and plan gating, hashes the key against `agent_keys`, and uploads screenshots to a **private** `screenshots` bucket (not into Postgres). Payloads are still **base64 inside JSON**. | `agent-ingest/index.ts` |
| Agent auth | Per-*company* named keys, stored SHA-256-hashed, revocable. A legacy shared key is honoured when bound to a company. **No per-device identity.** Devices auto-register on first heartbeat. | `agent_keys`, ingest lines 28–34 |
| Console | React SPA using `supabase-js`: about 73 table queries, 5 RPCs, 5 storage calls, 1 function call, **14 Realtime subscriptions in 4 files**. Roles: admin / manager / viewer, plus `platform_admins`. **No MFA.** | `grep` over `src/` |
| Security fixes done | Security hardening migration, license enforcement, and `block_self_admin_escalation` (applied locally on 2026-11-14). | `supabase/migrations/2026111*` |
| "Policies" | App rules, alert rules and a USB blocklist. **No content classification, data classes or signed policy.** | tables |
| Alerting | `alerts` rows shown in the console only. | no SMTP or webhook code |
| Retention | Only `cleanup-stale-sessions` (pg_cron, every 5 minutes). | `cron.job` |
| TLS | **Off.** Plain `http://192.168.100.7:{3080,8000}`. | `.env` |
| Backups / monitoring | **None.** | `deploy/scripts` |
| Tests | Vitest: 3 files (they already import `supabase/functions/_shared/*` directly). Playwright: 1 smoke spec. Agent: 17 unit tests. | `src/test`, `e2e` |

## 1.2 Gaps and risks, and how to close them

| # | Sev | Gap / risk | Fix | Tasks |
|---|---|---|---|---|
| S0 | Critical | **The platform depends on Docker**, which is not allowed on the VM. | Native systemd services provisioned by Ansible, with a version-identical dump/restore cutover. | N1–N7, T4 |
| S1 | Critical | **Plain HTTP.** Agent keys, screenshots and browsing history are readable on the LAN. | nginx TLS (internal CA or certbot), CA pinned in agents, HTTP refused. | T4 |
| S2 | Critical | **Hosted and self-hosted environments have drifted.** The hosted project is missing the admin-escalation fix. | One source of truth (A1). | T2 |
| S3 | High | **Exposed and test agent keys are still active.** | Rotate and revoke, then per-device credentials. | T3, T8a, T19 |
| S4 | High | **No per-device identity; devices auto-register.** | Enrollment tokens, per-device secret, approval queue. | T8a, T8b, T9 |
| S5 | High | **Not content-aware** (monitoring, not DLP). | Policy model, inspector, incidents. | T11–T16 |
| S6 | High | **No admin MFA; no audit of evidence access.** | Enforced TOTP; append-only audit log; logged signed URLs. | T5, T6, T7 |
| S7 | High | **No backups**, on a host that has already crashed the DB from disk exhaustion. | pgBackRest + restic off-box, restore drill, disk alerts. | T28, T29 |
| S8 | Medium | **No retention.** | Monthly partitions, retention jobs. | T27 |
| S9 | Medium | **Alerts never leave the console.** | SMTP and webhook dispatcher. | T16 |
| S10 | Medium | **Agent data loss offline; ingest not idempotent.** | Agent spool plus `event_id` deduplication. | T9, T18 |
| S11 | Medium | **Three agent codebases.** | Consolidate. | T17 |
| S12 | Medium | **Native Supabase components are not an officially supported deployment.** Upgrades are on us. | Pin versions, upgrade only through the staging VM with a restored backup, one Ansible role per component. | N1–N5, T28 |
| S13 | Medium | **Single VM is a single point of failure.** | Backups now; Postgres moves to its own VM via inventory at about 200+ endpoints. | T28, later |
| S14 | Low | **Thin tests on security paths.** | Tests in every task; RLS tests per table. | all |
| S15 | Low | **Stale `~/Downloads/monisys-d4301e53-main` package.** | Archive. | T1 |

## 1.3 Server component catalogue

Columns: **purpose · technology and why · how it is installed and runs · talks to · minimum resources (≈200 endpoints) · status.**
All services bind to `127.0.0.1` unless stated. Status values: ✅ exists (move to native) · 🔧 exists, needs changes · 🆕 new · ⏭ later.

| # | Component | Purpose | Technology (why) | Install / runs as | Talks to | Min resources | Status |
|---|---|---|---|---|---|---|---|
| 1 | **Edge: TLS + router + console hosting** | The only network listener: HTTPS, HTTP→HTTPS redirect, size limits, routes API paths, serves the SPA. | **nginx** (Ubuntu or nginx.org apt): native, mature. The existing `deploy/gateway` routing config ports over almost unchanged. | `nginx.service`, `:443` (+`:80` redirect) on the VM IP | browsers and agents → nginx → local services | 0.25 vCPU / 128 MB | 🆕 (T4) |
| 2 | **Management console** | Admin UI. To add: MFA, enrollment, policies, incidents, audit, privacy settings. | **React 18 + Vite + shadcn/ui SPA** (exists); static files only. | Built by CI (`bun run build`), copied to `/srv/monisys/web` by Ansible; served by nginx | browser → nginx → GoTrue / PostgREST / Storage / functions | — | 🔧 |
| 3 | **Authentication** | Admin identities, sessions, **TOTP MFA**. | **GoTrue** (`supabase/auth` **v2.177.0**, the same as today): Go binary from GitHub releases. ⏭ Keycloak only for SAML/SCIM. | `monisys-auth.service`, user `monisys-auth`, `:9999` | nginx → GoTrue → Postgres (`auth` schema) | 0.25 / 128 MB | ✅ → native (N3), 🔧 MFA (T5) |
| 4 | **Authorization** | Tenancy and roles; content viewing separated from configuring. | **Postgres RLS + `user_roles`**, adding `analyst` and `auditor`. | in Postgres | — | — | 🔧 (T7) |
| 5 | **Data API** | Console CRUD. | **PostgREST v12.2.12** static binary. | `monisys-rest.service`, `:3001` | nginx → PostgREST → Postgres | 0.25 / 128 MB | ✅ → native (N3) |
| 6 | **Object storage API** | Screenshots, file samples, logos, exports; RLS by company path; signed URLs. | **Supabase Storage API v1.25.7** (Node 20 LTS), file backend on `/srv/monisys/storage`. ⏭ S3 backend (MinIO native binary on a storage VM) when it is split out. | `monisys-storage.service` (Node from NodeSource apt; app built from the pinned tag), `:5000` | nginx/functions → Storage → Postgres (`storage` schema) + disk | 0.5 / 256 MB + disk | ✅ → native (N4) |
| 7 | **Functions runtime** | Hosts `agent-ingest`, `agent-enroll`, `agent-upload`, `policy-bundle`, `evidence-url`, `admin-create-user`. | **Deno 2** single binary plus a small router (`deno serve`); dependencies vendored. | `monisys-functions.service`, `:9000`; signing key via `LoadCredential=` | nginx → functions → PostgREST / Storage / Postgres | 0.5 / 512 MB | ✅ → native (N5) |
| 8 | **Enrollment & device registry** | One-time tokens → per-device credential, approval, revocation. | Tables plus the `agent-enroll` function. | in 7 and 12 | agents → functions → Postgres | — | 🆕 (T8a/b) |
| 9 | **Policy engine** | Rules (data class × channel × scope → action), versions, compile, **sign** (Ed25519), serve with ETag. | Postgres tables plus the `policy-bundle` function (WebCrypto Ed25519). Evaluators in TS and Python share **golden test vectors**. | in 7 and 12 | console → Postgres; agents → bundle | — | 🆕 (T11, T12) |
| 10 | **Job queue** | Decouple ingest from inspection; retries; dead-letter queue. | **`pgmq`** in Postgres: transactional with ingest, covered by DB backups. ⏭ NATS JetStream (single binary) above about 200 jobs/s. | extension in 12 | functions → queue → inspector | — | 🆕 (T13) |
| 11 | **Content inspection ("inspector")** | Extract text, detect PII, cards, national IDs, secrets, keywords; true file type; evaluate policy; raise incidents; dispatch alerts. | **Python 3.12**: `python-magic`, regex packs with validators (Luhn, IBAN, Egyptian national ID, cloud keys), **Presidio** (spaCy); **Apache Tika server** for document text. ⏭ Exact Data Match and fingerprinting. | `monisys-inspector.service` (venv in `/opt/monisys/inspector`, `MemoryMax=3G`); `monisys-tika.service` (OpenJDK 21 headless, `-Xmx1g`, `:9998`) | queue → inspector → Postgres, Storage (read), Tika, SMTP/webhooks | inspector 1–2 vCPU / 2 GB; Tika 0.5 / 1 GB | 🆕 (T14a, T14b) |
| 12 | **Database: events, incidents, everything** | System of record. | **PostgreSQL 16** (PGDG apt) with `pg_cron`, `pgmq`, `pgcrypto`, `uuid-ossp`; vendored Supabase roles (`anon`, `authenticated`, `service_role`, `authenticator`, `supabase_admin`, `supabase_auth_admin`, `supabase_storage_admin`); **monthly partitions** for events. | `postgresql@16-main.service`, `:5432` localhost only, `scram-sha-256` | all backend services | 2 vCPU / 4 GB, fast SSD | ✅ → native (N2), 🔧 (T15, T27) |
| 13 | **Live updates** | Incident queue and device status refresh. | **Polling** (React Query, 10–15 s). ⏭ SSE endpoint in functions backed by `LISTEN/NOTIFY`. | no service | console → PostgREST | — | 🔧 (N6) |
| 14 | **Alerting** | Email and webhook on incidents; deduplication and throttling; SSRF-safe webhooks. ⏭ syslog/CEF to SIEM. | Module in the inspector; SMTP relay of the customer's choice. | in 11 | inspector → SMTP / HTTPS | — | 🆕 (T16) |
| 15 | **Reporting** | KPIs, scheduled and ad-hoc reports, evidence export. | Existing console reports (`jspdf`) plus SQL views. ⏭ **Metabase** (Java jar, systemd) on a read-only role. | — | console → PostgREST | — | 🔧 (T15) · ⏭ |
| 16 | **Audit log** | Immutable record of who viewed or exported what, and of policy, role and key changes. | Append-only, hash-chained `audit_events`; inserts only via `SECURITY DEFINER`. | in 12 | functions/triggers → DB | — | 🆕 (T6) |
| 17 | **Observability (ops)** | Health, capacity, failures. | **Prometheus + Alertmanager + node_exporter + postgres_exporter + Grafana + Loki + promtail (reads journald)**, all from apt or official binaries. | systemd units; Grafana behind nginx with auth; exporters localhost only | scrape → Prometheus → Alertmanager (email) | 1 vCPU / 1.5 GB | 🆕 (T29) |
| 18 | **Secrets** | DB/JWT secrets, signing key, SMTP credentials. | `/etc/monisys/<svc>.env` (`0640 root:<svc>`), the signing key via `LoadCredential=`, Ansible Vault for the inventory. ⏭ HashiCorp Vault or HSM. | Ansible | — | — | 🔧 (N1, T12) |
| 19 | **Backups** | Survive disk loss and ransomware; point-in-time recovery. | **pgBackRest** (PGDG apt): full + WAL archiving to an encrypted off-box repository. **restic** for `/srv/monisys/storage` and `/etc/monisys`. | systemd timers | VM → NAS/S3 | 0.25 / 256 MB + off-box disk | 🆕 (T28) |
| 20 | **Licensing** | Plan gating. | Existing tables plus `_shared/license.ts`. | in 7 and 12 | — | — | ✅ |
| 21 | **Internal PKI** | LAN server certificate now; device mTLS later. | **`step` CLI offline CA** (root kept off the VM; server certificate renewed by Ansible). ⏭ **step-ca** daemon for device certificates. | Ansible task / ⏭ `step-ca.service` | — | — | 🆕 (T4) · ⏭ |
| 22 | **Provisioning & deploy** | Reproducible install and upgrade of all of the above. | **Ansible** roles: `common, postgres, auth, rest, storage, functions, nginx, migrate, inspector, tika, observability, backup`. | run from an admin workstation or CI | → VM over SSH | — | 🆕 (N1) |

### Communication map (MVP, single VM)

```
 Agents (Win/mac/Linux)            Admin browsers
        │ HTTPS :443 (pinned CA)          │ HTTPS :443
        ▼                                 ▼
 ┌──────────────────────── nginx (TLS, static SPA, router) ────────────────────────┐
 │ /            → /srv/monisys/web (console)                                         │
 │ /auth/v1     → 127.0.0.1:9999 GoTrue ─────────────┐                               │
 │ /rest/v1     → 127.0.0.1:3001 PostgREST ──────────┤                               │
 │ /storage/v1  → 127.0.0.1:5000 Storage API ────────┼──► PostgreSQL 16 :5432         │
 │ /functions/v1→ 127.0.0.1:9000 Deno router ────────┘    (RLS, partitions, pgmq,     │
 │                 ingest · enroll · upload · policy-bundle · evidence-url · admin)   │
 │ /grafana     → 127.0.0.1:3002 (admin auth)              pg_cron)                   │
 └──────────────────────────────────────────────────────────────────────────────────┘
   /srv/monisys/storage (files) ◄── Storage API     monisys-inspector ◄─ pgmq ─┘
                                                      │  ├─► monisys-tika :9998
                                                      │  └─► SMTP / webhooks
 Prometheus/Alertmanager/Loki (localhost) · pgBackRest + restic timers → off-box repo
```

### Sizing (one VM, all components)

| Fleet | vCPU | RAM | Disk (SSD) | Notes |
|---|---|---|---|---|
| ≤ 50 (lab / pilot) | 4 | 8 GB | 250 GB | Presidio optional (regex only) |
| ≤ 200 (**target MVP**) | 8 | 16 GB | 1 TB | Screenshots dominate: about 240 GB for 90 days at a 5-minute interval (DLP design §5) |
| ≤ 500 | 12 | 32 GB | 2 TB | Move Postgres to its own VM first (inventory change) |

**OS and filesystem:**
- **Ubuntu Server 24.04 LTS** (RHEL 9 / Rocky 9 roles are a later variant).
- Put **`/srv/monisys` and the Postgres data directory on ext4 or XFS**, ideally separate volumes, not btrfs. The current host already hit btrfs metadata exhaustion twice.
- Back up from a separate volume or host.

## 1.4 Migration from the Docker stack to native (cutover)

1. **Build** the native stack on the target VM with Ansible (N1–N6). Use the **same versions** as today's containers: GoTrue v2.177.0, PostgREST v12.2.12, Storage API v1.25.7. Postgres goes **15 → 16**; dump/restore handles the major-version change.
2. **Freeze writes:** stop agents uploading (maintenance banner; agents spool locally once T18 exists, or accept a short gap before it).
3. **Dump** from the container: `pg_dump --format=custom` of schemas `public, auth, storage, supabase_migrations` plus a roles dump of passwords only for application roles. **Copy** the storage file volume (`rsync -aHAX`).
4. **Restore** into native Postgres. Run `monisys-migrate` (no-op if versions match), then the verification sweep (row counts per table, the table-read check from 2026-11-14, admin login, one screenshot opens).
5. **Switch** the agents' server URL (DNS name pointing at the VM, so future moves need no agent change) and start nginx on 443.
6. **Keep** the Docker stack stopped (not removed) for 2 weeks as rollback, then remove it and Docker.

## 1.5 Server MVP vs later

**MVP, in order:**
- **Phase A:** native platform (N1–N6, T4) and cutover (N7)
- **Phase B:** MFA, audit log, RBAC
- **Phase C:** enrollment and identity → idempotent ingest → policy and signed bundles → `pgmq` and inspector → incidents and alerts
- **Phase E:** partitions and retention → backups (start early) → monitoring

**Later:**

| Phase | Additions |
|---|---|
| Phase 3 | step-ca and device mTLS; SSE live updates; SIEM CEF export; Exact Data Match and fingerprinting; Metabase |
| Phase 4 | Keycloak SSO/SCIM; split onto 3 VMs (data / app / observability) via inventory; S3/MinIO storage backend; Vault or HSM for the signing key; RHEL variant of the roles |

---

# PART 2 — CROSS-PLATFORM ENDPOINT AGENT

## 2.1 Current state

| Codebase | Where | Platforms | Notes |
|---|---|---|---|
| `windows-agent.py`, `macos-agent.py` (622 and 572 lines) | `src/docs/` (served from the Docs page) | Win, mac | Legacy single-file scripts |
| `launcher.py` + Inno Setup (`installer.iss`) + macOS pkg scripts | `agent/` (v1.0.0) | Win, mac | Wraps the legacy scripts |
| **`monisys_agent` package** (v4.5.0) | `~/Music/monisys-agent` | Win, mac (Linux uses the base stubs) | Platform abstraction, config discovery, setup window, PyInstaller exe tested under Wine, device ID recipe, 17 tests |

**What every version shares:**
- **Detective only.** Monitors active app/URL, files (watchdog), USB detect plus reactive eject, screenshots on a timer, idle and lock state, browser history, installs.
- **In-memory event buffer**, so events are lost offline or on a crash.
- **Per-company bearer key** in `config.json`.
- **Runs in the user session**, so it is easy to kill and its config is readable.
- **No clipboard, print or network-egress monitoring, and no content classification.**

## 2.2 Target architecture

**MVP (Python, one codebase, three OSes):**

```
 ┌──────────── privileged service (LocalSystem / launchd daemon / systemd) ────────────┐
 │ supervisor · enrollment & device credential (OS keystore) · policy client           │
 │ (fetch → verify Ed25519 → last-known-good) · local evaluator · SQLite spool          │
 │ (encrypted, capped) · uploader (TLS, pinned CA, backoff+jitter, idempotent ids)      │
 │ monitors needing privilege: file events · removable media · process/app installs ·   │
 │ print jobs · network connection metadata · USB enforcement                           │
 └───────────────▲─────────────────────────────────────────────────────────────────────┘
                 │ local IPC (named pipe / unix socket, peer-credential check)
 ┌───────────────┴──── per-user session helper (one per logged-in user) ───────────────┐
 │ screenshots · clipboard · active window / browser URL · idle/lock · user prompts    │
 │ ("this action is blocked / needs justification")                                    │
 └─────────────────────────────────────────────────────────────────────────────────────┘
```

**Why the split:** screen, clipboard and window APIs only work inside the user's desktop session. File, USB, print and network monitoring and enforcement need privilege and must survive the user logging out or killing their own processes. The helper is restarted by the service, and a missing helper raises a tamper event.

**Later (Phase 3+):**
- **Go core:** single static binary, harder to tamper with, low footprint. It replaces the Python service.
- **Native hook modules**, talking to the core over the same IPC:
  - **Windows:** minifilter driver (C, WDK) for file I/O and a WFP callout for network.
  - **macOS:** Endpoint Security plus Network Extension system extension (Swift/C).
  - **Linux:** fanotify permission events plus eBPF (via `cilium/ebpf`).
- The Python session helper can remain until it is replaced.
- Background: DLP design §7.

## 2.3 What it monitors, and what it can block

"MVP" is what we ship first; "Later" needs native hooks. ✅ = can block, 🔎 = detect and report only.

| Channel | Windows | macOS | Linux | MVP | Later |
|---|---|---|---|---|---|
| **File operations** (create, modify, rename, delete, copy to watched paths) | `ReadDirectoryChangesW` (watchdog) | FSEvents (watchdog) | inotify (watchdog) | 🔎 plus content sample → inspector | ✅ minifilter / ES `AUTH_OPEN` / fanotify `*_PERM` |
| **Removable media** | WMI `Win32_DiskDrive` and volume arrival. **Block:** Removable Storage Access policy (`HKLM\SOFTWARE\Policies\Microsoft\Windows\RemovableStorageDevices` `Deny_Write` / `Deny_All`, no driver needed) | DiskArbitration plus `diskutil`. **Block:** unmount/eject on mount (reactive) | udev (`pyudev`). **Block:** **USBGuard** rules (allow-list by vendor/serial) | ✅ block all, read-only, or allow-listed serials | ✅ synchronous, per-file block via the hooks above |
| **Clipboard** | `AddClipboardFormatListener` (event) | `NSPasteboard.changeCount` poll (no event API) | X11 `XFixes` selection events. **Wayland blocks this by design.** | 🔎 classify locally; send **class and hash only, never content** | ⚠️ "block" is only clear-after-copy; keep detective |
| **Network egress** | Connection metadata (`psutil`), browser URL | same | same (`/proc/net`) | 🔎 destination plus process; upload heuristics (existing browser and open-file logic) | ✅ WFP / NE content filter / eBPF plus a decision on TLS interception (legal sign-off) |
| **Print** | Spooler events (`Win32_PrintJob` / PrintService event log 307) | CUPS `page_log` / `lpstat` | CUPS | 🔎 who printed what document to which printer | ✅ CUPS filter / port monitor to block or watermark |
| **Application context** | Foreground window (`GetForegroundWindow`), process signer | `NSWorkspace` plus Accessibility | X11 `_NET_ACTIVE_WINDOW`, `/proc` | 🔎 (exists) | ETW / ES / eBPF process lineage |
| **Screenshots** | GDI / `ImageGrab` in the session helper | `CGWindowListCreateImage`. **Always needs a user Screen Recording approval**: MDM *cannot* pre-grant it | X11 only; Wayland needs a portal with user consent | 🔎 policy-controlled: event-triggered preferred over a timer | — |

### Local enforcement (MVP)
- **Removable media:** block / read-only / allow-list per policy, using the OS mechanisms in the table above. These are reliable without drivers.
- **Copy of classified content to removable media:**
  1. The file watcher sees the write on the removable volume.
  2. The local evaluator runs regex classifiers on the file.
  3. On a match: quarantine (move to an admin-only folder), notify the user, and raise an incident.
  This is *after-the-fact*; true prevention needs the Phase 3 hooks.
- **Application block:** kill and notify for listed apps (extends the existing `app_rules`).
- **User coaching:** a session-helper toast explaining the policy, with an optional justification text sent with the incident ("warn and allow").
- **Offline enforcement** uses the cached, signed policy. Block decisions are always spooled with priority.

## 2.4 Authentication, enrollment and policy updates
1. **Enrollment token.** An admin creates a token in the console (company + device group, expiry, max uses). It is distributed by MSI/pkg/deb install parameter, MDM, GPO, or typed into the setup window.
2. **Exchange.** The agent posts to `POST /functions/v1/agent-enroll` over TLS, sending the token and hardware facts (device ID recipe in `sysinfo.py`, serial, hostname, OS).
3. **Approval.** Auto-approve if the token says so and the device matches the rules (IP range or serial allow-list); otherwise the device stays **pending** in the console.
4. **Credential.** On approval the agent receives a random per-device secret (32 bytes), shown once. The server stores only its SHA-256 hash.
5. **Storage on the endpoint:**
   - Windows: **DPAPI (machine scope)**.
   - macOS: **System keychain**.
   - Linux: root-only file `0600`, plus the kernel keyring when available.
6. **Every request** uses `Authorization: Device <id>:<secret>` over TLS with the **pinned CA**. Revocation is immediate (next request returns 401).
7. **Policy updates.** `GET /functions/v1/policy-bundle` with `If-None-Match: <version>` → 304, or the new bundle. The agent polls every 5 minutes, and immediately when told to through a `policy_changed` flag in ingest responses. The bundle is signed with Ed25519 and the **public key is embedded in the build**. The agent keeps the last-known-good bundle and rolls back if one fails to apply.
8. **Phase 3:** replace the per-device secret with **mTLS** client certificates (step-ca, short-lived, auto-renewed).

## 2.5 Offline resilience
- **SQLite (WAL) spool** in a protected directory:
  - Windows: `%ProgramData%\MoniSys\spool`
  - macOS: `/Library/Application Support/MoniSys/spool`
  - Linux: `/var/lib/monisys/spool`
- Blob payloads are encrypted with a device-local key held in the OS keystore.
- **Every event has a UUID `event_id`**, and the server deduplicates on `(device_id, event_id)`. Retries are therefore safe.
- **Caps:** 500 MB or 14 days, whichever comes first. Low-severity events (heartbeats, then screenshots) are dropped first. Incidents and block decisions are **never** dropped.
- **Upload:** exponential backoff with jitter (5 s → 10 min) and batches of up to 500 events / 5 MB. Screenshots travel as binary multipart, not base64 (T10).

## 2.6 Tamper resistance (MVP → later)

**MVP:**
- Service runs as LocalSystem / root.
- Config and spool are admin-only.
- The session helper is restarted by the service.
- Service stop, uninstall or helper kill → a tamper event (sent on next contact).
- Uninstall requires an admin-issued uninstall code (MSI property / pkg script check).
- All binaries are code-signed.

**Later:**
- Go core.
- Windows PPL/ELAM.
- macOS ES self-protection.
- Linux `systemd` `ProtectSystem` plus IMA.

## 2.7 Language and tooling per platform

| | MVP | Later |
|---|---|---|
| **Language** | Python 3.12 (existing package), PyInstaller one-folder builds | Go 1.23 core; C (WDK) Windows minifilter; Swift/C macOS system extension; Go + eBPF (C) for Linux |
| **Windows** | `pywin32`, WMI, `ctypes` (user32/kernel32/wtsapi32), `watchdog`; service via `pywin32` `win32serviceutil` | minifilter + WFP callout |
| **macOS** | `pyobjc` (AppKit / Quartz / DiskArbitration), `watchdog`; launchd daemon + LaunchAgent | Endpoint Security + Network Extension (needs the Apple ES entitlement, which must be requested) |
| **Linux** | `pyudev`, `watchdog` (inotify), `python-xlib`, `psutil`; USBGuard for USB blocking; systemd | fanotify (`CAP_SYS_ADMIN`), eBPF (`CAP_BPF` + `CAP_PERFMON`, kernel ≥ 5.8) |

## 2.8 Packaging and install (least admin effort)

| OS | Package and tooling | Silent install | Autostart | Signing / approval | OS permissions required |
|---|---|---|---|---|---|
| **Windows 10/11** | **MSI via WiX Toolset v4**, wrapping the PyInstaller build. Replaces Inno Setup because GPO software deployment needs an MSI. | `msiexec /i monisys-agent.msi /qn SERVER_URL=https://api.corp ENROLL_TOKEN=…`; Intune / GPO / RMM | Windows Service (auto, LocalSystem) plus a session helper started per user via `WTSQueryUserToken`/`CreateProcessAsUser` | Authenticode (OV or EV certificate) to avoid SmartScreen. Drivers later need EV + WHQL attestation. | Admin rights to install; the Removable Storage policy is written by the service |
| **macOS 13+** | **Signed and notarized `.pkg`** (`pkgbuild` / `productbuild`, `codesign`, `notarytool`) plus a **configuration profile** (PPPC) | MDM (Intune / Jamf / Mosyle) pushes pkg and profile; manual: `sudo installer -pkg monisys-agent.pkg -target /` | LaunchDaemon (root) plus LaunchAgent (session helper) | Apple Developer ID (Application + Installer) plus notarization | **PPPC via MDM** can grant Full Disk Access and Accessibility. **Screen Recording cannot be pre-granted**: the user must approve once (MDM can let standard users approve). Phase 3 system extensions need MDM approval. |
| **Linux** (Ubuntu 22.04+/Debian 12, RHEL 9) | **`.deb` + `.rpm` from one `nfpm.yaml`** | `apt install ./monisys-agent.deb` / `dnf install`, or an Ansible role; enrollment via `/etc/monisys/enroll.env` | systemd system unit plus a systemd `--user` unit / XDG autostart for the helper | GPG-signed packages and repo | root for the service; USBGuard installed as a dependency; **Wayland** sessions get no screenshots or clipboard (documented limitation) |

**CI:** one GitHub Actions workflow builds all three. Windows and macOS runners are needed for native signing; Linux builds deb/rpm. It runs the agent tests, signs, and publishes to a release, and the console's Docs page links to the latest installers (T26).

## 2.9 Agent MVP vs later

**MVP** (Phase D in `todo.md`):
- consolidate → spool → enrollment → signed policy → service/helper split (Windows, macOS, Linux)
- Linux platform module
- clipboard (detective)
- print (detective)
- USB block via OS mechanisms
- local regex classifiers
- MSI / pkg / deb-rpm
- CI

**Later:**
- Go core plus synchronous file blocking (minifilter / ES / fanotify-perm)
- network egress filter
- print blocking and watermarking
- on-device fingerprint matching
- mTLS
- self-protection (PPL/ELAM)
- staged policy rollout (canary groups)

---

## Legal, privacy and employee-monitoring considerations

This is engineering guidance, **not legal advice**. Counsel and HR must sign off before a production rollout. The full discussion is in `MONISYS-DLP-DESIGN.md` §12; the points that drive engineering work are below.

1. **Applicable law (A7).**
   - **Egypt:** the Personal Data Protection Law (Law No. 151 of 2020) requires a lawful basis, purpose limitation and security safeguards, and controllers may need to register or license with the data protection authority. Counsel should confirm the current status of its executive regulations.
   - **Staff or customers in the EU/UK:** GDPR applies. A **DPIA is mandatory** for systematic employee monitoring (Art. 35), the lawful basis is legitimate interest (not consent), and **works councils** must be consulted where they exist.
   - **US states:** some have notice requirements for electronic monitoring.
   - The **strictest regime** applicable to each device governs that device.
2. **Transparency.** Covert monitoring as a standing default is generally not defensible. Publish a **signed acceptable-use and monitoring policy**. The product should support an **optional visible indicator** (tray icon) and a "what is collected" page. → T31
3. **Minimisation built into the product.** Per-company and per-group toggles for screenshots, browsing history and clipboard:
   - Screenshots should be **event-triggered**, not timer-based.
   - **Exclusion lists** for personal categories such as banking, health and personal webmail.
   - A **working-hours scope**.
   - Clipboard: **send class and hash, never content**.
   → T31
4. **Purpose separation and access control.** Separate *security/DLP* from *performance management*. Use the **analyst** and **auditor** roles, **MFA**, and an **immutable audit log of every evidence view or export**. → T5–T7
5. **Retention and deletion.** Set short documented retention periods (e.g. screenshots 30–90 days, incidents 1–3 years), enforce them automatically, encrypt at rest (disk/volume encryption on the VM), and keep a tested deletion path for data-subject requests. → T27
6. **Company-owned devices only.** Enrollment approval plus serial allow-lists keep personal devices out. → T8
7. **Security of the evidence store.** TLS, backups, least privilege. A breach of this dataset is itself a reportable incident. → T4, T28

---

## Task List (index; details in `tasks/todo.md`)

**Phase A — Hygiene, native platform and cutover**
- [ ] T1 Record ADRs; mark conflicting docs superseded; archive the d4301e53 package
- [ ] T2 Single source of truth: retire or align the hosted Supabase project
- [ ] T3 Rotate and revoke exposed agent keys; purge key-bearing files
- [ ] N1 Ansible skeleton plus OS baseline role (users, firewall, journald, time, filesystem layout), and a dev VM
- [ ] N2 Native PostgreSQL 16 with Supabase roles, `pg_cron`, `pgmq`, and `monisys-migrate`
- [ ] N3 Native GoTrue and PostgREST services
- [ ] N4 Native Storage API (Node) with the file backend
- [ ] N5 Native Deno functions router (all functions), with dependencies vendored
- [ ] T4 nginx edge: TLS, routing and console hosting; agents refuse plain HTTP
- [ ] N6 Replace Realtime subscriptions with polling in the console
- [ ] N7 Cutover from Docker by dump and restore; decommission Docker after 2 weeks
- **Checkpoint A:** the full console works on the native VM over HTTPS with no containers running; data matches the Docker stack; no exposed secrets remain; the hosted project decision is executed

**Phase B — Admin security**
- [ ] T5 Enforced TOTP MFA · T6 Append-only audit log plus logged evidence access · T7 RBAC split (`analyst` / `auditor`)
- **Checkpoint B:** an admin without MFA cannot reach `/admin`; every evidence view is audited

**Phase C — DLP core vertical slice (server)**
- [ ] T8a Enrollment and device credentials · T8b Console for enrollment and approval · T9 Idempotent ingest plus device auth · T10 Binary upload
- [ ] T11 Policy model plus editor · T12 Signed policy bundle · T13 `pgmq` queue · T14a Inspector with regex and evaluation · T14b Tika plus Presidio
- [ ] T15 Incidents (polling queue) · T16 Alert dispatch
- **Checkpoint C:** a test DOCX with a test card number → incident within 60 s → alert delivered; a USB-block bundle verifies

**Phase D — Agent MVP** (unchanged by the no-Docker decision)
- [ ] T17 Consolidate · T18 Spool · T19 Enrollment client · T20 Policy client and USB enforcement · T21a/b Service and helper split (Windows/macOS) · T22 Linux module
- [ ] T23 Clipboard · T24 Print · T25a MSI · T25b pkg · T25c deb/rpm · T26 CI
- **Checkpoint D:** silent install on Windows, macOS and Linux; offline USB quarantine; incident delivered after reconnect

**Phase E — Operations and data lifecycle**
- [ ] T27 Partitions and retention · T28 pgBackRest + restic with restore drill (**start alongside Phase A; must be done before N7**) · T29 Observability · T30 Load test · T31 Privacy controls
- **Checkpoint E (MVP complete):** restore drill passed; retention verified; alerts tested; 200-agent load test passed; legal sign-off recorded

**Phase F — Later:** step-ca and mTLS · SSE live updates · SIEM export · Exact Data Match and fingerprinting · Metabase · Go agent core plus minifilter / Endpoint Security / fanotify-perm blocking · network-egress DLP · print blocking · Keycloak SSO/SCIM · 3-VM split · Vault/HSM.

### Parallelisation
- **Phase A:**
  - N2 must land first.
  - Then N3, N4 and N5 can run in parallel; each is its own Ansible role.
  - N6 is console-only and can start at once.
  - T28 (backups) should start as soon as N2 exists.
- **After Checkpoint B:** the server track (T8a–T16) and the agent track (T17–T24) run in parallel.
- **Contracts first:** the enrollment, ingest (`event_id`, device auth) and policy bundle schemas, plus golden vectors, are written in `docs/contracts/` before T19 and T20.
- **Sequential only:** migrations (one writer at a time), N7 cutover, T17 before other agent tasks.

---

## Risks and Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| **Native Supabase components are not officially supported.** Their build and release processes assume containers (especially Storage API build steps and GoTrue release assets). | High: blocks Phase A | Pin exact tags; build artifacts in CI into a versioned tarball per component; a spike in N1 proves each component starts natively **before** committing. Fallback for any single component: Storage → MinIO + signed-URL function; Auth → Keycloak (larger change, last resort). |
| Supabase role/schema bootstrap SQL drifts from what GoTrue and Storage expect | Medium | Vendor the exact SQL from the `supabase/postgres` tag matching today's image; N2 acceptance runs GoTrue and Storage migrations against it in the dev VM |
| Deno dependencies (`esm.sh`) are unavailable on an offline VM | Medium | `deno.lock` plus a `DENO_DIR` vendored at build time, shipped as an artifact; no runtime fetches (`--cached-only`) |
| Postgres 15 → 16 major upgrade during cutover | Medium | Dump/restore (not `pg_upgrade`); rehearse on the dev VM from a real backup; row-count verification script |
| Dropping Realtime: live views lag 10–15 s | Low | Acceptable for triage; SSE in Phase 3 if users need it |
| Rule evaluator drift between agent and server | High | Shared golden vectors run in both test suites (T11, T14a, T20) |
| Presidio/spaCy memory on a single VM | Medium | Regex first; Presidio only where configured; `MemoryMax`; measured in T30 |
| macOS Screen Recording and Wayland capture limits | Medium | Documented; MDM lets standard users approve; prefer metadata over pixels |
| Without kernel hooks, file "block" is after-the-fact | High for the DLP claim | Honest product wording; USB blocking via OS policy is real prevention; Phase 3 hooks |
| Signing certificates take time to obtain | Medium | Buy in Phase A (L4); self-signed in the lab |
| Single VM; btrfs exhaustion has already happened twice | High | ext4/XFS for data volumes (N1); T28 before cutover; T29 disk alerts |
| Legal sign-off is late | High | Legal track starts in Phase A |

## Open Questions
- ~~**Q1.** Docker allowed?~~ **Answered 2026-11-30: no.** The plan now uses native services.
- **Q1b. Does "no Docker" also apply to developer laptops and CI?** Assumed **yes**: developers use a dev VM (libvirt or multipass) built by the same Ansible playbook, and CI runs tests without containers. If Docker is allowed in dev or CI, the current `deploy/docker-compose.yml` can stay as a dev convenience.
- **Q2. Real fleet size and OS mix?** This drives sizing and which installer comes first.
- **Q3. Is there an MDM** (Intune, Jamf)? Without one, macOS cannot be silent.
- **Q4. Which jurisdictions do the monitored staff work in?** Is there a works council?
- **Q5. Keep or retire the hosted Supabase project?** (A1)
- **Q6. Which data classes matter most at launch?** (sets the first regex packs in T14a)
- **Q7. Buy code-signing certificates now?**
- **Q8. Target VM OS:** Ubuntu 24.04 is assumed. Is RHEL or Rocky required?
