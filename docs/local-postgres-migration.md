# MoniSys Localhost Migration Guide

## Current recommended localhost setup

The active local setup is now **local Supabase**, not the custom plain-Postgres API scaffold. This matches the existing frontend because the app still uses Supabase Auth, browser table queries, Storage, RPC, Edge Functions, and Realtime in many files.

Run it like this:

```bash
npm run supabase:start
npm run supabase:reset
docker compose --env-file .env.local up --build web
```

Open:

- Frontend: `http://localhost:8080`
- Supabase API: `http://localhost:54321`
- Supabase Studio: `http://localhost:54323`
- Local email inbox: `http://localhost:54324`

For another machine on the same on-prem network, open the server LAN address instead:

```text
http://SERVER_LAN_IP:8080
```

Example:

```text
http://192.168.1.50:8080
```

Do not use `localhost` from another machine. The browser treats `localhost` as the machine in front of the user, not the server. The frontend has a runtime URL resolver that maps local Supabase API calls to `http://SERVER_LAN_IP:54321` whenever the page is opened through a LAN hostname/IP.

The server firewall must allow inbound TCP ports `8080` and `54321`. Open `54323` only if other admins need Supabase Studio from the network.

If `npm run supabase:status` prints a different `ANON_KEY`, copy that value into `VITE_SUPABASE_PUBLISHABLE_KEY` in `.env.local` and rebuild the frontend.

This project was generated in a Lovable-style frontend workflow, but it is not a frontend-only app anymore. It now depends on Supabase for:

- Authentication and sessions
- Table CRUD from the browser
- Storage uploads for screenshots and company logos
- RPC/database functions such as `setup_company` and `cleanup_stale_sessions`
- Edge functions such as `admin-create-user`, `audit-log`, `agent-ingest`, `purge-old-data`
- Realtime subscriptions using `postgres_changes`

Because of that, the correct migration path is:

1. Keep the frontend running.
2. Replace Supabase with a dedicated backend API.
3. Move all persistence to PostgreSQL.
4. Replace browser-direct database access with authenticated API calls.

## What I found in this repo

### Frontend dependencies on Supabase

- Auth provider: `src/hooks/useAuth.tsx`
- Supabase client bootstrap: `src/integrations/supabase/client.ts`
- Login/signup/reset flows:
  - `src/pages/LoginPage.tsx`
  - `src/pages/SignupPage.tsx`
  - `src/pages/ForgotPasswordPage.tsx`
  - `src/pages/ResetPasswordPage.tsx`
- Setup flow via RPC:
  - `src/pages/SetupWizardPage.tsx`
- Main table access:
  - `src/hooks/useSupabaseData.ts`
- Storage uploads:
  - `src/components/admin/CompanyLogoUpload.tsx`
  - `src/pages/admin/AdminBranding.tsx`
- Edge functions:
  - `src/pages/admin/AdminUsers.tsx`
  - `src/lib/audit-log.ts`
  - `src/pages/SettingsPage.tsx`
- Realtime:
  - `src/pages/AppMonitoringPage.tsx`
  - `src/pages/StorageActivityPage.tsx`
  - `src/pages/UsbActivityPage.tsx`
  - `src/hooks/useDeviceStatus.ts`

### Database dependencies on Supabase-specific features

- `auth.users` foreign keys in the Supabase migrations
- `auth.uid()` in row-level security policies
- `storage.buckets` and `storage.objects`
- triggers on `auth.users`
- security-definer helper functions used by RLS

Those migrations cannot be replayed directly on plain PostgreSQL without rewriting them.

## Future plain-Postgres target architecture

Use this shape:

- `web`: Vite frontend container
- `api`: Node/Express backend container
- `postgres`: PostgreSQL 16 container
- `pgadmin`: optional DB inspection UI

That optional future stack is scaffolded in:

- `docker-compose.yml`
- `docker/frontend.Dockerfile`
- `docker/api.Dockerfile`
- `docker/postgres/init/001-core.sql`
- `api/src/server.js`
- `.env.local.example`

## What the new scaffold does today

- Starts PostgreSQL with a plain schema compatible with the main app concepts
- Starts a small backend with:
  - `GET /health`
  - `POST /auth/bootstrap`
  - `POST /auth/login`
  - `GET /auth/me`
- Builds and serves the frontend in Docker

This is intentionally the foundation, not the full backend rewrite. The frontend is still coded against `supabase-js`, so the next step is to replace those browser calls with your own API client.

## Best-practice migration plan

### Phase 1: Stabilize local infrastructure

1. Copy `.env.local.example` to `.env.local`.
2. Start the database and API first.
3. Confirm:
   - PostgreSQL is healthy
   - `http://localhost:4000/health` returns OK
   - `http://localhost:5050` opens pgAdmin
4. Only after that, work on frontend rewiring.

Why:
You want infra problems separated from application problems.

### Phase 2: Replace auth first

Replace these Supabase calls with your API:

- `supabase.auth.signInWithPassword`
- `supabase.auth.signUp`
- `supabase.auth.getSession`
- `supabase.auth.onAuthStateChange`
- `supabase.auth.resetPasswordForEmail`
- `supabase.auth.updateUser`
- `supabase.auth.signOut`

Best practice:

- Store JWT in an `httpOnly` cookie if you move to a production-style backend.
- For local development, a bearer token in memory/localStorage is acceptable temporarily.
- Create a small `src/lib/api-client.ts` and `src/hooks/useAuth.tsx` rewrite before touching data pages.

Recommended order:

1. Login
2. Persist session
3. Fetch current user/profile
4. Logout
5. Signup/bootstrap admin
6. Password reset flow

### Phase 3: Move browser table queries behind the API

The largest single conversion surface is `src/hooks/useSupabaseData.ts`.

Best practice:

- Do not try to preserve the Supabase query-builder style.
- Replace each hook with an explicit backend endpoint.
- Keep filtering and pagination on the server.

Examples:

- `useDevices` -> `GET /devices`
- `useEvents` -> `GET /events`
- `useFileEventsPage` -> `GET /events/file`
- `useUsbTransfersPage` -> `GET /events/usb`
- alerts/settings/admin lists -> dedicated REST endpoints

Why:
This app already contains complex filtering logic; moving that to your API avoids leaking SQL-like logic into the browser.

### Phase 4: Replace RPC and edge functions

Current Supabase features to replace:

- `setup_company` RPC
- `cleanup_stale_sessions` RPC
- `admin-create-user` edge function
- `audit-log` edge function
- `purge-old-data` edge function
- `agent-ingest` edge function

Best practice:

- Convert RPCs into service-layer functions inside the API.
- Convert edge functions into authenticated endpoints or background jobs.
- Treat `agent-ingest` as its own bounded subsystem; it is effectively ingestion middleware, not just a helper endpoint.

Suggested endpoint mapping:

- `POST /setup/company`
- `POST /admin/users`
- `POST /maintenance/purge`
- `POST /ingest/agent`
- `POST /audit`
- `POST /maintenance/cleanup-sessions`

### Phase 5: Replace Supabase Storage

Current storage usage:

- screenshots bucket
- company logos bucket

Best practice options:

1. Local disk for localhost development
2. S3-compatible object storage for a production-like path

For localhost, start with:

- `/app/uploads/screenshots`
- `/app/uploads/company-logos`

Then expose:

- `POST /uploads/company-logo`
- `POST /uploads/screenshot`
- static file serving from `/uploads`

### Phase 6: Replace realtime carefully

Files using Supabase realtime:

- `src/pages/AppMonitoringPage.tsx`
- `src/pages/StorageActivityPage.tsx`
- `src/pages/UsbActivityPage.tsx`
- `src/hooks/useDeviceStatus.ts`

Best practice:

- Use polling first to get localhost working.
- Add WebSockets or Server-Sent Events only after the REST migration is stable.

Polling is the fastest path to a reliable local environment.

## Concrete conversion checklist by file area

### Replace immediately

- `src/integrations/supabase/client.ts`
- `src/hooks/useAuth.tsx`
- `src/hooks/useSupabaseData.ts`

### Convert in the first backend pass

- `src/pages/LoginPage.tsx`
- `src/pages/SignupPage.tsx`
- `src/pages/ForgotPasswordPage.tsx`
- `src/pages/ResetPasswordPage.tsx`
- `src/pages/SetupWizardPage.tsx`
- `src/pages/admin/AdminUsers.tsx`
- `src/components/admin/CompanyLogoUpload.tsx`

### Convert after core auth/data works

- Realtime pages
- PDF export flows
- maintenance/cleanup flows
- agent ingestion

## Recommended plain-Postgres bring-up steps

1. Create `.env.local` from the example.
2. Run `docker compose --profile plain-postgres-api up --build`.
3. Confirm Postgres and API health.
4. Call `POST /auth/bootstrap` once to create the first local admin.
5. Rewrite frontend auth to use the API.
6. Rewrite `useSupabaseData.ts` into `useApiData.ts`.
7. Convert admin/user/storage flows.
8. Replace realtime with polling.
9. Delete the old Supabase client once no imports remain.
10. Remove Supabase env vars from the frontend.

## Hard truth that matters here

If your goal is "run this exact app locally today with minimal code changes", the fastest path is self-hosted Supabase.

If your goal is "own the stack locally with Docker Compose and plain PostgreSQL", this repo needs a backend migration project.

This repository is now set up for that second path, but the frontend still needs to be rewired endpoint by endpoint.
