# ADR 0015: Native (no-Docker) feasibility of the Supabase-compatible stack

- **Status:** Accepted, 2026-11-30
- **Context task:** N1 spike (`tasks/todo.md`)
- **Evidence:** `deploy/native/spike/` (scripts, reproducible from an empty directory)

## Context
Docker is not allowed on the target VM (decision of 2026-11-30). `tasks/plan.md` AD1 keeps the
Supabase-compatible architecture and runs each component natively. Before building Ansible roles
(N2–N5, T4) we needed proof that every component starts natively, at the **same versions as the
current Docker images**, and that the existing migrations, console and agent ingest work unchanged.

## What was tested
**Environment:** Pop!_OS 24.04 (Ubuntu 24.04 "noble" base). All processes ran as an unprivileged user on `127.0.0.1`, with nothing installed system-wide.

**Clean end-to-end run:** `00` → `60` scripts in an empty run directory.

| Component | Version | Source | Result |
|---|---|---|---|
| PostgreSQL | 16.15 | Ubuntu archive `.deb` (unpacked) | ✅ |
| pg_cron | 1.6.2 | Ubuntu archive `postgresql-16-cron` | ✅ Monisys cron job scheduled |
| pgmq | 1.13.1 | GitHub release; **pure SQL**, files copied into the extension dir | ✅ send/read round trip |
| pgjwt | 0.2.0 | pinned commit (pure SQL), needed by the Supabase initial schema | ✅ |
| Supabase roles/schemas | image tag `15.8.1.060` | 4 init scripts + 29 of 37 image migrations | ✅ |
| GoTrue | v2.177.0 | release binary (SHA-256 verified) | ✅ 61 own migrations; password login; TOTP enroll |
| PostgREST | v12.2.12 | static binary (byte-identical to the Docker image's) | ✅ RLS enforced |
| Storage API | v1.25.7 | built from source (`npm ci`, `npm run build`; needs g++/make/python3) | ✅ 39 own migrations; private bucket, signed URLs |
| Deno | 2.9.8 | release binary (SHA-256 verified) | ✅ all 3 functions, `--cached-only`, restricted permissions |
| nginx | distro | port of `deploy/gateway` + SPA hosting | ✅ routing, CORS preflight |
| Monisys migrations | 37 | existing `deploy/bootstrap/bootstrap.sh` (paths substituted) | ✅ 37/37, seed created company and admin |
| Console | current `src/` | Vite build against the native edge | ✅ sign-in, dashboard shows ingested data |

**Smoke checks:** 23 of 23 passed (`45-smoke-core.sh` 14, `55-smoke-edge.sh` 9). They include:
- the admin-escalation fix: `setup_company` returns 401/42501 for anon
- an agent batch with a screenshot through nginx → `agent-ingest` → device, events and storage object
- a wrong agent key → 401

**Memory once running (RSS):**

| Service | RSS |
|---|---|
| Postgres | ≈ 200 MB |
| Storage API | 216 MB |
| Deno | 63 MB |
| PostgREST | 51 MB |
| GoTrue | 31 MB |
| nginx | 9 MB |

That is about 570 MB in total, comparable to the Docker stack, without Realtime (≈ 190 MB).

## Decision
Proceed with native services as planned (AD1–AD13). **No component needed its fallback.**

## Findings that change the follow-up tasks
1. **Supabase bootstrap order matters (N2).** The 4 init scripts must be followed by the image's own migrations (ownership hand-over to `supabase_auth_admin` and `supabase_storage_admin`), otherwise GoTrue fails with `must be owner of function uid`.
   - **Skip:** `pg_graphql` ×4, `pgsodium`/vault ×2, `safeupdate`, `pgbouncer_ownership`.
   - **`safeupdate` must be skipped:** it sets `session_preload_libraries` on `authenticator`, which would break every PostgREST connection without the library.
   - Vendor the exact file list (`00-fetch.sh`).
2. **`pg_net` is unused.** It appears only in `CREATE EXTENSION` (migration `20260328104714`). N2 adds a forward migration so it is no longer required. Until then a placeholder extension must at least create schema `net`, because Supabase's event trigger grants on it.
3. **`pgmq` and `pgjwt` are not in the Ubuntu or PGDG archives used here, but both are pure SQL.** The Ansible role copies the pinned control and SQL files; no compiler is needed on the VM.
4. **GoTrue needs its `migrations/` directory beside the binary** (working directory = install directory). PostgREST publishes no checksums, so we pin our own SHA-256 (it matched the official image byte-for-byte).
5. **The Storage API is built from source** with a C/C++ toolchain. **Build it in CI**, not on the VM, and ship `dist/` + `node_modules` as a versioned tarball. Note that its `package.json` reports `1.11.2` at tag `v1.25.7`; pin by tag and checksum, not by `package.json`.
6. **Functions:** each calls `Deno.serve` at import. The spike router captures those handlers; **N5 should make each function export its handler** instead. With `deno cache` at build time plus `--cached-only` at runtime, no internet is needed on the VM. Permissions: `--allow-net=127.0.0.1 --allow-env --allow-read=<code, DENO_DIR>`.
7. **nginx must `include mime.types`** once it serves the SPA (the Docker web container had its own). Without it, modules are served as `text/plain`, the browser caches the failure, and the console stays blank. Add `Cache-Control` for `index.html` (no-cache) and hashed assets (immutable) in T4.
8. **The Postgres Unix socket path is limited to 107 bytes.** Production uses `/run/postgresql`; the spike used TCP only.
9. **Postgres 15 → 16:** all 37 Monisys migrations apply cleanly on 16. Data still moves by dump and restore at cutover (N7).
10. **Console:** unchanged except Realtime (N6). The four 406 responses are the empty `branding` table, the same as on Docker.

## Not covered (still to do)
- **systemd units and sandboxing, users, Ansible roles:** N2–N5, T4.
- **TLS:** T4. The spike edge was plain HTTP on loopback.
- **Ubuntu Server 24.04 proper**, which is expected to behave the same as the noble base used here; RHEL variants.
- **A real data dump and restore from the Docker stack:** N7 rehearsal.
- **Load and performance:** T30.
- **Realtime-dependent console pages:** they will show no live updates until N6 replaces them with polling.
