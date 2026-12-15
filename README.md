# monisys

Multi-tenant employee/endpoint monitoring. Desktop agents (Windows/macOS, Python) send activity batches to a Supabase edge function. Admins and managers review them in a React dashboard.

- **Frontend:** Vite, React 18, TypeScript, Tailwind CSS, shadcn/ui, TanStack Query
- **Backend:** Supabase (Postgres with Row Level Security, Storage, Deno edge functions)
- **Agents:** `src/docs/windows-agent.py`, `src/docs/macos-agent.py`. They can also be downloaded from the in-app Docs page.

## Setup

```sh
bun install
cp .env.example .env   # fill in the VITE_SUPABASE_* values
bun run dev            # http://localhost:8080
```

Use bun. `package-lock.json` is stale; ignore it.

## Scripts

| Command | What it does |
|---|---|
| `bun run dev` | Vite dev server on :8080 |
| `bun run build` | Production build to `dist/` |
| `bun run typecheck` | `tsc --strict` for the app and the config files |
| `bun run lint` | ESLint |
| `bun run test` | Vitest unit tests (`src/**/*.test.ts`) |
| `bun run test:e2e` | Playwright smoke tests (`e2e/`). Run `bunx playwright install chromium` once first. Set `E2E_BASE_URL` to test a deployed site. |

## Supabase

```sh
supabase db push                                   # apply supabase/migrations
supabase functions deploy agent-ingest storage-ingest admin-create-user cleanup-stale-sessions
supabase secrets set CRON_SECRET=<32+ random chars>
supabase gen types typescript --project-id <id> > src/integrations/supabase/types.ts
```

**Edge functions**

| Function | Who calls it | Auth |
|---|---|---|
| `agent-ingest` | Desktop agents | `x-api-key` header with a per-company agent key |
| `storage-ingest` | Desktop agents and storage collectors (Storage Monitoring) | Same agent key; the device must already be registered to the key's company |
| `admin-create-user` | The dashboard | The caller must be an approved admin, and can only create users in their own company |
| `cleanup-stale-sessions` | A cron job | `x-cron-secret: $CRON_SECRET`, or the service-role key as a Bearer token |

**Licensing.** Platform operators issue and change licenses. Seed operators with SQL: `insert into public.platform_admins (user_id) values ('<auth user id>');`. Operators manage every company's license and issue single-use license keys at `/admin/licenses`. A company admin redeems a key on the same page, or on the expired-license screen. Every new company starts on a 14-day Starter trial. Without a valid license, monitoring data is hidden by RLS and agent uploads get a 402. Seat limits are enforced by a database trigger.

Agent keys are created and revoked at **Admin → API Docs** (`/admin/api-docs`). The full key is shown only once, and only its SHA-256 hash is stored. Put the key in the agent's `api_key` config.

Screenshots are stored in the private `screenshots` bucket as `<company_id>/<device>/<file>` and are displayed through short-lived signed URLs.

## Repository layout

```
src/pages/            route pages (admin pages under src/pages/admin/), lazy-loaded
src/components/ui/    generated shadcn/ui components (avoid hand edits)
src/hooks/            auth, branding, data hooks
src/lib/              shared client utilities (agent keys, signed screenshot URLs, licensing config)
src/integrations/     generated Supabase client and types
supabase/functions/   edge functions; _shared/ holds pure TS covered by Vitest
supabase/migrations/  forward-only SQL migrations
e2e/                  Playwright tests
```

See `CLAUDE.md` for the architecture, the tenancy and auth model, and known gaps.
