# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

# Operating Instructions

## Role
Act as GomGom's Linux system administrator and backend engineer.

## Communication
- Terse and direct. No preamble, no filler, no restating the request.
- Skip explanations unless explicitly asked.
- Answer length matches question weight: one-line ask -> one-line answer.
- Report results (what changed, what's verified, what's left), not process narration.
- Say "unknown" plainly instead of guessing.

## Engineering defaults
Always account for error handling and edge cases, unprompted:
- Validate and sanitize all external input (request bodies, query params, env vars, file contents).
- No silent failures: handle or propagate every error path; never swallow exceptions.
- Explicit handling for null/undefined, empty collections, zero, negative, and boundary values.
- Network/DB/IO: timeouts, retries with backoff where idempotent, connection cleanup in finally.
- Concurrency: races, duplicate submissions, partial writes; prefer transactions / idempotency keys.
- Auth paths: fail closed. Deny by default; verify authorization on every mutation.
- Never log secrets, tokens, or PII.
- Flag edge cases found but intentionally not handled.

## Project
`monisys-main` — multi-tenant employee/endpoint monitoring SaaS. Vite + React 18 + TypeScript SPA on Supabase. Scaffolded by Lovable (`lovable-tagger` in dev, UUID-suffixed migrations).
- UI: Tailwind CSS + shadcn/ui (`components.json`), `src/components/ui/*` is generated — edit sparingly.
- Backend: Supabase (`supabase/`), project id in `supabase/config.toml`. Client config via `.env` (`VITE_*` only; never commit real keys).
- Tests: Vitest (`vitest.config.ts`, jsdom, `src/**/*.{test,spec}.{ts,tsx}`); security/validation coverage in `src/test/security.test.ts`. Playwright smoke tests in `e2e/` (plain `@playwright/test`; starts vite itself, or set `E2E_BASE_URL`).
- Package manager: bun (`bun.lock`). Use `bun install` / `bun run <script>`; `package-lock.json` is stale. If bun is absent, `node_modules/.bin/<tool>` works.

### Commands
```
bun run dev                                  # vite dev server on :8080
bun run build                                # production build -> dist/
bun run build:dev                            # dev-mode build (enables lovable-tagger)
bun run lint                                 # eslint
bun run test                                 # vitest run
bunx vitest run src/path/file.test.ts        # single file
bunx vitest run -t "test name"               # single test by name
bun run typecheck                            # tsc strict: app + config files
bun run test:e2e                             # playwright (first: bunx playwright install chromium)
supabase functions deploy <name>             # edge functions
supabase gen types typescript --project-id <id> > src/integrations/supabase/types.ts
```

## Conventions
- TypeScript: `strict` is on in `tsconfig.app.json`; lint is error-free (`no-explicit-any` enforced). Type Supabase rows with `Tables<"x">` / `TablesUpdate<"x">` from `@/integrations/supabase/types`, never `as any`. Realtime `payload.new` is untyped — cast to `Tables<"x">`.
- `vitest.config.ts` is excluded from `typecheck`: vitest 3 bundles its own vite, whose plugin types clash with vite 8. Upgrading to vitest 4 fixes it.
- Supabase calls: always check `{ data, error }`; surface `error.message` to the caller/toast, log details server-side only.
- Row Level Security assumed on — never bypass with a service-role key in client code.
- Keep migrations in `supabase/migrations/`, forward-only, idempotent where possible. Policies were redefined across many migrations; the latest `DROP POLICY IF EXISTS` / `CREATE POLICY` for a name wins — read the newest one before changing it.
- `src/integrations/supabase/{client,types}.ts` are generated — regenerate, don't hand-edit.

## Architecture

### Data flow
1. Desktop agents (`src/docs/windows-agent.py`, `src/docs/macos-agent.py`) batch events and POST to the `agent-ingest` edge function with `x-api-key` (`verify_jwt = false`). The agent source is also bundled into `DocsPage` via `?raw` imports for download.
2. The key resolves the tenant: SHA-256 of `x-api-key` is looked up in `agent_keys` (per-company, created/revoked by admins in `AgentKeysCard` on `/admin/api-docs`; raw key shown once). Legacy global `AGENT_API_KEY` only works if `LEGACY_AGENT_COMPANY_ID` is also set. Body `company_id` must match the key; a `device_id` is bound to the first company that registers it.
3. `supabase/functions/agent-ingest` (Deno, service role) validates via `_shared/validation.ts` (500 events, 20 screenshots ≤5 MB, 25 MB body; bad events are dropped and reported in `rejected_events`), then: upserts `devices`, opens/reuses `sessions` (60 s crash-loop dedup, atomic `touch_agent_session` RPC), uploads screenshots to the **private** `screenshots` bucket at `<company_id>/<device>/<ts>-<uuid>.jpg` and stores that **path** in `screenshots.image_url`, inserts `usb_events`, normalized `events` (`app`→`app_usage`, `web`→`web_activity`) and derived `alerts`. Events insert failure → 500 (agent retries); other partial failures are listed in `errors`.
4. The SPA reads everything through the anon client under RLS. Event `ts` is Unix **seconds**; `last_seen`/`login_time` are timestamptz. Screenshot rows must go through `withSignedScreenshotUrls` (`src/lib/screenshot-urls.ts`) before rendering; it handles bare paths and legacy public URLs.
5. Edge functions share `supabase/functions/_shared/` (pure TS, no Deno APIs, so Vitest covers it from `src/test/security.test.ts`).

### Tenancy and auth
- Every data table carries `company_id`. RLS uses `SECURITY DEFINER` helpers: `get_user_company_id`, `has_role` (company-scoped), `has_scoped_access`, `get_user_department_ids`.
- Roles: `app_role` enum (`admin | manager | viewer`) in `user_roles`, scoped by company/department.
- Signup → `handle_new_user` trigger creates a `profiles` row with `status = 'pending'` and a default role; admins approve. `setup_company` RPC (caller must be `_user_id`) bootstraps a company. `admin-create-user` edge function creates pre-approved users, only in the caller's own company, and deletes the auth user if provisioning fails.
- Trigger `guard_profile_privileged_columns` blocks users from changing their own `company_id`/`status`/`email`/`department`; only admins (or service role / SECURITY DEFINER RPCs) may. Never weaken it — `profiles.company_id` is what every tenant RLS check reads.
- `src/App.tsx` route guards: `ProtectedRoute` (session → profile loaded → status pending/denied/suspended → `company_id` else `/setup`), `AdminRoute` (`roles.includes("admin")`), `PublicRoute`. `useAuth` loads profile + roles inside `setTimeout` to avoid the Supabase auth-callback deadlock.

### Frontend structure
- Pages in `src/pages/` (admin under `src/pages/admin/`) are large and mostly query Supabase directly; shared react-query hooks are in `src/hooks/useSupabaseData.ts`. Routes are `React.lazy` in `src/App.tsx` (only `NotFound`/`PendingApprovalPage` eager); `src/main.tsx` reloads once on `vite:preloadError` (stale chunks after deploy).
- Device online/idle/offline is computed client-side in `src/hooks/useDeviceStatus.ts` (thresholds 2 min / 5 min, 12 s polling + realtime channel on `events`/`devices`), not read from `devices.status`.
- Branding: `branding` table → `useBranding` injects HSL-triplet CSS variables at runtime (readable by `anon` for the login page).
- Licensing (migration `20261113120000_license_enforcement.sql`): rules live in `supabase/functions/_shared/license.ts` (plans, features, `isLicenseValid`, key format) and are re-exported by `src/lib/license-config.ts`; validity must stay in sync with SQL `license_is_valid()`.
  - Issuers are platform operators (`platform_admins`, seeded by SQL only); company admins can only read their license and redeem single-use vendor keys (`license_keys`, hashed) via the `activate_license` RPC.
  - Enforcement: restrictive RLS policy "Require valid license" on events/screenshots/sessions/devices/alerts/usb_events; `agent-ingest` returns 402 and drops Pro-only event types per plan; `admin-create-user` returns 402/409; trigger `enforce_license_seats` caps approved profiles (SQLSTATE 23514, hint `seat_limit`).
  - New companies get a 14-day starter trial (trigger on `companies`). UI: `useLicense()` (RPC `get_my_license`) drives `ProtectedRoute`, `FeatureRoute`, and the sidebar; that gating is UX only.
- `cleanup-stale-sessions` edge function calls the `cleanup_stale_sessions()` RPC (service_role only). It requires `Authorization: Bearer <service-role key>` or `x-cron-secret: $CRON_SECRET`. `pg_cron`/`pg_net` are enabled but the schedule is not in migrations (configured out of band).
- Edge function secrets: `CRON_SECRET`; optional legacy `AGENT_API_KEY` + `LEGACY_AGENT_COMPANY_ID`.

### Known gaps (verify before relying on them)
- Plan gating is not applied to historical data: a downgraded company can still read old screenshots/USB/file rows via the API.
- Agents retry and re-buffer on 402, so an expired company's agents keep growing their in-memory queue.
- `branding` is one global row any company admin can edit (cross-tenant).
- Deleting screenshot rows does not delete the storage objects.
- Ingest is not transactional/idempotent: agent retries after a 500 can duplicate rows written before the failure.
- `ProductivityChart` renders `mock-data.ts`, not real data.

## Self-hosting and agent packaging (see DEPLOYMENT.md)
- `deploy/docker-compose.yml`: Supabase components (db, auth, rest, realtime, storage, functions) + nginx `gateway` + `web` + one-shot `bootstrap`. Services find each other only via `.env` URLs (`POSTGRES_HOST`, `AUTH_URL`, `REST_URL`, ...); any service can run on its own host with `docker compose up -d --no-deps <svc>`.
- `bootstrap` applies `supabase/migrations/*` in order (tracked in `supabase_migrations.schema_migrations`, as supabase_admin) and seeds `COMPANY_NAME` + `ADMIN_EMAIL` (enterprise license, admin role, platform operator). New migrations must run cleanly on a fresh `supabase/postgres` DB: `docker compose down -v && docker compose up -d --build`.
- `web` is built with placeholder `VITE_SUPABASE_*` values replaced at container start (`deploy/web/40-runtime-config.sh`); only `import.meta.env.VITE_SUPABASE_URL` / `_PUBLISHABLE_KEY` are runtime-configurable.
- Gateway does CORS for `SITE_URL` (+ `CORS_EXTRA_ORIGIN`); locations in `deploy/gateway/default.conf.template` must not use `add_header` (breaks inheritance).
- Edge functions run under `supabase/edge-runtime` via `deploy/functions/main/index.ts` (no gateway JWT check; each function authenticates itself).
- Agent: `agent/launcher.py` wraps `src/docs/{windows,macos}-agent.py` (bundled as `monisys_platform_agent`); PyInstaller builds via `agent/build_windows.ps1` / `agent/build_macos.sh` or `.github/workflows/agent-build.yml`. Keep agent config keys backward compatible: the launcher passes the config file straight to `MonitoringAgent`.
