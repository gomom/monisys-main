# Monisys DLP — Task List

The plan and its rationale are in `tasks/plan.md`. Tasks are ordered by dependency. Each task should leave the system working.

**Platform decision (2026-11-30): no Docker or containers on the VM.** Every server component runs as a native systemd service provisioned by Ansible (`deploy/ansible/`). Development and CI use a **dev VM** built by the same playbook (`inventory/dev`, a libvirt or multipass VM). The current `deploy/docker-compose.yml` stays only until cutover (N7).

**Standard verification commands** (referred to by name below):

| Name | Command |
|---|---|
| `WEB` | `bun run lint && bun run test && bun run build` (repo root) |
| `E2E` | `PLAYWRIGHT_BASE_URL=https://<dev-vm> bunx playwright test` |
| `PLAY` | `ansible-playbook -i deploy/ansible/inventory/dev deploy/ansible/site.yml --tags <role>` must finish with `failed=0`, and a **second run** must report `changed=0` (idempotent) |
| `MIG` | `PLAY` with `--tags migrate`; then `journalctl -u monisys-migrate -b` on the VM shows `migrations: N applied` and no error |
| `FN` | `PLAY` with `--tags functions`; then the task's smoke script `deploy/scripts/smoke/<name>.sh https://<dev-vm>` exits 0 |
| `AGENT` | `cd agent && python -m unittest discover -s tests -v` (until T17 lands: `~/Music/monisys-agent`) |
| `INSP` | `cd services/inspector && python -m pytest -q` |

**Notes that apply to every task:**
- **Function logic:** keep it in pure modules under `supabase/functions/_shared/` so Vitest can test it (the existing pattern).
- **New tables:** each one ships with RLS policies plus a test proving that company B cannot read company A's rows.
- **Every new systemd unit:**
  - its own service user
  - listens on `127.0.0.1` only
  - `NoNewPrivileges=yes`, `ProtectSystem=strict`, `ProtectHome=yes`, `PrivateTmp=yes`, an explicit `ReadWritePaths`, and a `MemoryMax`
  - `Restart=on-failure`
  - logs to journald
- **Definition of Done for every task:**
  - criteria met
  - tests added and passing
  - no secrets in code or logs
  - errors surfaced, never swallowed
  - docs updated where behaviour changed

---

## Phase A — Hygiene, native platform and cutover

### Task 1: Record architecture decisions; archive the stale package
**Description:** Turn AD1–AD13 from `tasks/plan.md` into short ADRs. Add a banner to the earlier design docs pointing to the plan wherever they conflict. Archive `~/Downloads/monisys-d4301e53-main` so nobody deploys its Express backend.

**Acceptance criteria:**
- [ ] `docs/adr/0001…0013-*.md` exist (context, decision, consequences), including AD1 (native Supabase-compatible, no rebuild) and AD10 (no Realtime)
- [ ] `MONISYS-DLP-DESIGN.md` and `MONISYS-VM-DEPLOYMENT.md` start with a "superseded where it conflicts with tasks/plan.md" note
- [ ] The d4301e53 stack is stopped and its folder is archived (the user confirms before deletion)

**Verification:**
- [ ] Manual: the ADR index renders; `docker ps -a | grep monisys-backend` is empty

**Dependencies:** None
**Files likely touched:** `docs/adr/*.md`, `MONISYS-DLP-DESIGN.md`, `MONISYS-VM-DEPLOYMENT.md`
**Estimated scope:** S

### Task 2: Single source of truth for the backend
**Description:** Decide Q5. **Either** retire the hosted Supabase project `ppulzyvcplmaykutsybj` (export, then pause it), **or** bring it to migration parity, including `20261114120000_block_self_admin_escalation`, and add a parity check.

**Acceptance criteria:**
- [ ] The decision is recorded as an ADR
- [ ] If kept: migration count matches the repo, and a signed-out `rpc('setup_company')` returns 401/42501
- [ ] If retired: no `.env` in the repo points at it

**Verification:**
- [ ] Manual probe, as on 2026-11-14

**Dependencies:** None (needs the owner's dashboard access)
**Files likely touched:** `.env`, `docs/adr/0014-*.md`
**Estimated scope:** XS

### Task 3: Rotate exposed secrets
**Description:** Revoke agent keys that were shared or left in readable files, and purge key-bearing files from distributable folders.

**Acceptance criteria:**
- [ ] `windows-exe-test` and any key that appeared in chat or `config.json` are revoked
- [ ] `~/Music/monisys-agent/config.json` and `Pasted Text.txt` are removed or emptied; `.gitignore` covers them
- [ ] `grep -rIE "[0-9a-f]{64}|msk_[A-Za-z0-9_-]{20,}" agent/ src/docs/` finds no live keys

**Verification:**
- [ ] Manual: ingest with a revoked key returns 401

**Dependencies:** None
**Files likely touched:** `agent/config.example.json`, `.gitignore`
**Estimated scope:** XS

### Task N1: Ansible skeleton, OS baseline and dev VM (includes a feasibility spike)
**Description:**
- **Skeleton:** `deploy/ansible/` with `site.yml`, inventories `dev`/`staging`/`prod`, `group_vars` with Ansible Vault for secrets, and a role `common`.
- **`common` role:**
  - Ubuntu 24.04 baseline: unattended security upgrades, UTC, chrony
  - `ufw` default deny (SSH from the admin range, 80/443)
  - journald size cap
  - a separate ext4/XFS volume mounted at `/srv/monisys` and for Postgres data, with a check that fails if it is on btrfs
  - service users
- **Script:** `deploy/scripts/dev-vm.sh` creates a libvirt (or multipass) dev VM.
- **Spike first:** before building every role, prove GoTrue v2.177.0, PostgREST v12.2.12, Storage API v1.25.7 and Deno 2 each start natively on Ubuntu 24.04 against a scratch Postgres. If any fails, record it and switch to its fallback (plan Risks).

**Acceptance criteria:**
- [x] The spike results are recorded in `docs/adr/0015-native-feasibility.md` (pass/fail and notes per component). **Done 2026-11-30:**
  - all components pass natively at the Docker versions; no fallbacks are needed
  - 23 of 23 smoke checks pass, and the console works
  - findings 1–10 in the ADR feed N2–N5 and T4
  - scripts: `deploy/native/spike/`
- [ ] `PLAY --tags common` on a fresh dev VM gives `failed=0`, and a second run gives `changed=0`
- [ ] Only 22/80/443 are open (`ss -ltn` plus an `nmap` from the host)

**Verification:**
- [ ] `PLAY`; manual `nmap -p- <dev-vm>`

**Dependencies:** None
**Files likely touched:** `deploy/ansible/{site.yml,ansible.cfg,inventory/*,group_vars/*}`, `deploy/ansible/roles/common/**`, `deploy/scripts/dev-vm.sh`, `docs/adr/0015-*.md`
**Estimated scope:** M

### Task N2: Native PostgreSQL 16, Supabase roles, extensions and `monisys-migrate`
**Description:**
- **`postgres` role:** PGDG apt, PostgreSQL 16, `postgresql-16-cron`, `pgmq` (PGDG package or PGXN build), `pgcrypto`/`uuid-ossp`.
  - `listen_addresses=localhost`, `scram-sha-256`
  - tuned for the VM size
- **Roles and schemas:** vendored Supabase role and schema init SQL (`anon`, `authenticated`, `service_role`, `authenticator`, `supabase_admin`, `supabase_auth_admin`, `supabase_storage_admin`, schemas `auth`, `storage`, `extensions`, JWT settings), taken from the `supabase/postgres` tag matching today's image plus `deploy/db/init/99-*.sql`.
- **Drop `pg_net`:** rewrite the one cron job that used it to call SQL directly (new forward migration).
- **`migrate` role:** installs `deploy/bootstrap/bootstrap.sh` + `seed.sql` + `supabase/migrations/` as the `monisys-migrate.service` oneshot.

**Acceptance criteria:**
- [ ] On an empty dev VM, `monisys-migrate` applies all migrations with 0 errors; `select extname from pg_extension` includes `pg_cron` and `pgmq`, and not `pg_net`
- [ ] The existing Vitest/SQL RLS tests pass against the native DB (cross-company read denied)
- [ ] Postgres is not reachable from outside the VM

**Verification:**
- [ ] `PLAY --tags postgres,migrate`; `MIG`; `WEB` pointed at the dev VM

**Dependencies:** N1
**Files likely touched:** `deploy/ansible/roles/{postgres,migrate}/**`, `deploy/native/db/init/*.sql`, `supabase/migrations/*_drop_pg_net.sql`, `deploy/bootstrap/bootstrap.sh` (paths, env)
**Estimated scope:** M

### Task N3: Native GoTrue and PostgREST
**Description:**
- **`auth` role:** GoTrue v2.177.0 release binary, `monisys-auth.service` on `127.0.0.1:9999`, env from `/etc/monisys/auth.env` (JWT secret, SITE_URL, SMTP, MFA flags).
- **`rest` role:** PostgREST v12.2.12 static binary, `monisys-rest.service` on `127.0.0.1:3001`.
- **Checksums:** both are pinned by SHA-256 in role defaults.

**Acceptance criteria:**
- [ ] GoTrue runs its own migrations on first start into the `auth` schema; `/health` returns 200; the seeded admin can obtain a token
- [ ] A PostgREST query with that token respects RLS (admin sees own company only)
- [ ] Wrong binary checksum makes the play fail

**Verification:**
- [ ] `PLAY --tags auth,rest`; smoke `deploy/scripts/smoke/auth-rest.sh`

**Dependencies:** N2
**Files likely touched:** `deploy/ansible/roles/{auth,rest}/**`, `deploy/scripts/smoke/auth-rest.sh`
**Estimated scope:** S

### Task N4: Native Storage API
**Description:**
- **`storage` role:** Node 20 LTS (NodeSource); Supabase Storage API **v1.25.7** built in CI from the pinned tag into a tarball (`npm ci --omit=dev`, compiled output).
- **Service:** `monisys-storage.service` on `127.0.0.1:5000`, file backend at `/srv/monisys/storage`, and `PGRST_JWT_SECRET`, `DATABASE_URL` from env.
- **Buckets:** `screenshots` (private) and `company-logos` are created by the seed as today.

**Acceptance criteria:**
- [ ] Storage migrations run into the `storage` schema; `/status` returns 200
- [ ] Upload and download through the API with RLS: company A cannot read company B's objects; a signed URL works and expires
- [ ] The service cannot write outside `/srv/monisys/storage` (systemd `ReadWritePaths`)

**Verification:**
- [ ] `PLAY --tags storage`; smoke `deploy/scripts/smoke/storage.sh`

**Dependencies:** N2, N3 (JWT)
**Files likely touched:** `deploy/ansible/roles/storage/**`, `deploy/native/storage/build.sh`, `deploy/scripts/smoke/storage.sh`
**Estimated scope:** M

### Task N5: Native Deno functions router
**Description:**
- **Refactor:** each function's `index.ts` exports `handler(req: Request): Promise<Response>`, keeping its `Deno.serve` only behind `import.meta.main` for local runs.
- **Router:** `supabase/functions/main.ts` maps `/functions/v1/<name>` → handler (unknown name → 404; CORS is handled once).
- **`functions` role:** Deno 2 binary, the code plus a **vendored `DENO_DIR`** built in CI from `deno.lock`. `monisys-functions.service` runs `deno serve --cached-only --allow-net=127.0.0.1 --allow-env --allow-read=<paths>` on `127.0.0.1:9000`. The signing key is passed via `LoadCredential=`.

**Acceptance criteria:**
- [ ] `agent-ingest` and `admin-create-user` behave identically to the container version (existing smoke and Vitest tests pass)
- [ ] The service starts with outbound internet blocked (proves the vendoring)
- [ ] Deno permissions deny reading outside the allowed paths (test with a deliberate read)

**Verification:**
- [ ] `FN` with `deploy/scripts/smoke/functions.sh`; `WEB`

**Dependencies:** N3, N4
**Files likely touched:** `supabase/functions/main.ts`, `supabase/functions/*/index.ts`, `supabase/functions/deno.json`, `deno.lock`, `deploy/ansible/roles/functions/**`
**Estimated scope:** M

### Task 4: nginx edge with TLS, routing and console hosting; agents refuse plain HTTP
**Description:**
- **`nginx` role:** port `deploy/gateway/default.conf.template` routing to native upstreams; serve `/srv/monisys/web` (SPA fallback); body limits; security headers (HSTS, CSP for the console); HTTP→HTTPS redirect.
- **Three certificate modes:**
  - (a) **internal CA:** offline `step` CLI root kept off the VM; Ansible issues and renews the server certificate; `deploy/scripts/export-ca.sh` provides the root for agents
  - (b) **certbot** for a public DNS name
  - (c) a customer-supplied certificate
- **Console deploy:** CI builds `dist/`; Ansible copies it.
- **Agent:** the setup window and `--check` refuse `http://` unless `ALLOW_INSECURE_HTTP=1` is set, and accept a pinned CA file.

**Acceptance criteria:**
- [ ] `https://<vm>/` serves the console; `/auth/v1/health`, `/rest/v1/`, `/storage/v1/status` and `/functions/v1/agent-ingest` (401 without key) route correctly; port 80 only redirects
- [ ] SSL Labs-style check (`testssl.sh`) shows TLS 1.2+ only and no weak ciphers
- [ ] The agent refuses `http://` by default (tests) and connects with the pinned CA

**Verification:**
- [ ] `PLAY --tags nginx,web`; `testssl.sh https://<dev-vm>`; `AGENT`; `E2E` smoke against the dev VM

**Dependencies:** N3, N4, N5
**Files likely touched:** `deploy/ansible/roles/{nginx,web}/**`, `deploy/scripts/export-ca.sh`, `agent: config.py, connection.py, setup_window.py`, `DEPLOYMENT.md`
**Estimated scope:** M

### Task N6: Replace Realtime subscriptions with polling
**Description:** Remove the `supabase.channel(...)` usage in `useDeviceStatus.ts`, `AppMonitoringPage.tsx`, `UsbActivityPage.tsx` and `StorageActivityPage.tsx` (14 uses). Use React Query `refetchInterval` (10–15 s, paused when the tab is hidden). The Supabase client is configured without Realtime.

**Acceptance criteria:**
- [ ] `grep -rn "\.channel(" src` returns nothing
- [ ] A new event appears in these views within 15 s without reload; no websocket connection is attempted (browser network tab)
- [ ] Polling stops while the tab is hidden

**Verification:**
- [ ] `WEB`; `E2E` (spec: post an event via smoke script → visible within 15 s)

**Dependencies:** None (console-only; can start immediately)
**Files likely touched:** `src/hooks/useDeviceStatus.ts`, `src/pages/AppMonitoringPage.tsx`, `src/pages/UsbActivityPage.tsx`, `src/pages/StorageActivityPage.tsx`, `src/integrations/supabase/client.ts`
**Estimated scope:** S

### Task N7: Cutover from Docker by dump and restore, then decommission Docker
**Description:** Script `deploy/scripts/cutover.sh`:
1. pre-flight (versions identical, native stack healthy, fresh T28 backup of **both** sides)
2. maintenance mode (functions return 503 with `Retry-After` for agents)
3. `pg_dump -Fc` of `public, auth, storage, supabase_migrations` from the container
4. restore into native Postgres
5. `rsync -aHAX` the storage volume
6. `monisys-migrate`
7. verification (per-table row counts, table-read sweep, admin login, one screenshot opens via signed URL)
8. switch DNS or the agents' server URL
9. exit maintenance

The Docker stack stays stopped for 2 weeks, then Docker is removed (after user confirmation).

**Acceptance criteria:**
- [ ] A rehearsal on the dev VM from a copy of production data passes the verification with matching row counts
- [ ] Production cutover with a downtime under 30 minutes; agents reconnect and data flows
- [ ] Rollback procedure (restart Docker stack, point DNS back) documented and rehearsed once

**Verification:**
- [ ] Rehearsal log committed to `docs/cutover-<date>.md`; post-cutover `E2E` against production

**Dependencies:** N2–N6, T4, T28
**Files likely touched:** `deploy/scripts/cutover.sh`, `deploy/scripts/verify-data.sql`, `docs/cutover-*.md`, `DEPLOYMENT.md`
**Estimated scope:** M

### Checkpoint A
- [ ] The full console works on the native VM over HTTPS with **no containers running** (`docker` not installed)
- [ ] Data matches the Docker stack; backups are running
- [ ] No exposed secrets remain; the hosted-project decision is executed
- [ ] Review with a human before Phase B

---

## Phase B — Admin security

### Task 5: Enforced TOTP MFA for privileged roles
**Description:** Enable GoTrue MFA (TOTP). Console flow: enrol (QR code plus verify) and challenge at login. `AdminRoute`, and the new analyst and auditor routes, require session assurance level `aal2`. Database policies for sensitive tables also require `auth.jwt()->>'aal' = 'aal2'`.

**Acceptance criteria:**
- [ ] A user with role admin/analyst/auditor and no verified factor is sent to MFA enrolment and cannot load `/admin/*`
- [ ] At `aal1`, RLS denies `select` on `screenshots`, `audit_events` and `incidents` (a direct REST call returns an empty result or 401)
- [ ] There is a recovery path for an admin who loses their device (platform admin resets the factor, and the reset is audit-logged)

**Verification:**
- [ ] `WEB` passes; Vitest covers the route-guard logic
- [ ] `E2E`: an MFA-required redirect spec
- [ ] Manual: sign in, enrol with an authenticator app, sign out, then sign back in with a code

**Dependencies:** T4 (MFA over plain HTTP is pointless)
**Files likely touched:** `src/App.tsx`, `src/pages/MfaEnrollPage.tsx`, `src/pages/MfaChallengePage.tsx`, `src/hooks/useAuth.tsx`, `supabase/migrations/*_mfa_aal_policies.sql`, `deploy/ansible/roles/auth/templates/auth.env.j2` (MFA flags)
**Estimated scope:** M

### Task 6: Append-only audit log plus logged evidence access
**Description:** Add an `audit_events` table:
- columns: `id`, `ts`, `actor`, `company_id`, `action`, `target_type`, `target_id`, `details` (jsonb), `prev_hash`, `hash`
- no UPDATE/DELETE grants to anyone except the owner
- inserts only through a `SECURITY DEFINER log_audit()` function

Add triggers on role changes, agent-key create/revoke, and (later) policy changes. Add an `evidence-url` Edge Function that checks permission, writes an audit row, and returns a 60-second signed URL. The console's screenshot viewer uses it instead of reading storage directly.

**Acceptance criteria:**
- [ ] Viewing any screenshot creates exactly one `audit_events` row with actor, device and object path
- [ ] `update`/`delete` on `audit_events` fails for `authenticated` and `service_role`; the hash chain verifies with `select verify_audit_chain()`
- [ ] The console has an Audit Log page (filters for actor, action and date), visible to admin and auditor only

**Verification:**
- [ ] `MIG` and `FN` pass; smoke script `deploy/scripts/smoke/evidence-url.sh` covers allowed, denied (other company) and expired URL
- [ ] `WEB` passes (Vitest for hash-chain helper and permission checks)

**Dependencies:** T5
**Files likely touched:** `supabase/migrations/*_audit_events.sql`, `supabase/functions/evidence-url/index.ts`, `supabase/functions/_shared/audit.ts`, `src/pages/admin/AdminAuditLog.tsx`, `src/components/screenshots/*`
**Estimated scope:** M

### Task 7: RBAC split: `analyst` and `auditor`
**Description:**
- Extend `app_role` with `analyst` (incidents and evidence, no configuration) and `auditor` (read-only, including the audit log, no evidence).
- Separate the permission to view employee content (screenshots, clipboard and file samples) from the permission to configure.
- Update RLS and the console navigation.

**Acceptance criteria:**
- [ ] A role-to-permission matrix is documented in `docs/rbac.md` and enforced in RLS
- [ ] Auditor cannot open screenshots (RLS plus UI); analyst cannot edit policies, keys or users
- [ ] Existing admin/manager/viewer behaviour is unchanged (regression tests)

**Verification:**
- [ ] `MIG`; `WEB` with Vitest RLS tests per role (using JWTs for each role against the local stack)

**Dependencies:** T6
**Files likely touched:** `supabase/migrations/*_rbac_split.sql`, `src/App.tsx`, `src/components/layout/AppLayout.tsx`, `docs/rbac.md`
**Estimated scope:** M

### Checkpoint B
- [ ] An admin without MFA cannot reach `/admin`
- [ ] Every evidence view is audited
- [ ] `WEB` and `E2E` are green
- [ ] Human review, plus agreement on the contracts for Phase C/D (`docs/contracts/`)

---

## Phase C — DLP core vertical slice (server)

### Task 8a: Enrollment tokens, device credentials and `agent-enroll`
**Description:**
- **New tables:**
  - `enrollment_tokens`: hash, company, device group, expiry, max uses, auto-approve rules
  - `device_credentials`: `device_id`, secret hash, status `pending|active|revoked`, created/last seen
- **`agent-enroll` function:** validates the token and records hardware facts. It returns a per-device secret once, after approval.
- **Pending devices** poll `agent-enroll/status` and receive their secret when an admin approves.
- **Contract** written first in `docs/contracts/enrollment.md`.

**Acceptance criteria:**
- [ ] Expired, exhausted or unknown tokens return 401 and leave no device row; tokens are stored only as hashes
- [ ] With auto-approve, the device is `active` on first call; without it, it is `pending` and no secret is issued until approval
- [ ] Re-enrolling the same hardware ID within the same company does not duplicate devices; across companies it returns 409

**Verification:**
- [ ] `MIG`; `FN` with `deploy/scripts/smoke/enroll.sh` (token create → enroll → approve → status returns secret → second fetch returns no secret)
- [ ] `WEB` (Vitest for token and secret hashing and the state machine in `_shared/enrollment.ts`)

**Dependencies:** T6 (approvals and revocations are audited)
**Files likely touched:** `supabase/migrations/*_enrollment.sql`, `supabase/functions/agent-enroll/index.ts`, `supabase/functions/_shared/enrollment.ts`, `docs/contracts/enrollment.md`
**Estimated scope:** M

### Task 8b: Console for enrollment and device approval
**Description:** Admin UI to create tokens (shown once, with copy button and expiry), list and revoke tokens, see the pending-device queue, approve or reject, and revoke a device credential.

**Acceptance criteria:**
- [ ] The token value is displayed once and never retrievable again; the list shows prefix, uses and expiry only
- [ ] Approve/reject/revoke update state immediately; a revoked device's next ingest returns 401
- [ ] Every action writes an audit row

**Verification:**
- [ ] `WEB`; `E2E` spec "create token → enroll via script → approve in UI"

**Dependencies:** T8a
**Files likely touched:** `src/pages/admin/AdminEnrollment.tsx`, `src/components/admin/EnrollmentTokensCard.tsx`, `src/components/admin/PendingDevicesCard.tsx`, `src/App.tsx`
**Estimated scope:** M

### Task 9: Idempotent ingest plus device-credential auth
**Description:** `agent-ingest` accepts `Authorization: Device <id>:<secret>`. Company keys remain behind a per-company `allow_legacy_keys` flag that defaults off for new companies. Every event carries an agent-generated UUID `event_id`; add a unique index on `(device_id, event_id)` and insert with `on conflict do nothing`. The response lists accepted and duplicate IDs plus `policy_version`.

**Acceptance criteria:**
- [ ] Posting the same batch twice stores events once; the second response marks them duplicates
- [ ] A device secret from company A cannot post as a device of company B (403); revoked returns 401; legacy key with the flag off returns 401
- [ ] The response includes the current `policy_version` for the device's group

**Verification:**
- [ ] `MIG`; `FN` with `deploy/scripts/smoke/ingest-idempotent.sh`; `WEB` (Vitest for header parsing and validation in `_shared/validation.ts`)

**Dependencies:** T8a
**Files likely touched:** `supabase/functions/agent-ingest/index.ts`, `supabase/functions/_shared/validation.ts`, `supabase/functions/_shared/device-auth.ts`, `supabase/migrations/*_event_id.sql`, `docs/contracts/ingest.md`
**Estimated scope:** M

### Task 10: Binary upload for screenshots and file samples
**Description:** Add an `agent-upload` endpoint that accepts `multipart/form-data` (metadata JSON plus binary parts), streams to storage under `<company>/<device>/<yyyy-mm>/<event_id>.<ext>`, enforces size and type limits (magic bytes), and is idempotent by `event_id`. Base64-in-JSON stays accepted during the transition.

**Acceptance criteria:**
- [ ] A 3 MB JPEG uploads with roughly 25 % less payload than the base64 path, and memory use in the function does not scale with batch size
- [ ] Non-image or oversize parts are rejected individually without failing the batch
- [ ] Re-upload of the same `event_id` returns success with no duplicate object

**Verification:**
- [ ] `FN` with `deploy/scripts/smoke/upload.sh`; `WEB` (Vitest for magic-byte and limit checks)

**Dependencies:** T9
**Files likely touched:** `supabase/functions/agent-upload/index.ts`, `supabase/functions/_shared/validation.ts`, `deploy/ansible/roles/nginx/templates/monisys.conf.j2` (body size), `docs/contracts/ingest.md`
**Estimated scope:** M

### Task 11: Policy model plus minimal console editor
**Description:**
- **Tables:**
  - `data_classes`: built-in and custom regex/keyword lists, with validator type
  - `policies`: company, name, version, status draft/active, target device groups
  - `policy_rules`: order; conditions as JSONB (channel, data_class_ids, file_types, size, destination such as USB serial or domain, user/group, schedule); action `allow|log|alert|warn|block|quarantine`; severity
- **Golden test vectors** in `docs/contracts/policy-vectors.json` (input event + rules → expected decision).
- **Console:** list/create/edit/activate (form-based, no rule DSL).

**Acceptance criteria:**
- [ ] First-match evaluation semantics are specified in `docs/contracts/policy.md`, with at least 25 golden vectors covering every action and condition type
- [ ] Activating a policy bumps the version and writes an audit row; drafts never reach agents
- [ ] RLS: companies see only their own policies; analyst and auditor are read-only

**Verification:**
- [ ] `MIG`; `WEB` (Vitest runs a TS reference evaluator against the golden vectors); `E2E` creates and activates a USB-block rule

**Dependencies:** T7
**Files likely touched:** `supabase/migrations/*_policies.sql`, `supabase/functions/_shared/policy-eval.ts`, `src/pages/admin/AdminPolicies.tsx`, `docs/contracts/policy.md`, `docs/contracts/policy-vectors.json`
**Estimated scope:** L. **Split if needed:** schema + vectors, then the console editor.

### Task 12: Signed policy bundle endpoint
**Description:** `policy-bundle` function. It compiles the active rules plus referenced data classes for the device's group into a canonical JSON bundle `{version, issued_at, expires_at, rules, data_classes}`, signs it with Ed25519, and serves it with `ETag`, returning 304 when unchanged. The `functions` Ansible role generates the key pair once. The private key goes to `/etc/monisys/credentials/policy-signing.key` (0600 root) and reaches the process only via systemd `LoadCredential=`. The public key is printed for the agent build.

**Acceptance criteria:**
- [ ] Bundles verify with the published public key; any byte change fails verification (test)
- [ ] `If-None-Match` with the current version returns 304; a policy activation produces a new version within 1 request
- [ ] The private key exists only in the credential file and the functions process memory (not in env, the DB, logs or responses)

**Verification:**
- [ ] `FN` with `deploy/scripts/smoke/policy-bundle.sh` (fetch, verify with `openssl pkeyutl -verify`, 304 path); `WEB` (Vitest for canonical JSON and signature round-trip)

**Dependencies:** T11, T9 (device auth)
**Files likely touched:** `supabase/functions/policy-bundle/index.ts`, `supabase/functions/_shared/bundle.ts`, `deploy/ansible/roles/functions/tasks/signing-key.yml`, `docs/contracts/policy.md`
**Estimated scope:** M

### Task 13: `pgmq` inspection queue fed by ingest
**Description:** Create the `pgmq` queue `inspect` plus a dead-letter queue `inspect_dlq`. In the same transaction as the event insert, ingest enqueues `{event_id, company_id, device_id, channel, object_path?}` for content-bearing events (file write to removable/watched path, file sample, clipboard class report, print job, upload).

**Acceptance criteria:**
- [ ] Enqueue is atomic with the insert: a forced failure after insert rolls back both (test via SQL function)
- [ ] Non-content events (heartbeat, idle) are not enqueued
- [ ] Queue depth and age are queryable via the `inspect_queue_stats` view (used by T29)

**Verification:**
- [ ] `MIG`; `FN` with `deploy/scripts/smoke/enqueue.sh` (post event → `select * from pgmq.read('inspect',30,1)` shows it)

**Dependencies:** T9
**Files likely touched:** `supabase/migrations/*_pgmq_inspect.sql`, `supabase/functions/agent-ingest/index.ts`, `supabase/functions/_shared/enqueue.ts`
**Estimated scope:** S

### Task 14a: Inspector service with regex classifiers and policy evaluation
**Description:**
- **New service** `services/inspector/` (Python 3.12 virtualenv, systemd `monisys-inspector`, `MemoryMax=3G`) with a DB role that has least privilege.
- **Loop:** `pgmq.read` with a visibility timeout → fetch the object if any → true type (`python-magic`) → regex classifiers with validators (Luhn cards, IBAN mod-97, Egyptian national ID 14-digit with century/date/governorate check, email lists, AWS/GitHub/Google keys, custom keyword lists from `data_classes`) → evaluate the company's active rules (Python evaluator, same golden vectors) → write `classifications` → archive the message.
- **Failures:** after 5 attempts, move to the DLQ.

**Acceptance criteria:**
- [ ] All `policy-vectors.json` cases pass in the Python evaluator, and a test asserts it matches the TS evaluator
- [ ] Classifier unit tests: at least 5 true and 5 false positives per built-in class (e.g. a 16-digit non-Luhn number is not a card)
- [ ] A crash mid-job does not lose the job (visibility timeout redelivers); poison messages land in the DLQ

**Verification:**
- [ ] `INSP`; `PLAY --tags inspector`; smoke `deploy/scripts/smoke/inspect.sh`

**Dependencies:** T13, T11
**Files likely touched:** `services/inspector/pyproject.toml`, `services/inspector/inspector/{main.py,classifiers.py,evaluate.py}`, `services/inspector/tests/*`, `deploy/ansible/roles/inspector/**`, `supabase/migrations/*_classifications.sql`
**Estimated scope:** L. **Split if needed:** worker loop + evaluator, then the classifier pack.

### Task 14b: Inspector with Tika extraction and Presidio NER
**Description:** Add `monisys-tika.service` (Tika server jar on OpenJDK 21 headless, `127.0.0.1:9998`, `-Xmx1g`). The inspector extracts text from Office, PDF and archives (depth and size limits) before classifying. Presidio is applied to document types configured for NER (names and addresses in customer lists). Concurrency and memory are capped.

**Acceptance criteria:**
- [ ] A DOCX/PDF/XLSX containing test card numbers is classified the same as plain text
- [ ] Zip bombs and over-size files are rejected with a recorded reason, not a crash; Tika listens on 127.0.0.1 only
- [ ] Inspector RSS stays under 2.5 GB during a 100-document burst

**Verification:**
- [ ] `INSP` with fixture documents; manual: `systemctl status monisys-inspector` (memory) during `deploy/scripts/smoke/inspect-docs.sh`

**Dependencies:** T14a
**Files likely touched:** `deploy/ansible/roles/tika/**`, `services/inspector/inspector/{extract.py,ner.py}`, `services/inspector/tests/fixtures/*`
**Estimated scope:** M

### Task 15: Incidents with workflow, console and live feed
**Description:**
- **Schema:** `incidents` (company, device, user, rule, severity, status `open|triaged|resolved|false_positive`, assignee, evidence refs, justification text), created by the inspector or by agent block events, deduplicated by rule + device + 10-minute window.
- **Console:** incident queue (filters, 10 s polling) and incident detail (timeline of related events, evidence via `evidence-url`, status changes with comments, all audited).
- **KPI SQL views** for reports.

**Acceptance criteria:**
- [ ] The inspector match from T14a produces exactly one incident for repeated identical events within 10 minutes
- [ ] Status changes are audited and visible on the incident timeline; analyst can change status, auditor cannot
- [ ] A new incident appears in an open console queue within 15 s without reload (polling)

**Verification:**
- [ ] `MIG`; `WEB`; `E2E` spec "inject event via smoke script → incident visible → resolve"

**Dependencies:** T14a, T6, T7
**Files likely touched:** `supabase/migrations/*_incidents.sql`, `src/pages/IncidentsPage.tsx`, `src/pages/IncidentDetailPage.tsx`, `src/hooks/useIncidents.ts`, `services/inspector/inspector/incidents.py`
**Estimated scope:** L. **Split if needed:** schema + inspector writes, then the console.

### Task 16: Alert dispatch (SMTP and webhook)
**Description:**
- **Per-company notification channels:** SMTP recipients, webhook URL with HMAC signature, minimum severity.
- **Dispatcher** inside the inspector:
  - sends on new incident ≥ threshold
  - deduplicates and throttles (max N per channel per 10 minutes, digest for the rest)
  - retries with backoff
  - logs delivery status
- **Secrets:** the SMTP password lives in `/etc/monisys/inspector.env` (0640); webhook signing secrets live in a table readable only by the inspector role.

**Acceptance criteria:**
- [ ] A high-severity test incident sends one email (MailHog in dev) and one signed webhook within 30 s
- [ ] 50 incidents in 1 minute produce at most the configured burst plus one digest
- [ ] Webhook URLs are restricted to http(s) and blocked from private ranges unless the admin allow-lists them (SSRF guard)

**Verification:**
- [ ] `INSP` (throttle and SSRF tests); manual with MailHog (dev VM only) plus a local webhook receiver

**Dependencies:** T15
**Files likely touched:** `services/inspector/inspector/alerts.py`, `supabase/migrations/*_notification_channels.sql`, `src/pages/admin/AdminNotifications.tsx`, `deploy/ansible/roles/devtools/**` (MailHog, dev inventory only)
**Estimated scope:** M

### Checkpoint C
- [ ] `deploy/scripts/smoke/e2e-dlp.sh`:
  1. enroll a fake device
  2. ingest a file event carrying a test-card DOCX
  3. an incident appears within 60 s
  4. an alert is received
  5. a policy bundle with a USB-block rule verifies
- [ ] `WEB`, `E2E` and inspector tests are green; human review

---

## Phase D — Agent MVP (one codebase, three OSes)

### Task 17: Consolidate into one agent in `agent/`
**Description:**
- **Move** the `monisys_agent` package and its tests from `~/Music/monisys-agent` into `agent/`, together with the Windows build files (spec, `build.ps1`, `make_icon.py`).
- **Retire** `src/docs/windows-agent.py`, `src/docs/macos-agent.py` and `agent/launcher.py`.
- **Docs page:** link to installers instead of serving the scripts.
- **Bump** to v5.0.0.

**Acceptance criteria:**
- [ ] One agent source tree; `grep -r "monisys_platform_agent\|windows-agent.py" src agent` finds nothing outside the changelog
- [ ] Existing 17 agent tests pass from `agent/`
- [ ] The Windows exe builds from `agent/` with `windows/build.ps1`

**Verification:**
- [ ] `AGENT`; `WEB` (Docs page still builds)

**Dependencies:** Checkpoint B (contracts agreed)
**Files likely touched:** `agent/**`, `src/pages/DocsPage.tsx`, `src/docs/*` (removed), `README.md`
**Estimated scope:** M (mostly moves)

### Task 18: Persistent SQLite spool with idempotent event IDs
**Description:**
- Replace the in-memory `self.events` list with a SQLite (WAL) spool in the machine data dir.
- Every event gets a UUID `event_id` at creation.
- Uploader sends batches, deletes only IDs acknowledged as accepted or duplicate, and backs off with jitter.
- Caps of 500 MB / 14 days, with priority drop order (heartbeat → screenshot → file → never incidents/blocks).
- Blob parts encrypted with a keystore-held key (T19 provides the key API; use a file-backed stub until then).

**Acceptance criteria:**
- [ ] Kill -9 during upload, then restart: no event lost or duplicated server-side
- [ ] 7 days offline at a simulated event rate stays under the cap and keeps all block/incident events
- [ ] Spool files are not readable by non-admin users

**Verification:**
- [ ] `AGENT` (tests against the local HTTP stub from `tests/test_core.py`, including crash and offline cases)

**Dependencies:** T17, T9 (server deduplication)
**Files likely touched:** `agent/monisys_agent/spool.py`, `agent/monisys_agent/agent.py`, `agent/tests/test_spool.py`
**Estimated scope:** M

### Task 19: Enrollment client and OS-keystore credential storage
**Description:** Setup window and CLI take an enrollment token (no agent key field). They call `agent-enroll`, show pending or approved status, and store the device secret:
- Windows: DPAPI machine scope
- macOS: System keychain via `security` CLI or pyobjc
- Linux: `/var/lib/monisys/credential`, mode 0600 root

Silent install parameters (`SERVER_URL`, `ENROLL_TOKEN`, `CA_FILE`) are consumed on first service start, then the token is wiped from disk.

**Acceptance criteria:**
- [ ] `config.json` contains no secret after enrollment; the credential works after reboot
- [ ] Pending state survives restarts and completes automatically when the admin approves
- [ ] A revoked credential results in a clear "device revoked — re-enroll" status and stops uploads (spool keeps data)

**Verification:**
- [ ] `AGENT` (keystore adapters mocked per OS plus a real Linux file adapter test); manual on Windows VM: install → approve → data flows

**Dependencies:** T8a, T17
**Files likely touched:** `agent/monisys_agent/{enroll.py,keystore.py,setup_window.py,runner.py,config.py}`, `agent/tests/test_enroll.py`
**Estimated scope:** M

### Task 20: Policy client with verification, cache, local evaluator and USB enforcement
**Description:**
- **Fetch** the bundle with ETag; verify Ed25519 with the embedded public key; keep last-known-good; apply.
- **Local evaluator:** Python, passes the shared golden vectors.
- **Local regex classifiers:** same pack as the inspector, shared module.
- **USB enforcement per OS:**
  - Windows: Removable Storage Access policy registry keys plus refresh
  - macOS: unmount/eject on mount for blocked
  - Linux: USBGuard rules
- **Blocked-copy handling:** quarantine plus incident event.

**Acceptance criteria:**
- [ ] A tampered or unsigned bundle is rejected and the previous one stays active (test)
- [ ] All `policy-vectors.json` cases pass in the agent
- [ ] With a "block USB storage" rule and the agent offline, inserting a USB stick on a Windows test VM results in no write access, and an incident is spooled and delivered after reconnect

**Verification:**
- [ ] `AGENT`; manual per OS per the acceptance criterion above

**Dependencies:** T12, T18, T19
**Files likely touched:** `agent/monisys_agent/{policy.py,evaluate.py,classifiers.py,enforce_usb.py}`, `agent/monisys_agent/platforms/*.py`, `agent/tests/test_policy.py`
**Estimated scope:** L. **Split if needed:** verify/cache/evaluate, then USB enforcement per OS.

### Task 21a: Service/helper split and IPC on Windows
**Description:**
- **Service:** the privileged part runs as a Windows Service (LocalSystem, `pywin32`).
- **Helper:** the per-user session helper is launched in each interactive session (`WTSQueryUserToken` + `CreateProcessAsUser`) for screenshots, active window, idle/lock and user toasts.
- **IPC:** named pipe restricted to SYSTEM plus the session user SID; messages are length-prefixed JSON.
- **Tamper:** a helper that dies is restarted; service stop produces a tamper event.

**Acceptance criteria:**
- [ ] Standard users cannot stop the service or read `%ProgramData%\MoniSys`
- [ ] Two simultaneous user sessions (RDP) each get their own helper; data is attributed to the correct user
- [ ] Killing the helper raises a tamper event and the helper is back within 10 s

**Verification:**
- [ ] `AGENT` (IPC framing tests); manual on Windows 10/11 VM with two RDP users

**Dependencies:** T18
**Files likely touched:** `agent/monisys_agent/{service_win.py,helper.py,ipc.py}`, `agent/windows/monisys-agent.spec`
**Estimated scope:** M

### Task 21b: Service/helper split on macOS
**Description:** A LaunchDaemon (root) runs the privileged part; a LaunchAgent runs the helper per user. IPC goes over a unix socket in `/var/run/monisys/` with peer-UID check. Screenshots need a one-time user Screen Recording approval (documented); the helper reports when the permission is missing.

**Acceptance criteria:**
- [ ] Config and spool are root-only (`0600`/`0700`); the old world-readable `config.json` path is migrated and removed
- [ ] The helper detects missing Screen Recording permission and reports `permission_missing` instead of black images
- [ ] `launchctl` unload by a non-admin fails; daemon restart produces a tamper event

**Verification:**
- [ ] `AGENT`; manual on macOS 14 test Mac

**Dependencies:** T18
**Files likely touched:** `agent/monisys_agent/{service_mac.py,helper.py,ipc.py}`, `agent/macos/*.plist`
**Estimated scope:** M

### Task 22: Linux platform module plus systemd service and helper
**Description:** Implement `platforms/linux.py`:
- inotify file events (watchdog)
- `pyudev` removable media
- `/proc` processes
- X11 active window and idle (`python-xlib`, `XScreenSaver`)
- screen lock via logind D-Bus
- installed packages (dpkg/rpm)

The service is a systemd system unit; the helper is a systemd `--user` unit. On Wayland the agent reports reduced capabilities.

**Acceptance criteria:**
- [ ] On Ubuntu 24.04 (X11) the file, USB, active-app, idle and lock events arrive at the server
- [ ] On a Wayland session the agent runs without errors and reports `capabilities: {screenshots: false, clipboard: false}`
- [ ] USBGuard-based USB blocking from T20 works on Linux

**Verification:**
- [ ] `AGENT` (Linux tests run in CI on ubuntu-latest); manual on an Ubuntu VM

**Dependencies:** T18, T20
**Files likely touched:** `agent/monisys_agent/platforms/{linux.py,__init__.py}`, `agent/linux/monisys-agent.service`, `agent/linux/monisys-agent-helper.service`, `agent/tests/test_linux.py`
**Estimated scope:** M

### Task 23: Clipboard monitoring (detective, class and hash only)
**Description:** The helper watches the clipboard:
- Windows: `AddClipboardFormatListener`
- macOS: `changeCount` poll every 1 s
- Linux X11: XFixes selection events

Text is classified locally with the regex pack. Only `{data_classes, sha256, length, source_app}` is sent, never the content. Clipboard monitoring is controlled by policy (off by default).

**Acceptance criteria:**
- [ ] Copying a test card number from Notepad yields an event with `data_classes: ["pci_card"]` and no raw text anywhere in spool or payload (test asserts it)
- [ ] With clipboard monitoring off in policy, the listener is not registered
- [ ] CPU usage under 1 % at idle

**Verification:**
- [ ] `AGENT`; manual per OS

**Dependencies:** T20, T21a/T21b/T22 (per OS)
**Files likely touched:** `agent/monisys_agent/clipboard.py`, `agent/monisys_agent/platforms/*.py`, `agent/tests/test_clipboard.py`
**Estimated scope:** M

### Task 24: Print monitoring (detective)
**Description:** Capture print jobs (user, printer, document name, pages, time):
- Windows: PrintService Operational log event 307 (enable the log on install), or `Win32_PrintJob`
- macOS/Linux: CUPS `page_log` / `lpstat -W completed`

Send as `print` events. These are inspected only for document name and class (no spool-file capture in the MVP).

**Acceptance criteria:**
- [ ] Printing a test page on each OS produces one `print` event with printer and page count
- [ ] Duplicate events are suppressed on agent restart
- [ ] Policy can raise an alert on print of a document whose name matches a keyword class

**Verification:**
- [ ] `AGENT` (parser tests on fixture logs); manual print to PDF printer on each OS

**Dependencies:** T18
**Files likely touched:** `agent/monisys_agent/printing.py`, `agent/monisys_agent/platforms/*.py`, `agent/tests/test_printing.py`
**Estimated scope:** M

### Task 25a: Windows MSI (WiX v4) with silent enrollment
**Description:** WiX v4 MSI that:
- wraps the PyInstaller one-folder build
- installs the service (auto start, recovery: restart)
- accepts the properties `SERVER_URL`, `ENROLL_TOKEN`, `CA_FILE` and `UNINSTALL_CODE`
- supports silent install and upgrade (same UpgradeCode)
- requires the uninstall code for removal
- is Authenticode-signed when a certificate is available

**Acceptance criteria:**
- [ ] `msiexec /i monisys-agent.msi /qn SERVER_URL=… ENROLL_TOKEN=…` on a clean Windows 11 VM results in an enrolled (or pending) device with no UI
- [ ] Upgrade from the previous MSI keeps the credential and spool
- [ ] Uninstall without the correct code fails and logs a tamper event

**Verification:**
- [ ] CI artifact; manual on a clean Windows 10 and 11 VM

**Dependencies:** T19, T21a
**Files likely touched:** `agent/windows/msi/{Product.wxs,build-msi.ps1}`, `agent/windows/build.ps1`
**Estimated scope:** M

### Task 25b: macOS signed and notarized pkg plus PPPC profile
**Description:**
- **pkg:** `pkgbuild`/`productbuild` installing the app bundle, LaunchDaemon and LaunchAgent. A postinstall script reads `/tmp/monisys-enroll.plist` (or MDM-managed preferences) for server URL and token.
- **Signing:** `codesign` with hardened runtime, then `notarytool` and staple.
- **`.mobileconfig` profile:** PPPC for Full Disk Access and Accessibility, plus permission for standard users to approve Screen Recording.

**Acceptance criteria:**
- [ ] `spctl -a -vv -t install monisys-agent.pkg` reports accepted (Notarized Developer ID)
- [ ] MDM-style install (pkg plus profile) on macOS 14 enrolls with no admin prompts other than the one-time Screen Recording approval
- [ ] Uninstall script removes daemon, agent and data only with the uninstall code

**Verification:**
- [ ] CI artifact on a macOS runner; manual on a test Mac

**Dependencies:** T19, T21b
**Files likely touched:** `agent/macos/{build_pkg.sh,scripts/postinstall,monisys-pppc.mobileconfig,uninstall.sh}`
**Estimated scope:** M

### Task 25c: Linux deb and rpm (nfpm)
**Description:** One `nfpm.yaml` producing `.deb` and `.rpm`:
- binaries in `/opt/monisys`, units in `/lib/systemd/...`
- config in `/etc/monisys`, data in `/var/lib/monisys`
- dependency on `usbguard`
- postinstall enables the units and reads `/etc/monisys/enroll.env`
- GPG-signed packages
- an Ansible role for fleet install

**Acceptance criteria:**
- [ ] `apt install ./monisys-agent_*.deb` on Ubuntu 24.04 and `dnf install ./monisys-agent-*.rpm` on Rocky 9 both enroll via `enroll.env`
- [ ] `apt remove` stops the units but keeps `/var/lib/monisys`; `purge` removes them
- [ ] `ansible-playbook` installs on two VMs idempotently

**Verification:**
- [ ] CI artifact; manual on two VMs

**Dependencies:** T22, T19
**Files likely touched:** `agent/linux/{nfpm.yaml,postinstall.sh,preremove.sh}`, `agent/linux/ansible/roles/monisys_agent/*`
**Estimated scope:** M

### Task 26: CI to build, test, sign and publish
**Description:** A GitHub Actions workflow (or equivalent CI):
- runs `WEB`, `AGENT` on Linux/Windows/macOS, and `INSP`
- builds server artifacts (console `dist/`, Storage API tarball, vendored `DENO_DIR`, inspector wheel) with checksums for Ansible
- builds the MSI, pkg and deb/rpm
- signs them when secrets are present
- uploads release artifacts with SHA-256 checksums

The console Docs page reads the latest release manifest.

**Acceptance criteria:**
- [ ] A tag `agent-v5.x.y` produces all four installers plus `SHA256SUMS`
- [ ] Pull requests run all tests; a failing test blocks merge
- [ ] Signing secrets are used only on tag builds from the default branch

**Verification:**
- [ ] A green run on a test tag; artifacts install per T25a–c

**Dependencies:** T25a, T25b, T25c (the pipeline can be scaffolded earlier with T17)
**Files likely touched:** `.github/workflows/{ci.yml,release-agent.yml}`, `src/pages/DocsPage.tsx`
**Estimated scope:** M

### Checkpoint D
- [ ] On one Windows, one macOS and one Linux machine: silent install with a token → device pending → approve → data flows
- [ ] With the device offline, a USB copy of a test-card file is quarantined; after reconnect the incident appears and an alert fires
- [ ] Human review

---

## Phase E — Operations and data lifecycle

### Task 27: Monthly partitions and retention
**Description:**
- Convert `events`, `usb_events` and `screenshots` to monthly range partitions on `created_at`, as an online migration: new partitioned table, backfill in batches, swap.
- `pg_cron` job creates partitions 2 months ahead and drops partitions older than the company retention setting (`settings.retention_days`, defaults: events 180 d, screenshots 90 d, incidents 3 y). Because partitions are shared across companies, per-company retention shorter than the partition age uses a batched delete.
- A storage expiry job removes screenshot objects past retention.

**Acceptance criteria:**
- [ ] Row counts match before and after the conversion; console pages work unchanged
- [ ] A partition older than retention is dropped by the job (test with an artificial date); storage objects past retention are deleted and logged
- [ ] Partition queries use pruning (check `EXPLAIN`)

**Verification:**
- [ ] `MIG` on a copy restored from backup (T28) first; `WEB`; SQL test script `deploy/scripts/smoke/retention.sql`

**Dependencies:** T28 (have a backup before rewriting the largest tables)
**Files likely touched:** `supabase/migrations/*_partition_events.sql`, `supabase/migrations/*_retention_jobs.sql`, `src/pages/SettingsPage.tsx` (retention fields)
**Estimated scope:** L. **Split if needed:** events first, then USB events and screenshots, then storage expiry.

### Task 28: Encrypted off-box backups and restore test
**Description:** Add a `backup` Ansible role:
- **pgBackRest** (PGDG apt): continuous WAL archiving plus a nightly full/differential backup
- **restic** snapshots of `/srv/monisys/storage` and `/etc/monisys`
- both run as **systemd timers**
- target: S3-compatible or NAS (configurable), encryption keys kept outside the VM
- retention 7 daily / 4 weekly / 6 monthly

`deploy/scripts/restore-test.sh` restores the latest backup onto a scratch VM (built by the same playbook) and runs integrity queries (the table read sweep used on 2026-11-14). It runs monthly via cron and alerts on failure.

**Acceptance criteria:**
- [ ] A full restore onto a scratch VM succeeds and the admin can sign in to it
- [ ] Point-in-time recovery to a given timestamp works (documented drill)
- [ ] Backup failure, or no successful backup in 26 h, raises an alert (T29)

**Verification:**
- [ ] Manual drill recorded in `DEPLOYMENT.md`; `restore-test.sh` exits 0

**Dependencies:** N2. **Must be done before N7 (cutover).** It is listed in Phase E but runs during Phase A.
**Files likely touched:** `deploy/ansible/roles/backup/**`, `deploy/scripts/{backup-now.sh,restore-test.sh}`, `DEPLOYMENT.md`
**Estimated scope:** M

### Task 29: Monitoring and alerting
**Description:** An `observability` Ansible role with Prometheus, Alertmanager (email route), node_exporter, postgres_exporter, systemd_exporter, Grafana (provisioned dashboards) and Loki plus promtail reading journald.

Alerts:
- disk > 80 % (and btrfs unallocated < 5 GiB if btrfs)
- Postgres down
- ingest 5xx rate
- inspector queue age > 5 min
- no backup in 26 h
- more than 20 % of agents silent for 1 h

**Acceptance criteria:**
- [ ] Dashboards show host, each systemd service, Postgres, ingest rate and queue depth
- [ ] Each alert rule fires in a test (simulated condition) and delivers an email
- [ ] Grafana sits behind nginx with authentication; no exporter is reachable from the network

**Verification:**
- [ ] `PLAY --tags observability`; `amtool` test alerts; manual dashboard check

**Dependencies:** T4, T13
**Files likely touched:** `deploy/ansible/roles/observability/**` (prometheus.yml, alerts.yml, Grafana dashboards, loki/promtail config)
**Estimated scope:** M

### Task 30: Load test with simulated agents
**Description:** A `locust` (or k6) script simulating N enrolled agents. It sends realistic batches (events, a screenshot every 5 minutes, occasional file samples) and also reconnect bursts. Results validate the sizing table in `plan.md`.

**Acceptance criteria:**
- [ ] At 200 agents: ingest p95 < 500 ms, zero 5xx, inspector queue age < 60 s
- [ ] A reconnect burst (50 agents flushing 1 day each) drains within 15 minutes without errors
- [ ] Results and VM metrics are recorded in `docs/load-test-<date>.md`; the sizing table is updated if needed

**Verification:**
- [ ] Run against the staging VM restored from backup

**Dependencies:** T9, T10, T14b, T29
**Files likely touched:** `deploy/loadtest/{locustfile.py,README.md}`, `docs/load-test-*.md`
**Estimated scope:** S

### Task 31: Privacy controls in the product
**Description:**
- **Per-company and per-group settings** carried in the policy bundle:
  - screenshots off / timer / event-triggered
  - browsing history on/off
  - clipboard on/off
  - working-hours schedule
  - URL/app exclusion list for personal categories
  - optional visible tray indicator plus a "what is collected" page
- **Console:** settings page and a printable "monitoring notice" generated from the current settings.

**Acceptance criteria:**
- [ ] Each toggle demonstrably stops collection at the agent (tests assert nothing is spooled)
- [ ] Outside working hours only security events (USB block, incidents) are collected
- [ ] The generated notice lists exactly the enabled data types and retention periods

**Verification:**
- [ ] `AGENT`; `WEB`; manual check of the notice

**Dependencies:** T20, T27
**Files likely touched:** `supabase/migrations/*_privacy_settings.sql`, `src/pages/admin/AdminPrivacy.tsx`, `agent/monisys_agent/{policy.py,agent.py}`
**Estimated scope:** M

### Checkpoint E (MVP complete)
- [ ] Restore drill passed in the last 30 days
- [ ] Retention verified
- [ ] Alerts tested
- [ ] Load test at 200 agents passed
- [ ] DPIA, monitoring policy and counsel sign-off recorded (non-engineering)
- [ ] Ready for the pilot group

---

## Non-engineering track (start in Phase A; owner: management, HR, counsel)
- [ ] L1 Confirm jurisdictions (Q4); DPIA or equivalent assessment; lawful basis documented
- [ ] L2 Employee monitoring policy signed by staff; works council consultation where required
- [ ] L3 Retention schedule approved (it feeds the T27 defaults)
- [ ] L4 Buy code-signing certificates: Windows OV/EV and the Apple Developer Program (blocks T25a/b signing)
- [ ] L5 Decide on MDM (Intune / Jamf) for silent macOS deployment (Q3)
