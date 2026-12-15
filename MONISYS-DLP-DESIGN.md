# Monisys DLP — Server Plan & Cross-Platform Agent Design

**Author:** Security architecture review for Aroma Studios
**Date:** 2026-11-30
**Scope:** (1) review of the current system + the complete set of server-side components that must run on the Linux VM; (2) design of a Linux/macOS/Windows endpoint agent. Parts 1 and 2 are written to be read independently.

---

## 0. Assumptions (stated explicitly, correct me where wrong)

These are inferred from the code in this repo (`agent-macos.py`, `monisys_agent/`, `config.json`, packaging dirs) and from our earlier exchange. I had **no server-side source to review** — the backend is not in this repo — so the server review is inferred from how the agent talks to it.

1. **Backend is self-hosted Supabase.** `config.json` points at `http://192.168.1.25:54321/functions/v1/agent-ingest`. Port 54321 + the `/functions/v1/` path is the Supabase API gateway + Edge Functions. So today's "server" = Postgres + PostgREST + GoTrue (auth) + Storage + an `agent-ingest` Edge Function, on one host, on a private LAN IP, over **plain HTTP**.
2. **Multi-tenant by `company_id`.** `connection.py` handles 402 (license inactive), 403 (key/company mismatch), 409 (device registered to another company), so tenancy + licensing logic already exists server-side.
3. **Auth today = one shared static `x-api-key` per company**, same key in every agent's `config.json`. Devices auto-register on first heartbeat.
4. **This is workforce monitoring on company-owned devices.** You earlier chose a *fully hidden* deployment. That choice materially raises the legal bar — see §12.
5. **Fleet size unknown.** I size for **~200 endpoints** and give a scaling rule. Adjust math to your real count.
6. **Small team** (a few engineers), **MVP-first**, single VM to start, on-prem/LAN.
7. **"DLP" is the goal, but what exists today is UAM** (user-activity monitoring): screenshots, browser history, file events, USB detect + eject. That is *detective*, not *content-aware* or *preventive*. Real DLP adds content classification and the ability to **block** an exfiltration. This design closes that gap.

---

## 1. Current-state review

### 1.1 What is genuinely good
- **Clean platform abstraction** (`monisys_agent/platforms/base.py` → `macos.py` / `windows.py`) with safe, non-raising defaults. This is the right shape to grow into a real agent.
- **Robust config discovery** (`config.py`): machine-wide paths per OS (`ProgramData` / `Application Support` / XDG), BOM handling, atomic writes, retry on AV file locks. Production-minded.
- **Human-readable connection diagnostics** (`connection.py` status-code map). Good operational hygiene.
- **Tenancy + licensing already modeled** server-side (402/403/409).
- **Some enforcement exists** (USB blocklist fetch + `diskutil eject`). Most UAM tools never get this far.

### 1.2 Gaps and risks (ordered by severity)

| # | Gap / risk | Why it matters | Fix (section) |
|---|---|---|---|
| R1 | **Plain HTTP** carries screenshots, browsing history, keystroke-adjacent data in cleartext | Anyone on the LAN can read every employee's screen captures and the API key | TLS everywhere + mTLS for agents (§3-A, §9) |
| R2 | **Single shared API key** across the whole fleet, world-readable on disk | One copied `config.json` = full fleet impersonation + no per-device revocation | Per-device enrollment + certs (§9) |
| R3 | **Not content-aware** — cannot classify data or block exfiltration | It's surveillance, not DLP. Can't answer "did a customer list leave?" | Classification + inspection components (§3-F) |
| R4 | **Screenshots as base64 inside JSON → Postgres** | DB bloat, slow queries, expensive backups; ~450 GB/yr at 200 endpoints (§5) | Object storage + signed URLs (§3-I) |
| R5 | **In-memory event buffer** (`self.events`, cap 500), lost on crash/reboot/offline | Guaranteed data loss exactly when it matters (laptop offline, then wiped) | Persistent encrypted spool (§10) |
| R6 | **Edge Function as ingest** | Deno runtime + payload limits + cold starts are a poor fit for large binary bursts and server-side content inspection | Dedicated ingest service (§3-C/D) |
| R7 | **No central policy engine** beyond a USB blocklist | No versioned, signed, group-targeted policy; agents can't be governed centrally | Policy service + signed bundles (§3-E, §9) |
| R8 | **No admin RBAC / audit of who views surveillance data** | Legal and insider-risk exposure; viewing screenshots must itself be logged | AuthZ + audit log (§3-J, §3-M) |
| R9 | **No retention / minimization / encryption-at-rest policy** | Direct GDPR / state-law exposure for this data class | Retention + crypto (§5, §12) |
| R10 | **Single VM, no HA/backup described** | SPOF; a disk failure loses all evidence | Backups + topology (§4, §3-O) |
| R11 | **Agent is Python, runs in user session, tamper-trivial** | User can read config, kill the process, no kernel-level capture or blocking | Go core + privileged service + native hooks (§7, §11) |
| R12 | **Agent auto-registers on first heartbeat with the shared key** | Rogue enrollment; no approval step | Enrollment approval (§9) |

---

# PART 1 — SERVER-SIDE COMPONENTS (Linux VM)

## 2. Recommended platform spine

**Keep Supabase as the spine for the MVP, add one dedicated application service.** Rationale: Supabase gives you Postgres, auth (GoTrue), S3-compatible storage, auto REST, row-level-security multitenancy, and realtime in one `docker-compose` — enormous leverage for a small team. But the **ingest + policy + content-inspection path should not be an Edge Function**; it needs a real long-running service that can stream large blobs, run heavy inspection, and hold per-device auth. So:

- **Supabase** → Postgres, GoTrue (admin auth), Storage (screenshots/files), PostgREST (console reads), Realtime (live incident feed).
- **A new `monisys-api` service (FastAPI, Python)** → agent ingest, enrollment/device auth, policy distribution, incident workflow, report generation, agent command & control. Python because your team already writes the agent in it and the best DLP inspection libraries (Presidio, Tika bindings) are Python.

Everything runs as containers under **Docker Compose** on the one VM for the MVP, with a documented split-out path (§4).

> Alternative if you'd rather drop Supabase: FastAPI + Postgres + Keycloak + MinIO + NATS, wired by hand. More control, ~2–3 extra weeks of plumbing. Not worth it for the MVP; revisit at scale or if you need SAML/SCIM early.

## 3. Component catalogue

Each entry: **purpose · technology + why · how it talks to the rest · minimum resources**. "Min" = steady state for ~200 endpoints; scale the starred ⭐ ones first.

### A. TLS termination / reverse proxy
- **Purpose:** single HTTPS entry point; route `/console`, `/api`, `/ingest`; terminate TLS; optionally require **mTLS client certs** on the agent-facing routes.
- **Tech:** **Caddy** (or Nginx). Caddy for automatic certs (internal CA or Let's Encrypt) and a 10-line config; Nginx if you already operate it.
- **Comms:** 443 inbound from browsers + agents → proxies to console:3000, api:8000; enforces mTLS on `/ingest` and `/enroll`.
- **Min:** 0.25 vCPU, 256 MB.

### B. Management console (frontend)
- **Purpose:** the admin UI — dashboards, device inventory, live incidents, policy editor, investigation (screenshot/timeline viewer), reports, user/role admin.
- **Tech:** **Next.js / React + Tailwind + shadcn/ui**, using the Supabase JS client for auth/session and calling `monisys-api` for everything custom. Fast for a small team, and the Supabase SDK removes most auth code.
- **Comms:** browser ↔ 443; server-side calls to PostgREST (reads) and `monisys-api` (actions); subscribes to Realtime for live incidents.
- **Min:** 0.5 vCPU, 512 MB.

### C. ⭐ Application API (`monisys-api`)
- **Purpose:** the brain — enrollment, device auth, policy distribution, incident lifecycle, C2 (push "collect now", "isolate device"), report jobs. Hosts the **policy engine** (§E) in-process for the MVP.
- **Tech:** **FastAPI (Python 3.12)** + Pydantic + SQLAlchemy/asyncpg, Uvicorn/Gunicorn. Python = same language as the agent + Presidio/Tika live here.
- **Comms:** HTTPS/mTLS from agents; REST from console; Postgres (asyncpg); Redis (queue + cache); object storage (boto3/S3); outbound to alert sinks.
- **Min:** 1 vCPU, 1 GB (run 2 replicas later for HA).

### D. ⭐ Ingest endpoint + inspection workers
- **Purpose:** accept batched agent events; verify per-device identity; write blobs to object storage (never into JSON/DB); enqueue events for classification; persist structured events. **Inspection workers** consume the queue and run content classification server-side.
- **Tech:** ingest route lives in `monisys-api`; **workers = Celery/Arq (Python)** pulling from Redis.
- **Comms:** agent → ingest (POST, streamed multipart for blobs); ingest → object storage + Redis; workers → Postgres + object storage + alerting.
- **Min:** workers 1–2 vCPU, 2 GB (Presidio/Tika are memory-hungry); scale horizontally by event rate.

### E. Policy engine
- **Purpose:** define and evaluate DLP rules: *condition* (data class, file type, size, destination, removable media, app, user/group) → *action* (allow / log / alert / block / quarantine / encrypt / warn-user). Evaluated **server-side** (incidents from collected data) and compiled into **signed bundles pushed to agents** for local/offline enforcement.
- **Tech:** a **declarative rule model stored in Postgres** (JSONB conditions + ordered actions) with a small evaluator shared (as a library) between `monisys-api` and the Go agent. Use **OPA/Rego only for admin RBAC decisions**, not for DLP rules (Rego is awkward for ordered DLP policy and you can't ship it into the agent easily).
- **Comms:** console CRUD → Postgres; API signs a bundle (Ed25519) on change; agents pull the bundle (§9).
- **Min:** negligible on its own (lives in C).

### F. ⭐ Data classification & content inspection
- **Purpose:** the DLP core — decide whether content is sensitive.
- **Tech:**
  - **Microsoft Presidio** (open-source, Python, spaCy-backed) for PII/PHI entity detection (names, SSN, credit cards w/ Luhn, IBAN, emails, phones) + custom recognizers for your own identifiers.
  - **Apache Tika** (server) to extract text from PDF/Office/zip before inspection.
  - **libmagic / `python-magic`** for true file-type detection (catch renamed `.xlsx` → `.jpg`).
  - **Exact Data Match / fingerprinting** (Phase 2): hash known-sensitive records (customer DB rows) and match; **document fingerprinting** for leaked-doc detection.
  - Regex/keyword packs for quick wins (API keys, project code-names).
- **Comms:** invoked by inspection workers (D); a **reduced regex-only subset is embedded in the agent** for offline blocking.
- **Min:** folded into worker sizing (1–2 vCPU, 2 GB); Tika as its own small container (0.5 vCPU, 1 GB JVM).

### G. Message queue / event buffer
- **Purpose:** absorb event bursts (laptop reconnects and flushes a day of spooled events), decouple ingest from inspection, enable retries.
- **Tech:** **Redis (Streams)** for the MVP — one dependency that also serves as cache + rate-limiter + session store. Migrate to **NATS JetStream** (light) or **Kafka** (heavy) when sustained throughput outgrows a single Redis.
- **Comms:** ingest produces; workers consume with ack + dead-letter.
- **Min:** 0.5 vCPU, 512 MB–1 GB.

### H. ⭐ Primary database
- **Purpose:** devices, users, roles, policies, incidents, structured events, audit log.
- **Tech:** **PostgreSQL** (Supabase's). Split the schema by access pattern:
  - High-volume **events** table → **monthly partitions** (or **TimescaleDB** hypertable) so retention = "drop old partitions" and queries stay fast.
  - Relational tables (devices, policies, incidents, users) normal.
  - **Row-Level Security** keyed on `company_id` for tenant isolation.
- **Comms:** every backend service; nothing else holds authoritative state.
- **Min:** 2 vCPU, 4 GB, fast SSD; grow RAM with working set.

### I. ⭐ Object / blob storage
- **Purpose:** keep screenshots and captured files **out of Postgres**; lifecycle expiry; encryption at rest; serve to console via short-lived **signed URLs** (so the browser never holds a standing credential and every view can be logged).
- **Tech:** **MinIO** (self-hosted, S3-compatible) or Supabase Storage (MinIO under the hood). Enable server-side encryption + per-bucket lifecycle (e.g. screenshots expire in 30–90 days).
- **Comms:** workers/API `PUT`; console `GET` via signed URL minted by API (which logs the access).
- **Min:** 0.25 vCPU, 512 MB + **lots of disk** (§5 drives this).

### J. Authentication & access control
- **Purpose:** two distinct trust domains.
  - **Admins/analysts** → the console: email + **mandatory MFA**, **RBAC** (super-admin, policy-admin, incident-analyst, auditor/read-only). Purpose-separate "can configure" from "can view employee screenshots."
  - **Agents** → per-device identity, not a shared key (§9).
- **Tech:** **Supabase Auth (GoTrue)** for the MVP; graduate to **Keycloak** when you need SAML/OIDC SSO + SCIM provisioning for enterprise customers. Device PKI via **step-ca** (§P).
- **Comms:** console ↔ GoTrue (JWT); API validates both admin JWTs and device certs.
- **Min:** 256–512 MB.

### K. Alerting / notification
- **Purpose:** route high-severity incidents to humans and to the SOC.
- **Tech:** **Apprise** (Python, 80+ backends) for email/Slack/Teams/webhook in a few lines; **syslog/CEF export** to a SIEM (Wazuh/Splunk/Elastic) for correlation. Keep this separate from *ops* alerting (§M).
- **Comms:** inspection workers raise incident → alert dispatcher → sinks; throttle/dedupe to avoid alert storms.
- **Min:** folded into workers.

### L. Reporting
- **Purpose:** scheduled + ad-hoc reports (incidents by severity, top exfiltration channels, policy effectiveness, per-department exposure) and evidence exports.
- **Tech:** **Metabase** (self-host) pointed read-only at a Postgres replica/role for dashboards and analyst self-serve; server-generated **PDF/CSV** from `monisys-api` for formal exports.
- **Comms:** Metabase → Postgres (read-only role); API → object storage for exported bundles.
- **Min:** 1 vCPU, 1–2 GB (JVM).

### M. Logging & observability (ops — distinct from DLP events)
- **Purpose:** keep the platform healthy and keep an **immutable audit log of admin actions** (who viewed/exported which employee's data — itself a compliance requirement).
- **Tech:** **Prometheus + Grafana** (metrics/health), **Loki** (logs) for the MVP; app audit log in an **append-only Postgres table** (no UPDATE/DELETE grants; periodic hash-chain or export to WORM).
- **Comms:** scrape all services; audit writes from API only.
- **Min:** 0.5–1 vCPU, 1 GB.

### N. Secrets management
- **Purpose:** protect DB creds, S3 keys, the **policy-signing private key**, and the **device-CA key**.
- **Tech:** Docker secrets + file perms + **SOPS/age**-encrypted env for the MVP; **HashiCorp Vault** when you need dynamic creds + audit. The signing/CA keys are the crown jewels — ideally in Vault or an HSM/KMS later.
- **Min:** negligible (Vault later: 0.5 vCPU, 512 MB).

### O. Backups
- **Purpose:** survive disk loss and ransomware; evidence integrity.
- **Tech:** **pgBackRest** (full + WAL archiving) or `pg_dump` + WAL for the MVP, to an **off-box** target; **MinIO bucket replication** to a second location; **restic** for config/secrets. **Encrypt backups**, and **test restores** on a schedule — an untested backup is a hope, not a backup.
- **Min:** runs on schedule; budget disk/bandwidth off-box.

### P. Internal PKI / certificate authority
- **Purpose:** issue short-lived **device certificates** for mTLS, sign internal service TLS.
- **Tech:** **step-ca (smallstep)** — lightweight ACME-capable CA; issues per-device certs with short lifetimes + rotation; the device-CA root pins agent → server trust.
- **Comms:** enrollment flow (§9) requests a cert; Caddy/API verify against the CA.
- **Min:** 0.25 vCPU, 256 MB.

## 4. Deployment topology & the single-VM caveat

**MVP:** one `docker-compose.yml` on one VM: `caddy, console, monisys-api, worker×2, redis, postgres(supabase), minio, gotrue, metabase, step-ca, prometheus, grafana, loki`. Simple, one box to secure and back up.

**The single VM is a SPOF** — be explicit about it. First split-outs as you grow, in order:
1. **Postgres → its own VM/managed instance** (most valuable state).
2. **MinIO → its own VM/volumes** (largest, I/O-heavy).
3. **API + workers → 2+ stateless VMs behind the proxy** (horizontal scale + HA).
4. Then container orchestration (k3s) if the team wants it.

## 5. Sizing math (this is what actually sizes the VM)

Storage is dominated by screenshots. With the current defaults (`screenshot_interval: 300` = 12/hour):

```
12 shots/hr × 8 work-hours      = ~96 screenshots / endpoint / workday
96 × ~200 KB (JPEG q60)         = ~19 MB / endpoint / workday
× 200 endpoints                 = ~3.8 GB / day
× ~21 workdays/month            = ~80 GB / month
× 3-month retention             = ~240 GB just for screenshots
```
Add events, extracted text, and headroom → **start at 500 GB SSD, 1 TB comfortable** for 200 endpoints at 90-day retention. **Levers:** lengthen `screenshot_interval`, capture on-event instead of on-timer, drop quality, shorten retention. Each halves the bill — and reduces legal exposure (§12).

**Compute (all-in-one MVP, ~200 endpoints):** **8 vCPU / 32 GB RAM / 1 TB SSD**. Minimal (≤50 endpoints, relaxed intervals): 4 vCPU / 16 GB / 250 GB. **Rule of thumb:** +1 vCPU and +2 GB per additional ~150 endpoints, and recompute disk from the formula above.

## 6. Server MVP vs. later

**MVP (ship a working, defensible detective-DLP first):**
1. TLS + reverse proxy; move `config.json` to `https://`.
2. Per-device enrollment + mTLS (§9); kill the shared key.
3. Screenshots/files → MinIO; events → partitioned Postgres.
4. Redis queue + 1–2 inspection workers running **Presidio + regex** on captured files/text.
5. Console: device inventory, live incident feed, screenshot/timeline viewer, **RBAC + MFA + audit log**.
6. Signed policy bundles (USB + file-type + PII rules).
7. Email/Slack alerting; nightly encrypted backups with a tested restore.
8. Retention jobs (drop old partitions, expire buckets).

**Later:** network-egress DLP + SIEM export; Exact Data Match / fingerprinting; Metabase analytics; ML classification; Keycloak SSO/SCIM; HA split-out; Vault/HSM for signing keys.

---

# PART 2 — CROSS-PLATFORM ENDPOINT AGENT

## 7. Language & architecture strategy

Today's agent is **Python**, which is fine for the detective MVP but wrong for production DLP: it needs a bundled runtime, runs in the user session, is trivially read/killed, and can't do real-time kernel-level capture or **synchronous blocking**.

**Target architecture — one portable core + thin native hook modules:**

- **Core in Go** (supervisor, policy evaluator, encrypted spool, comms, self-update, watchdog). Go = single static binary per OS, trivial cross-compile, low footprint, runs as a privileged service, far harder to tamper with than a `.py`. (Rust is a fine alternative if the team prefers it, especially for the kernel-adjacent parts; don't mix both.)
- **Native hook modules per OS**, talking to the Go core over a local socket:
  - **Windows:** kernel **minifilter driver** (C/C++, WDK) for file I/O; **WFP callout** for network egress; Win32 for clipboard/print. User-mode service in Go.
  - **macOS:** **Endpoint Security framework** client + **Network Extension** content filter (C/Swift system extension); Go core orchestrates.
  - **Linux:** **fanotify** (with `FAN_OPEN_PERM`/`FAN_ACCESS_PERM` for blocking) + **eBPF** (via `cilium/ebpf`) for process/network visibility; udev for removable media.

**Pragmatic path:** keep the **existing Python agent as the interim macOS/Windows detective agent** (it already works) while you build the Go core + Linux fanotify module, then add the macOS ES and Windows minifilter modules. Don't rewrite and add kernel hooks in the same step.

## 8. What it monitors — and whether it can *block*

Be honest about preventive vs. detective per channel. Only operations the OS exposes a *decision callback* for can be blocked synchronously; the rest are detect-and-report.

| Channel | Windows | macOS | Linux | Block? |
|---|---|---|---|---|
| **File ops** (create/read/write/rename/delete/copy) | Minifilter driver | Endpoint Security (`ES_EVENT_TYPE_AUTH_OPEN/…`) | fanotify (`*_PERM`) + eBPF | ✅ sync block on all three |
| **Removable media** (copy-to-USB, mount) | Volume arrival + minifilter on the volume path | DiskArbitration + ES | udev + fanotify on mount | ✅ block/read-only/encrypt |
| **Clipboard** | Clipboard format listener (event) | NSPasteboard (**poll only** — no event API) | X11 selection; **Wayland largely blocks this** | ⚠️ detective; block only by clearing |
| **Network egress** (upload, webmail, cloud) | WFP callout | Network Extension content filter / transparent proxy | eBPF + optional local proxy | ✅ with proxy/filter; TLS inspection caveats below |
| **Print** | Print spooler / port monitor | CUPS filter | CUPS backend/filter | ✅ block/watermark/log |
| **App context** (process, signer, window title, browser URL) | Win32 + ETW | ES + AppleScript/Accessibility | /proc + eBPF + X11 | context only |

**TLS-inspection caveat:** real network-content DLP means either a local MITM proxy with a trusted CA (invasive, breaks pinned apps, privacy-loaded) or endpoint hooks at the app boundary (what the Python agent attempts heuristically via `lsof`/open-file). Start with **endpoint file + removable-media + print blocking**; treat network-content DLP as a deliberate Phase-2 decision with legal sign-off.

## 9. Authentication, enrollment & policy updates

**Replace the shared `x-api-key` with per-device identity:**

1. **Enrollment:** admin generates a **one-time enrollment token** (or it's delivered by MDM/GPO) scoped to a company + device group. On first run the agent presents the token to `/enroll` over TLS.
2. **Approval:** server **approves** (optionally auto-approve within a known IP range / MDM serial allow-list — fixes R12), creates the device record, and has **step-ca issue a short-lived client certificate**.
3. **Steady state:** every request uses **mTLS** with that cert (or a short-lived device JWT bound to it). Per-device = instant revocation, no fleet-wide blast radius.
4. **Rotation:** certs auto-renew before expiry; a revoked device fails the next handshake.

**Policy updates (must be tamper-proof even if transport is compromised):**
- Server signs each policy bundle with **Ed25519**; the agent ships with the **public key pinned** and refuses any unsigned/mis-signed bundle. This is what stops a compromised network from pushing "disable yourself" or a malicious rule to the fleet.
- Agent **pulls** on an interval (and via Supabase Realtime/long-poll for near-instant push), sending its current bundle version; server returns a newer signed bundle or 304.
- Agent keeps **last-known-good** and rolls back if a bundle fails to apply.

## 10. Offline resilience (fixes the in-memory-buffer data loss, R5)

- **Persistent, append-only, size-capped, encrypted on-disk spool** for events and blobs (e.g. SQLite + an encrypted blob dir, or a WAL file). Survives crash/reboot/offline — the laptop-goes-offline-then-gets-wiped case is exactly when evidence matters.
- **Store-and-forward** with exponential backoff + jitter; **idempotency keys** so a reconnect flush doesn't double-count; server dedupes.
- **Local enforcement continues offline** from the cached signed policy (that's the point of shipping the rules to the agent, not just evaluating server-side).
- **Spool caps + rotation** so a long offline stretch can't fill the user's disk; drop oldest low-severity first, never drop block-decisions.

## 11. Tamper resistance

- Run as **root / LocalSystem service**, not in the user session → config is **root-only (not world-readable)**, fixing the exposure we hit on macOS where the per-user agent forced 644.
- **Watchdog/supervisor** restarts the core; **stop/kill attempts raise a tamper incident**.
- **Signed binaries** on all three OSes; on Windows consider **PPL/ELAM**, on macOS the ES entitlement affords some protection.
- Secrets (device key) in OS keystore (DPAPI / Keychain / kernel keyring) rather than flat files where possible.

## 12 is legal — see §12 below. (Packaging follows.)

## 13. Packaging & install (least admin effort per OS)

Single CI pipeline (GitHub Actions): Go core cross-compiles; native modules build on their OS runners; each artifact is **signed**; one release per version.

| OS | Package | Install mechanism | Autostart | Signing / approval | Silent install |
|---|---|---|---|---|---|
| **Windows** | **MSI** (WiX Toolset) or MSIX | GPO / SCCM / **Intune** | Windows **Service** (auto) | **EV code-signing** cert; driver ideally **WHQL**-attested | `msiexec /i monisys.msi /qn` |
| **macOS** | signed + **notarized `.pkg`** + **System Extension** + **PPPC profile** | **MDM** (Jamf/Intune/Mosyle) — required to auto-approve the system extension + TCC | **LaunchDaemon** (root) | Apple Developer ID + notarization + ES entitlement | MDM push; `installer -pkg … -target /` |
| **Linux** | **`.deb` + `.rpm`** (build both from one config with **nfpm**) | apt/yum repo or **Ansible** | **systemd** unit (root) | repo GPG-signed | `apt install monisys-agent` |

**OS permissions/hooks you must secure up front** (these gate a *silent* rollout — no packaging trick removes the prompts):
- **Windows:** driver signing + Secure Boot compatibility; service install rights.
- **macOS:** MDM-pushed **PPPC** for Full Disk Access, Screen Recording, and Apple Events, **plus** system-extension allow-list — a System/Network Extension **cannot** be user-approved silently without MDM.
- **Linux:** runs as root for fanotify/eBPF; `CAP_SYS_ADMIN` (fanotify) and `CAP_BPF`/`CAP_SYS_ADMIN` (eBPF); Wayland will block clipboard/screen capture by design — know that going in.

## 14. Agent MVP vs. later

**MVP:** harden the existing Python agent — **TLS, per-device cert, signed policy cache, persistent encrypted spool** — and ship **detective** capture (files, removable media, screenshots, app/web context) on mac/Win, plus the **Go core + Linux fanotify** detective module. Local enforcement limited to **USB block/read-only** (you already eject) + **file-type block to removable media** where the hook supports it.

**Later:** full synchronous blocking via minifilter (Win) / ES auth events (mac) / fanotify-perm (Linux); network-egress DLP; print DLP; on-device content fingerprinting; self-protection (PPL/ELAM); delta policy + staged rollout.

---

## 12. Legal, privacy & employee-monitoring considerations

This data class — **screenshots + full browsing history + search terms + file and USB activity, deployed covertly** — sits at the top of every regulator's risk scale. This is engineering guidance, **not legal advice**; get sign-off from counsel/HR before rollout.

- **Covert deployment sharply raises the bar.** You chose *fully hidden*. Most regimes (EU/UK GDPR + ePrivacy, and several US states) require employees be **informed** about monitoring even when the tool itself is invisible; covert monitoring is usually lawful only for a specific, documented investigation, not as a standing default. Reconcile "hidden" with "disclosed" — the common resolution is: the **tool is unobtrusive**, but a **signed monitoring policy** makes its existence and scope known.
- **Do a DPIA** (GDPR Art. 35 — systematic monitoring is explicitly high-risk) and document a **lawful basis** (legitimate interest + balancing test, not "consent" for employees, since employee consent is rarely freely given). In the EU, **consult the works council / employee representatives** before deployment — in some countries this is mandatory and deployment without it is void.
- **Proportionality / data minimization.** Screenshots and full browsing history are the hardest to justify. Prefer **event-triggered capture** over always-on timers; **exclude obviously-personal contexts** (banking, health, union, personal webmail); scope to **working hours**; capture **metadata over content** where it suffices.
- **Jurisdiction varies a lot.** US state two-party-consent rules can bite content/clipboard/keystroke capture; EU/UK are notice + DPIA + proportionality; Canada PIPEDA, etc. If staff are multi-country, the **strictest applicable** regime governs each device.
- **Company-owned only.** Never deploy to BYOD/personal devices; geofence/asset-tag enrollment so personal machines can't enroll (ties back to §9 approval).
- **Access controls on the surveillance data itself.** RBAC + MFA, **least privilege**, and an **immutable audit log of who viewed/exported whose data** (§3-J/M). Separate "security/DLP" purpose from "performance management" — purpose creep is both a legal and a trust failure.
- **Retention limits + encryption at rest + tested deletion.** Short, documented retention (§5); encrypt everywhere; honor data-subject access/deletion where applicable.
- **Rotate the exposed key.** The `api_key` in `config.json` has been shared in chat and sits world-readable in the repo and on every endpoint — treat it as compromised and rotate it as part of the move to per-device certs.

---

## 15. Roadmap at a glance

**Phase 1 — Harden + detective DLP (MVP).** TLS/mTLS, per-device enrollment, kill shared key, MinIO for blobs, partitioned Postgres, Presidio+regex workers, console with RBAC/MFA/audit, signed policy bundles, alerting, backups, retention, persistent agent spool. Legal: policy + DPIA + works-council sign-off.

**Phase 2 — Preventive + content-aware.** Go core + Linux fanotify-perm, Windows minifilter, macOS ES auth events; file + removable-media + print blocking; Exact Data Match / fingerprinting; SIEM export.

**Phase 3 — Scale + enterprise.** Network-egress DLP (with legal sign-off), ML classification, Keycloak SSO/SCIM, HA split-out (DB/MinIO/API), Vault/HSM for signing keys, self-protection (PPL/ELAM).
